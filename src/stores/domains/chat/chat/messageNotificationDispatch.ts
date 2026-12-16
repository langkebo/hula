import { sendNotification } from '@tauri-apps/plugin-notification'
import { useI18nGlobal } from '@/services/i18n'
import { matrixNotificationService } from '@/services/matrix/notifications/MatrixNotificationService'
import { createLogger } from '@/utils/Logger'
import type { MessageType } from './types'

const logger = createLogger('ChatMessageMutations')

/**
 * 系统通知分发参数
 */
export interface NewMessageNotificationParams {
  msg: MessageType
  currentUserId: string | undefined
  cacheUserName: string | undefined
  isActiveChatView: boolean | undefined
  targetRoomId: string
}

/**
 * 向系统通知插件分发新消息通知（自己发送的消息永不通知）。
 */
export function dispatchNewMessageNotification(params: NewMessageNotificationParams): void {
  const { msg, currentUserId, cacheUserName, isActiveChatView, targetRoomId } = params
  const isOwnMessage = msg.fromUser?.uid === currentUserId
  const notificationBody = msg.message.body.content || msg.message.body.body || ''
  const isMention = msg.message.body.atUidList?.includes(currentUserId ?? '') ?? false
  // L-01：窗口聚焦、页面可见且正停留在该会话时属于前台重复打扰，不再弹系统通知。
  const isViewingRoomInForeground =
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus() &&
    isActiveChatView &&
    msg.message.roomId === targetRoomId
  // 唯一的系统通知分发点：统一决策门在 messageMutations 生效（提及 / 线程提及 / 关键词）。
  // 自己发送的消息永不通知，因此不进入决策门。
  const shouldSendNotification =
    !isOwnMessage &&
    !isViewingRoomInForeground &&
    matrixNotificationService.shouldNotifyMessage({
      isMention,
      isThread: Boolean(msg.message.body.threadId),
      body: notificationBody
    })

  if (!shouldSendNotification) {
    return
  }

  const notificationConfig = matrixNotificationService.getConfig()

  if (!notificationConfig.enableDesktop) {
    return
  }

  // showSender=false 时退化为中性标题而非房间名：单聊的房间名就是对方昵称，
  // 沿用房间名仍会泄漏发送者身份，中性标题对所有房间类型都安全。
  // 群缓存冷时退化为消息自带发送者，避免关键词通知静默失效。
  const senderName = cacheUserName || msg.fromUser?.username || msg.fromUser?.uid || ''
  const title = notificationConfig.showSender ? senderName : useI18nGlobal().t('message.notify.new_messages')
  const display = matrixNotificationService.buildNotificationDisplay(title, notificationBody)

  // 发送前先判权限：`sendNotification` 返回 void，没有 Promise 可 await，
  // 插件内部 invoke 失败也接不住，唯一能做的失败隔离就是"没权限就不发"。
  // 必须 void + catch：权限检查是异步的，异常不能从 pushMsg 逃逸成 unhandled rejection。
  // 不传 icon：avatar 是 mxc:// URI，插件无法把它渲染成系统图标，传 '' 还会关掉应用图标回落。
  void matrixNotificationService
    .canSendSystemNotification()
    .then((granted) => {
      if (!granted) {
        return
      }
      // extra 携带定位信息：插件桌面端暂不回调点击事件（见 F-04 技术债），
      // 先保证载荷完整，接入点击回调时无需再改发送侧。
      sendNotification({
        title: display.title,
        body: display.body,
        extra: { roomId: msg.message.roomId, messageId: msg.message.id }
      })
    })
    .catch((err) => logger.warn('发送系统通知失败:', err))
}
