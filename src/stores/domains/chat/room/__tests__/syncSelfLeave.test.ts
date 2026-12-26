import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { MittEnum } from '@/enums'
import { createRoomSync } from '../sync'

type MemberCallback = (roomId: string, roomInfo: Record<string, unknown>) => void

const {
  onRoomMemberChangeMock,
  emitMock,
  clearRoomMessagesMock,
  removeSessionMock,
  updateCurrentSessionRoomIdMock,
  removeRoomMock,
  getRoomMock,
  getUserIdMock,
  roomMock,
  globalState
} = vi.hoisted(() => ({
  onRoomMemberChangeMock: vi.fn(),
  emitMock: vi.fn(),
  clearRoomMessagesMock: vi.fn(),
  removeSessionMock: vi.fn(),
  updateCurrentSessionRoomIdMock: vi.fn(),
  removeRoomMock: vi.fn(),
  getRoomMock: vi.fn(),
  getUserIdMock: vi.fn(),
  roomMock: {
    updateMyMembership: vi.fn(),
    getMember: vi.fn()
  },
  globalState: {
    currentSessionRoomId: '!kicked:e'
  }
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    on: vi.fn(),
    emit: emitMock
  }
}))

vi.mock('@/services/matrix/room/RealtimeService', () => ({
  matrixRoomRealtimeService: {
    onTimelineEvent: vi.fn(),
    onRoomNameChange: vi.fn(),
    onRoomAvatarChange: vi.fn(),
    onRoomTopicChange: vi.fn(),
    onRoomMemberChange: onRoomMemberChangeMock
  }
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    on: vi.fn(),
    getClient: () => ({
      getUserId: getUserIdMock,
      getRoom: getRoomMock,
      store: { removeRoom: removeRoomMock }
    })
  }
}))

vi.mock('@/services/matrix/MatrixEventService', () => ({
  matrixEventService: {
    convertEventToMessage: vi.fn()
  }
}))

vi.mock('@/services/matrix/room/CreationService', () => ({
  matrixRoomCreationService: {
    convertRoomToRoomInfo: vi.fn((room: { roomId: string }) => ({ roomId: room.roomId }))
  }
}))

vi.mock('@/services/matrix/sync/MatrixSlidingSyncService', () => ({
  default: {
    initialize: vi.fn(async () => undefined),
    registerCallbacks: vi.fn()
  }
}))

vi.mock('@/services/matrix/messaging/MatrixMessageAdapter', () => ({
  default: {
    convertMatrixContent: vi.fn(() => ({}))
  }
}))

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => ({
    checkMsgExist: vi.fn(() => false),
    updateMsg: vi.fn(),
    pushMsg: vi.fn(),
    updateRecallMsg: vi.fn(),
    markLiveFailure: vi.fn(),
    clearLiveFailure: vi.fn(),
    clearRoomMessages: clearRoomMessagesMock
  })
}))

vi.mock('@/stores/domains/chat/chat/session', () => ({
  useSessionStore: () => ({
    updateSession: vi.fn(),
    removeSession: removeSessionMock,
    sessionList: [{ roomId: '!next:e' }]
  })
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => ({
    currentSessionRoomId: globalState.currentSessionRoomId,
    updateCurrentSessionRoomId: updateCurrentSessionRoomIdMock
  })
}))

const createSync = (rooms: Map<string, { roomId: string }>) =>
  createRoomSync({
    rooms: shallowRef(rooms) as never,
    updateRoom: vi.fn(),
    loadRooms: vi.fn(async () => true),
    scheduleTagsRefresh: vi.fn(),
    batchRefreshTags: vi.fn(async () => undefined)
  })

const getMemberHandler = (): MemberCallback => onRoomMemberChangeMock.mock.calls[0][0]

describe('room sync 当前用户离开房间处理', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    globalState.currentSessionRoomId = '!kicked:e'
    getUserIdMock.mockReturnValue('@me:e')
    getRoomMock.mockReturnValue(roomMock)
  })

  it('被踢出当前会话时清理 SDK/房间/会话并切换到下一个会话', async () => {
    roomMock.getMember.mockReturnValue({ membership: 'leave' })
    const rooms = new Map([
      ['!kicked:e', { roomId: '!kicked:e' }],
      ['!next:e', { roomId: '!next:e' }]
    ])
    const sync = createSync(rooms)
    await sync.setupEventListeners()

    getMemberHandler()('!kicked:e', { roomId: '!kicked:e' })

    expect(roomMock.updateMyMembership).toHaveBeenCalledWith('leave')
    expect(removeRoomMock).toHaveBeenCalledWith('!kicked:e')
    expect(rooms.has('!kicked:e')).toBe(false)
    expect(clearRoomMessagesMock).toHaveBeenCalledWith('!kicked:e')
    expect(removeSessionMock).toHaveBeenCalledWith('!kicked:e')
    expect(updateCurrentSessionRoomIdMock).toHaveBeenCalledWith('!next:e')
    expect(emitMock).toHaveBeenCalledWith(MittEnum.DELETE_SESSION, '!kicked:e')
  })

  it('被封禁的非当前会话只移除会话与房间，不切换当前会话', async () => {
    globalState.currentSessionRoomId = '!current:e'
    roomMock.getMember.mockReturnValue({ membership: 'ban' })
    const rooms = new Map([
      ['!banned:e', { roomId: '!banned:e' }],
      ['!current:e', { roomId: '!current:e' }]
    ])
    const sync = createSync(rooms)
    await sync.setupEventListeners()

    getMemberHandler()('!banned:e', { roomId: '!banned:e' })

    expect(roomMock.updateMyMembership).toHaveBeenCalledWith('ban')
    expect(removeSessionMock).toHaveBeenCalledWith('!banned:e')
    expect(updateCurrentSessionRoomIdMock).not.toHaveBeenCalled()
    expect(emitMock).not.toHaveBeenCalled()
  })

  it('其他成员变更且当前用户仍为 join 时正常更新房间信息', async () => {
    roomMock.getMember.mockReturnValue({ membership: 'join' })
    const rooms = new Map([['!r:e', { roomId: '!r:e' }]])
    const sync = createSync(rooms)
    await sync.setupEventListeners()

    getMemberHandler()('!r:e', { roomId: '!r:e' })

    expect(rooms.has('!r:e')).toBe(true)
    expect(removeSessionMock).not.toHaveBeenCalled()
    expect(removeRoomMock).not.toHaveBeenCalled()
  })
})
