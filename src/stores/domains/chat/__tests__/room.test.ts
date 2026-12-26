import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MsgEnum } from '@/enums'
import { makeRoomInfo, makeRoomSummary, makeRoomTags } from '@/services/matrix/room/__tests__/fixtures/roomInfo'
import { matrixRoomActionFacade, matrixRoomReadFacade } from '@/services/matrix/room/RoomFacade'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useRoomStore } from '@/stores/domains/chat/room'

const {
  mockReadFacade,
  mockActionFacade,
  mockCreationService,
  mockRealtimeService,
  mockMatrixClientService,
  mockChatStore,
  mockLocationStore
} = vi.hoisted(() => ({
  mockReadFacade: {
    getRoomSummary: vi.fn()
  },
  mockActionFacade: {
    createRoom: vi.fn(),
    leaveRoom: vi.fn()
  },
  mockCreationService: {
    convertRoomToRoomInfo: vi.fn((room: any) => {
      const timeline = room.getLiveTimeline?.()?.getEvents?.() ?? []
      const lastEvent = timeline[timeline.length - 1]
      let lastMessage: string | null = null
      let lastMessageTime: number | null = null
      if (lastEvent) {
        lastMessageTime = lastEvent.getTs?.() ?? null
        const content = lastEvent.getContent?.() ?? {}
        if (content.msgtype === 'm.text' || content.msgtype === 'm.notice') lastMessage = content.body
        else if (content.msgtype === 'm.image') lastMessage = '[图片]'
        else if (content.msgtype === 'm.video') lastMessage = '[视频]'
        else if (content.msgtype === 'm.audio') lastMessage = '[音频]'
        else if (content.msgtype === 'm.file') lastMessage = '[文件]'
        else if (lastEvent.getType?.() === 'm.room.member')
          lastMessage = content.membership === 'join' ? '加入了房间' : '离开了房间'
      }
      const client = mockMatrixClientService.getClient()
      const isEncrypted = client?.isRoomEncrypted?.(room.roomId) ?? false
      return {
        roomId: room.roomId ?? '!room:id',
        name: room.name ?? 'Test Room',
        avatarUrl: room.getMxcAvatarUrl?.() ?? null,
        isDirect: (room.getJoinedMembers?.()?.length ?? 0) <= 2,
        isEncrypted,
        unreadCount: room.getUnreadNotificationCount?.() ?? 0,
        highlightCount: room.getUnreadNotificationCount?.('highlight') ?? 0,
        notificationCount: room.getUnreadNotificationCount?.('notification') ?? 0,
        lastMessage,
        lastMessageTime,
        members: (room.getJoinedMembers?.() ?? []).map((m: any) => ({
          userId: m.userId,
          name: m.name || m.userId,
          avatarUrl: m.getMxcAvatarUrl?.() ?? undefined,
          powerLevel: m.powerLevel
        }))
      }
    }),
    joinRoomAndGetInfo: vi.fn()
  },
  mockRealtimeService: {
    getAllRoomInfos: vi.fn(),
    onTimelineEvent: vi.fn(),
    onRoomNameChange: vi.fn(),
    onRoomAvatarChange: vi.fn(),
    onRoomTopicChange: vi.fn(),
    onRoomMemberChange: vi.fn()
  },
  mockMatrixClientService: {
    getClient: vi.fn(),
    on: vi.fn(),
    off: vi.fn()
  },
  mockChatStore: {
    pushMsg: vi.fn(),
    updateMsg: vi.fn(),
    notifyMessage: vi.fn(),
    checkMsgExist: vi.fn(),
    clearRoomMessages: vi.fn(),
    markLiveFailure: vi.fn(),
    clearLiveFailure: vi.fn(),
    messageMap: {} as Record<string, Record<string, unknown>>
  },
  mockLocationStore: {
    restoreActiveBeacons: vi.fn()
  }
}))

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomReadFacade: {
    ...mockReadFacade,
    getTags: vi.fn()
  },
  matrixRoomActionFacade: {
    ...mockActionFacade,
    setTag: vi.fn(),
    removeTag: vi.fn()
  }
}))

vi.mock('@/services/matrix/room/CreationService', () => ({
  matrixRoomCreationService: mockCreationService
}))

vi.mock('@/services/matrix/room/RealtimeService', () => ({
  matrixRoomRealtimeService: mockRealtimeService
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: mockMatrixClientService
}))

vi.mock('@/stores/domains/chat/matrix', () => ({
  useMatrixStore: vi.fn()
}))

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => mockChatStore
}))

vi.mock('@/stores/domains/chat/location', () => ({
  useLocationStore: () => mockLocationStore
}))

function createMockRoom(
  overrides: Partial<{
    roomId: string
    name: string
    avatarUrl: string | null
    members: Array<{
      userId: string
      name?: string
      powerLevel?: number
      getMxcAvatarUrl?: () => string | undefined
    }>
    counts: { all: number; highlight: number; notification: number }
    isSpace: boolean
    dmInviter?: string
  }> = {}
) {
  const members = overrides.members ?? [
    {
      userId: '@user:server',
      name: 'User',
      powerLevel: 50,
      getMxcAvatarUrl: () => 'mxc://avatar/user'
    }
  ]
  const counts = overrides.counts ?? { all: 1, highlight: 0, notification: 1 }

  return {
    roomId: overrides.roomId ?? '!room:id',
    name: overrides.name ?? 'Test Room',
    getLiveTimeline: vi.fn(() => ({
      getEvents: vi.fn(() => [])
    })),
    getMxcAvatarUrl: vi.fn(() => overrides.avatarUrl ?? 'mxc://room/avatar'),
    getJoinedMembers: vi.fn(() => members),
    getUnreadNotificationCount: vi.fn((kind?: string) => {
      if (kind === 'highlight') return counts.highlight
      if (kind === 'notification') return counts.notification
      return counts.all
    }),
    isSpaceRoom: vi.fn(() => overrides.isSpace ?? false),
    getDMInviter: vi.fn(() => overrides.dmInviter),
    getRoomId: vi.fn(() => overrides.roomId ?? '!room:id')
  }
}

describe('RoomStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    mockLocationStore.restoreActiveBeacons.mockResolvedValue(undefined)
    mockMatrixClientService.getClient.mockReturnValue(null)
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  describe('initial state', () => {
    it('should have empty rooms map initially', () => {
      const store = useRoomStore()
      expect(store.rooms.size).toBe(0)
    })

    it('should have null currentRoomId initially', () => {
      const store = useRoomStore()
      expect(store.currentRoomId).toBeNull()
    })

    it('should not be loading initially', () => {
      const store = useRoomStore()
      expect(store.isLoading).toBe(false)
    })
  })

  describe('roomList', () => {
    it('should return empty array when no rooms', () => {
      const store = useRoomStore()
      expect(store.roomList).toEqual([])
    })
  })

  describe('currentRoom', () => {
    it('should return null when no current room', () => {
      const store = useRoomStore()
      expect(store.currentRoom).toBeNull()
    })
  })

  describe('directRooms', () => {
    it('should return empty array when no rooms', () => {
      const store = useRoomStore()
      expect(store.directRooms).toEqual([])
    })
  })

  describe('groupRooms', () => {
    it('should return empty array when no rooms', () => {
      const store = useRoomStore()
      expect(store.groupRooms).toEqual([])
    })
  })

  describe('setCurrentRoom', () => {
    it('should set current room id', () => {
      const store = useRoomStore()
      store.setCurrentRoom('!room:id')

      expect(store.currentRoomId).toBe('!room:id')
    })

    it('should set current room id to null', () => {
      const store = useRoomStore()
      store.setCurrentRoom('!room:id')
      store.setCurrentRoom(null)

      expect(store.currentRoomId).toBeNull()
    })

    it('进入房间时恢复该房间的活跃位置信标', () => {
      const store = useRoomStore()

      store.setCurrentRoom('!room:id')

      expect(store.currentRoomId).toBe('!room:id')
      expect(mockLocationStore.restoreActiveBeacons).toHaveBeenCalledWith('!room:id', expect.any(Function))
    })

    it('快速切换房间后，旧房间的信标恢复结果应判定为过期（H-10）', () => {
      const store = useRoomStore()
      const staleChecks: Array<() => boolean> = []
      mockLocationStore.restoreActiveBeacons.mockImplementation((_roomId: string, isStale: () => boolean) => {
        staleChecks.push(isStale)
        return Promise.resolve()
      })

      store.setCurrentRoom('!room:a')
      store.setCurrentRoom('!room:b')

      expect(staleChecks).toHaveLength(2)
      // A 的结果已过期（令牌已被 B 递增覆盖 + 当前房间已不是 A）
      expect(staleChecks[0]()).toBe(true)
      // B 仍是最新一次切换，结果可用
      expect(staleChecks[1]()).toBe(false)
    })

    it('切到空房间后，先前在途的信标恢复结果应判定为过期（H-10）', () => {
      const store = useRoomStore()
      const staleChecks: Array<() => boolean> = []
      mockLocationStore.restoreActiveBeacons.mockImplementation((_roomId: string, isStale: () => boolean) => {
        staleChecks.push(isStale)
        return Promise.resolve()
      })

      store.setCurrentRoom('!room:a')
      store.setCurrentRoom(null)

      expect(staleChecks[0]()).toBe(true)
    })

    it('resetState 后，在途的信标恢复结果应判定为过期（H-10）', () => {
      const store = useRoomStore()
      const staleChecks: Array<() => boolean> = []
      mockLocationStore.restoreActiveBeacons.mockImplementation((_roomId: string, isStale: () => boolean) => {
        staleChecks.push(isStale)
        return Promise.resolve()
      })

      store.setCurrentRoom('!room:a')
      store.resetState()

      expect(staleChecks[0]()).toBe(true)
    })
  })

  describe('loadRoomDetails', () => {
    it('should hydrate room detail back to room info when batch loading', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      vi.mocked(matrixRoomReadFacade.getRoomSummary).mockResolvedValueOnce(
        makeRoomSummary({
          roomId: '!room:id',
          topic: 'Topic',
          memberCount: 3,
          joinedCount: 2,
          canonicalAlias: '#room:example.com',
          avatarUrl: 'mxc://avatar',
          isPublic: true
        })
      )

      await store.loadRoomDetails(['!room:id'])

      expect(store.rooms.get('!room:id')?.detail).toEqual({
        roomId: '!room:id',
        topic: 'Topic',
        memberCount: 3,
        joinedCount: 2,
        ownerId: null,
        joinRule: null,
        canonicalAlias: '#room:example.com',
        avatarUrl: 'mxc://avatar',
        createdTs: null,
        isPublic: true
      })
    })

    it('should de-duplicate duplicated room ids in batch loading', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      vi.mocked(matrixRoomReadFacade.getRoomSummary).mockResolvedValueOnce(
        makeRoomSummary({ roomId: '!room:id', memberCount: 1, joinedCount: 1 })
      )

      await store.loadRoomDetails(['!room:id', '!room:id'])

      expect(matrixRoomReadFacade.getRoomSummary).toHaveBeenCalledTimes(1)
    })
  })

  describe('handleIncrementalUpdate', () => {
    it('should sync room summary fields into room info and detail', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Old Name',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: [],
        detail: {
          roomId: '!room:id',
          topic: null,
          memberCount: 3,
          joinedCount: 1,
          ownerId: null,
          joinRule: null,
          canonicalAlias: null,
          avatarUrl: null,
          createdTs: null,
          isPublic: true
        }
      })

      await store.handleIncrementalUpdate('!room:id', {
        notification_count: 5,
        highlight_count: 2,
        summary: {
          name: 'New Name',
          avatar_url: 'mxc://avatar',
          joined_member_count: 8
        }
      })

      expect(store.rooms.get('!room:id')).toMatchObject({
        name: 'New Name',
        avatarUrl: 'mxc://avatar',
        unreadCount: 5,
        highlightCount: 2,
        notificationCount: 5,
        detail: {
          joinedCount: 8
        }
      })
    })

    it('should use the same preview mapping for sliding sync timeline events', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$1',
            type: 'm.room.message',
            sender: '@u:server',
            content: {
              msgtype: 'm.image',
              body: 'photo.jpg'
            },
            origin_server_ts: 123
          }
        ]
      })

      expect(store.rooms.get('!room:id')).toMatchObject({
        lastMessage: '[图片]',
        lastMessageTime: 123
      })
      expect(mockChatStore.pushMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ type: MsgEnum.IMAGE })
        })
      )
    })

    it('should render member events with room preview text', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$2',
            type: 'm.room.member',
            sender: '@u:server',
            content: {
              membership: 'join'
            },
            origin_server_ts: 456
          }
        ]
      })

      expect(store.rooms.get('!room:id')).toMatchObject({
        lastMessage: '加入了房间',
        lastMessageTime: 456
      })
      expect(mockChatStore.pushMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ type: MsgEnum.SYSTEM })
        })
      )
    })

    it('should map voice events to voice messages and audio preview text', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$3',
            type: 'm.room.message',
            sender: '@u:server',
            content: {
              msgtype: 'm.voice',
              body: 'voice.ogg'
            },
            origin_server_ts: 789
          }
        ]
      })

      expect(store.rooms.get('!room:id')).toMatchObject({
        lastMessage: '[音频]',
        lastMessageTime: 789
      })
      expect(mockChatStore.pushMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ type: MsgEnum.VOICE })
        })
      )
    })

    it('should map location messages to location type and parse body', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$loc',
            type: 'm.room.message',
            sender: '@u:server',
            content: {
              msgtype: 'm.location',
              body: '位置: 北京',
              geo_uri: 'geo:39.9042,116.4074',
              'm.location': { uri: 'geo:39.9042,116.4074', description: '北京' },
              'm.ts': 1700000000000
            },
            origin_server_ts: 111
          }
        ]
      })

      expect(store.rooms.get('!room:id')).toMatchObject({
        lastMessage: '[位置]',
        lastMessageTime: 111
      })
      expect(mockChatStore.pushMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({
            type: MsgEnum.LOCATION,
            body: expect.objectContaining({ latitude: '39.9042', longitude: '116.4074', address: '北京' })
          })
        })
      )
    })

    it('should map beacon_info events to beacon type and parse body', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$beacon',
            type: 'm.beacon_info',
            sender: '@u:server',
            content: { description: '共享', timeout: 60000, live: true, 'm.ts': 1700000000000 },
            origin_server_ts: 222
          }
        ]
      })

      expect(store.rooms.get('!room:id')).toMatchObject({
        lastMessage: '[实时位置共享]',
        lastMessageTime: 222
      })
      expect(mockChatStore.pushMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({
            type: MsgEnum.BEACON,
            body: expect.objectContaining({ description: '共享', timeout: 60000, isLive: true })
          })
        })
      )
    })

    it('should not render m.beacon position updates as an independent beacon bubble', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$beacon2',
            type: 'org.matrix.msc3672.beacon',
            sender: '@u:server',
            content: { 'm.location': { uri: 'geo:39.9,116.4' }, 'm.ts': 1700000001000 },
            origin_server_ts: 333
          }
        ]
      })

      // m.beacon 不单独成气泡，但仍应让房间列表预览显示为「实时位置共享」
      expect(mockChatStore.pushMsg).not.toHaveBeenCalled()
      expect(store.rooms.get('!room:id')?.lastMessage).toBe('[实时位置共享]')
    })

    it('should not render m.room.redaction as a standalone bubble', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      await store.handleIncrementalUpdate('!room:id', {
        timeline: [
          {
            event_id: '$redact',
            type: 'm.room.redaction',
            sender: '@u:server',
            content: { redacts: '$target' },
            origin_server_ts: 444
          }
        ]
      })

      // 撤回提示由 RoomEvent.Redaction 驱动目标事件进入撤回态，redaction 事件本身不得再成气泡
      expect(mockChatStore.pushMsg).not.toHaveBeenCalled()
    })
  })

  describe('loadRooms', () => {
    it('should load rooms and prefer sliding sync unread counts', async () => {
      mockRealtimeService.getAllRoomInfos.mockReturnValue([
        {
          roomId: '!room:1',
          name: 'Alpha',
          avatarUrl: 'mxc://room/avatar',
          isDirect: false,
          isEncrypted: true,
          unreadCount: 7,
          highlightCount: 3,
          notificationCount: 7,
          lastMessage: null,
          lastMessageTime: null,
          members: []
        }
      ])
      mockMatrixClientService.getClient.mockReturnValue({} as any)

      const store = useRoomStore()
      await store.loadRooms()

      expect(mockRealtimeService.getAllRoomInfos).toHaveBeenCalled()
      expect(store.rooms.get('!room:1')).toMatchObject({
        roomId: '!room:1',
        name: 'Alpha',
        isEncrypted: true,
        unreadCount: 7,
        highlightCount: 3,
        notificationCount: 7
      })
      expect(store.isLoading).toBe(false)
    })

    it('should not throw when client is not initialized (handled by service)', async () => {
      mockRealtimeService.getAllRoomInfos.mockReturnValue([])
      const store = useRoomStore()

      await expect(store.loadRooms()).resolves.toBe(false)
    })
  })

  describe('room actions', () => {
    it('should create room and store room info', async () => {
      const room = createMockRoom({ roomId: '!new:room', name: 'New Room' })
      vi.mocked(matrixRoomActionFacade.createRoom).mockResolvedValue(room as any)

      const store = useRoomStore()
      const result = await store.createRoom({ name: 'New Room', isEncrypted: true })

      expect(matrixRoomActionFacade.createRoom).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'New Room',
          initial_state: [
            {
              type: 'm.room.encryption',
              state_key: '',
              content: { algorithm: 'm.megolm.v1.aes-sha2' }
            }
          ]
        })
      )
      expect(result.roomId).toBe('!new:room')
      expect(store.rooms.get('!new:room')?.name).toBe('New Room')
    })

    it('should join and leave room', async () => {
      mockCreationService.joinRoomAndGetInfo.mockResolvedValue({
        roomId: '!join:room',
        name: 'Join Room',
        avatarUrl: 'mxc://room/avatar',
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: 'hello',
        lastMessageTime: 1000,
        members: []
      })
      vi.mocked(matrixRoomActionFacade.leaveRoom).mockResolvedValue(undefined)

      const store = useRoomStore()
      await store.joinRoom('!join:room')
      store.setCurrentRoom('!join:room')

      await store.leaveRoom('!join:room')

      expect(store.rooms.has('!join:room')).toBe(false)
      expect(mockChatStore.clearRoomMessages).toHaveBeenCalledWith('!join:room')
      expect(store.currentRoomId).toBeNull()
    })
  })

  describe('cache and listeners', () => {
    it('should cache room detail requests', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      vi.mocked(matrixRoomReadFacade.getRoomSummary).mockResolvedValue({
        roomId: '!room:id',
        topic: 'Topic',
        memberCount: 2,
        joinedCount: 2,
        canonicalAlias: null,
        avatarUrl: null,
        isPublic: false
      } as any)

      const first = store.loadRoomDetail('!room:id')
      const second = store.loadRoomDetail('!room:id')
      const [detail1, detail2] = await Promise.all([first, second])

      expect(matrixRoomReadFacade.getRoomSummary).toHaveBeenCalledTimes(1)
      expect(detail1).toEqual(detail2)
      expect(store.getCacheStats().size).toBe(1)
    })

    it('should clear cache and expose stats', async () => {
      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Room',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })
      vi.mocked(matrixRoomReadFacade.getRoomSummary).mockResolvedValue({
        roomId: '!room:id',
        topic: null,
        memberCount: 1,
        joinedCount: 1,
        canonicalAlias: null,
        avatarUrl: null,
        isPublic: false
      } as any)

      await store.loadRoomDetail('!room:id')
      expect(store.getCacheStats()).toEqual({ size: 1, keys: ['!room:id'] })

      store.clearRoomDetailCache('!room:id')
      expect(store.getCacheStats()).toEqual({ size: 0, keys: [] })
    })

    it('should react to room event listeners', () => {
      const callbacks: Record<string, (...args: any[]) => void> = {}
      const matrixClientCallbacks: Record<string, (...args: any[]) => void> = {}

      ;(mockRealtimeService.onTimelineEvent as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.timeline = cb
      })
      ;(mockRealtimeService.onRoomNameChange as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.name = cb
      })
      ;(mockMatrixClientService.on as any).mockImplementation((event: string, cb: (...args: any[]) => void) => {
        matrixClientCallbacks[event] = cb
      })

      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Before',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: false,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      store.setupEventListeners()

      callbacks.timeline?.({
        roomId: '!room:id',
        eventType: 'm.room.message',
        roomInfo: {
          roomId: '!room:id',
          name: 'Before',
          avatarUrl: null,
          isDirect: false,
          isEncrypted: false,
          unreadCount: 0,
          highlightCount: 0,
          notificationCount: 0,
          lastMessage: 'hello',
          lastMessageTime: 2000,
          members: []
        },
        message: {
          fromUser: { uid: '@user:server', username: '@user:server', avatar: '' },
          message: {
            id: '$new',
            roomId: '!room:id',
            type: MsgEnum.TEXT,
            body: { content: 'hello' },
            sendTime: 2000,
            messageMarks: {},
            status: 1
          },
          sendTime: 2000
        }
      })

      callbacks.name?.('!room:id', 'After')

      expect(mockChatStore.pushMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ id: '$new' })
        })
      )
      expect(store.rooms.get('!room:id')).toMatchObject({
        name: 'After'
      })

      mockChatStore.checkMsgExist.mockReturnValue(true)
      mockCreationService.convertRoomToRoomInfo.mockReturnValueOnce(
        makeRoomInfo({
          roomId: '!room:id',
          name: 'After',
          isEncrypted: true,
          lastMessage: 'decrypted hello',
          lastMessageTime: 3000
        })
      )

      matrixClientCallbacks['eventDecrypted']?.({
        event: {
          getId: () => '$new',
          getRoomId: () => '!room:id',
          getSender: () => '@user:server',
          getTs: () => 3000,
          getType: () => 'm.room.encrypted',
          getContent: () => ({ body: 'decrypted hello' }),
          isRedacted: () => false
        },
        room: {
          roomId: '!room:id',
          getMember: () => null
        }
      })

      expect(mockChatStore.updateMsg).toHaveBeenCalledWith({
        msgId: '$new',
        roomId: '!room:id',
        status: 'success',
        body: { content: 'decrypted hello', hasEncryption: true },
        // 解密成功回填：同步真实类型并清除解密失败标记（UI-P2-05）
        type: MsgEnum.TEXT,
        isBadEncrypted: false,
        // 阅后即焚元数据随解密回填一并透传（P-29）
        burnAfterRead: false,
        burnRemainingSeconds: undefined
      })
    })

    it('should sync room metadata changes into group info cache', () => {
      const callbacks: Record<string, (...args: any[]) => void> = {}
      ;(mockRealtimeService.onRoomNameChange as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.name = cb
      })
      ;(mockRealtimeService.onRoomAvatarChange as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.avatar = cb
      })
      ;(mockRealtimeService.onRoomTopicChange as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.topic = cb
      })

      const store = useRoomStore()
      const groupStore = useGroupStore()
      store.rooms.set('!room:id', makeRoomInfo({ roomId: '!room:id', name: 'Before' }))
      groupStore.groupInfoMap['!room:id'] = {
        roomId: '!room:id',
        name: 'Before',
        groupName: 'Before',
        avatarUrl: null,
        avatar: '',
        topic: '旧话题',
        memberCount: 1,
        memberNum: 1,
        isEncrypted: false,
        isPublic: false,
        creator: null,
        roleId: 0,
        account: '',
        myName: '',
        allowScanEnter: false
      }

      store.setupEventListeners()

      callbacks.name?.('!room:id', 'After')
      callbacks.avatar?.('!room:id', 'mxc://new/avatar')
      callbacks.topic?.('!room:id', '新话题')

      expect(store.rooms.get('!room:id')?.name).toBe('After')
      expect(groupStore.groupInfoMap['!room:id']).toMatchObject({
        name: 'After',
        groupName: 'After',
        avatar: 'mxc://new/avatar',
        avatarUrl: 'mxc://new/avatar',
        topic: '新话题'
      })
    })

    it('should notify after a decrypted placeholder gets its body backfilled', () => {
      const matrixClientCallbacks: Record<string, (...args: any[]) => void> = {}

      ;(mockMatrixClientService.on as any).mockImplementation((event: string, cb: (...args: any[]) => void) => {
        matrixClientCallbacks[event] = cb
      })

      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Encrypted',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: true,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      store.setupEventListeners()
      mockChatStore.checkMsgExist.mockReturnValue(true)
      // 加密占位消息：正文为空字符串，解密前无法命中提及/关键词决策
      mockChatStore.messageMap = {
        '!room:id': {
          $placeholder: {
            message: { id: '$placeholder', body: '', isBadEncrypted: false }
          }
        }
      }

      matrixClientCallbacks['eventDecrypted']?.({
        event: {
          getId: () => '$placeholder',
          getRoomId: () => '!room:id',
          getSender: () => '@user:server',
          getTs: () => 4000,
          getType: () => 'm.room.encrypted',
          getContent: () => ({ msgtype: 'm.text', body: '@me decrypted hello', at: ['@me:server'] }),
          isRedacted: () => false
        },
        room: {
          roomId: '!room:id',
          getMember: () => null
        }
      })

      expect(mockChatStore.updateMsg).toHaveBeenCalled()
      expect(mockChatStore.notifyMessage).toHaveBeenCalledWith('$placeholder', '!room:id')
    })

    it('should not re-notify when decryption event arrives for a message with renderable body', () => {
      const matrixClientCallbacks: Record<string, (...args: any[]) => void> = {}

      ;(mockMatrixClientService.on as any).mockImplementation((event: string, cb: (...args: any[]) => void) => {
        matrixClientCallbacks[event] = cb
      })

      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Encrypted',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: true,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      store.setupEventListeners()
      mockChatStore.checkMsgExist.mockReturnValue(true)
      mockChatStore.messageMap = {
        '!room:id': {
          $ready: {
            message: {
              id: '$ready',
              body: { content: 'already decrypted', hasEncryption: true },
              isBadEncrypted: false
            }
          }
        }
      }

      matrixClientCallbacks['eventDecrypted']?.({
        event: {
          getId: () => '$ready',
          getRoomId: () => '!room:id',
          getSender: () => '@user:server',
          getTs: () => 4000,
          getType: () => 'm.room.encrypted',
          getContent: () => ({ msgtype: 'm.text', body: 'already decrypted', at: ['@me:server'] }),
          isRedacted: () => false
        },
        room: {
          roomId: '!room:id',
          getMember: () => null
        }
      })

      expect(mockChatStore.updateMsg).toHaveBeenCalled()
      expect(mockChatStore.notifyMessage).not.toHaveBeenCalled()
    })

    it('should update existing encrypted placeholder when the same event arrives as decrypted room message', () => {
      const callbacks: Record<string, (...args: any[]) => void> = {}

      ;(mockRealtimeService.onTimelineEvent as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.timeline = cb
      })

      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Before',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: true,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      store.setupEventListeners()
      mockChatStore.checkMsgExist.mockReturnValue(true)

      callbacks.timeline?.({
        roomId: '!room:id',
        eventType: 'm.room.message',
        roomInfo: {
          roomId: '!room:id',
          name: 'Before',
          avatarUrl: null,
          isDirect: false,
          isEncrypted: true,
          unreadCount: 0,
          highlightCount: 0,
          notificationCount: 0,
          lastMessage: 'hello decrypted',
          lastMessageTime: 2000,
          members: []
        },
        message: {
          fromUser: { uid: '@user:server', username: '@user:server', avatar: '' },
          message: {
            id: '$same',
            roomId: '!room:id',
            type: MsgEnum.TEXT,
            body: { body: 'hello decrypted' },
            sendTime: 2000,
            messageMarks: {},
            status: 'success'
          },
          sendTime: 2000
        }
      })

      expect(mockChatStore.updateMsg).toHaveBeenCalledWith({
        msgId: '$same',
        roomId: '!room:id',
        status: 'success',
        body: { body: 'hello decrypted' },
        burnAfterRead: undefined,
        burnRemainingSeconds: undefined,
        isBadEncrypted: false
      })
      expect(mockChatStore.pushMsg).not.toHaveBeenCalled()
    })

    it('backfills isBadEncrypted when an existing placeholder arrives as m.bad.encrypted (K-52)', () => {
      const callbacks: Record<string, (...args: any[]) => void> = {}

      ;(mockRealtimeService.onTimelineEvent as any).mockImplementation((cb: (...args: any[]) => void) => {
        callbacks.timeline = cb
      })

      const store = useRoomStore()
      store.rooms.set('!room:id', {
        roomId: '!room:id',
        name: 'Before',
        avatarUrl: null,
        isDirect: false,
        isEncrypted: true,
        unreadCount: 0,
        highlightCount: 0,
        notificationCount: 0,
        lastMessage: null,
        lastMessageTime: null,
        members: []
      })

      store.setupEventListeners()
      mockChatStore.checkMsgExist.mockReturnValue(true)

      callbacks.timeline?.({
        roomId: '!room:id',
        eventType: 'm.room.message',
        roomInfo: {
          roomId: '!room:id',
          name: 'Before',
          avatarUrl: null,
          isDirect: false,
          isEncrypted: true,
          unreadCount: 0,
          highlightCount: 0,
          notificationCount: 0,
          lastMessage: '** Unable to decrypt **',
          lastMessageTime: 2000,
          members: []
        },
        message: {
          fromUser: { uid: '@user:server', username: '@user:server', avatar: '' },
          message: {
            id: '$utd',
            roomId: '!room:id',
            type: MsgEnum.TEXT,
            body: { content: '** Unable to decrypt **', hasEncryption: true },
            sendTime: 2000,
            messageMarks: {},
            status: 'success',
            isBadEncrypted: true
          },
          sendTime: 2000
        }
      })

      expect(mockChatStore.updateMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          msgId: '$utd',
          roomId: '!room:id',
          isBadEncrypted: true
        })
      )
      expect(mockChatStore.pushMsg).not.toHaveBeenCalled()
    })
  })

  describe('tagsByRoom slice', () => {
    let tagsServiceMock: {
      getTags: ReturnType<typeof vi.fn>
      setTag: ReturnType<typeof vi.fn>
      removeTag: ReturnType<typeof vi.fn>
    }

    beforeEach(async () => {
      const roomFacade = await import('@/services/matrix/room/RoomFacade')
      tagsServiceMock = {
        getTags: vi.mocked(roomFacade.matrixRoomReadFacade.getTags),
        setTag: vi.mocked(roomFacade.matrixRoomActionFacade.setTag),
        removeTag: vi.mocked(roomFacade.matrixRoomActionFacade.removeTag)
      }
      tagsServiceMock.getTags.mockReset()
      tagsServiceMock.setTag.mockReset()
      tagsServiceMock.removeTag.mockReset()
    })

    it('starts with empty tagsByRoom map', () => {
      const store = useRoomStore()
      expect(store.tagsByRoom).toEqual({})
      expect(store.getTagsForRoom('!a:s')).toEqual({})
      expect(store.hasTag('!a:s', 'm.favourite')).toBe(false)
    })

    it('refreshRoomTags pulls and stores tags', async () => {
      vi.mocked(tagsServiceMock.getTags).mockResolvedValueOnce(makeRoomTags({ 'm.favourite': { order: 0 } }))
      const store = useRoomStore()

      const tags = await store.refreshRoomTags('!r:s')

      expect(tags).toEqual(makeRoomTags({ 'm.favourite': { order: 0 } }))
      expect(store.hasTag('!r:s', 'm.favourite')).toBe(true)
    })

    it('addRoomTag updates optimistically and persists', async () => {
      vi.mocked(tagsServiceMock.setTag).mockResolvedValueOnce(undefined)
      const store = useRoomStore()

      await store.addRoomTag('!r:s', 'm.favourite', 0)

      expect(store.getTagsForRoom('!r:s')).toEqual({ 'm.favourite': { order: 0 } })
      expect(tagsServiceMock.setTag).toHaveBeenCalledWith('!r:s', 'm.favourite', 0)
    })

    it('addRoomTag rolls back on failure', async () => {
      vi.mocked(tagsServiceMock.setTag).mockRejectedValueOnce(new Error('boom'))
      const store = useRoomStore()

      await expect(store.addRoomTag('!r:s', 'm.favourite')).rejects.toThrow('boom')
      expect(store.hasTag('!r:s', 'm.favourite')).toBe(false)
    })

    it('removeRoomTag deletes only the requested tag', async () => {
      vi.mocked(tagsServiceMock.setTag).mockResolvedValue(undefined)
      vi.mocked(tagsServiceMock.removeTag).mockResolvedValueOnce(undefined)
      const store = useRoomStore()

      await store.addRoomTag('!r:s', 'm.favourite')
      await store.addRoomTag('!r:s', 'm.lowpriority')
      await store.removeRoomTag('!r:s', 'm.favourite')

      expect(store.hasTag('!r:s', 'm.favourite')).toBe(false)
      expect(store.hasTag('!r:s', 'm.lowpriority')).toBe(true)
    })

    it('removeRoomTag rolls back on failure', async () => {
      vi.mocked(tagsServiceMock.setTag).mockResolvedValueOnce(undefined)
      vi.mocked(tagsServiceMock.removeTag).mockRejectedValueOnce(new Error('boom'))
      const store = useRoomStore()
      await store.addRoomTag('!r:s', 'm.favourite')

      await expect(store.removeRoomTag('!r:s', 'm.favourite')).rejects.toThrow('boom')
      expect(store.hasTag('!r:s', 'm.favourite')).toBe(true)
    })
  })
})
