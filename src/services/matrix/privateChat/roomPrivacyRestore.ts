import { matrixRoomActionFacade, matrixRoomReadFacade } from '@/services/matrix/room/RoomFacade'
import { createLogger } from '@/utils/Logger'
import { isPrivateRoom, unmarkRoomPrivate } from './privateRoomRegistry'

const logger = createLogger('RoomPrivacyRestore')

/**
 * 将房间从私密恢复为普通会话。
 *
 * 以服务端 `com.hula.privacy.is_private` 为权威：为 true 时写回 false，再同步本地投影；
 * 房间原本不是私密房时只清理本地投影，不产生服务端写入。
 *
 * 用于两类场景：历史误标私密的好友 DM（旧客户端默认 `isPrivate: true` 造成），
 * 以及未配置私密密码时用户显式选择「移出私密并打开」。
 *
 * @returns 房间是否原本处于私密标记（服务端或本地投影）
 */
export async function restoreRoomToNormal(roomId: string): Promise<boolean> {
  if (!roomId) return false
  const privacy = await matrixRoomReadFacade.getRoomPrivacy(roomId)
  const markedPrivate = privacy ? privacy.is_private : isPrivateRoom(roomId)
  if (markedPrivate) {
    await matrixRoomActionFacade.setRoomPrivacy(roomId, false)
    logger.info(`已清除房间私密标记: ${roomId}`)
  }
  unmarkRoomPrivate(roomId)
  return markedPrivate
}

/**
 * 发起普通私聊前调用：若既有 DM 仍带历史私密标记，恢复为普通会话，
 * 避免普通发起私聊被私密门禁拦截。失败只记录告警，不阻断打开会话（路由门禁会兜底）。
 */
export async function ensureRoomNormalForDirectChat(roomId: string): Promise<void> {
  try {
    await restoreRoomToNormal(roomId)
  } catch (err) {
    logger.warn(`清除房间私密标记失败，继续按普通会话处理: ${roomId} — ${err}`)
  }
}
