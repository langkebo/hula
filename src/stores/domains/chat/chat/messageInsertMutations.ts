import { type MessageStatusEnum, MsgEnum, RoomTypeEnum } from '@/enums'
import { matrixReadStateService } from '@/services/matrix/messaging/MatrixReadStateService'
import { matrixRoomQueryService } from '@/services/matrix/room/QueryService'
import { matrixRoomRealtimeService } from '@/services/matrix/room/RealtimeService'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { createLogger } from '@/utils/Logger'
import { clearRedundantMessages } from './messageCacheMutations'
import type { MessageMutationsDeps } from './messageMutationsDeps'
import { dispatchNewMessageNotification } from './messageNotificationDispatch'
import type { SessionItem } from './session'
import { type MessageType, ROOM_MESSAGE_CACHE_LIMIT } from './types'

const logger = createLogger('ChatMessageMutations')

/** 系统提示/撤回占位不是新消息，不计入会话未读 */
const isNonUnreadMessageType = (type: MessageType['message']['type']): boolean =>
  type === MsgEnum.UNKNOWN || type === MsgEnum.RECALL || type === MsgEnum.SYSTEM

/**
 * 新消息到达后的会话未读数。
 *
 * 开启「发送已读回执」时以 SDK 未读口径（`getUnreadNotificationCount` 及已有摘要回退）为
 * 单一数据源，允许向下修正账本的历史偏差；SDK 暂不可用时才回退本地 +1，避免重复/回放事件
 * 把未读叠大。关闭回执时服务端不会收到 m.read，本地账本仍是唯一可信计数。
 */
const resolveNextUnreadCount = (roomId: string, currentUnread: number, delta: number): number => {
  if (useSettingStore().sendReadReceiptsEnabled) {
    const sdkUnread = matrixReadStateService.getUnreadCountIfReady(roomId)
    if (sdkUnread !== null) {
      return sdkUnread
    }
  }
  return currentUnread + delta
}

/**
 * 消息写入类操作：插入、更新、删除与清空。
 * 从 `messageMutations.ts` 拆出（原文件 564 行）。
 */
export const createMessageInsertMutations = (deps: MessageMutationsDeps) => {
  const {
    route,
    userStore,
    groupStore,
    globalStore,
    sessionStore,
    messageMap,
    sortedMessageKeys,
    replyMapping,
    messageOptions,
    newMsgCount,
    currentMessageMap,
    currentMessageOptions,
    currentReplyMap,
    currentMsgReply,
    ensureSortedMessageState,
    setSortedMessageKeys,
    findMessageInsertIndex,
    setMessageRoomIndex,
    deleteMessageRoomIndex,
    rebuildMessageRoomIndex,
    findRoomIdByMsgId,
    removeReplyReferences,
    upsertReplyReference,
    syncReplyReference,
    migrateReplyTargetReferences
  } = deps

  const dispatchNotificationForMessage = (
    msg: MessageType,
    options: { isActiveChatView?: boolean; activeRoomId?: string } = {}
  ) => {
    const targetRoomId = options.activeRoomId ?? globalStore.currentSessionRoomId ?? ''
    let isActiveChatView = options.isActiveChatView
    if (isActiveChatView === undefined) {
      const currentPath = route?.path
      isActiveChatView =
        (currentPath === '/message' || currentPath?.startsWith('/mobile/chatRoom')) &&
        targetRoomId === msg.message.roomId
    }
    const cacheUser = groupStore.getUserInfo(msg.fromUser?.uid ?? '')
    dispatchNewMessageNotification({
      msg,
      currentUserId: userStore.userInfo?.uid,
      cacheUserName: cacheUser?.name,
      isActiveChatView,
      targetRoomId
    })
  }

  const pushMsg = async (msg: MessageType, options: { isActiveChatView?: boolean; activeRoomId?: string } = {}) => {
    // 防御性归一化：确保 fromUser 始终有有效结构
    if (!msg.fromUser || typeof msg.fromUser !== 'object') {
      msg.fromUser = { uid: '', username: '', avatar: '' }
    }
    msg.fromUser.uid = msg.fromUser.uid ?? ''

    if (!msg.message.id) {
      msg.message.id = `${msg.message.roomId}_${msg.message.sendTime}_${msg.fromUser.uid || 'unknown'}`
    }
    const messageKey = msg.message.id

    let roomMessages = messageMap[msg.message.roomId]
    if (!roomMessages) {
      roomMessages = {}
      messageMap[msg.message.roomId] = roomMessages
    }

    // 幂等性检查：如果消息已存在且不是自己发送的更新状态，直接忽略
    const existedMsg = roomMessages[messageKey]
    if (existedMsg) {
      // 允许发送过程中的状态更新（如：发送中 -> 成功）
      if (existedMsg.message.sendTime === msg.message.sendTime) {
        return
      }
    }

    roomMessages[messageKey] = msg
    setMessageRoomIndex(messageKey, msg.message.roomId)
    syncReplyReference(msg.message.roomId, messageKey, msg)

    // 二分查找插入，维持有序性
    ensureSortedMessageState(msg.message.roomId)

    if (!existedMsg) {
      const keys = sortedMessageKeys[msg.message.roomId]
      const low = findMessageInsertIndex(msg.message.roomId, messageKey)
      keys.splice(low, 0, messageKey)
    }

    const targetRoomId = options.activeRoomId ?? globalStore.currentSessionRoomId ?? ''
    let isActiveChatView = options.isActiveChatView
    if (isActiveChatView === undefined) {
      const currentPath = route?.path
      isActiveChatView =
        (currentPath === '/message' || currentPath?.startsWith('/mobile/chatRoom')) &&
        targetRoomId === msg.message.roomId
    }

    const uid = msg.fromUser?.uid ?? ''
    const cacheUser = groupStore.getUserInfo(uid)

    const session = sessionStore.getSession(msg.message.roomId)
    if (session) {
      const lastMsgUserName = cacheUser?.name
      const formattedText =
        msg.message.type === MsgEnum.RECALL
          ? session.type === RoomTypeEnum.GROUP
            ? `${lastMsgUserName}:撤回了一条消息`
            : msg.fromUser?.uid === userStore.userInfo?.uid
              ? '你撤回了一条消息'
              : '对方撤回了一条消息'
          : msg.message.body?.content || msg.message.body?.body || ''

      const updateData: Partial<SessionItem> = {
        text: formattedText,
        activeTime: Date.now()
      }

      const isSelfMessage = msg.fromUser?.uid === userStore.userInfo?.uid
      const isCountableMessage = !existedMsg && !isNonUnreadMessageType(msg.message.type)
      const shouldIncreaseUnread =
        isCountableMessage && !isSelfMessage && (!isActiveChatView || msg.message.roomId !== targetRoomId)

      if (shouldIncreaseUnread) {
        const nextUnread = resolveNextUnreadCount(msg.message.roomId, session.unreadCount || 0, 1)
        // 未读数与摘要/活跃时间一次原子写入：拆成 setUnreadCount + updateSession 会让同一条
        // 消息对 sessionList / sessionMap 各触发两轮失效，订阅会话列表的 computed 白算一次。
        // 未读账本仍由 setUnreadCount 统一记账。
        sessionStore.setUnreadCount(msg.message.roomId, nextUnread, updateData)
        logger.debug('增加未读数:', msg.message.roomId, nextUnread)
      } else {
        sessionStore.updateSession(msg.message.roomId, updateData)
      }
    } else {
      try {
        const room = await matrixRoomQueryService.getRoom(msg.message.roomId, false)
        if (room) {
          // 复用 convertRoomToSession：其会为 SINGLE 房间填充 detailId/account（对方 MXID），
          // 保证下游按 counterpart 的会话去重（useSessionListState dmSeen）能正确合并同一联系人的
          // 多个历史 DM 房间，避免消息列表出现重复成员。unreadCount/activeTime 按新会话语义覆盖。
          const newSession = {
            ...matrixRoomRealtimeService.convertRoomToSession(room),
            unreadCount: 0,
            activeTime: Date.now()
          }
          sessionStore.addSession(newSession)
          const isSelfMessage = msg.fromUser?.uid === userStore.userInfo?.uid
          const isCountableMessage = !existedMsg && !isNonUnreadMessageType(msg.message.type)
          const shouldIncreaseUnread =
            isCountableMessage && !isSelfMessage && (!isActiveChatView || msg.message.roomId !== targetRoomId)
          if (shouldIncreaseUnread) {
            sessionStore.setUnreadCount(msg.message.roomId, resolveNextUnreadCount(msg.message.roomId, 0, 1))
          }
        }
      } catch (err) {
        logger.error(
          'Failed to fetch room for new session, message received but session not created:',
          msg.message.roomId,
          err
        )
      }
    }

    dispatchNotificationForMessage(msg, { isActiveChatView, activeRoomId: targetRoomId })

    if (!isActiveChatView || msg.message.roomId !== targetRoomId) {
      clearRedundantMessages(deps, msg.message.roomId, ROOM_MESSAGE_CACHE_LIMIT)
    }
  }

  /**
   * 已存在的消息在内容回填后补发系统通知（如加密占位消息解密完成）。
   * 与 pushMsg 共用同一通知分发路径，去重由分发层按 roomId:messageId 保证。
   */
  const notifyMessage = (msgId: string, roomId?: string) => {
    const resolvedRoomId =
      (roomId && messageMap[roomId]?.[msgId] ? roomId : undefined) ??
      (messageMap[globalStore.currentSessionRoomId]?.[msgId] ? globalStore.currentSessionRoomId : undefined) ??
      findRoomIdByMsgId(msgId)
    if (!resolvedRoomId) return
    const msg = messageMap[resolvedRoomId]?.[msgId]
    if (!msg) return
    dispatchNotificationForMessage(msg)
  }

  const updateMsg = ({
    msgId,
    status,
    newMsgId,
    body,
    type,
    isBadEncrypted,
    uploadProgress,
    timeBlock,
    roomId,
    isBurning,
    isBurned,
    burnRemainingSeconds,
    burnAfterRead
  }: {
    msgId: string
    status?: MessageStatusEnum
    newMsgId?: string
    body?: Record<string, unknown>
    type?: MsgEnum
    isBadEncrypted?: boolean
    uploadProgress?: number
    timeBlock?: number
    roomId?: string
    isBurning?: boolean
    isBurned?: boolean
    // 显式允许 undefined：调用方把消息上的可选字段直接透传过来，
    // exactOptionalPropertyTypes 下 `?: number` 不接受显式 undefined。
    burnRemainingSeconds?: number | undefined
    burnAfterRead?: boolean | undefined
  }) => {
    const resolvedRoomId =
      (roomId && messageMap[roomId]?.[msgId] ? roomId : undefined) ??
      (messageMap[globalStore.currentSessionRoomId]?.[msgId] ? globalStore.currentSessionRoomId : undefined) ??
      findRoomIdByMsgId(msgId)

    if (!resolvedRoomId) return

    const roomMessages = messageMap[resolvedRoomId]
    if (!roomMessages) return

    const msg = roomMessages[msgId]
    if (!msg) return
    const previousMessageId = msg.message.id

    if (status !== undefined) {
      msg.message.status = status
    }
    // Fix 4: 支持 burn 状态字段更新，驱动 BurnMessage 组件的倒计时生命周期
    if (isBurning !== undefined) {
      msg.message.isBurning = isBurning
    }
    if (isBurned !== undefined) {
      msg.message.isBurned = isBurned
    }
    if (burnRemainingSeconds !== undefined) {
      msg.message.burnRemainingSeconds = burnRemainingSeconds
    }
    // 服务端事件确认焚毁属性后回填本地回显，保证倒计时/焚毁标识与对端一致
    if (burnAfterRead !== undefined) {
      msg.message.burnAfterRead = burnAfterRead
    }
    if (timeBlock !== undefined) {
      msg.timeBlock = timeBlock
    }
    if (body) {
      msg.message.body = body
    }
    // 解密成功回填：类型可能从 TEXT 变为图片/文件等真实类型，需同步更新
    if (type !== undefined) {
      msg.message.type = type
    }
    // 解密失败标记：重试成功后置 false，渲染层据此移出「无法解密」卡片
    if (isBadEncrypted !== undefined) {
      msg.message.isBadEncrypted = isBadEncrypted
    }

    const nextMsgId = newMsgId ?? msg.message.id
    if (newMsgId) {
      msg.message.id = newMsgId
    }

    if (uploadProgress !== undefined) {
      logger.debug(`更新消息进度: ${uploadProgress}% (消息ID: ${msgId})`)
      roomMessages[nextMsgId] = { ...msg, uploadProgress }
    } else {
      // messageMap 是 shallowReactive：只改 status 不重建房间映射，视图收不到更新（失败重试入口就不出现）。
      roomMessages[nextMsgId] = { ...msg }
    }
    setMessageRoomIndex(nextMsgId, resolvedRoomId)
    messageMap[resolvedRoomId] = { ...roomMessages }

    removeReplyReferences(resolvedRoomId, previousMessageId)
    if (newMsgId && previousMessageId !== newMsgId) {
      migrateReplyTargetReferences(resolvedRoomId, previousMessageId, newMsgId)
      removeReplyReferences(resolvedRoomId, newMsgId)
    }
    upsertReplyReference(resolvedRoomId, nextMsgId, roomMessages[nextMsgId])

    if (newMsgId && msgId !== newMsgId) {
      delete roomMessages[msgId]
      deleteMessageRoomIndex(msgId)
      if (sortedMessageKeys[resolvedRoomId]) {
        setSortedMessageKeys(
          resolvedRoomId,
          sortedMessageKeys[resolvedRoomId].filter((id) => id !== msgId)
        )

        if (!sortedMessageKeys[resolvedRoomId].includes(newMsgId)) {
          const keys = sortedMessageKeys[resolvedRoomId]
          const low = findMessageInsertIndex(resolvedRoomId, newMsgId)
          keys.splice(low, 0, newMsgId)
        }
      }
      messageMap[resolvedRoomId] = { ...roomMessages }
    }
  }

  const deleteMsg = (msgId: string, roomId?: string) => {
    const currentRoomId = globalStore.currentSessionRoomId
    if (currentMessageMap.value && msgId in currentMessageMap.value) {
      delete currentMessageMap.value[msgId]
      deleteMessageRoomIndex(msgId)
      removeReplyReferences(currentRoomId, msgId)
      if (sortedMessageKeys[currentRoomId]) {
        setSortedMessageKeys(
          currentRoomId,
          sortedMessageKeys[currentRoomId].filter((id) => id !== msgId)
        )
      }
      return
    }

    // 跨房间删除：焚毁消息可能在用户当前未打开的会话里到期，
    // 只清 currentMessageMap 会让其他房间的副本残留到下次重载。
    const targetRoomId = (roomId && messageMap[roomId]?.[msgId] ? roomId : undefined) ?? findRoomIdByMsgId(msgId)
    if (!targetRoomId || !messageMap[targetRoomId]?.[msgId]) return

    const roomMessages = { ...messageMap[targetRoomId] }
    delete roomMessages[msgId]
    messageMap[targetRoomId] = roomMessages
    deleteMessageRoomIndex(msgId)
    removeReplyReferences(targetRoomId, msgId)
    if (sortedMessageKeys[targetRoomId]) {
      setSortedMessageKeys(
        targetRoomId,
        sortedMessageKeys[targetRoomId].filter((id) => id !== msgId)
      )
    }
  }

  const clearRoomMessages = (roomId: string) => {
    if (!roomId) return

    if (messageMap[roomId]) {
      messageMap[roomId] = {}
    }
    rebuildMessageRoomIndex(roomId)
    replyMapping[roomId] = {}

    setSortedMessageKeys(roomId, [])

    const defaultOptions = {
      isLast: true,
      isLoading: false,
      cursor: '',
      hasLoadedOnce: false
    }

    if (globalStore.currentSessionRoomId === roomId) {
      currentMessageOptions.value = defaultOptions
      currentReplyMap.value = {}
      currentMsgReply.value = {}
    } else {
      messageOptions[roomId] = defaultOptions
    }

    newMsgCount[roomId] = { count: 0, isStart: false }
  }

  return {
    pushMsg,
    notifyMessage,
    updateMsg,
    deleteMsg,
    clearRoomMessages
  }
}
