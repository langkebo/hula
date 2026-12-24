/**
 * 活动房间成员资料同步（A5 客户端兜底）。
 *
 * 服务端限制 N-5：修改 profile 后不会向房间补发 m.room.member，SDK 内房间成员昵称/头像会长期停在旧值。
 * 这里在聊天主界面挂载期间定时通过 SDK ProfileManager 强制刷新当前房间其他成员资料，
 * 有变化时重新加载群成员 store，让消息发送者昵称、成员面板与头像跟随最新资料刷新。
 */

import { onScopeDispose, watch } from 'vue'
import { profileService } from '@/services/matrix/user/MatrixProfileService'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { isAppBackgrounded } from '@/utils/appForegroundState'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('useRoomMemberProfileSync')

const DEFAULT_SYNC_INTERVAL_MS = 4000

export const useRoomMemberProfileSync = (intervalMs = DEFAULT_SYNC_INTERVAL_MS) => {
  const globalStore = useGlobalStore()

  let timer: ReturnType<typeof setInterval> | null = null
  let syncing = false

  const stop = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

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

  const start = (roomId: string) => {
    stop()
    if (!roomId) return
    void syncOnce(roomId)
    timer = setInterval(() => {
      void syncOnce(roomId)
    }, intervalMs)
  }

  watch(
    () => globalStore.currentSessionRoomId,
    (roomId) => {
      start(roomId || '')
    },
    { immediate: true }
  )

  // MSC4204 profile_updates 推送已更新当前房间成员资料时，立即刷新群成员 store；
  // 定时轮询保留为旧服务端/扩展未下发时的兜底。
  const stopProfileUpdates = profileService.onProfileUpdates((roomIds) => {
    const roomId = globalStore.currentSessionRoomId
    if (!roomId || !roomIds.includes(roomId)) return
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
