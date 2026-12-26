import type { MatrixClient } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../MatrixClientService'
import { matrixSearchService } from '../MatrixSearchService'
import { matrixWorkerHost } from '../MatrixWorkerHost'

vi.spyOn(matrixClientService, 'getClient')

// 阻断真实 MatrixClientService 的传递依赖加载 matrix-js-sdk
// （主项目 node_modules 缺少 @babel/runtime/loglevel，本地 SDK 构建产物无法解析，
//  参见 ChatSidebar.test.ts 同类说明）。getClient 以 vi.fn 提供给 spyOn/mockReturnValue。
vi.mock('../MatrixClientService', () => ({
  matrixClientService: {
    getClient: vi.fn()
  }
}))

vi.mock('../MatrixWorkerHost', () => ({
  matrixWorkerHost: {
    isStarted: false,
    querySearchIndex: vi.fn()
  }
}))

const { privateRoomIds } = vi.hoisted(() => ({ privateRoomIds: new Set<string>() }))
vi.mock('../privateChat/privateRoomRegistry', () => ({
  isPrivateRoom: (roomId: string | undefined | null) => typeof roomId === 'string' && privateRoomIds.has(roomId)
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
}))

describe('MatrixSearchService', () => {
  let mockClient: Partial<MatrixClient>
  let searchMgr: {
    searchMessageText: ReturnType<typeof vi.fn>
    searchUserDirectory: ReturnType<typeof vi.fn>
  }
  let roomMgr: {
    searchRooms: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    searchMgr = {
      searchMessageText: vi.fn(),
      searchUserDirectory: vi.fn()
    }
    roomMgr = {
      searchRooms: vi.fn()
    }
    mockClient = {
      getSearchManager: vi.fn(() => searchMgr as unknown as ReturnType<NonNullable<MatrixClient['getSearchManager']>>),
      getRoomManager: vi.fn(() => roomMgr as unknown as ReturnType<NonNullable<MatrixClient['getRoomManager']>>),
      getUserId: vi.fn(() => '@user:example.com'),
      getRooms: vi.fn(() => []),
      getRoom: vi.fn(),
      publicRooms: vi.fn()
    }

    vi.mocked(matrixClientService.getClient).mockReset()
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as MatrixClient)
    vi.mocked(matrixWorkerHost.querySearchIndex).mockReset()
    vi.mocked(matrixWorkerHost.querySearchIndex).mockResolvedValue({ messages: [] })
    vi.mocked(matrixWorkerHost, true).isStarted = false
    privateRoomIds.clear()
  })

  describe('searchMessages via SearchManager', () => {
    it('F6: 全局消息搜索排除私密房间，指定 roomId 的房间内搜索不过滤', () => {
      privateRoomIds.add('!private:example.com')
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: {
          room_events: {
            results: [
              {
                result: {
                  room_id: '!private:example.com',
                  event_id: '$secret',
                  sender: '@user:example.com',
                  content: { body: 'secret', msgtype: 'm.text' },
                  origin_server_ts: 1
                }
              },
              {
                result: {
                  room_id: '!public:example.com',
                  event_id: '$public',
                  sender: '@user:example.com',
                  content: { body: 'public', msgtype: 'm.text' },
                  origin_server_ts: 2
                }
              }
            ],
            count: 2
          }
        }
      })

      return Promise.all([
        matrixSearchService.searchMessages('secret').then((results) => {
          expect(results.map((item) => item.roomId)).toEqual(['!public:example.com'])
        }),
        matrixSearchService.searchMessages('secret', { roomId: '!private:example.com' }).then((results) => {
          expect(results.map((item) => item.roomId)).toEqual(['!private:example.com', '!public:example.com'])
        })
      ])
    })

    it('should search messages via getSearchManager().searchMessageText', async () => {
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: {
          room_events: {
            results: [
              {
                result: {
                  room_id: '!room:example.com',
                  event_id: '$event_1',
                  sender: '@user:example.com',
                  content: { body: 'hello world', msgtype: 'm.text' },
                  origin_server_ts: 1234567890
                }
              }
            ],
            count: 1
          }
        }
      })

      const results = await matrixSearchService.searchMessages('hello')

      expect(searchMgr.searchMessageText).toHaveBeenCalledWith(
        expect.objectContaining({
          term: 'hello'
        })
      )
      expect(results.length).toBeGreaterThan(0)
    })

    it('should pass room_id when searching within a specific room', async () => {
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: { room_events: { results: [], count: 0 } }
      })

      await matrixSearchService.searchMessages('test', { roomId: '!room:example.com' })

      expect(searchMgr.searchMessageText).toHaveBeenCalledWith(
        expect.objectContaining({
          term: 'test',
          room_id: '!room:example.com'
        })
      )
    })

    it('should throw when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixSearchService.searchMessages('test')).rejects.toThrow()
    })

    it('should return empty array when no results', async () => {
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: { room_events: { results: [], count: 0 } }
      })

      const results = await matrixSearchService.searchMessages('nonexistent')
      expect(results).toEqual([])
    })

    it('should use worker search when source is local and worker is started', async () => {
      vi.mocked(matrixWorkerHost, true).isStarted = true
      vi.mocked(matrixWorkerHost.querySearchIndex).mockResolvedValue({
        messages: [
          {
            eventId: '$local_1',
            roomId: '!room:example.com',
            sender: '@user:example.com',
            timestamp: 1234567890,
            preview: 'hello from worker',
            score: 100
          }
        ]
      })

      const results = await matrixSearchService.searchMessages('hello', { source: 'local' })

      expect(matrixWorkerHost.querySearchIndex).toHaveBeenCalledWith(
        expect.objectContaining({
          term: 'hello',
          scope: 'messages'
        })
      )
      expect(searchMgr.searchMessageText).not.toHaveBeenCalled()
      expect(results[0]?.eventId).toBe('$local_1')
      expect(results[0]?.content.body).toBe('hello from worker')
    })

    it('should fall back to SearchManager when hybrid search misses locally', async () => {
      vi.mocked(matrixWorkerHost, true).isStarted = true
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: {
          room_events: {
            results: [
              {
                result: {
                  room_id: '!room:example.com',
                  event_id: '$remote_1',
                  sender: '@user:example.com',
                  content: { body: 'hello remote', msgtype: 'm.text' },
                  origin_server_ts: 1234567890
                }
              }
            ],
            count: 1
          }
        }
      })

      const results = await matrixSearchService.searchMessages('hello', { source: 'hybrid' })

      expect(matrixWorkerHost.querySearchIndex).toHaveBeenCalled()
      expect(searchMgr.searchMessageText).toHaveBeenCalled()
      expect(results[0]?.eventId).toBe('$remote_1')
    })
  })

  describe('searchRoomMessages', () => {
    it('returns results, count and highlights for a non-empty query', async () => {
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: {
          room_events: {
            results: [
              {
                result: {
                  room_id: '!room:example.com',
                  event_id: '$event_1',
                  sender: '@alice:example.com',
                  content: { body: 'hello world', msgtype: 'm.text' },
                  origin_server_ts: 1234567890
                }
              }
            ],
            count: 1,
            highlights: ['hello']
          }
        }
      })

      const res = await matrixSearchService.searchRoomMessages('!room:example.com', 'hello')

      expect(searchMgr.searchMessageText).toHaveBeenCalledWith(
        expect.objectContaining({
          term: 'hello',
          room_id: '!room:example.com'
        })
      )
      expect(res.results.length).toBe(1)
      expect(res.results[0]?.eventId).toBe('$event_1')
      expect(res.results[0]?.sender).toBe('@alice:example.com')
      expect(res.results[0]?.timestamp).toBe(1234567890)
      expect(res.count).toBe(1)
      expect(res.highlights).toEqual(['hello'])
    })

    it('prefers local worker index results and skips remote search', async () => {
      vi.mocked(matrixWorkerHost, true).isStarted = true
      vi.mocked(matrixWorkerHost.querySearchIndex).mockResolvedValue({
        messages: [
          {
            eventId: '$local_1',
            roomId: '!room:example.com',
            sender: '@alice:example.com',
            timestamp: 123,
            preview: 'hello world',
            score: 100
          }
        ]
      })

      const res = await matrixSearchService.searchRoomMessages('!room:example.com', 'hello')

      expect(matrixWorkerHost.querySearchIndex).toHaveBeenCalledWith(
        expect.objectContaining({ term: 'hello', scope: 'messages', roomId: '!room:example.com' })
      )
      expect(searchMgr.searchMessageText).not.toHaveBeenCalled()
      expect(res.results.length).toBe(1)
      expect(res.results[0]?.eventId).toBe('$local_1')
      expect(res.count).toBe(1)
      expect(res.highlights).toEqual(['hello'])
    })

    it('falls back to remote search when local index has no hits', async () => {
      vi.mocked(matrixWorkerHost, true).isStarted = true
      vi.mocked(matrixWorkerHost.querySearchIndex).mockResolvedValue({ messages: [] })
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: {
          room_events: {
            results: [
              {
                result: {
                  room_id: '!room:example.com',
                  event_id: '$remote_1',
                  sender: '@alice:example.com',
                  content: { body: 'hello world', msgtype: 'm.text' },
                  origin_server_ts: 1
                }
              }
            ],
            count: 1,
            highlights: ['hello']
          }
        }
      })

      const res = await matrixSearchService.searchRoomMessages('!room:example.com', 'hello')

      expect(searchMgr.searchMessageText).toHaveBeenCalled()
      expect(res.results[0]?.eventId).toBe('$remote_1')
    })

    it('falls back to decrypted room timeline when local index and server have no hits (D-05)', async () => {
      vi.mocked(matrixWorkerHost, true).isStarted = true
      vi.mocked(matrixWorkerHost.querySearchIndex).mockResolvedValue({ messages: [] })
      const makeEvent = (id: string, body: string, opts: { ts?: number; redacted?: boolean } = {}) => ({
        getType: () => 'm.room.message',
        getContent: () => ({ msgtype: 'm.text', body }),
        getId: () => id,
        getSender: () => '@alice:example.com',
        getTs: () => opts.ts ?? 1,
        isRedacted: () => opts.redacted ?? false
      })
      vi.mocked(mockClient.getRoom!).mockReturnValue({
        getLiveTimeline: () => ({
          getEvents: () => [
            makeEvent('$hit', '后台通知 T15R3-0-03 明文', { ts: 20 }),
            makeEvent('$redacted', '后台通知 已撤回', { ts: 30, redacted: true }),
            makeEvent('$miss', '别的消息', { ts: 40 })
          ]
        })
      } as never)

      const res = await matrixSearchService.searchRoomMessages('!room:example.com', '后台通知')

      expect(res.results.map((r) => r.eventId)).toEqual(['$hit'])
      expect(res.count).toBe(1)
      expect(res.highlights).toEqual(['后台通知'])
      expect(searchMgr.searchMessageText).not.toHaveBeenCalled()
    })

    it('returns empty results for blank query without calling SearchManager', async () => {
      const res = await matrixSearchService.searchRoomMessages('!room:example.com', '   ')

      expect(searchMgr.searchMessageText).not.toHaveBeenCalled()
      expect(res.results).toEqual([])
      expect(res.count).toBe(0)
      expect(res.highlights).toEqual([])
    })

    it('throws when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixSearchService.searchRoomMessages('!room:example.com', 'hello')).rejects.toThrow()
    })

    it('propagates errors from SearchManager', async () => {
      searchMgr.searchMessageText.mockRejectedValue(new Error('network down'))

      await expect(matrixSearchService.searchRoomMessages('!room:example.com', 'hello')).rejects.toThrow('network down')
    })

    it('defaults count/highlights when omitted by server', async () => {
      searchMgr.searchMessageText.mockResolvedValue({
        search_categories: {
          room_events: {
            results: [
              {
                result: {
                  room_id: '!room:example.com',
                  event_id: '$event_2',
                  sender: '@bob:example.com',
                  content: { body: 'hi', msgtype: 'm.text' },
                  origin_server_ts: 1
                }
              }
            ]
          }
        }
      })

      const res = await matrixSearchService.searchRoomMessages('!room:example.com', 'hi')

      expect(res.results.length).toBe(1)
      expect(res.count).toBe(1)
      expect(res.highlights).toEqual([])
    })
  })

  describe('F6 私密房间搜索隐藏', () => {
    it('searchRooms 服务端与本地回退路径都排除私密房间', async () => {
      privateRoomIds.add('!private:example.com')
      const publicRoom = {
        roomId: '!public:example.com',
        name: 'Public Room',
        getMxcAvatarUrl: () => null,
        getJoinedMemberCount: () => 2,
        getJoinedMembers: () => [],
        getMember: () => null,
        isSpaceRoom: () => false
      }
      const privateRoom = {
        ...publicRoom,
        roomId: '!private:example.com',
        name: 'Private Room'
      }
      mockClient.getRoom = vi.fn((id: string) => (id === '!private:example.com' ? privateRoom : publicRoom)) as never
      roomMgr.searchRooms.mockResolvedValue({
        results: [
          { room_id: '!private:example.com', name: 'Private Room', num_joined_members: 2 },
          { room_id: '!public:example.com', name: 'Public Room', num_joined_members: 2 }
        ]
      })

      const serverResults = await matrixSearchService.searchRooms('room')
      expect(serverResults.map((item) => item.roomId)).toEqual(['!public:example.com'])

      roomMgr.searchRooms.mockRejectedValue(new Error('boom'))
      mockClient.getRooms = vi.fn(() => [privateRoom, publicRoom]) as never
      const localResults = await matrixSearchService.searchRooms('room')
      expect(localResults.map((item) => item.roomId)).toEqual(['!public:example.com'])
    })
  })

  describe('searchUsers via SearchManager', () => {
    it('should throw when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixSearchService.searchUsers('test')).rejects.toThrow()
    })

    it('calls getSearchManager().searchUserDirectory and maps results', async () => {
      searchMgr.searchUserDirectory.mockResolvedValue({
        results: [{ user_id: '@alice:hs', display_name: 'Alice', avatar_url: 'mxc://hs/a' }],
        limited: false
      })

      const results = await matrixSearchService.searchUsers('alice', 10)

      expect(searchMgr.searchUserDirectory).toHaveBeenCalledWith({ term: 'alice', limit: 10 })
      expect(results).toEqual([
        {
          userId: '@alice:hs',
          displayName: 'Alice',
          avatarUrl: 'mxc://hs/a'
        }
      ])
    })

    it('returns empty array on M_UNAUTHORIZED/M_FORBIDDEN instead of throwing', async () => {
      searchMgr.searchUserDirectory.mockRejectedValue(new Error('M_FORBIDDEN'))

      const results = await matrixSearchService.searchUsers('test')
      expect(results).toEqual([])
    })

    it('rethrows non-auth errors', async () => {
      searchMgr.searchUserDirectory.mockRejectedValue(new Error('network down'))

      await expect(matrixSearchService.searchUsers('test')).rejects.toThrow('network down')
    })
  })

  describe('searchRooms via RoomManager', () => {
    const localRoom = {
      roomId: '!local:example.com',
      name: 'Local Room',
      getMember: vi.fn(() => ({ membership: 'join' })),
      getMxcAvatarUrl: vi.fn(() => 'mxc://hs/local'),
      getJoinedMemberCount: vi.fn(() => 3),
      isSpaceRoom: vi.fn(() => false),
      getDMInviter: vi.fn(() => undefined),
      getJoinedMembers: vi.fn(() => [{ userId: '@user:example.com' }, { userId: '@peer:example.com' }]),
      client: mockClient
    }

    it('searches rooms via getRoomManager().searchRooms and merges local metadata', async () => {
      roomMgr.searchRooms.mockResolvedValue({
        results: [
          {
            room_id: '!local:example.com',
            name: 'Server Room',
            avatar_url: 'mxc://hs/server',
            num_joined_members: 9
          },
          {
            room_id: '!remote:example.com',
            name: 'Remote Room',
            avatar_url: 'mxc://hs/remote',
            num_joined_members: 4
          }
        ]
      })
      vi.mocked(mockClient.getRoom!).mockImplementation((roomId: string) =>
        roomId === '!local:example.com' ? (localRoom as never) : null
      )

      const results = await matrixSearchService.searchRooms('room')

      expect(roomMgr.searchRooms).toHaveBeenCalledWith('room', 20)
      expect(results).toEqual([
        expect.objectContaining({
          roomId: '!local:example.com',
          roomName: 'Local Room',
          avatarUrl: 'mxc://hs/local',
          memberCount: 3,
          isJoined: true
        }),
        expect.objectContaining({
          roomId: '!remote:example.com',
          roomName: 'Remote Room',
          avatarUrl: 'mxc://hs/remote',
          memberCount: 4
        })
      ])
    })

    it('falls back to local filtering when the server search fails', async () => {
      roomMgr.searchRooms.mockRejectedValue(new Error('network down'))
      vi.mocked(mockClient.getRooms!).mockReturnValue([localRoom as never])

      const results = await matrixSearchService.searchRooms('local')

      expect(roomMgr.searchRooms).toHaveBeenCalled()
      expect(results).toEqual([
        expect.objectContaining({
          roomId: '!local:example.com',
          roomName: 'Local Room'
        })
      ])
    })

    it('returns empty array for blank query without calling the server', async () => {
      const results = await matrixSearchService.searchRooms('   ')

      expect(results).toEqual([])
      expect(roomMgr.searchRooms).not.toHaveBeenCalled()
    })
  })

  describe('public room directory via client.publicRooms', () => {
    it('maps chunk fields, pagination cursor and federation flag', async () => {
      vi.mocked(mockClient.publicRooms!).mockResolvedValue({
        chunk: [
          {
            room_id: '!local:example.com',
            name: 'Local Public',
            topic: 'Local topic',
            avatar_url: 'mxc://hs/local',
            num_joined_members: 8,
            world_readable: true,
            guest_can_join: false
          },
          {
            room_id: '!remote:other.org',
            num_joined_members: 3,
            world_readable: true,
            guest_can_join: false
          }
        ],
        next_batch: 'cursor-2',
        total_room_count_estimate: 30
      })

      const page = await matrixSearchService.searchPublicRoomsPage('chat', { limit: 20 })

      expect(mockClient.publicRooms).toHaveBeenCalledWith({
        limit: 20,
        filter: { generic_search_term: 'chat' }
      })
      expect(page.nextBatch).toBe('cursor-2')
      expect(page.rooms).toEqual([
        expect.objectContaining({
          roomId: '!local:example.com',
          roomName: 'Local Public',
          topic: 'Local topic',
          avatarUrl: 'mxc://hs/local',
          memberCount: 8,
          isFederated: false
        }),
        expect.objectContaining({
          roomId: '!remote:other.org',
          roomName: '!remote:other.org',
          memberCount: 3,
          isFederated: true
        })
      ])
    })

    it('passes since cursor and omits filter for empty query', async () => {
      vi.mocked(mockClient.publicRooms!).mockResolvedValue({
        chunk: [],
        next_batch: 'cursor-3',
        total_room_count_estimate: 0
      })

      const page = await matrixSearchService.searchPublicRoomsPage('   ', { since: 'cursor-2', limit: 10 })

      expect(mockClient.publicRooms).toHaveBeenCalledWith({ since: 'cursor-2', limit: 10 })
      expect(page.nextBatch).toBe('cursor-3')
    })

    it('returns nextBatch null when server omits next_batch', async () => {
      vi.mocked(mockClient.publicRooms!).mockResolvedValue({ chunk: [], total_room_count_estimate: 0 })

      const page = await matrixSearchService.searchPublicRoomsPage('')

      expect(page.nextBatch).toBeNull()
    })

    it('keeps searchPublicRooms compatible as a single-page list', async () => {
      vi.mocked(mockClient.publicRooms!).mockResolvedValue({
        chunk: [
          {
            room_id: '!r:example.com',
            name: 'R',
            num_joined_members: 2,
            world_readable: true,
            guest_can_join: false
          }
        ],
        next_batch: 'cursor-4'
      })

      const rooms = await matrixSearchService.searchPublicRooms('r', 'other.org')

      expect(mockClient.publicRooms).toHaveBeenCalledWith({
        server: 'other.org',
        filter: { generic_search_term: 'r' }
      })
      expect(rooms).toHaveLength(1)
      expect(rooms[0]?.roomId).toBe('!r:example.com')
    })

    it('throws when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixSearchService.searchPublicRoomsPage('x')).rejects.toThrow()
    })

    it('propagates publicRooms errors', async () => {
      vi.mocked(mockClient.publicRooms!).mockRejectedValue(new Error('network down'))

      await expect(matrixSearchService.searchPublicRoomsPage('x')).rejects.toThrow('network down')
    })
  })
})
