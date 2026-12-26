import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageStatusEnum, MsgEnum, RoomTypeEnum } from '@/enums'

const {
  globalStoreMock,
  timerWorkerMock,
  messageHandlerRef,
  sessionStoreMock,
  windowLabelRef,
  groupUserRef,
  isPermissionGrantedMock
} = vi.hoisted(() => ({
  globalStoreMock: {
    currentSessionRoomId: 'room-1',
    currentSession: null as null | { type?: number }
  },
  // 群成员信息解析结果，决定桌面通知标题/头像的来源（null 表示群缓存冷，回退到消息自带发送者）
  groupUserRef: { value: null as null | { name: string; avatar: string } },
  timerWorkerMock: {
    postMessage: vi.fn(),
    onMessage: vi.fn((handler: (event: { type: string; msgId?: string }) => void) => {
      messageHandlerRef.value = handler
      return () => {}
    }),
    onError: vi.fn(),
    release: vi.fn()
  },
  messageHandlerRef: { value: null as null | ((event: { type: string; msgId?: string }) => void) },
  // 可变窗口 label，便于按用例切换 home / message（独立聊天窗口）进行回归
  windowLabelRef: { value: 'home' },
  // 系统通知权限门：发送路径在派发前调用 canSendSystemNotification → isPermissionGranted
  isPermissionGrantedMock: vi.fn(),
  sessionStoreMock: {
    sessionList: [],
    sessionOptions: {},
    syncLoading: false,
    getSession: vi.fn(() => undefined),
    getSessionList: vi.fn(() => []),
    updateSession: vi.fn(),
    updateSessionLastActiveTime: vi.fn(),
    setUnreadCount: vi.fn(),
    markSessionRead: vi.fn(),
    updateTotalUnreadCount: vi.fn(),
    requestUnreadCountUpdate: vi.fn(),
    clearUnreadCount: vi.fn(),
    getGroupSessions: vi.fn(() => []),
    resetSessionSelection: vi.fn(),
    addSession: vi.fn(),
    removeSession: vi.fn()
  }
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({
    path: '/message'
  })
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getCurrent: () => ({
      label: windowLabelRef.value
    })
  }
}))

// changeRoom 仅在 hasTauriRuntime() 为 true 时才调用 getPagedRoomMessages
vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: () => true
}))

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn()
}))

vi.mock('@tauri-apps/plugin-notification', () => ({
  sendNotification: vi.fn(),
  isPermissionGranted: (...args: unknown[]) => isPermissionGrantedMock(...args)
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    emit: vi.fn(),
    on: vi.fn()
  }
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => globalStoreMock
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({
    getUserInfo: vi.fn(() => groupUserRef.value),
    myNameInCurrentGroup: ''
  })
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({
    userInfo: {
      uid: 'user-1'
    }
  })
}))

vi.mock('../session', () => ({
  useSessionStore: () => sessionStoreMock
}))

vi.mock('../timerWorker', () => ({
  getTimerWorker: () => timerWorkerMock
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: {
    getRoom: vi.fn()
  }
}))

vi.mock('@/services/matrix/room/QueryService', () => ({
  matrixRoomQueryService: {
    getRoom: vi.fn(() => null),
    getRooms: vi.fn(() => []),
    getMembers: vi.fn(() => [])
  }
}))

vi.mock('@/services/matrix/room/RealtimeService', () => ({
  matrixRoomRealtimeService: {
    convertRoomToSession: vi.fn((room: { roomId: string; name?: string }) => ({
      roomId: room.roomId,
      name: room.name || '',
      avatar: '',
      type: 0,
      unreadCount: 0,
      activeTime: 0
    }))
  },
  MatrixRoomRealtimeService: class {}
}))

vi.mock('@/services/matrix/MatrixEventService', () => ({
  matrixEventService: {
    getPagedRoomMessages: vi.fn(),
    convertEventToMessage: vi.fn()
  }
}))

import { type Options, sendNotification } from '@tauri-apps/plugin-notification'
import { useI18nGlobal } from '@/services/i18n'
import { makePagedRoomMessages } from '@/services/matrix/__tests__/fixtures/pagedRoomMessages'
import { matrixEventService } from '@/services/matrix/MatrixEventService'
import { matrixReadStateService } from '@/services/matrix/messaging/MatrixReadStateService'
import { matrixNotificationService } from '@/services/matrix/notifications/MatrixNotificationService'
import {
  DEFAULT_NOTIFICATION_DISPLAY_PREFERENCES,
  type NotificationDisplayPreferences,
  saveNotificationDisplayPreferences
} from '@/services/matrix/notifications/notificationDisplayPreferences'
import { matrixRoomQueryService } from '@/services/matrix/room/QueryService'
import { useChatStore } from '@/stores/domains/chat/chat/message'
import type { MessageType } from '@/stores/domains/chat/chat/types'
import { clearRoomHistoryMarks, resetClearedRoomHistoryCache } from '@/utils/clearedRoomHistory'
import {
  clearLocallyDeletedEventIds,
  markEventLocallyDeleted,
  resetLocallyDeletedCache
} from '@/utils/localDeletedMessages'

// 真实单例：通知开关由 UI 通过 updateConfig 写入，这里复用同一条写入路径，
// 只把「同步到服务端」的副作用打桩，避免测试触发网络等待。
const syncNotificationConfigSpy = vi.spyOn(matrixNotificationService, 'syncConfigToAccountData')
// 勿扰设置同样只对「同步到服务端」打桩：本地镜像走真实服务路径，是行为断言的一部分。
const syncDndToAccountDataSpy = vi.spyOn(matrixNotificationService, 'syncDndToAccountData')

// sendNotification 的入参签名是 `Options | string`，这里收敛成最近一次实际发送的选项对象
const lastSentOptions = (): Options => vi.mocked(sendNotification).mock.calls[0][0] as Options

const createMessage = (id: string, roomId = 'room-1'): MessageType => ({
  clientKey: id,
  message: {
    id,
    roomId,
    sendTime: Number(id),
    type: MsgEnum.TEXT,
    body: {
      body: `message-${id}`
    }
  },
  fromUser: {
    uid: 'user-2',
    username: 'tester'
  }
})

describe('ChatMessageStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    windowLabelRef.value = 'home'
    groupUserRef.value = null
    globalStoreMock.currentSessionRoomId = 'room-1'
    globalStoreMock.currentSession = null
    timerWorkerMock.postMessage.mockClear()
    timerWorkerMock.release.mockClear()
    messageHandlerRef.value = null
  })

  it('should return message index based on sorted message keys', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('30'))
    await store.pushMsg(createMessage('10'))
    await store.pushMsg(createMessage('20'))

    expect(store.getMsgIndex('10')).toBe(0)
    expect(store.getMsgIndex('20')).toBe(1)
    expect(store.getMsgIndex('30')).toBe(2)
  })

  it('should sort non-numeric event ids by sendTime instead of numeric coercion', async () => {
    const store = useChatStore()

    await store.pushMsg({
      clientKey: 'tmp-1',
      message: {
        id: '$late:event',
        roomId: 'room-1',
        sendTime: 300,
        type: MsgEnum.TEXT,
        body: { body: 'late' }
      },
      fromUser: { uid: 'user-2', username: 'tester' }
    })

    await store.pushMsg({
      clientKey: 'tmp-2',
      message: {
        id: '$early:event',
        roomId: 'room-1',
        sendTime: 100,
        type: MsgEnum.TEXT,
        body: { body: 'early' }
      },
      fromUser: { uid: 'user-2', username: 'tester' }
    })

    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual([
      '$early:event',
      '$late:event'
    ])
  })

  it('should keep newest messages when trimming redundant room cache', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('1', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })
    await store.pushMsg(createMessage('2', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })
    await store.pushMsg(createMessage('3', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })

    store.clearRedundantMessages('room-2', 2)
    globalStoreMock.currentSessionRoomId = 'room-2'

    expect(store.chatMessageListByRoomId('room-2').map((item) => item.message.id)).toEqual(['2', '3'])
    expect(store.getMsgIndex('1')).toBe(-1)
    expect(store.getMsgIndex('2')).toBe(0)
    expect(store.getMsgIndex('3')).toBe(1)
  })

  it('should rebuild sorted keys before trimming when only message map is present', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('3', 'room-3'), { isActiveChatView: false, activeRoomId: 'room-1' })
    await store.pushMsg(createMessage('1', 'room-3'), { isActiveChatView: false, activeRoomId: 'room-1' })
    await store.pushMsg(createMessage('2', 'room-3'), { isActiveChatView: false, activeRoomId: 'room-1' })

    store.sortedMessageKeys['room-3'] = []
    store.clearRedundantMessages('room-3', 2)

    expect(store.chatMessageListByRoomId('room-3').map((item) => item.message.id)).toEqual(['2', '3'])
    expect(store.sortedMessageKeys['room-3']).toEqual(['2', '3'])
  })

  it('should update cached indexes after deleting a message', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('10'))
    await store.pushMsg(createMessage('20'))
    await store.pushMsg(createMessage('30'))

    store.deleteMsg('20')

    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['10', '30'])
    expect(store.getMsgIndex('20')).toBe(-1)
    expect(store.getMsgIndex('30')).toBe(1)
  })

  it('should hide locally deleted messages after reload/resync (D-34)', async () => {
    const store = useChatStore()
    markEventLocallyDeleted('$local-del:1')
    try {
      await store.pushMsg(createMessage('200'))
      await store.pushMsg({
        clientKey: '$local-del:1',
        message: {
          id: '$local-del:1',
          roomId: 'room-1',
          sendTime: 300,
          type: MsgEnum.TEXT,
          body: { body: 'locally-deleted' }
        },
        fromUser: { uid: 'user-2', username: 'tester' }
      })

      expect(store.chatMessageList.map((item) => item.message.id)).toEqual(['200'])
      expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['200'])
      expect(store.getLastMessageByRoomId('room-1')?.message.id).toBe('200')
    } finally {
      clearLocallyDeletedEventIds()
      resetLocallyDeletedCache()
    }
  })

  it('should hide history before the local clear watermark and keep newer messages', async () => {
    const store = useChatStore()
    const clearedAt = Date.now()
    const oldMessage = {
      clientKey: '$cleared-old:1',
      message: {
        id: '$cleared-old:1',
        roomId: 'room-1',
        sendTime: clearedAt - 10_000,
        type: MsgEnum.TEXT,
        body: { body: 'old-before-clear' }
      },
      fromUser: { uid: 'user-2', username: 'tester' }
    }
    const newMessage = {
      clientKey: '$cleared-new:1',
      message: {
        id: '$cleared-new:1',
        roomId: 'room-1',
        sendTime: clearedAt + 10_000,
        type: MsgEnum.TEXT,
        body: { body: 'new-after-clear' }
      },
      fromUser: { uid: 'user-2', username: 'tester' }
    }

    await store.pushMsg(oldMessage)
    store.clearRoomHistory('room-1')
    // 模拟重同步/backfill 把清空前的旧消息再次拉回
    await store.pushMsg(oldMessage)
    await store.pushMsg(newMessage)

    expect(store.chatMessageList.map((item) => item.message.id)).toEqual(['$cleared-new:1'])
    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['$cleared-new:1'])
    expect(store.getLastMessageByRoomId('room-1')?.message.id).toBe('$cleared-new:1')

    clearRoomHistoryMarks()
    resetClearedRoomHistoryCache()
  })

  it('should delete a message from another room without switching current room', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('10'))
    await store.pushMsg(createMessage('99', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })

    store.deleteMsg('99', 'room-2')

    expect(store.chatMessageListByRoomId('room-2')).toEqual([])
    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['10'])
    expect(store.findMsgRoomId('99')).toBe('')
  })

  it('should rebuild cached indexes after message id replacement', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('10'))
    await store.pushMsg(createMessage('20'))
    await store.pushMsg(createMessage('30'))

    store.updateMsg({
      msgId: '20',
      newMsgId: '25',
      status: MessageStatusEnum.SUCCESS,
      roomId: 'room-1'
    })

    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['10', '25', '30'])
    expect(store.getMsgIndex('20')).toBe(-1)
    expect(store.getMsgIndex('25')).toBe(1)
  })

  it('should migrate reply references after message id replacement', async () => {
    const store = useChatStore()
    const replyMessage = createMessage('21')

    await store.pushMsg(createMessage('20'))
    await store.pushMsg({
      ...replyMessage,
      message: {
        ...replyMessage.message,
        body: {
          body: 'reply-message',
          reply: {
            id: '20',
            roomId: 'room-1',
            body: 'origin-message'
          }
        }
      }
    })

    store.updateMsg({
      msgId: '20',
      newMsgId: '25',
      status: MessageStatusEnum.SUCCESS,
      roomId: 'room-1'
    })

    const migratedReplyMessage = store.chatMessageListByRoomId('room-1').find((item) => item.message.id === '21')

    expect(store.currentReplyMap['20']).toBeUndefined()
    expect(store.currentReplyMap['25']).toEqual(['21'])
    expect(migratedReplyMessage?.message.body.reply?.id).toBe('25')
  })

  it('should keep recalled messages when worker reports all timers completed', () => {
    const store = useChatStore()

    store.recordRecallMsg({
      recallUid: 'user-2',
      msg: createMessage('50')
    })

    messageHandlerRef.value?.({
      type: 'allTimersCompleted'
    })

    expect(store.getRecalledMessage('50')).toBeDefined()
    expect(timerWorkerMock.release).not.toHaveBeenCalled()
  })

  it('should update message in another room without passing roomId', async () => {
    const store = useChatStore()

    await store.pushMsg(createMessage('10', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })
    globalStoreMock.currentSessionRoomId = 'room-1'

    store.updateMsg({
      msgId: '10',
      status: MessageStatusEnum.SUCCESS,
      body: {
        body: 'updated-from-index'
      }
    })

    expect(store.chatMessageListByRoomId('room-2')[0]?.message.body.body).toBe('updated-from-index')
  })

  it('should update replied message preview when recalled message is in another room', async () => {
    const store = useChatStore()
    const replyMessage = createMessage('11', 'room-2')

    globalStoreMock.currentSessionRoomId = 'room-2'
    await store.pushMsg(createMessage('10', 'room-2'), { isActiveChatView: true, activeRoomId: 'room-2' })
    await store.pushMsg(
      {
        ...replyMessage,
        message: {
          ...replyMessage.message,
          body: {
            body: 'reply-message',
            reply: {
              id: '10',
              roomId: 'room-2',
              body: 'origin-message'
            }
          }
        }
      },
      { isActiveChatView: true, activeRoomId: 'room-2' }
    )

    globalStoreMock.currentSessionRoomId = 'room-1'
    await store.updateRecallMsg({
      msgId: '10',
      roomId: 'room-2',
      recallUid: 'user-3'
    })

    const recalledReplyBody = store.chatMessageListByRoomId('room-2')[1]?.message.body.reply?.body
    expect(recalledReplyBody).toBe('原消息已被撤回')
  })

  it('should reuse adapter-based event type mapping when loading remote messages', async () => {
    const store = useChatStore()
    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValue({
      messages: [
        {
          fromUser: { uid: '@user:server', username: 'tester', avatar: 'mxc://avatar' },
          message: {
            id: '1',
            roomId: 'room-1',
            type: MsgEnum.VOICE,
            body: { msgtype: 'm.voice', body: 'voice.ogg' },
            sendTime: 123,
            messageMarks: {},
            status: MessageStatusEnum.SUCCESS
          },
          sendTime: 123
        },
        {
          fromUser: { uid: '@user:server', username: 'tester', avatar: 'mxc://avatar' },
          message: {
            id: '2',
            roomId: 'room-1',
            type: MsgEnum.RECALL,
            body: { reason: '撤回' },
            sendTime: 456,
            messageMarks: {},
            status: MessageStatusEnum.SUCCESS
          },
          sendTime: 456
        }
      ],
      isLast: true,
      cursor: ''
    })

    await store.fetchCurrentRoomRemoteOnce()

    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.type)).toEqual([
      MsgEnum.VOICE,
      MsgEnum.RECALL
    ])
  })

  it('should fetch current room messages and mark session as read when changing session', async () => {
    const store = useChatStore()
    await store.pushMsg(createMessage('1', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })

    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValue({
      messages: [
        {
          fromUser: { uid: '@user:server', username: 'tester', avatar: 'mxc://avatar' },
          message: {
            id: '101',
            roomId: 'room-1',
            type: MsgEnum.TEXT,
            body: { body: 'remote-101', content: 'remote-101' },
            sendTime: 101,
            messageMarks: {},
            status: MessageStatusEnum.SUCCESS
          },
          sendTime: 101
        }
      ],
      isLast: true,
      cursor: ''
    })

    await store.changeRoom()

    expect(matrixEventService.getPagedRoomMessages).toHaveBeenCalledWith('room-1', 20, '')
    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['101'])
    expect(store.chatMessageListByRoomId('room-2')).toEqual([])
    expect(store.currentMessageOptions).toMatchObject({ hasLoadedOnce: true, isLoading: false })
    expect(sessionStoreMock.markSessionRead).toHaveBeenCalledWith('room-1')
  })

  it('should still load messages in the standalone chat window (label "message")', async () => {
    windowLabelRef.value = 'message'
    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValue({
      messages: [],
      isLast: true,
      cursor: ''
    })
    const store = useChatStore()

    await store.changeRoom()

    // 独立聊天窗口不再被 window guard 挡在门外，必须执行 getPageMsg 与已读标记，
    // 否则骨架屏永久转圈、无历史消息。
    expect(matrixEventService.getPagedRoomMessages).toHaveBeenCalledWith('room-1', 20, '')
    expect(store.currentMessageOptions).toMatchObject({ hasLoadedOnce: true, isLoading: false })
    expect(sessionStoreMock.markSessionRead).toHaveBeenCalledWith('room-1')
  })

  it('does not touch the new room state when switching away mid-load', async () => {
    let resolvePaged: (value: unknown) => void = () => {}
    vi.mocked(matrixEventService.getPagedRoomMessages).mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePaged = resolve
      }) as never
    )
    const store = useChatStore()

    const pending = store.changeRoom()
    // 加载尚未完成时用户切到另一个房间
    globalStoreMock.currentSessionRoomId = 'room-2'
    resolvePaged({ messages: [], isLast: true, cursor: '' })
    await pending

    expect(sessionStoreMock.markSessionRead).not.toHaveBeenCalled()
  })

  it('keeps the initial load failure signal when changeRoom cannot load messages', async () => {
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(new Error('network down'))
    const store = useChatStore()

    await store.changeRoom()

    // changeRoom 的收尾不能抹掉 getPageMsg 写入的失败标记，
    // 否则消息列表会把「首屏加载失败」当成「空会话」
    expect(store.currentMessageOptions).toMatchObject({
      hasLoadedOnce: true,
      isLoading: false,
      loadFailed: { scope: 'initial', reason: 'network down', category: 'network' }
    })
  })

  it('keeps the initial load failure signal when resetting and refreshing fails', async () => {
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(new Error('network down'))
    const store = useChatStore()

    await store.resetAndRefreshCurrentRoomMessages()

    expect(store.currentMessageOptions).toMatchObject({
      hasLoadedOnce: true,
      isLoading: false,
      loadFailed: { scope: 'initial', reason: 'network down', category: 'network' }
    })
  })

  it('keeps the previous cursor and marks history failure when loading more messages fails', async () => {
    const store = useChatStore()
    // currentMessageOptions 指向当前房间（room-1），写入即落到该房间的分页状态
    store.currentMessageOptions = {
      isLast: false,
      isLoading: false,
      cursor: 'cursor-42',
      hasLoadedOnce: true
    }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(new Error('network down'))

    // 必须抛给调用方：`useChatScrollManager.loadMore` 靠它置 loadMoreError 才能渲染重试入口；
    // 旧实现吞掉异常 ⇒ 翻页失败会静默成「没有更多」。
    await expect(store.loadMore()).rejects.toThrow('network down')

    // 失败不能抹掉游标：否则「向上翻页」退回首屏且再也翻不回历史（S4）
    expect(matrixEventService.getPagedRoomMessages).toHaveBeenCalledWith('room-1', 20, 'cursor-42')
    expect(store.currentMessageOptions).toMatchObject({
      cursor: 'cursor-42',
      isLast: false,
      isLoading: false,
      hasLoadedOnce: true,
      loadFailed: { scope: 'history', reason: 'network down', category: 'network' }
    })
  })

  it('marks initial failure when the first page cannot be loaded', async () => {
    const store = useChatStore()
    store.currentMessageOptions = { isLast: false, isLoading: false, cursor: '', hasLoadedOnce: false }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(new Error('network down'))

    // 首屏失败不抛（调用方自行收尾），通过 loadFailed 透出
    await store.loadMore()

    // 首屏失败必须与「暂无消息」区分：hasLoadedOnce=true 让 UI 从骨架屏进入错误态
    expect(store.currentMessageOptions).toMatchObject({
      cursor: '',
      hasLoadedOnce: true,
      loadFailed: { scope: 'initial', reason: 'network down', category: 'network' }
    })
  })

  it('markLiveFailure 只写 liveFailed，不改动分页态', () => {
    const store = useChatStore()
    store.currentMessageOptions = {
      isLast: false,
      isLoading: false,
      cursor: 'cursor-42',
      hasLoadedOnce: true
    }

    store.markLiveFailure('room-1', Object.assign(new Error('boom'), { errcode: 'M_UNKNOWN' }))

    expect(store.currentMessageOptions).toMatchObject({
      isLast: false,
      isLoading: false,
      cursor: 'cursor-42',
      hasLoadedOnce: true,
      liveFailed: { scope: 'live', reason: 'M_UNKNOWN', category: 'server' }
    })
  })

  it('markLiveFailure 在房间还没有分页态时不播种状态（避免骨架屏卡死）', () => {
    const store = useChatStore()

    store.markLiveFailure('room-cold', new Error('boom'))

    expect(store.messageMap['room-cold']).toBeUndefined()
    expect(store.currentMessageOptions).toMatchObject({ hasLoadedOnce: false })
    expect(store.currentMessageOptions.liveFailed).toBeUndefined()
  })

  it('clearLiveFailure 清除实时帧失败标记', () => {
    const store = useChatStore()
    store.currentMessageOptions = {
      isLast: false,
      isLoading: false,
      cursor: '',
      hasLoadedOnce: true,
      liveFailed: { scope: 'live', reason: 'boom', category: 'unknown' }
    }

    store.clearLiveFailure('room-1')

    expect(store.currentMessageOptions.liveFailed).toBeNull()
  })

  it('首屏补齐全量成功后清除 liveFailed', async () => {
    const store = useChatStore()
    store.currentMessageOptions = {
      isLast: true,
      isLoading: false,
      cursor: '',
      hasLoadedOnce: true,
      liveFailed: { scope: 'live', reason: 'boom', category: 'unknown' }
    }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValueOnce(makePagedRoomMessages())

    await store.fetchCurrentRoomRemoteOnce()

    expect(store.currentMessageOptions.liveFailed).toBeNull()
  })

  it('历史翻页成功后保留 liveFailed：翻页成功不代表实时链路恢复', async () => {
    const store = useChatStore()
    store.currentMessageOptions = {
      isLast: false,
      isLoading: false,
      cursor: 'cursor-42',
      hasLoadedOnce: true,
      liveFailed: { scope: 'live', reason: 'boom', category: 'unknown' }
    }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValueOnce(
      makePagedRoomMessages({ isLast: false, cursor: 'cursor-21' })
    )

    await store.loadMore()

    expect(store.currentMessageOptions.liveFailed).toEqual({
      scope: 'live',
      reason: 'boom',
      category: 'unknown'
    })
  })

  it('翻页失败不清除已有的 liveFailed', async () => {
    const store = useChatStore()
    store.currentMessageOptions = {
      isLast: false,
      isLoading: false,
      cursor: 'cursor-42',
      hasLoadedOnce: true,
      liveFailed: { scope: 'live', reason: 'boom', category: 'unknown' }
    }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(new Error('network down'))

    await expect(store.loadMore()).rejects.toThrow('network down')

    expect(store.currentMessageOptions.liveFailed).toEqual({
      scope: 'live',
      reason: 'boom',
      category: 'unknown'
    })
    expect(store.currentMessageOptions.loadFailed).toMatchObject({ scope: 'history' })
  })

  it('prefers the server errcode as the failure reason', async () => {
    const store = useChatStore()
    store.currentMessageOptions = { isLast: false, isLoading: false, cursor: '', hasLoadedOnce: false }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(
      Object.assign(new Error('forbidden'), { errcode: 'M_FORBIDDEN' })
    )

    await store.loadMore()

    // reason 优先取 errcode，便于后续按网络 / 权限 / 服务端分级展示
    expect(store.currentMessageOptions.loadFailed).toEqual({
      scope: 'initial',
      reason: 'M_FORBIDDEN',
      category: 'permission'
    })
  })

  it('classifies HTTP 5xx failures as server errors', async () => {
    const store = useChatStore()
    store.currentMessageOptions = { isLast: false, isLoading: false, cursor: '', hasLoadedOnce: false }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(
      Object.assign(new Error('bad gateway'), { httpStatus: 503 })
    )

    await store.loadMore()

    // 无 errcode 但有状态码 ⇒ 服务端已响应，按服务端归类
    expect(store.currentMessageOptions.loadFailed).toMatchObject({ category: 'server', reason: 'bad gateway' })
  })

  it('classifies HTTP 403 failures as permission errors', async () => {
    const store = useChatStore()
    store.currentMessageOptions = { isLast: false, isLoading: false, cursor: '', hasLoadedOnce: false }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(
      Object.assign(new Error('forbidden'), { status: 403 })
    )

    await store.loadMore()

    expect(store.currentMessageOptions.loadFailed).toMatchObject({ category: 'permission' })
  })

  it('falls back to unknown when the failure carries no classification evidence', async () => {
    const store = useChatStore()
    store.currentMessageOptions = { isLast: false, isLoading: false, cursor: '', hasLoadedOnce: false }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockRejectedValueOnce(new Error('boom'))

    await store.loadMore()

    // 无法判定时不猜原因，UI 回落到通用文案
    expect(store.currentMessageOptions.loadFailed).toEqual({ scope: 'initial', reason: 'boom', category: 'unknown' })
  })

  it('clears the failure marker after a successful load', async () => {
    const store = useChatStore()
    store.currentMessageOptions = {
      isLast: false,
      isLoading: false,
      cursor: '',
      hasLoadedOnce: true,
      loadFailed: { scope: 'initial', reason: 'network down', category: 'network' }
    }
    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValueOnce(
      makePagedRoomMessages({ isLast: false, cursor: 'cursor-1' })
    )

    await store.loadMore()

    expect(store.currentMessageOptions.loadFailed).toBeNull()
  })

  it('does not overwrite the new room state when the previous room load fails', async () => {
    const store = useChatStore()
    const paged = vi.mocked(matrixEventService.getPagedRoomMessages)

    // 先让 room-2 成功加载一页，留下游标 cursor-b
    globalStoreMock.currentSessionRoomId = 'room-2'
    paged.mockResolvedValueOnce(makePagedRoomMessages({ isLast: false, cursor: 'cursor-b' }))
    await store.changeRoom()
    expect(store.currentMessageOptions.cursor).toBe('cursor-b')
    sessionStoreMock.markSessionRead.mockClear()

    // 切到 room-1 并让加载挂起
    globalStoreMock.currentSessionRoomId = 'room-1'
    let rejectPaged: (reason?: unknown) => void = () => {}
    paged.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectPaged = reject
      }) as never
    )
    const pending = store.changeRoom()

    // 加载尚未完成时用户切回 room-2，随后 room-1 加载失败
    globalStoreMock.currentSessionRoomId = 'room-2'
    rejectPaged(new Error('boom'))
    await pending

    // 失败收尾必须按入参 roomId 写回，不能覆盖新房间的游标/已读状态
    expect(store.currentMessageOptions.cursor).toBe('cursor-b')
    expect(sessionStoreMock.markSessionRead).not.toHaveBeenCalled()
  })

  it('should add a minimal session when opening a room missing from sessionList (e.g. from a notification)', async () => {
    const store = useChatStore()
    const fakeRoom = { roomId: 'room-1', name: 'Orphan Room' }
    // 默认 matrixRoomQueryService.getRoom 返回 null；本用例只覆盖这一次调用
    vi.mocked(matrixRoomQueryService.getRoom).mockReturnValueOnce(fakeRoom as any)

    await store.changeRoom()

    expect(sessionStoreMock.addSession).toHaveBeenCalledWith(
      expect.objectContaining({ roomId: 'room-1', name: 'Orphan Room' })
    )
  })

  it('should merge remote page messages into existing sorted keys incrementally', async () => {
    const store = useChatStore()
    vi.mocked(matrixEventService.getPagedRoomMessages).mockResolvedValue({
      messages: [
        {
          fromUser: { uid: '@user:server', username: 'tester', avatar: 'mxc://avatar' },
          message: {
            id: '20',
            roomId: 'room-1',
            type: MsgEnum.TEXT,
            body: { body: 'remote-20', content: 'remote-20' },
            sendTime: 200,
            messageMarks: {},
            status: MessageStatusEnum.SUCCESS
          },
          sendTime: 200
        },
        {
          fromUser: { uid: '@user:server', username: 'tester', avatar: 'mxc://avatar' },
          message: {
            id: '40',
            roomId: 'room-1',
            type: MsgEnum.TEXT,
            body: { body: 'remote-40', content: 'remote-40' },
            sendTime: 400,
            messageMarks: {},
            status: MessageStatusEnum.SUCCESS
          },
          sendTime: 400
        }
      ],
      isLast: true,
      cursor: ''
    })

    await store.pushMsg(createMessage('10'))
    await store.pushMsg(createMessage('30'))

    await store.fetchCurrentRoomRemoteOnce()

    expect(store.chatMessageListByRoomId('room-1').map((item) => item.message.id)).toEqual(['10', '20', '30', '40'])
    expect(store.getMsgIndex('20')).toBe(1)
    expect(store.getMsgIndex('40')).toBe(3)
    expect(store.currentMessageOptions).toMatchObject({ hasLoadedOnce: true, isLoading: false })
  })

  describe('desktop notification wiring', () => {
    const mentionMessage = (id: string, content = `message-${id}`, roomId = 'room-1'): MessageType => ({
      clientKey: id,
      message: {
        id,
        roomId,
        sendTime: Number(id),
        type: MsgEnum.TEXT,
        body: {
          body: content,
          content,
          atUidList: ['user-1']
        }
      },
      fromUser: { uid: 'user-2', username: 'tester' }
    })

    const threadMentionMessage = (id: string, content = `message-${id}`, roomId = 'room-1'): MessageType => {
      const msg = mentionMessage(id, content, roomId)
      msg.message.body.threadId = '$thread-root'
      return msg
    }

    const keywordMessage = (id: string, content: string, roomId = 'room-1'): MessageType => ({
      clientKey: id,
      message: {
        id,
        roomId,
        sendTime: Number(id),
        type: MsgEnum.TEXT,
        body: {
          body: content,
          content
        }
      },
      fromUser: { uid: 'user-2', username: 'tester' }
    })

    const setDisplayPreferences = (overrides: Partial<NotificationDisplayPreferences>) => {
      saveNotificationDisplayPreferences({ ...DEFAULT_NOTIFICATION_DISPLAY_PREFERENCES, ...overrides })
    }

    /**
     * 权限检查是异步的，且派发用 `void ...catch` 与 pushMsg 解耦（不能 await 权限门进热路径），
     * 因此断言发送结果前必须把微任务队列冲干净。
     */
    const pushMessage = async (store: ReturnType<typeof useChatStore>, msg: MessageType) => {
      // 通知用例默认模拟"不在该会话前台"：L-01 会在前台聚焦时抑制系统通知。
      await store.pushMsg(msg, { isActiveChatView: false })
      await flushPromises()
    }

    /** D-02：提及消息的通知正文带提及前缀，便于与普通消息区分 */
    const withMentionTag = (body: string) => `${useI18nGlobal().t('message.message_list.mention_tag')} ${body}`

    beforeEach(() => {
      // updateConfig 是合并语义，必须同时复位 events 与关键词展示偏好，否则用例互相污染
      localStorage.clear()
      matrixNotificationService.updateConfig({ events: {} })
      groupUserRef.value = { name: 'Alice', avatar: 'mxc://alice' }
      syncNotificationConfigSpy.mockResolvedValue(undefined)
      syncDndToAccountDataSpy.mockResolvedValue(undefined)
      // 单例跨用例存活，勿扰窗口必须逐例复位，否则会污染后续通知断言
      matrixNotificationService.setDndSettings({ enabled: false, startTime: null, endTime: null })
      // 逐例复位为默认配置，等价于用户在设置里把三个开关都打开
      matrixNotificationService.updateConfig({
        enableDesktop: true,
        showMessageContent: true,
        showSender: true
      })
      // 默认授予系统通知权限；权限被拒/异常的场景由用例单独覆盖
      isPermissionGrantedMock.mockResolvedValue(true)
      vi.mocked(sendNotification).mockClear()
    })

    it('sends sender and content without an icon by default', async () => {
      const store = useChatStore()

      await pushMessage(store, mentionMessage('1', 'hello there'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      const payload = lastSentOptions()
      expect(payload).toMatchObject({
        title: 'Alice',
        body: withMentionTag('hello there')
      })
      // mxc:// 不是可渲染的 OS 图标；传 icon（哪怕空串）还会关掉桌面的应用图标回落
      expect(payload).not.toHaveProperty('icon')
    })

    it('sends nothing at all when desktop notifications are disabled', async () => {
      matrixNotificationService.updateConfig({ enableDesktop: false })
      const store = useChatStore()

      await pushMessage(store, mentionMessage('2', 'hello there'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('sends nothing when the system notification permission is not granted', async () => {
      isPermissionGrantedMock.mockResolvedValue(false)
      const store = useChatStore()

      await pushMessage(store, mentionMessage('19', 'hello there'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('sends nothing and does not leak a rejection when the permission check fails', async () => {
      isPermissionGrantedMock.mockRejectedValue(new Error('not a tauri runtime'))
      const store = useChatStore()

      await pushMessage(store, mentionMessage('20', 'hello there'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('hides the content when the message-content switch is off', async () => {
      matrixNotificationService.updateConfig({ showMessageContent: false })
      const store = useChatStore()

      await pushMessage(store, mentionMessage('3', 'hello there'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      const payload = lastSentOptions()
      expect(payload.body).toBe(withMentionTag(useI18nGlobal().t('message.notify.folded')))
      expect(payload.title).toBe('Alice')
    })

    it('never exposes the sender name when the sender switch is off', async () => {
      matrixNotificationService.updateConfig({ showSender: false })
      const store = useChatStore()

      await pushMessage(store, mentionMessage('4', 'hello there'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      const payload = lastSentOptions()
      expect(JSON.stringify(payload)).not.toContain('Alice')
      expect(JSON.stringify(payload)).not.toContain('mxc://')
      expect(payload.title).toBe(useI18nGlobal().t('message.notify.new_messages'))
      expect(payload.body).toBe(withMentionTag('hello there'))
    })

    it('ignores messages that do not mention the current user', async () => {
      const store = useChatStore()
      const msg = mentionMessage('5', 'hello there')
      msg.message.body.atUidList = ['user-9']

      await pushMessage(store, msg)

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('suppresses notifications when the user is already viewing that room in the foreground', async () => {
      const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      const store = useChatStore()

      try {
        await store.pushMsg(mentionMessage('21', 'foreground hello'), {
          isActiveChatView: true,
          activeRoomId: 'room-1'
        })
        await flushPromises()
      } finally {
        focusSpy.mockRestore()
      }

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('keeps notifying for a thread mention while the thread switch is at its default', async () => {
      const store = useChatStore()

      await pushMessage(store, threadMentionMessage('6', 'threaded hello'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().body).toBe(withMentionTag('threaded hello'))
    })

    it('stops notifying for a thread mention once the thread switch is off', async () => {
      matrixNotificationService.setEventNotificationEnabled('thread_mention', false)
      const store = useChatStore()

      await store.pushMsg(threadMentionMessage('7', 'threaded hello'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('still notifies for a plain mention while the thread switch is off', async () => {
      matrixNotificationService.setEventNotificationEnabled('thread_mention', false)
      const store = useChatStore()

      await store.pushMsg(mentionMessage('8', 'plain hello'), { isActiveChatView: false })
      await flushPromises()

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().body).toBe(withMentionTag('plain hello'))
    })

    it('stays silent for a threaded reply that does not mention the current user', async () => {
      const store = useChatStore()
      const msg = keywordMessage('14', 'threaded reply')
      msg.message.body.threadId = '$thread-root'

      await pushMessage(store, msg)

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('notifies for a threaded reply once keyword notifications are on and the body hits a keyword', async () => {
      setDisplayPreferences({ keywordNotifications: true, keywords: ['deploy'] })
      const store = useChatStore()
      const msg = keywordMessage('15', 'the deploy is green')
      msg.message.body.threadId = '$thread-root'

      await pushMessage(store, msg)

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().body).toBe(
        useI18nGlobal().t('message.notify.keyword_hit', { body: 'the deploy is green' })
      )
    })

    it('stays silent for a keyword hit while keyword notifications are off (default)', async () => {
      setDisplayPreferences({ keywordNotifications: false, keywords: ['deploy'] })
      const store = useChatStore()

      await pushMessage(store, keywordMessage('9', 'the deploy is green'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('notifies for a keyword hit once keyword notifications are on', async () => {
      setDisplayPreferences({ keywordNotifications: true, keywords: ['deploy'] })
      const store = useChatStore()

      await pushMessage(store, keywordMessage('10', 'the deploy is green'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      // 命中信号进正文，标题保持干净的发送者名
      expect(lastSentOptions().body).toBe(
        useI18nGlobal().t('message.notify.keyword_hit', { body: 'the deploy is green' })
      )
      expect(lastSentOptions().title).toBe('Alice')
    })

    it('stays silent when keyword notifications are on but the body misses every keyword', async () => {
      setDisplayPreferences({ keywordNotifications: true, keywords: ['incident'] })
      const store = useChatStore()

      await pushMessage(store, keywordMessage('11', 'the deploy is green'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('never notifies for a message sent by the current user, even on a keyword hit', async () => {
      setDisplayPreferences({ keywordNotifications: true, keywords: ['deploy'] })
      const store = useChatStore()
      const msg = keywordMessage('12', 'the deploy is green')
      msg.fromUser = { uid: 'user-1', username: 'me' }

      await pushMessage(store, msg)

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('falls back to the message sender when the group cache has no entry', async () => {
      setDisplayPreferences({ keywordNotifications: true, keywords: ['deploy'] })
      groupUserRef.value = null
      const store = useChatStore()

      await pushMessage(store, keywordMessage('13', 'the deploy is green'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().title).toBe('tester')
      expect(lastSentOptions().body).toBe(
        useI18nGlobal().t('message.notify.keyword_hit', { body: 'the deploy is green' })
      )
      expect(lastSentOptions()).not.toHaveProperty('icon')
    })

    // 勿扰窗口只用「当前时刻起止」构造（起止相同 = 全天），因此不受真实时钟影响；
    // 越界判定另用「一小时后开始」的窗口验证，同样与时区/时刻无关。
    it('suppresses a plain mention while the Do Not Disturb window is active', async () => {
      const now = Date.now()
      matrixNotificationService.setDndSettings({ enabled: true, startTime: now, endTime: now })
      const store = useChatStore()

      await pushMessage(store, mentionMessage('16', 'quiet hours'))

      expect(sendNotification).not.toHaveBeenCalled()
    })

    it('notifies again once the Do Not Disturb switch is turned off', async () => {
      const now = Date.now()
      matrixNotificationService.setDndSettings({ enabled: true, startTime: now, endTime: now })
      matrixNotificationService.setDndSettings({ enabled: false, startTime: now, endTime: now })
      const store = useChatStore()

      await pushMessage(store, mentionMessage('17', 'loud again'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().body).toBe(withMentionTag('loud again'))
    })

    it('still notifies while DND is enabled but the window does not cover now', async () => {
      const now = Date.now()
      matrixNotificationService.setDndSettings({
        enabled: true,
        startTime: now + 60 * 60 * 1000,
        endTime: now + 2 * 60 * 60 * 1000
      })
      const store = useChatStore()

      await pushMessage(store, mentionMessage('18', 'outside the window'))

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().body).toBe(withMentionTag('outside the window'))
    })

    it('folds the body of an encrypted message even with default content summary and keyword highlight', async () => {
      setDisplayPreferences({
        contentSummary: true,
        keywordHighlight: true,
        keywordNotifications: true,
        keywords: ['deploy']
      })
      const store = useChatStore()
      const msg = keywordMessage('30', 'the deploy is green')
      msg.message.body.hasEncryption = true

      await pushMessage(store, msg)

      expect(sendNotification).toHaveBeenCalledTimes(1)
      const payload = lastSentOptions()
      expect(payload.body).toBe(useI18nGlobal().t('message.notify.folded'))
      expect(payload.body).not.toContain('deploy')
    })

    it('notifies once after an encrypted placeholder is decrypted and backfilled', async () => {
      const store = useChatStore()
      const placeholder: MessageType = {
        clientKey: '35',
        message: {
          id: '35',
          roomId: 'room-1',
          sendTime: 35,
          type: MsgEnum.TEXT,
          body: { hasEncryption: true },
          status: MessageStatusEnum.SUCCESS
        },
        fromUser: { uid: 'user-2', username: 'tester' }
      }

      await pushMessage(store, placeholder)
      expect(sendNotification).not.toHaveBeenCalled()

      // 解密回填发生在用户停留在其他会话时：当前房间不是 room-1，不应被判为前台查看而抑制
      globalStoreMock.currentSessionRoomId = 'room-2'
      store.updateMsg({
        msgId: '35',
        roomId: 'room-1',
        body: {
          content: '@user-1 secret hello',
          body: '@user-1 secret hello',
          atUidList: ['user-1'],
          hasEncryption: true
        }
      })
      store.notifyMessage('35', 'room-1')
      await flushPromises()

      expect(sendNotification).toHaveBeenCalledTimes(1)
      expect(lastSentOptions().body).toBe(withMentionTag(useI18nGlobal().t('message.notify.folded')))

      // 同一消息重复触发解密回填不会重复通知
      store.notifyMessage('35', 'room-1')
      await flushPromises()
      expect(sendNotification).toHaveBeenCalledTimes(1)
    })

    it('skips an empty encrypted placeholder in background and notifies once after decryption', async () => {
      const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      try {
        const store = useChatStore()
        const placeholder: MessageType = {
          clientKey: '36',
          message: {
            id: '36',
            roomId: 'room-1',
            sendTime: 36,
            type: MsgEnum.TEXT,
            body: {},
            status: MessageStatusEnum.SUCCESS
          },
          fromUser: { uid: 'user-2', username: 'tester' }
        }

        // 后台时占位消息尚无正文：不发空摘要通知，也不占用去重键
        await pushMessage(store, placeholder)
        expect(sendNotification).not.toHaveBeenCalled()

        store.updateMsg({
          msgId: '36',
          roomId: 'room-1',
          body: {
            content: '@user-1 secret hello',
            body: '@user-1 secret hello',
            atUidList: ['user-1'],
            hasEncryption: true
          }
        })
        store.notifyMessage('36', 'room-1')
        await flushPromises()

        expect(sendNotification).toHaveBeenCalledTimes(1)
        expect(lastSentOptions().title).toBe('Alice')
        expect(lastSentOptions().body).toBe(withMentionTag(useI18nGlobal().t('message.notify.folded')))

        // 重复触发解密回填不会重复通知
        store.notifyMessage('36', 'room-1')
        await flushPromises()
        expect(sendNotification).toHaveBeenCalledTimes(1)
      } finally {
        visibilitySpy.mockRestore()
      }
    })
  })

  /**
   * 评审 Important #2 的前提守门：房间正开着时收到别人的消息不增加界面未读（消息已经在
   * 视图里），后台会话才 +1。sessionUnread.apply 的「当前打开房间」特例直接依赖这个前提
   * （角标层面由 chat/__tests__/sessionReadReceipts.test.ts 覆盖）。
   */
  describe('未读账本与当前打开的房间', () => {
    const activeSession = { roomId: 'room-1', unreadCount: 0, activeTime: 100, type: RoomTypeEnum.SINGLE }

    it('房间打开时收到别人的消息：不增加界面未读', async () => {
      const store = useChatStore()
      sessionStoreMock.getSession.mockReturnValueOnce(activeSession as never)
      globalStoreMock.currentSessionRoomId = 'room-1'

      await store.pushMsg(createMessage('10', 'room-1'), { isActiveChatView: true, activeRoomId: 'room-1' })

      expect(sessionStoreMock.setUnreadCount).not.toHaveBeenCalled()
    })

    it('后台会话收到消息：未读与摘要合并为一次会话写入', async () => {
      const store = useChatStore()
      sessionStoreMock.getSession.mockReturnValueOnce({ ...activeSession, roomId: 'room-2' } as never)
      globalStoreMock.currentSessionRoomId = 'room-1'

      await store.pushMsg(createMessage('11', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })

      // 单次原子写入：未读数与最新消息摘要/活跃时间一起提交，不再额外调用 updateSession
      expect(sessionStoreMock.setUnreadCount).toHaveBeenCalledTimes(1)
      expect(sessionStoreMock.setUnreadCount).toHaveBeenCalledWith(
        'room-2',
        1,
        expect.objectContaining({ text: 'message-11', activeTime: expect.any(Number) })
      )
      expect(sessionStoreMock.updateSession).not.toHaveBeenCalled()
    })

    it('自己发的消息不增加未读', async () => {
      const store = useChatStore()
      sessionStoreMock.getSession.mockReturnValueOnce(activeSession as never)
      globalStoreMock.currentSessionRoomId = 'room-1'

      await store.pushMsg(
        { ...createMessage('12', 'room-1'), fromUser: { uid: 'user-1', username: 'me' } },
        { isActiveChatView: true, activeRoomId: 'room-1' }
      )

      expect(sessionStoreMock.setUnreadCount).not.toHaveBeenCalled()
    })

    it('K-61 重复推送同一条消息（sendTime 变化）不重复增加未读', async () => {
      const store = useChatStore()
      sessionStoreMock.getSession.mockReturnValue({ ...activeSession, roomId: 'room-2' } as never)
      globalStoreMock.currentSessionRoomId = 'room-1'

      await store.pushMsg(createMessage('13', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })
      await store.pushMsg(
        { ...createMessage('13', 'room-2'), message: { ...createMessage('13', 'room-2').message, sendTime: 14 } },
        { isActiveChatView: false, activeRoomId: 'room-1' }
      )

      expect(sessionStoreMock.setUnreadCount).toHaveBeenCalledTimes(1)
    })

    it('K-61 系统提示消息不增加未读', async () => {
      const store = useChatStore()
      sessionStoreMock.getSession.mockReturnValueOnce({ ...activeSession, roomId: 'room-2' } as never)
      globalStoreMock.currentSessionRoomId = 'room-1'

      await store.pushMsg(
        {
          ...createMessage('14', 'room-2'),
          message: { ...createMessage('14', 'room-2').message, type: MsgEnum.SYSTEM }
        },
        { isActiveChatView: false, activeRoomId: 'room-1' }
      )

      expect(sessionStoreMock.setUnreadCount).not.toHaveBeenCalled()
    })

    it('K-61 开启回执时以 SDK 未读摘要为准，可向下修正账本偏大值', async () => {
      const sdkUnreadSpy = vi.spyOn(matrixReadStateService, 'getUnreadCountIfReady').mockReturnValueOnce(2)
      const store = useChatStore()
      sessionStoreMock.getSession.mockReturnValueOnce({ ...activeSession, roomId: 'room-2', unreadCount: 3 } as never)
      globalStoreMock.currentSessionRoomId = 'room-1'

      await store.pushMsg(createMessage('15', 'room-2'), { isActiveChatView: false, activeRoomId: 'room-1' })

      expect(sdkUnreadSpy).toHaveBeenCalledWith('room-2')
      expect(sessionStoreMock.setUnreadCount).toHaveBeenCalledWith(
        'room-2',
        2,
        expect.objectContaining({ text: 'message-15', activeTime: expect.any(Number) })
      )
      sdkUnreadSpy.mockRestore()
    })
  })
})
