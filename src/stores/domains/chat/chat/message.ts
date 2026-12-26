import { defineStore } from 'pinia'
import { useRoute } from 'vue-router'
import { MessageStatusEnum, RoomTypeEnum, StoresEnum } from '@/enums'
import { matrixEventService } from '@/services/matrix/MatrixEventService'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useUserStore } from '@/stores/domains/user/user'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { type SessionItem, useSessionStore } from './session'
import type { CustomForwardTask, MessageBody, MessageType, RecalledMessage } from './types'

export type { MessageBody, MessageType }

import { isEventBurned } from '@/utils/burnedMessages'
import { isMessageClearedByHistory, markRoomHistoryCleared } from '@/utils/clearedRoomHistory'
import { isEventLocallyDeleted } from '@/utils/localDeletedMessages'
import type { MessageLoadFailure } from './messageLoadFailure'
import { createMessageLoading } from './messageLoading'
import { createMessageMutations } from './messageMutations'
import { createMessageReplyMapping } from './messageReplyMapping'
import { createMessageRoomIndex } from './messageRoomIndex'
import { createMessageSortedKeys } from './messageSortedKeys'
import { pruneToTransientMessages } from './messageTransientPrune'
import { createRecallManager } from './recallManager'

type MessageListOptions = {
  isLast: boolean
  isLoading: boolean
  cursor: string
  hasLoadedOnce?: boolean
  loadFailed?: MessageLoadFailure | null
  /** 实时帧处理失败标记：与 loadFailed 分开，避免把「单帧失败」误写成「首屏/翻页失败」 */
  liveFailed?: MessageLoadFailure | null
}

export const useChatStore = defineStore(StoresEnum.CHAT, () => {
  const route = useRoute()
  const userStore = useUserStore()
  const globalStore = useGlobalStore()
  const groupStore = useGroupStore()
  const sessionStore = useSessionStore()

  // 使用两个数据结构：Map 用于快速查找和修改，Array 用于保持顺序和渲染
  const messageMap = shallowReactive<Record<string, Record<string, MessageType>>>({})
  const sortedMessageKeys = reactive<Record<string, string[]>>({})
  const messageOptions = reactive<Record<string, MessageListOptions>>({})

  const transientStatuses = new Set<MessageStatusEnum>([
    MessageStatusEnum.PENDING,
    MessageStatusEnum.SENDING,
    MessageStatusEnum.FAILED
  ])
  const shouldKeepTransientMessage = (msg?: MessageType) => {
    return msg?.message?.status ? transientStatuses.has(msg.message.status) : false
  }

  const sortedKeysHelpers = createMessageSortedKeys(messageMap, sortedMessageKeys)
  const {
    ensureSortedMessageState,
    setSortedMessageKeys,
    findMessageInsertIndex,
    mergeSortedMessageKeys,
    getCurrentSortedMessageKeys
  } = sortedKeysHelpers

  const replyMapping = reactive<Record<string, Record<string, string[]>>>({})
  const recallMgr = createRecallManager()
  const recalledMessages = recallMgr.recalledMessages
  const { clearAllExpirationTimers, cleanupExpiredRecalledMessages } = recallMgr
  const messageRoomIndexes = reactive<Record<string, string>>({})
  const isMsgMultiChoose = ref<boolean>(false)
  const msgMultiChooseMode = ref<'normal' | 'forward'>('normal')
  const customForwardTask = ref<CustomForwardTask | null>(null)
  // messageMap 为 shallowReactive，消息对象本身的 isCheck 变更不会触发计算属性；用版本号显式通知多选消费方
  const msgCheckRevision = ref(0)

  const roomIndexHelpers = createMessageRoomIndex(messageRoomIndexes, messageMap)
  const { setMessageRoomIndex, deleteMessageRoomIndex, rebuildMessageRoomIndex, findRoomIdByMsgId } = roomIndexHelpers

  const replyMappingHelpers = createMessageReplyMapping(replyMapping, messageMap)
  const {
    removeReplyReferences,
    upsertReplyReference,
    syncReplyReference,
    rebuildReplyMapping,
    migrateReplyTargetReferences
  } = replyMappingHelpers

  const currentMessageMap = computed(() => {
    return messageMap[globalStore.currentSessionRoomId] || {}
  })

  // getter 必须纯：读取时写入会把房间“播种”成 hasLoadedOnce:false 永不翻转（骨架屏卡死）；缺失房间给稳定默认对象即可
  const currentMessageOptions = computed({
    get: () => {
      const roomId = globalStore.currentSessionRoomId
      return (
        messageOptions[roomId] ??
        ({ isLast: false, isLoading: false, cursor: '', hasLoadedOnce: false } as MessageListOptions)
      )
    },
    set: (val) => {
      const roomId = globalStore.currentSessionRoomId
      messageOptions[roomId] = val as MessageListOptions
    }
  })

  const currentReplyMap = computed({
    get: () => {
      const roomId = globalStore.currentSessionRoomId
      const current = replyMapping[roomId]
      if (current === undefined) {
        replyMapping[roomId] = {}
      }
      return replyMapping[roomId]
    },
    set: (val) => {
      const roomId = globalStore.currentSessionRoomId
      replyMapping[roomId] = val as Record<string, string[]>
    }
  })

  const shouldShowNoMoreMessage = computed(() => currentMessageOptions.value?.isLast)

  const isGroup = computed(() => globalStore.currentSession?.type === RoomTypeEnum.GROUP)

  const currentSessionInfo = computed(() => {
    const roomId = globalStore.currentSessionRoomId
    if (!roomId) return undefined
    return sessionStore.getSession(roomId)
  })

  const newMsgCount = reactive<Record<string, { count: number; isStart: boolean }>>({})

  const currentNewMsgCount = computed({
    get: () => {
      const roomId = globalStore.currentSessionRoomId
      const current = newMsgCount[roomId]
      if (current === undefined) {
        newMsgCount[roomId] = { count: 0, isStart: false }
      }
      return newMsgCount[roomId]
    },
    set: (val) => {
      const roomId = globalStore.currentSessionRoomId
      newMsgCount[roomId] = val as { count: number; isStart: boolean }
    }
  })

  const currentMsgReply = ref<Partial<MessageType>>({})

  const clearOtherRoomsMessages = (currentRoomId: string) => {
    for (const roomId in messageMap) {
      if (roomId !== currentRoomId) {
        const currentKeys = getCurrentSortedMessageKeys(roomId)
        const pruned = pruneToTransientMessages(messageMap[roomId], currentKeys, shouldKeepTransientMessage)
        if (pruned.keys.length !== currentKeys.length) {
          messageMap[roomId] = pruned.messages
          setSortedMessageKeys(roomId, pruned.keys)
          rebuildMessageRoomIndex(roomId)
          rebuildReplyMapping(roomId)
        }
      }
    }
  }

  const clearRoomMessagesExceptTransient = (roomId: string) => {
    if (!messageMap[roomId]) {
      messageMap[roomId] = {}
      setSortedMessageKeys(roomId, [])
      return
    }
    const currentKeys = getCurrentSortedMessageKeys(roomId)
    const pruned = pruneToTransientMessages(messageMap[roomId], currentKeys, shouldKeepTransientMessage)
    messageMap[roomId] = pruned.messages
    setSortedMessageKeys(roomId, pruned.keys)
    rebuildMessageRoomIndex(roomId)
    rebuildReplyMapping(roomId)
  }

  /**
   * 消息在本端是否仍然可见：
   * - 已焚毁（burnedMessages 黑名单）；
   * - 已「仅本地删除」（localDeletedMessages 黑名单）；
   * - 早于房间「清空聊天记录」水位（clearedRoomHistory）。
   * 三类过滤都只在本地生效，服务端事件保持不变。
   */
  const isMessageVisibleInRoom = (roomId: string, m?: MessageType): m is MessageType => {
    if (!m) return false
    return (
      !isEventBurned(m.message.id) &&
      !isEventLocallyDeleted(m.message.id) &&
      !isMessageClearedByHistory(roomId, m.message.sendTime)
    )
  }

  const chatMessageList = computed(() => {
    const roomId = globalStore.currentSessionRoomId
    if (!roomId || !sortedMessageKeys[roomId]) return []
    // 已焚毁/仅本地删除/清空历史水位之前的条目从排序键里过滤掉：
    // 服务端不 redact、本地也没有持久化记忆时，重进会话/重新 sync 会让旧消息复活；
    // 黑名单与水位就是那份记忆。
    return sortedMessageKeys[roomId]
      .map((id) => messageMap[roomId][id])
      .filter((m) => isMessageVisibleInRoom(roomId, m))
  })

  const chatMessageListByRoomId = computed(() => (roomId: string) => {
    if (!sortedMessageKeys[roomId]) return []
    // 已焚毁 / 已「仅本地删除」/ 早于清空水位的条目从排序键里过滤掉。
    return sortedMessageKeys[roomId]
      .map((id) => messageMap[roomId][id])
      .filter((m) => isMessageVisibleInRoom(roomId, m))
  })

  // O(1) 末条消息：取排序键最后一项 + messageMap 对应项，不再重建整条数组（供会话列表预览细粒度订阅）
  const getLastMessageByRoomId = (roomId: string): MessageType | undefined => {
    const keys = sortedMessageKeys[roomId]
    if (!keys || keys.length === 0) return undefined
    // 末尾可能是仅本地删除或清空水位之前的消息，向前找第一条仍可见的
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const msg = messageMap[roomId]?.[keys[i]]
      if (isMessageVisibleInRoom(roomId, msg)) return msg
    }
    return undefined
  }

  const mutations = createMessageMutations({
    route,
    userStore,
    groupStore,
    globalStore,
    sessionStore,
    recallMgr,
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
    getCurrentSortedMessageKeys,
    setMessageRoomIndex,
    deleteMessageRoomIndex,
    rebuildMessageRoomIndex,
    findRoomIdByMsgId,
    removeReplyReferences,
    upsertReplyReference,
    syncReplyReference,
    rebuildReplyMapping,
    migrateReplyTargetReferences
  })

  const {
    pushMsg,
    notifyMessage,
    updateMsg,
    deleteMsg,
    clearRoomMessages,
    clearRedundantMessages,
    clearAllMessages,
    updateMarkCount,
    recordRecallMsg,
    updateRecallMsg
  } = mutations

  /**
   * 用户主动「清空聊天记录」：记录本端清空水位后再清内存消息。
   * 水位取「当前时间」与「本房间已加载消息最大 sendTime」的较大值，
   * 避免服务端时钟领先设备时钟时旧历史重新回灌。
   */
  const clearRoomHistory = (roomId: string) => {
    if (!roomId) return
    let maxSendTime = 0
    for (const msg of Object.values(messageMap[roomId] ?? {})) {
      const sendTime = Number(msg?.message?.sendTime ?? 0)
      if (Number.isFinite(sendTime) && sendTime > maxSendTime) maxSendTime = sendTime
    }
    markRoomHistoryCleared(roomId, Math.max(Date.now(), maxSendTime))
    clearRoomMessages(roomId)
  }

  const loading = createMessageLoading({
    globalStore,
    sessionStore,
    messageMap,
    messageOptions,
    replyMapping,
    currentMessageOptions,
    currentReplyMap,
    currentMsgReply,
    ensureSortedMessageState,
    setSortedMessageKeys,
    mergeSortedMessageKeys,
    setMessageRoomIndex,
    syncReplyReference,
    cleanupExpiredRecalledMessages,
    clearOtherRoomsMessages,
    clearRoomMessagesExceptTransient
  })

  const {
    setAllSessionMsgList,
    loadMore,
    fetchCurrentRoomRemoteOnce,
    changeRoom,
    resetAndRefreshCurrentRoomMessages,
    markLiveFailure,
    clearLiveFailure
  } = loading

  const checkMsgExist = (roomId: string, msgId: string) => {
    const current = messageMap[roomId]
    return current && msgId in current
  }

  const setMsgCheckState = (msg: MessageType | undefined, checked: boolean) => {
    if (!msg) return
    msg.isCheck = checked
    msgCheckRevision.value++
  }

  const clearMsgCheck = () => {
    chatMessageList.value.forEach((msg) => (msg.isCheck = false))
    msgCheckRevision.value++
  }

  const clearNewMsgCount = () => {
    currentNewMsgCount.value && (currentNewMsgCount.value.count = 0)
  }

  /**
   * 焚毁消息已被消费，浮动「新消息」角标要回退对应条数（下限 0）。
   * 只影响当前房间的本地角标，不影响未读账本（后者由 sessionUnread.settle 处理）。
   */
  const settleNewMsgCount = (roomId: string, count: number) => {
    const entry = newMsgCount[roomId]
    if (!entry || count <= 0) return
    entry.count = Math.max(0, entry.count - Math.floor(count))
  }

  const getMsgIndex = (msgId: string) => {
    if (!msgId) return -1
    const roomId = globalStore.currentSessionRoomId
    if (!roomId) return -1
    // 按需线性查找：仅在「跳转到指定消息」时调用，避免为每条消息维护 O(n) 反向索引
    return sortedMessageKeys[roomId]?.indexOf(msgId) ?? -1
  }

  const getRecalledMessage = (msgId: string): RecalledMessage | undefined => {
    return recallMgr.getRecalledMessage(msgId)
  }

  const getMessage = (messageId: string) => {
    return currentMessageMap.value?.[messageId]
  }

  const markSessionRead = (roomId: string) => {
    sessionStore.markSessionRead(roomId)
  }

  const removeSession = (roomId: string) => {
    sessionStore.removeSession(roomId)
  }

  const updateTotalUnreadCount = () => {
    sessionStore.updateTotalUnreadCount()
  }

  const requestUnreadCountUpdate = (_sessionId?: string) => {
    sessionStore.requestUnreadCountUpdate()
  }

  const clearUnreadCount = () => {
    sessionStore.clearUnreadCount()
  }

  const getGroupSessions = () => {
    return sessionStore.getGroupSessions()
  }

  const setMsgMultiChoose = (flag: boolean, mode: 'normal' | 'forward' = 'normal') => {
    isMsgMultiChoose.value = flag
    msgMultiChooseMode.value = flag ? mode : 'normal'
  }

  const setCustomForwardTask = (task: CustomForwardTask | null) => {
    customForwardTask.value = task
  }

  const resetSessionSelection = () => {
    sessionStore.resetSessionSelection()
  }

  // 必须 computed：对象字面量 getter 会在 store 创建时被求值成快照（见 §18）
  const sessionListRef = computed(() => sessionStore.sessionList)
  const sessionOptionsRef = computed(() => sessionStore.sessionOptions)
  const syncLoadingRef = computed({
    get: () => sessionStore.syncLoading,
    set: (val: boolean) => (sessionStore.syncLoading = val)
  })

  return {
    getMsgIndex,
    chatMessageList,
    pushMsg,
    notifyMessage,
    deleteMsg,
    clearRoomMessages,
    clearRoomHistory,
    clearNewMsgCount,
    settleNewMsgCount,
    updateMarkCount,
    updateRecallMsg,
    recordRecallMsg,
    updateMsg,
    newMsgCount,
    messageMap,
    sortedMessageKeys,
    currentMessageMap,
    currentMessageOptions,
    currentReplyMap,
    currentNewMsgCount,
    loadMore,
    sessionList: sessionListRef,
    sessionOptions: sessionOptionsRef,
    syncLoading: syncLoadingRef,
    // 会话动作必须「调用时解析」：chat ↔ session ↔ global 存在初始化环，
    // 建店时 pinia 还是半成品 store，直接取值会永久拿到 undefined（会话列表恒空）。
    getSessionList: (refresh?: boolean) => sessionStore.getSessionList(refresh),
    updateSession: (roomId: string, data: Partial<SessionItem>) => sessionStore.updateSession(roomId, data),
    updateSessionLastActiveTime: (roomId: string, session?: SessionItem) =>
      sessionStore.updateSessionLastActiveTime(roomId, session),
    markSessionRead,
    getSession: (roomId: string) => sessionStore.getSession(roomId),
    isGroup,
    currentSessionInfo,
    getMessage,
    findMsgRoomId: findRoomIdByMsgId,
    getRecalledMessage,
    recalledMessages,
    clearAllExpirationTimers,
    cleanupExpiredRecalledMessages,
    updateTotalUnreadCount,
    requestUnreadCountUpdate,
    clearUnreadCount,
    resetAndRefreshCurrentRoomMessages,
    clearAllMessages,
    fetchCurrentRoomRemoteOnce,
    markLiveFailure,
    clearLiveFailure,
    getGroupSessions,
    removeSession,
    changeRoom,
    addSession: (session: SessionItem) => sessionStore.addSession(session),
    setAllSessionMsgList,
    chatMessageListByRoomId,
    getLastMessageByRoomId,
    shouldShowNoMoreMessage,
    isMsgMultiChoose,
    currentMsgReply,
    msgCheckRevision,
    setMsgCheckState,
    clearMsgCheck,
    setMsgMultiChoose,
    msgMultiChooseMode,
    customForwardTask,
    setCustomForwardTask,
    resetSessionSelection,
    checkMsgExist,
    clearRedundantMessages,
    shouldKeepTransientMessage,
    clearOtherRoomsMessages,
    clearRoomMessagesExceptTransient,
    convertEventToMessage: matrixEventService.convertEventToMessage.bind(matrixEventService)
  }
})
