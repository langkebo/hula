import { MsgEnum } from '@/enums'
import { matrixReadStateService } from '@/services/matrix/messaging/MatrixReadStateService'
import { useSettingStore } from '@/stores/domains/settings/setting'
import type { MessageType } from './types'

/**
 * 系统提示/撤回占位不是新消息，不计入会话未读。
 *
 * @param type 消息类型
 * @returns 是否属于不计未读的消息类型
 */
export const isNonUnreadMessageType = (type: MessageType['message']['type']): boolean =>
  type === MsgEnum.UNKNOWN || type === MsgEnum.RECALL || type === MsgEnum.SYSTEM

/**
 * 新消息到达后的会话未读数。
 *
 * 开启「发送已读回执」时以 SDK 未读口径（`getUnreadNotificationCount` 及已有摘要回退）为
 * 单一数据源，允许向下修正账本的历史偏差；SDK 暂不可用时才回退本地 +1，避免重复/回放事件
 * 把未读叠大。关闭回执时服务端不会收到 m.read，本地账本仍是唯一可信计数。
 *
 * @param roomId 会话 ID
 * @param currentUnread 当前未读数
 * @param delta 本次增量
 * @returns 计算后的未读数
 */
export const resolveNextUnreadCount = (roomId: string, currentUnread: number, delta: number): number => {
  if (useSettingStore().sendReadReceiptsEnabled) {
    const sdkUnread = matrixReadStateService.getUnreadCountIfReady(roomId)
    if (sdkUnread !== null) {
      return sdkUnread
    }
  }
  return currentUnread + delta
}
