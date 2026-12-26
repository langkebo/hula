import { computed, ref } from 'vue'
import { purgeLocalDeadline } from '@/services/matrix/messaging/burnPurge'
import { burnScheduler } from '@/services/matrix/messaging/burnTrackRetry'
import {
  type BurnPendingEvent,
  type BurnStats,
  matrixBurnAfterReadService
} from '@/services/matrix/messaging/MatrixBurnAfterReadService'
import { matrixReceiptService } from '@/services/matrix/messaging/MatrixReceiptService'
import { isSendReadReceiptsEnabled } from '@/services/matrix/privacyPreferences'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useUserStore } from '@/stores/domains/user/user'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { markEventBurned } from '@/utils/burnedMessages'
import { upsertBurnEntry } from '@/utils/burnLedger'
import { collectMediaUrls } from '@/utils/burnMedia'
import { clearPendingBurnRead } from '@/utils/pendingBurnReads'

// Fix 1: 模块级单例缓存，确保所有 useBurnAfterRead() 调用者共享同一份状态。
// 原实现将缓存放在函数体内，每次调用创建新实例，导致开关状态无法跨组件传递。
const burnSettingsCache = ref<Record<string, boolean>>({})
const burnDurationCache = ref<Record<string, number>>({})

// Fix 4: 同一焚毁消息只处理一次。虚拟滚动重建组件会让可见性再次触发，
// 这里做幂等短路，避免重复登记/重复回执。
const submittedBurnReads = new Set<string>()

/** 仅供测试使用：重置模块级缓存 */
export function _resetBurnCacheForTesting() {
  burnSettingsCache.value = {}
  burnDurationCache.value = {}
  submittedBurnReads.clear()
}

export function useBurnAfterRead() {
  const globalStore = useGlobalStore()

  const currentRoomId = computed(() => globalStore.currentSessionRoomId)

  /**
   * 房间级开关成功后同步到 settingStore。
   *
   * 服务层 `getBurnStats` 只给房间数量，不给房间 ID；桌面与移动设置页统一
   * 读 settingStore，禁止各自维护 localStorage 副本。
   */
  const syncRoomBurnPreference = (roomId: string, enabled: boolean, durationSeconds: number) => {
    const settingStore = useSettingStore()
    const existing = settingStore.burnRooms.find((room: { roomId: string }) => room.roomId === roomId)
    if (enabled) {
      if (!existing || existing.duration !== durationSeconds) {
        settingStore.setBurnRoomEnabled(roomId, durationSeconds)
      }
    } else if (existing) {
      settingStore.removeBurnRoom(roomId)
    }
  }

  const isRoomBurnEnabled = (roomId?: string) => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return false
    return burnSettingsCache.value[targetRoomId] ?? false
  }

  // Fix 2: 缓存单位为「秒」，与服务层 burnAfterMs（毫秒）区分。
  // 发送链路 getRoomBurnDuration() * 1000 转回毫秒，保持一致。
  const getRoomBurnDuration = (roomId?: string) => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return 0
    return burnDurationCache.value[targetRoomId] ?? 0
  }

  const refreshBurnSettings = async (roomId?: string) => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return

    try {
      const settings = await matrixBurnAfterReadService.getBurnSettings(targetRoomId)
      if (settings) {
        burnSettingsCache.value = { ...burnSettingsCache.value, [targetRoomId]: settings.enabled }
        // Fix 2: burnAfterMs 是毫秒，转为秒存储；服务端返回的是房间真实 TTL，原样保留
        const durationSeconds = Math.round(settings.burnAfterMs / 1000)
        burnDurationCache.value = {
          ...burnDurationCache.value,
          [targetRoomId]: durationSeconds
        }
        syncRoomBurnPreference(targetRoomId, settings.enabled, durationSeconds)
      }
    } catch {
      // Ignore errors - defaults will be used
    }
  }

  const toggleRoomBurn = async (roomId?: string, throwOnError = false): Promise<boolean> => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return false

    const isEnabled = isRoomBurnEnabled(targetRoomId)
    try {
      if (isEnabled) {
        const result = throwOnError
          ? await matrixBurnAfterReadService.disableBurn(targetRoomId, true)
          : await matrixBurnAfterReadService.disableBurn(targetRoomId)
        // 仅在服务端确认成功时更新缓存，避免乐观更新导致状态不一致
        if (result !== null && result !== undefined) {
          burnSettingsCache.value = { ...burnSettingsCache.value, [targetRoomId]: false }
          syncRoomBurnPreference(targetRoomId, false, 0)
          return true
        }
      } else {
        const result = throwOnError
          ? await matrixBurnAfterReadService.enableBurn(targetRoomId, undefined, true)
          : await matrixBurnAfterReadService.enableBurn(targetRoomId)
        if (result !== null && result !== undefined) {
          burnSettingsCache.value = { ...burnSettingsCache.value, [targetRoomId]: true }
          // Fix 3: 同步更新时长缓存（服务返回 burnAfterMs 毫秒，转秒存储）
          const durationSeconds = Math.round(result.burnAfterMs / 1000)
          burnDurationCache.value = {
            ...burnDurationCache.value,
            [targetRoomId]: durationSeconds
          }
          syncRoomBurnPreference(targetRoomId, true, durationSeconds)
          return true
        }
      }
    } catch (error) {
      // 服务端返回错误时不更新缓存，保持原有状态；显式要求时把原始错误透出给 UI
      if (throwOnError) throw error
    }
    return false
  }

  // Fix 5: 返回 boolean 让调用方据以决定是否启动倒计时
  const markMessageRead = async (msgId: string, roomId?: string): Promise<boolean> => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return false

    const chatStore = useChatStore()
    const message = chatStore.getMessage(msgId)?.message

    // 焚毁消息：发送端依赖 m.read 回执执行删除（联邦场景下作者可能在另一台
    // 服务器上），因此这条回执不能被本地房间开关缓存或隐私开关拦下。
    // 顺序：先强制发回执，再做 best-effort 登记；登记失败不回滚已发回执。
    if (message?.burnAfterRead === true) {
      const readKey = `${targetRoomId}:${msgId}`
      if (submittedBurnReads.has(readKey)) return true
      submittedBurnReads.add(readKey)

      try {
        await matrixReceiptService.sendBurnReadReceipt(targetRoomId, msgId)
      } catch {
        // m.read 回执发送失败（非离线入队）时用 to-device 定向信号兜底，
        // 避免发送端永远等不到阅读信号；成功时不发，避免双通道重复。
        matrixBurnAfterReadService.notifyBurnReadToSender(targetRoomId, msgId).catch(() => undefined)
      }

      try {
        const result = await matrixBurnAfterReadService.markBurnRead(targetRoomId, msgId)
        const userId = useUserStore().userInfo?.uid
        if (userId) {
          // 联邦场景 markBurnRead 常返回 deleteAt = 0，此时用解密后的
          // expires_in 估算，避免本地账本缺失导致气泡不消失。
          const estimatedTtlMs = Math.max(0, (message.burnRemainingSeconds ?? 0) * 1000)
          const deleteAt =
            result.success && result.deleteAt > 0
              ? result.deleteAt
              : estimatedTtlMs > 0
                ? Date.now() + estimatedTtlMs
                : 0
          if (deleteAt > 0) {
            upsertBurnEntry(userId, {
              eventId: msgId,
              roomId: targetRoomId,
              senderId: '',
              ttlMs: Math.max(0, deleteAt - Date.now()),
              deleteAt,
              state: 'pending',
              mediaUrls: collectMediaUrls(message.body),
              updatedAt: Date.now()
            })
            burnScheduler.rescan()
          }
        }
      } catch {
        // 登记失败不影响已发出的回执：对端仍会按时删除。
      }
      return true
    }

    // 房间未启用阅后即焚时服务端返回 400（Burn not enabled for this room），
    // 历史消息可能仍带 burnAfterRead 标记，因此调用前必须先过房间开关门禁。
    // 缓存未知时刷新一次再判定，避免每次渲染都重复请求。
    if (burnSettingsCache.value[targetRoomId] === undefined) {
      await refreshBurnSettings(targetRoomId)
    }
    if (!burnSettingsCache.value[targetRoomId]) return false

    try {
      const result = await matrixBurnAfterReadService.markBurnRead(targetRoomId, msgId)
      if (!result.success) return false

      const userId = useUserStore().userInfo?.uid
      if (userId && result.deleteAt > 0) {
        const body = chatStore.getMessage(msgId)?.message.body
        upsertBurnEntry(userId, {
          eventId: msgId,
          roomId: targetRoomId,
          senderId: '',
          ttlMs: Math.max(0, result.deleteAt - Date.now()),
          deleteAt: result.deleteAt,
          state: 'pending',
          mediaUrls: collectMediaUrls(body),
          updatedAt: Date.now()
        })
        burnScheduler.rescan()
      }

      // 服务端 sweep 到期会以原作者身份 redact 并广播 m.room.redaction，但该事件只表示
      // 「已焚毁」，不携带阅读时刻；发送端倒计时仍需阅读信号。
      // 回执开启：补发 m.read，服务端经 Sliding Sync 广播给发送端；
      // 回执关闭：m.read 会被隐私开关拦下，改发只投递给发送者的 to-device 信号，
      // 既不向房间其他成员泄露阅读状态，也不让发送端丢掉跨端阅读信号。
      if (isSendReadReceiptsEnabled()) {
        matrixReceiptService.sendReadReceiptByEventId(targetRoomId, msgId).catch(() => undefined)
      } else {
        matrixBurnAfterReadService.notifyBurnReadToSender(targetRoomId, msgId).catch(() => undefined)
      }
      return true
    } catch {
      return false
    }
  }

  /**
   * 立即焚毁一条带 `m.burn_after_read` 的消息（F4）。
   *
   * 服务端只登记 per-user 销毁时间、不做 redact，因此本端必须立刻完成：
   * 落 burned 黑名单（防止重同步复活）→ 统一清理管线（内存/SQLite/搜索索引/
   * 媒体缓存/账本）→ 清掉待读回执登记。任一步失败由管线自身记录，不阻断 UI。
   */
  const burnNow = async (roomId: string, msgId: string, throwOnError = false): Promise<boolean> => {
    if (!roomId || !msgId) return false
    try {
      const ok = await matrixBurnAfterReadService.burnMessage(msgId, throwOnError)
      if (!ok) return false
      markEventBurned(msgId)
      clearPendingBurnRead(msgId)
      const userId = useUserStore().userInfo?.uid
      const body = useChatStore().getMessage(msgId)?.message.body
      if (userId) {
        await purgeLocalDeadline(userId, msgId, roomId, collectMediaUrls(body), undefined, 'manual')
      } else {
        useChatStore().deleteMsg(msgId)
      }
      return true
    } catch (error) {
      if (throwOnError) throw error
      return false
    }
  }

  const getBurnStats = async (): Promise<BurnStats> => {
    try {
      return await matrixBurnAfterReadService.getBurnStats()
    } catch {
      return { totalBurned: 0, totalPending: 0, roomsWithBurnEnabled: 0 }
    }
  }

  const cancelBurn = async (roomId: string, eventId: string): Promise<boolean> => {
    try {
      return await matrixBurnAfterReadService.cancelBurn(roomId, eventId)
    } catch {
      return false
    }
  }

  const getPendingBurns = async (roomId: string, throwOnError = false): Promise<BurnPendingEvent[]> => {
    try {
      return await matrixBurnAfterReadService.getPendingBurns(roomId, true)
    } catch (error) {
      if (throwOnError) throw error
      return []
    }
  }

  const setBurnConfig = async (defaultBurnMs: number): Promise<number | null> => {
    try {
      return await matrixBurnAfterReadService.setBurnConfig(defaultBurnMs)
    } catch {
      return null
    }
  }

  const enableBurn = async (roomId?: string, burnAfterMs?: number, throwOnError = false): Promise<boolean> => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return false
    try {
      const result = throwOnError
        ? await matrixBurnAfterReadService.enableBurn(targetRoomId, burnAfterMs, true)
        : await matrixBurnAfterReadService.enableBurn(targetRoomId, burnAfterMs)
      if (result !== null && result !== undefined) {
        burnSettingsCache.value = { ...burnSettingsCache.value, [targetRoomId]: true }
        // Fix 3: 时长缓存以服务端实际生效的 burnAfterMs 为准（服务端可能钳制 / 归一化，
        // 不能让传入值覆盖真实 TTL）；服务端未回传有效值时回落到调用方传入值。
        const effectiveMs =
          typeof result.burnAfterMs === 'number' && Number.isFinite(result.burnAfterMs) && result.burnAfterMs > 0
            ? result.burnAfterMs
            : burnAfterMs
        const durationSeconds = effectiveMs === undefined ? 0 : Math.round(effectiveMs / 1000)
        burnDurationCache.value = {
          ...burnDurationCache.value,
          [targetRoomId]: durationSeconds
        }
        syncRoomBurnPreference(targetRoomId, true, durationSeconds)
        return true
      }
    } catch (error) {
      // 服务端返回错误时不更新缓存；显式要求时把原始错误透出给 UI
      if (throwOnError) throw error
    }
    return false
  }

  const disableBurn = async (roomId?: string, throwOnError = false): Promise<boolean> => {
    const targetRoomId = roomId || currentRoomId.value
    if (!targetRoomId) return false
    try {
      const result = throwOnError
        ? await matrixBurnAfterReadService.disableBurn(targetRoomId, true)
        : await matrixBurnAfterReadService.disableBurn(targetRoomId)
      if (result !== null && result !== undefined) {
        burnSettingsCache.value = { ...burnSettingsCache.value, [targetRoomId]: false }
        syncRoomBurnPreference(targetRoomId, false, 0)
        return true
      }
    } catch (error) {
      // 服务端返回错误时不更新缓存；显式要求时把原始错误透出给 UI
      if (throwOnError) throw error
    }
    return false
  }

  return {
    isRoomBurnEnabled,
    getRoomBurnDuration,
    refreshBurnSettings,
    toggleRoomBurn,
    markMessageRead,
    burnNow,
    getBurnStats,
    enableBurn,
    disableBurn,
    cancelBurn,
    getPendingBurns,
    setBurnConfig
  }
}
