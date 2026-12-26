import { sendNotification } from '@tauri-apps/plugin-notification'
import { MsgEnum } from '@/enums'
import { useI18nGlobal } from '@/services/i18n'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixNotificationService } from '@/services/matrix/notifications/MatrixNotificationService'
import { isPrivateRoom } from '@/services/matrix/privateChat/privateRoomRegistry'
import { useInAppMessageNoticeStore } from '@/stores/domains/chat/inAppMessageNotice'
import { isAppBackgrounded } from '@/utils/appForegroundState'
import { createLogger } from '@/utils/Logger'
import { registerNotificationRoom } from '@/utils/notificationTapRegistry'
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
 * 已分发过系统通知的消息键（`roomId:messageId`），用于在「解密回填后补发」「时间线与解密事件
 * 先后到达」等重复路径下保证同一条消息只通知一次。有界淘汰最旧记录。
 */
const notifiedMessageKeys = new Set<string>()
const NOTIFIED_MESSAGE_KEY_LIMIT = 500

/**
 * 向系统通知插件分发新消息通知（自己发送的消息永不通知）。
 */
export function dispatchNewMessageNotification(params: NewMessageNotificationParams): void {
  const { msg, currentUserId, cacheUserName, isActiveChatView, targetRoomId } = params
  const isOwnMessage = msg.fromUser?.uid === currentUserId
  // F6：私密房内容不得在未解锁场景经应用内提示条或系统通知泄漏明文/发送者/房间名。
  if (!isOwnMessage && isPrivateRoom(msg.message.roomId)) {
    return
  }
  const notificationBody = msg.message.body.content || msg.message.body.body || ''
  // 加密事件未解密前会先落一条无正文的 TEXT 占位消息（K-69）。后台时普通消息也放行，
  // 若直接用占位消息发通知会产生空摘要并占用去重键，导致解密回填后的正式通知被吞。
  // 占位消息不发送也不占用去重键，等解密回填后由 notifyMessage 补发。
  const isEncryptedPlaceholder =
    msg.message.type === MsgEnum.TEXT && msg.message.isBadEncrypted !== true && notificationBody.trim() === ''
  if (isEncryptedPlaceholder) {
    return
  }
  const isMention = msg.message.body.atUidList?.includes(currentUserId ?? '') ?? false
  // 应用退到后台时页面可见性/焦点在 Android WebView 不可靠，必须以后台状态为准：
  // 否则停留在会话页会被误判为「正在前台查看」而抑制系统通知。
  const appBackgrounded = isAppBackgrounded()
  const isForegroundFocused =
    !appBackgrounded && typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()
  // G4 / D-08：应用在前台且窗口聚焦，但新消息来自非当前会话时弹出应用内提示条；
  // 点击提示条跳转到来源会话。当前正在查看的会话由消息流本身呈现，不重复提示。
  const isViewingTargetRoom = Boolean(isActiveChatView) && msg.message.roomId === targetRoomId
  if (!isOwnMessage && isForegroundFocused && !isViewingTargetRoom) {
    const room = matrixClientService.getClient()?.getRoom(msg.message.roomId)
    useInAppMessageNoticeStore().push({
      roomId: msg.message.roomId,
      messageId: msg.message.id,
      roomName: room?.name ?? '',
      senderName: cacheUserName || msg.fromUser?.username || msg.fromUser?.uid || '',
      preview: notificationBody,
      mention: isMention
    })
  }
  // L-01：窗口聚焦、页面可见且正停留在该会话时属于前台重复打扰，不再弹系统通知。
  const isViewingRoomInForeground =
    !appBackgrounded &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus() &&
    isActiveChatView &&
    msg.message.roomId === targetRoomId
  // 唯一的系统通知分发点：统一决策门在 messageMutations 生效（提及 / 线程提及 / 关键词；
  // 应用处于后台时普通消息也提醒，避免后台新消息静默丢失）。
  // 自己发送的消息永不通知，因此不进入决策门。
  const shouldSendNotification =
    !isOwnMessage &&
    !isViewingRoomInForeground &&
    matrixNotificationService.shouldNotifyMessage(
      {
        isMention,
        isThread: Boolean(msg.message.body.threadId),
        body: notificationBody
      },
      { background: appBackgrounded }
    )

  if (!shouldSendNotification) {
    return
  }

  const notificationConfig = matrixNotificationService.getConfig()

  if (!notificationConfig.enableDesktop) {
    return
  }

  const notifyKey = `${msg.message.roomId}:${msg.message.id}`
  if (notifiedMessageKeys.has(notifyKey)) {
    return
  }
  notifiedMessageKeys.add(notifyKey)
  if (notifiedMessageKeys.size > NOTIFIED_MESSAGE_KEY_LIMIT) {
    const oldest = notifiedMessageKeys.values().next().value
    if (oldest !== undefined) {
      notifiedMessageKeys.delete(oldest)
    }
  }

  // showSender=false 时退化为中性标题而非房间名：单聊的房间名就是对方昵称，
  // 沿用房间名仍会泄漏发送者身份，中性标题对所有房间类型都安全。
  // 群缓存冷时退化为消息自带发送者，避免关键词通知静默失效。
  const senderName = cacheUserName || msg.fromUser?.username || msg.fromUser?.uid || ''
  const title = notificationConfig.showSender ? senderName : useI18nGlobal().t('message.notify.new_messages')
  // 加密消息（含解密回填后的消息）通知正文强制折叠，不输出明文。
  const encrypted = msg.message.body.hasEncryption === true || msg.message.isBadEncrypted === true
  const display = matrixNotificationService.buildNotificationDisplay(title, notificationBody, {
    encrypted,
    mention: isMention
  })

  // 发送前先判权限：`sendNotification` 返回 void，没有 Promise 可 await，
  // 插件内部 invoke 失败也接不住，唯一能做的失败隔离就是"没权限就不发"。
  // 必须 void + catch：权限检查是异步的，异常不能从 pushMsg 逃逸成 unhandled rejection。
  // 不传 icon：avatar 是 mxc:// URI，插件无法把它渲染成系统图标，传 '' 还会关掉应用图标回落。
  void matrixNotificationService
    .canSendSystemNotification()
    .then((granted) => {
      if (!granted) {
        // 未真正发出时释放去重键，避免后续合法重试被误吞
        notifiedMessageKeys.delete(notifyKey)
        return
      }
      // extra 携带定位信息：插件桌面端暂不回调点击事件（见 F-04 技术债），
      // 先保证载荷完整，接入点击回调时无需再改发送侧。
      // id 供 Android 原生 Intent 回传（K-46：点击载荷丢失 extra，只能按通知 ID 反查房间）。
      sendNotification({
        id: registerNotificationRoom(msg.message.roomId),
        title: display.title,
        body: display.body,
        extra: { roomId: msg.message.roomId, messageId: msg.message.id }
      })
    })
    .catch((err) => {
      notifiedMessageKeys.delete(notifyKey)
      logger.warn('发送系统通知失败:', err)
    })
}
