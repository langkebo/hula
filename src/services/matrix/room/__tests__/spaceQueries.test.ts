import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatrixClient, Room } from '../../sdk'
import type { Space as SdkSpace, SpaceManager as SdkSpaceManager } from '../../sdk-compat'
import { createSpaceQueries, SpaceClientNotReadyError, SpaceQueryTimeoutError } from '../spaceQueries'

vi.mock('../../MatrixClientService', () => ({
  matrixClientService: {
    getClient: vi.fn(),
    waitForClientReady: vi.fn()
  }
}))

import { matrixClientService } from '../../MatrixClientService'

const asUnknown = <T>(value: unknown): T => value as unknown as T

function makeSdkSpace(spaceId: string, name?: string): SdkSpace {
  return { space_id: spaceId, name: name ?? '' } as unknown as SdkSpace
}

function makeSpaceRoom(roomId: string, childIds: string[], name = ''): Room {
  return asUnknown<Room>({
    roomId,
    name,
    currentState: {
      getStateEvents: vi.fn(() => childIds.map((id) => ({ getStateKey: () => id })))
    },
    isSpaceRoom: vi.fn(() => true),
    getMxcAvatarUrl: vi.fn(() => ''),
    getJoinedMembers: vi.fn(() => [])
  })
}

function makeClientClient(overrides: Partial<Record<string, unknown>> = {}): MatrixClient {
  return asUnknown<MatrixClient>({
    http: { authedRequest: vi.fn() },
    getRooms: vi.fn(),
    publicRooms: vi.fn(),
    ...overrides
  })
}

interface MockedSpaceQueryManager {
  getRoomParentSpaces: ReturnType<typeof vi.fn>
  searchSpaces: ReturnType<typeof vi.fn>
  getUserSpaces: ReturnType<typeof vi.fn>
  getPublicSpaces: ReturnType<typeof vi.fn>
  getSpaceStats: ReturnType<typeof vi.fn>
}

interface MockedManager {
  query: MockedSpaceQueryManager
}

function makeManager(): MockedManager {
  return {
    query: {
      getRoomParentSpaces: vi.fn(),
      searchSpaces: vi.fn(),
      getUserSpaces: vi.fn(),
      getPublicSpaces: vi.fn(),
      getSpaceStats: vi.fn()
    }
  }
}

describe('spaceQueries', () => {
  let getClient: () => MatrixClient
  let getSpaceManager: () => SdkSpaceManager
  let manager: MockedManager
  let client: MatrixClient

  beforeEach(() => {
    vi.clearAllMocks()
    manager = makeManager()
    getClient = vi.fn() as unknown as () => MatrixClient
    getSpaceManager = vi.fn(() => manager) as unknown as () => SdkSpaceManager
    client = makeClientClient()
    ;(getClient as unknown as ReturnType<typeof vi.fn>).mockReturnValue(client)
    vi.mocked(matrixClientService.getClient).mockReturnValue(null)
  })

  describe('getRoomParentSpaces', () => {
    it('returns parent spaces from SpaceManager', async () => {
      manager.query.getRoomParentSpaces.mockResolvedValue([makeSdkSpace('!p1:server', 'Parent 1')])
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getRoomParentSpaces('!room:server')
      expect(result).toEqual([{ spaceId: '!p1:server', name: 'Parent 1', memberCount: 0, childCount: 0 }])
      expect(manager.query.getRoomParentSpaces).toHaveBeenCalledWith('!room:server')
    })

    it('returns [] when manager throws', async () => {
      manager.query.getRoomParentSpaces.mockRejectedValue(new Error('manager down'))
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getRoomParentSpaces('!room:server')
      expect(result).toEqual([])
    })
  })

  describe('searchSpaces', () => {
    it('returns [] for empty or whitespace query', async () => {
      const queries = createSpaceQueries(getClient, getSpaceManager)
      await expect(queries.searchSpaces('')).resolves.toEqual([])
      await expect(queries.searchSpaces('   ')).resolves.toEqual([])
      expect(manager.query.searchSpaces).not.toHaveBeenCalled()
    })

    it('searches via SpaceManager', async () => {
      manager.query.searchSpaces.mockResolvedValue([makeSdkSpace('!s1:server', 'Search Hit')])
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.searchSpaces('hit', 5)
      expect(result).toEqual([{ spaceId: '!s1:server', name: 'Search Hit', memberCount: 0, childCount: 0 }])
      expect(manager.query.searchSpaces).toHaveBeenCalledWith('hit', 5)
    })

    it('returns [] when manager throws', async () => {
      manager.query.searchSpaces.mockRejectedValue(new Error('manager down'))
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.searchSpaces('anything', 10)
      expect(result).toEqual([])
    })
  })

  describe('getUserSpaces', () => {
    it('returns user spaces from SpaceManager', async () => {
      manager.query.getUserSpaces.mockResolvedValue([makeSdkSpace('!u1:server', 'My Space')])
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getUserSpaces()
      expect(result).toEqual([{ spaceId: '!u1:server', name: 'My Space', memberCount: 0, childCount: 0 }])
    })

    it('rejects when manager fails and no fallback rooms exist', async () => {
      manager.query.getUserSpaces.mockRejectedValue(new Error('manager down'))
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)
      const queries = createSpaceQueries(getClient, getSpaceManager)
      await expect(queries.getUserSpaces()).rejects.toThrow('manager down')
    })

    it('uses vendor getSpaceStats counts and vendor join_rule fallback', async () => {
      manager.query.getUserSpaces.mockResolvedValue([
        { ...makeSdkSpace('!u1:server', 'My Space'), join_rule: 'public' } as unknown as SdkSpace
      ])
      manager.query.getSpaceStats.mockResolvedValue({ memberCount: 2, childCount: 1 })
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getUserSpaces()
      expect(result).toEqual([
        {
          spaceId: '!u1:server',
          name: 'My Space',
          memberCount: 2,
          childCount: 1,
          joinRule: 'public'
        }
      ])
    })

    it('waits for client readiness before querying on cold start', async () => {
      const coldClient = makeClientClient()
      ;(getClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('客户端未初始化')
      })
      vi.mocked(matrixClientService.waitForClientReady).mockResolvedValue(coldClient)
      manager.query.getUserSpaces.mockResolvedValue([makeSdkSpace('!cold:server', 'Cold Space')])
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getUserSpaces()
      expect(matrixClientService.waitForClientReady).toHaveBeenCalledWith({ timeoutMs: 3000 })
      expect(result[0].spaceId).toBe('!cold:server')
    })

    it('rejects with SpaceClientNotReadyError when client never becomes ready', async () => {
      ;(getClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('客户端未初始化')
      })
      vi.mocked(matrixClientService.waitForClientReady).mockRejectedValue(new Error('timeout'))
      const queries = createSpaceQueries(getClient, getSpaceManager)
      await expect(queries.getUserSpaces()).rejects.toBeInstanceOf(SpaceClientNotReadyError)
    })

    it('falls back to local rooms when manager fails and a client exists', async () => {
      manager.query.getUserSpaces.mockRejectedValue(new Error('manager down'))
      const fallbackClient = makeClientClient({
        getRooms: vi.fn(() => [makeSpaceRoom('!uA:server', [], 'Local Space')] as unknown as Room[])
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(fallbackClient)
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getUserSpaces()
      expect(result).toHaveLength(1)
      expect(result[0].spaceId).toBe('!uA:server')
    })

    it('rejects with SpaceQueryTimeoutError when manager times out and no fallback rooms exist', async () => {
      vi.useFakeTimers()
      manager.query.getUserSpaces.mockReturnValue(new Promise<never>(() => {}))
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const assertion = expect(queries.getUserSpaces()).rejects.toBeInstanceOf(SpaceQueryTimeoutError)
      await vi.advanceTimersByTimeAsync(3000)
      await assertion
      vi.useRealTimers()
    })
  })

  describe('getPublicSpaces', () => {
    it('returns public spaces from manager response.spaces', async () => {
      manager.query.getPublicSpaces.mockResolvedValue({ spaces: [makeSdkSpace('!pub1:server', 'Public 1')] })
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getPublicSpaces()
      expect(result).toEqual([{ spaceId: '!pub1:server', name: 'Public 1', memberCount: 0, childCount: 0 }])
      expect(manager.query.getPublicSpaces).toHaveBeenCalledWith({ limit: 50 })
    })

    it('enriches public spaces with vendor member/child counts', async () => {
      manager.query.getPublicSpaces.mockResolvedValue({ spaces: [makeSdkSpace('!pub1:server', 'Public 1')] })
      manager.query.getSpaceStats.mockResolvedValue({ memberCount: 2, childCount: 1 })
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getPublicSpaces()
      expect(result).toEqual([{ spaceId: '!pub1:server', name: 'Public 1', memberCount: 2, childCount: 1 }])
      expect(manager.query.getSpaceStats).toHaveBeenCalledWith('!pub1:server')
    })

    it('returns public spaces from manager response.chunk', async () => {
      manager.query.getPublicSpaces.mockResolvedValue({ chunk: [makeSdkSpace('!pub2:server', 'Public 2')] })
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getPublicSpaces(20)
      expect(result).toEqual([{ spaceId: '!pub2:server', name: 'Public 2', memberCount: 0, childCount: 0 }])
      expect(manager.query.getPublicSpaces).toHaveBeenCalledWith({ limit: 20 })
    })

    it('returns public spaces from manager response.rooms', async () => {
      manager.query.getPublicSpaces.mockResolvedValue({ rooms: [makeSdkSpace('!pub3:server', 'Public 3')] })
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getPublicSpaces()
      expect(result).toEqual([{ spaceId: '!pub3:server', name: 'Public 3', memberCount: 0, childCount: 0 }])
    })

    it('falls back to client.publicRooms when manager throws', async () => {
      manager.query.getPublicSpaces.mockRejectedValue(new Error('manager down'))
      client.publicRooms = vi.fn().mockResolvedValue({
        chunk: [
          {
            room_id: '!pub4:server',
            name: 'Public 4',
            topic: 'Topic',
            avatar_url: 'mxc://x',
            num_joined_members: 9
          }
        ]
      })
      const queries = createSpaceQueries(getClient, getSpaceManager)
      const result = await queries.getPublicSpaces(15)
      expect(result).toEqual([
        {
          spaceId: '!pub4:server',
          name: 'Public 4',
          topic: 'Topic',
          avatarUrl: 'mxc://x',
          memberCount: 9,
          childCount: 0
        }
      ])
      expect(client.publicRooms).toHaveBeenCalledWith({ limit: 15, filter: { room_types: ['m.space'] } })
    })

    it('returns [] when manager and publicRooms both fail', async () => {
      manager.query.getPublicSpaces.mockRejectedValue(new Error('manager down'))
      client.publicRooms = vi.fn().mockRejectedValue(new Error('publicRooms down'))
      const queries = createSpaceQueries(getClient, getSpaceManager)
      await expect(queries.getPublicSpaces()).resolves.toEqual([])
    })
  })
})
