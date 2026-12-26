/**
 * 活动房间成员资料同步（A5 客户端兜底）。
 *
 * 服务端限制 N-5：修改 profile 后不会向房间补发 m.room.member，SDK 内房间成员昵称/头像会长期停在旧值。
 * 这里在聊天主界面挂载期间定时通过 SDK ProfileManager 强制刷新当前房间其他成员资料，
 * 有变化时重新加载群成员 store，让消息发送者昵称、成员面板与头像跟随最新资料刷新。
 *
 * O-2：MSC4204 profile_updates 扩展已对当前房间生效后，把该房间的兜底轮询从 4s 降频到 30s，
 * 既保留旧服务端/扩展漏推时的兜底，也避免扩展正常时持续打满 rc_profile 令牌桶（1 req/s）。
 */

import { onScopeDispose, watch } from 'vue'
import { profileService } from '@/services/matrix/user/MatrixProfileService'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { isAppBackgrounded } from '@/utils/appForegroundState'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('useRoomMemberProfileSync')

export const DEFAULT_SYNC_INTERVAL_MS = 4000
export const EXTENSION_BACKOFF_INTERVAL_MS = 30000

export const useRoomMemberProfileSync = (
  intervalMs = DEFAULT_SYNC_INTERVAL_MS,
  extensionBackoffMs = EXTENSION_BACKOFF_INTERVAL_MS
) => {
  const globalStore = useGlobalStore()

  let timer: ReturnType<typeof setTimeout> | null = null
  let syncing = false
  /** 已收到过 profile_updates 扩展推送的房间：其兜底轮询降频 */
  const extensionObservedRooms = new Set<string>()

  const stop = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const nextDelay = (roomId: string) => (extensionObservedRooms.has(roomId) ? extensionBackoffMs : intervalMs)

  const syncOnce = async (roomId: string) => {
    if (!roomId || syncing || isAppBackgrounded()) return
    syncing = true
    try {
      const changed = await profileService.refreshRoomMemberProfiles(roomId)
      if (changed > 0) {
        // 懒获取群成员 store：仅在确实有成员资料变化时才重载成员表
        const groupStore = useGroupStore()
        await groupStore.getGroupUserList(roomId, true)
      }
    } catch (err) {
      logger.warn(`刷新房间成员资料失败: ${roomId}`, err)
    } finally {
      syncing = false
    }
  }

  const scheduleNext = (roomId: string) => {
    stop()
    if (!roomId) return
    timer = setTimeout(async () => {
      timer = null
      await syncOnce(roomId)
      if (globalStore.currentSessionRoomId === roomId) {
        scheduleNext(roomId)
      }
    }, nextDelay(roomId))
  }

  const start = (roomId: string) => {
    stop()
    if (!roomId) return
    void syncOnce(roomId)
    scheduleNext(roomId)
  }

  watch(
    () => globalStore.currentSessionRoomId,
    (roomId) => {
      start(roomId || '')
    },
    { immediate: true }
  )

  // MSC4204 profile_updates 推送已更新当前房间成员资料时，立即刷新群成员 store；
  // 同时把该房间的兜底轮询降频，扩展未下发/旧服务端时仍按原间隔兜底。
  const stopProfileUpdates = profileService.onProfileUpdates((roomIds) => {
    const roomId = globalStore.currentSessionRoomId
    if (!roomId || !roomIds.includes(roomId)) return
    const firstObserved = !extensionObservedRooms.has(roomId)
    extensionObservedRooms.add(roomId)
    if (firstObserved) {
      logger.info(`当前房间已收到 profile_updates 扩展推送，成员资料兜底轮询降频: ${roomId}`)
    }
    if (!syncing) {
      scheduleNext(roomId)
    }
    void useGroupStore()
      .getGroupUserList(roomId, true)
      .catch((err) => {
        logger.warn(`profile_updates 后刷新群成员失败: ${roomId}`, err)
      })
  })

  onScopeDispose(() => {
    stopProfileUpdates()
    stop()
  })
}
