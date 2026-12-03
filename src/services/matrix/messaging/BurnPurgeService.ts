import { warn as logWarn } from '@tauri-apps/plugin-log'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum, TauriCommand } from '@/enums'
import { matrixWorkerHost } from '@/services/matrix/MatrixWorkerHost'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useThumbnailCacheStore } from '@/stores/domains/widget/thumbnailCache'
import { type BurnLedgerEntry, getBurnEntry, markBurnPurged } from '@/utils/burnLedger'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

export type BurnPurgeReason = 'local-deadline' | 'server-redaction' | 'manual'

/** 清理动作的依赖端口，测试可整体替换；默认实现见 {@link createDefaultBurnPurgePorts}。 */
export interface BurnPurgePorts {
  removeFromMemory: (entries: BurnLedgerEntry[]) => void
  deleteLocalRows: (eventIds: string[], roomId: string) => Promise<void>
  redactSearch: (eventIds: string[]) => Promise<void>
  purgeMedia: (urls: string[]) => Promise<void>
  markPurged: (userId: string, eventId: string) => void
}

async function settle(label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (err) {
    // 单步失败不能阻断焚毁：可见性优先于缓存一致性。
    logWarn(`[BurnPurge] ${label} failed: ${String(err)}`)
  }
}

/**
 * 阅后即焚的统一清理管线。
 *
 * 顺序固定：内存 → SQLite → 搜索索引 → 媒体缓存 → 账本标记。
 * 每一步失败只记录，不打断后续步骤；账本最后落 `purged`，避免重启后重复调度。
 */
export class BurnPurgeService {
  constructor(private readonly ports: BurnPurgePorts = createDefaultBurnPurgePorts()) {}

  /**
   * 清理一批账本条目对应的消息。
   *
   * 幂等：同一批里重复 eventId 只处理一次；空输入直接返回。
   */
  async purge(userId: string, entries: BurnLedgerEntry[], _reason: BurnPurgeReason): Promise<void> {
    const unique = [...new Map(entries.map((e) => [e.eventId, e])).values()]
    if (unique.length === 0) return

    const eventIds = unique.map((e) => e.eventId)
    const urls = [...new Set(unique.flatMap((e) => e.mediaUrls))]

    // 1. 先断内存，保证 UI 立刻不渲染；后续步骤都是持久化清理。
    // 跨房间消息必须带各自 roomId，否则只在当前会话里删不到。
    this.ports.removeFromMemory(unique)

    // 2. 按房间批量删 SQLite 并写 tombstone（防止下次 sync 复活）。
    const byRoom = new Map<string, string[]>()
    for (const e of unique) {
      if (!e.roomId) continue
      const list = byRoom.get(e.roomId) ?? []
      list.push(e.eventId)
      byRoom.set(e.roomId, list)
    }
    for (const [roomId, ids] of byRoom) {
      await settle(`deleteLocalRows:${roomId}`, () => this.ports.deleteLocalRows(ids, roomId))
    }

    // 3. 搜索索引、4. 媒体缓存。
    await settle('redactSearch', () => this.ports.redactSearch(eventIds))
    await settle('purgeMedia', () => this.ports.purgeMedia(urls))

    // 5. 账本落 purged，避免重启后重新调度。
    for (const e of unique) this.ports.markPurged(userId, e.eventId)

    // 6. 通知各房间刷新会话预览：焚毁的若是末条，预览要回退到上一条。
    for (const roomId of byRoom.keys()) {
      if (roomId) useMitt.emit(MittEnum.UPDATE_SESSION_LAST_MSG, { roomId })
    }

    // 7. 广播清理完成，供通知等独立持有消息副本的订阅方按 eventId 剔除。
    // 通知清理走广播而非端口：桌面系统通知没有移除 API，移动端应用内通知由订阅方自行剔除。
    useMitt.emit(MittEnum.BURN_PURGED, {
      eventIds,
      roomId: unique[0]?.roomId ?? ''
    })
  }
}

function createDefaultBurnPurgePorts(): BurnPurgePorts {
  return {
    removeFromMemory: (entries) => {
      const chatStore = useChatStore()
      for (const e of entries) chatStore.deleteMsg(e.eventId, e.roomId)
    },
    deleteLocalRows: async (eventIds, roomId) => {
      await invokeSilently(TauriCommand.DELETE_MESSAGES, { messageIds: eventIds, roomId })
    },
    redactSearch: async (eventIds) => {
      for (const id of eventIds) await matrixWorkerHost.redactSearchEvent(id)
    },
    purgeMedia: async (urls) => {
      await useThumbnailCacheStore().purgeMediaUrls(urls)
    },
    markPurged: (userId, eventId) => markBurnPurged(userId, eventId)
  }
}

export const burnPurgeService = new BurnPurgeService()

/**
 * 若 eventId 属于本用户的焚毁账本，则执行本地彻底清理并返回 true。
 *
 * 调用方（撤回事件处理）据此跳过「已撤回」占位渲染：焚毁语义是消息彻底消失，
 * 而不是显示撤回占位。账本无记录返回 false，保持普通撤回 UI。
 * 已 `purged` 的条目仍返回 true 并再次幂等清理，避免 sync 残留的 redaction 触发占位。
 *
 * @param userId 当前登录用户
 * @param eventId 被 redact 的事件 ID
 * @param roomId 事件所在房间（账本已有 roomId 时以账本为准）
 * @param reason 清理原因，写入日志用于区分本地到期与服务端 redaction
 * @param service 清理管线实例，测试可注入
 */
export async function purgeIfBurnTarget(
  userId: string,
  eventId: string,
  roomId: string | undefined,
  reason: BurnPurgeReason,
  service: BurnPurgeService = burnPurgeService
): Promise<boolean> {
  if (!userId || !eventId) return false
  const entry = getBurnEntry(userId, eventId)
  if (!entry) return false
  await service.purge(userId, [{ ...entry, roomId: entry.roomId || roomId || '' }], reason)
  return true
}

/**
 * 倒计时到点后的统一清理入口。
 *
 * 与 {@link purgeIfBurnTarget} 的区别：账本缺失（历史消息、账本被清理）时仍用当前
 * 消息元数据合成条目，保证 SQLite、搜索索引与通知不因账本缺失而残留。
 *
 * @param userId 当前登录用户
 * @param eventId 到期事件 ID
 * @param roomId 事件所在房间（SQLite 删除必须按房间执行）
 * @param service 清理管线实例，测试可注入
 */
export async function purgeLocalDeadline(
  userId: string,
  eventId: string,
  roomId: string,
  service: BurnPurgeService = burnPurgeService
): Promise<void> {
  if (!userId || !eventId || !roomId) return
  const entry = getBurnEntry(userId, eventId)
  await service.purge(
    userId,
    [
      entry
        ? { ...entry, roomId: entry.roomId || roomId }
        : {
            eventId,
            roomId,
            senderId: '',
            ttlMs: 0,
            deleteAt: 0,
            state: 'pending',
            mediaUrls: [],
            updatedAt: Date.now()
          }
    ],
    'local-deadline'
  )
}
