import { matrixRoomActionFacade } from '@/services/matrix/room/RoomFacade'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { createLogger } from '@/utils/Logger'
import type { MatrixGroupInfo, MatrixRoomMember } from './types'

const logger = createLogger('GroupStore.Lifecycle')

type GroupLifecycleContext = {
  membersMap: Record<string, MatrixRoomMember[]>
  groupInfoMap: Record<string, MatrixGroupInfo>
  loadRoomMembers: (roomId: string, forceRefresh?: boolean) => Promise<MatrixRoomMember[]>
  loadGroupInfo: (roomId: string) => Promise<MatrixGroupInfo | null>
  /** 清空成员加载错误映射（与 membersMap 同生命周期） */
  clearMembersLoadErrors: () => void
}

/**
 * 群生命周期模块：邀请/踢出/封禁、退群/忘记、会话切换预加载、全量清理。
 */
export function createGroupLifecycle(ctx: GroupLifecycleContext) {
  const { membersMap, groupInfoMap, loadRoomMembers, loadGroupInfo, clearMembersLoadErrors } = ctx
  const globalStore = useGlobalStore()

  async function inviteUser(roomId: string, userId: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.inviteUser(roomId, userId)
      logger.info(`[GroupStore] 邀请用户成功: ${userId} -> ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 邀请用户失败: ${err}`)
      return false
    }
  }

  async function kickUser(roomId: string, userId: string, reason?: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.kickUser(roomId, userId, reason)
      const before = membersMap[roomId] || []
      const next = before.filter((m) => (m.userId || m.uid) !== userId)
      membersMap[roomId] = next
      // 设置页成员数读 groupInfoMap.memberNum，踢人后必须同步扣减，否则需重进页面才刷新
      if (next.length !== before.length && groupInfoMap[roomId]) {
        const info = groupInfoMap[roomId]
        const current = info.memberNum ?? info.memberCount ?? before.length
        const memberCount = Math.max(0, Math.min(current - 1, next.length))
        groupInfoMap[roomId] = { ...info, memberCount, memberNum: memberCount }
      }
      logger.info(`[GroupStore] 踢出用户成功: ${userId} <- ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 踢出用户失败: ${err}`)
      return false
    }
  }

  async function banUser(roomId: string, userId: string, reason?: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.banUser(roomId, userId, reason)
      await loadRoomMembers(roomId, true)
      logger.info(`[GroupStore] 封禁用户成功: ${userId} <- ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 封禁用户失败: ${err}`)
      return false
    }
  }

  async function unbanUser(roomId: string, userId: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.unbanUser(roomId, userId)
      await loadRoomMembers(roomId, true)
      logger.info(`[GroupStore] 解封用户成功: ${userId} <- ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 解封用户失败: ${err}`)
      return false
    }
  }

  async function leaveRoom(roomId: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.leaveRoom(roomId)
      delete membersMap[roomId]
      delete groupInfoMap[roomId]
      logger.info(`[GroupStore] 离开房间成功: ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 离开房间失败: ${err}`)
      return false
    }
  }

  async function dissolveGroup(roomId: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.dissolveRoom(roomId)
      delete membersMap[roomId]
      delete groupInfoMap[roomId]
      logger.info(`[GroupStore] 解散房间成功: ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 解散房间失败: ${err}`)
      return false
    }
  }

  async function forgetRoom(roomId: string): Promise<boolean> {
    try {
      await matrixRoomActionFacade.forgetRoom(roomId)
      delete membersMap[roomId]
      delete groupInfoMap[roomId]
      logger.info(`[GroupStore] 忘记房间成功: ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[GroupStore] 忘记房间失败: ${err}`)
      return false
    }
  }

  async function exitGroup(roomId: string): Promise<void> {
    await leaveRoom(roomId)
  }

  async function removeGroupMembers(uidList: string[], roomId?: string): Promise<void> {
    const targetRoomId = roomId || globalStore.currentSessionRoomId
    if (!targetRoomId) return
    for (const uid of uidList) {
      await kickUser(targetRoomId, uid)
    }
  }

  function clearAllData(): void {
    Object.keys(membersMap).forEach((key) => delete membersMap[key])
    Object.keys(groupInfoMap).forEach((key) => delete groupInfoMap[key])
    // 错误映射必须跟着一起清：它按 roomId 累积，只清数据会留下「幽灵 partial」——
    // 换会话/换账号后同 roomId 直接读到旧错误，横幅一直挂到下次成功加载为止。
    clearMembersLoadErrors()
  }

  async function switchSession(session: { roomId: string }): Promise<{ success: boolean }> {
    if (!session?.roomId) return { success: false }
    try {
      await loadRoomMembers(session.roomId, true)
      await loadGroupInfo(session.roomId)
      return { success: true }
    } catch (error) {
      logger.error('switchSession error:', error)
      return { success: false }
    }
  }

  return {
    inviteUser,
    kickUser,
    banUser,
    unbanUser,
    leaveRoom,
    dissolveGroup,
    forgetRoom,
    exitGroup,
    removeGroupMembers,
    clearAllData,
    switchSession
  }
}
