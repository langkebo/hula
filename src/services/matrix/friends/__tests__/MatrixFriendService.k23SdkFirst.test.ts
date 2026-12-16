import type { MatrixClient } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('../MatrixSpecialFriendService', () => ({
  matrixSpecialFriendService: {
    addSpecialFriend: vi.fn(),
    removeSpecialFriend: vi.fn(),
    getSpecialFriends: vi.fn(async () => [])
  }
}))

vi.mock('../../extensions/SynapseFriendExtensionService', () => ({
  synapseFriendExtensionService: {
    getFriends: vi.fn(async () => []),
    getFriendsPage: vi.fn(async () => ({ friends: [], nextBatch: null })),
    getPendingRequests: vi.fn(async () => ({ incoming: [], outgoing: [] })),
    checkFriendship: vi.fn(async () => false),
    sendFriendRequest: vi.fn(async () => ({})),
    acceptFriendRequest: vi.fn(async () => ({})),
    declineFriendRequest: vi.fn(async () => undefined),
    cancelFriendRequest: vi.fn(async () => undefined),
    removeFriend: vi.fn(async () => undefined),
    setFriendNote: vi.fn(async () => undefined),
    searchFriends: vi.fn(async () => [])
  }
}))

vi.mock('../../extensions/SynapseDmExtensionService', () => ({
  synapseDmExtensionService: {
    getDmRoom: vi.fn(async () => ({ room_id: null, exists: false })),
    createPrivateDm: vi.fn(async () => ({ room_id: '', created: false }))
  }
}))

vi.mock('matrix-js-sdk/friend', () => ({
  FriendManager: vi.fn(),
  FriendEvent: {
    ListUpdated: 'listUpdated',
    Removed: 'removed',
    RequestReceived: 'requestReceived',
    Invited: 'invited',
    Accepted: 'accepted',
    Rejected: 'rejected',
    Cancelled: 'cancelled'
  }
}))

vi.mock('@/services/matrix/MatrixHttpClient', async () => {
  const actual = await vi.importActual('@/services/matrix/MatrixHttpClient')
  return {
    ...actual,
    authedRequestWithPath: vi.fn(async () => {
      throw new Error('不应发起原始 HTTP 请求')
    })
  }
})

const { matrixClientService } = await import('../../MatrixClientService')
const { synapseFriendExtensionService } = await import('../../extensions/SynapseFriendExtensionService')
const { synapseDmExtensionService } = await import('../../extensions/SynapseDmExtensionService')
const { matrixFriendService, streamFriendsPages } = await import('../MatrixFriendService')
const { clearAllFriendReadErrors } = await import('../friendEvents')

function makeManager(overrides: Record<string, unknown> = {}) {
  return {
    start: vi.fn(async () => undefined),
    stop: vi.fn(),
    removeAllListeners: vi.fn(),
    on: vi.fn(),
    getFriends: vi.fn(async () => []),
    getIncomingRequests: vi.fn(async () => []),
    getOutgoingRequests: vi.fn(async () => []),
    ...overrides
  }
}

function setManager(manager: Record<string, unknown> | null) {
  if (!manager) {
    vi.mocked(matrixClientService.getClient).mockReturnValue(null)
    return
  }
  const client = { friendManager: manager } as unknown as MatrixClient
  vi.mocked(matrixClientService.getClient).mockReturnValue(client)
}

const dmGet = vi.mocked(synapseDmExtensionService.getDmRoom)
const dmCreate = vi.mocked(synapseDmExtensionService.createPrivateDm)
const restSearch = vi.mocked(synapseFriendExtensionService.searchFriends)
const restGetPage = vi.mocked(synapseFriendExtensionService.getFriendsPage)

describe('MatrixFriendService（K-23 SDK 优先）', () => {
  beforeEach(() => {
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    clearAllFriendReadErrors()
    setManager(null)
    dmGet.mockResolvedValue({ room_id: null, exists: false })
    dmCreate.mockResolvedValue({ room_id: '', created: false })
    restSearch.mockResolvedValue([])
    restGetPage.mockResolvedValue({ friends: [], nextBatch: null })
  })

  afterEach(() => {
    matrixFriendService.stop()
    vi.clearAllMocks()
  })

  describe('DM 房间（getFriendDm / createFriendDm）', () => {
    it('getFriendDmRoom 优先调用 SDK getFriendDm 并派生 exists', async () => {
      const getFriendDm = vi.fn(async () => ({ room_id: '!dm:sdk.example' }))
      setManager(makeManager({ getFriendDm }))

      const result = await matrixFriendService.getFriendDmRoom('@alice:example.com')

      expect(getFriendDm).toHaveBeenCalledWith('@alice:example.com')
      expect(result).toEqual({ room_id: '!dm:sdk.example', exists: true })
      expect(dmGet).not.toHaveBeenCalled()
    })

    it('getFriendDmRoom SDK 返回空房间时不回退 REST', async () => {
      const getFriendDm = vi.fn(async () => ({ room_id: null }))
      setManager(makeManager({ getFriendDm }))

      const result = await matrixFriendService.getFriendDmRoom('@alice:example.com')

      expect(result).toEqual({ room_id: null, exists: false })
      expect(dmGet).not.toHaveBeenCalled()
    })

    it('getFriendDmRoom SDK 抛错时降级 REST', async () => {
      const getFriendDm = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ getFriendDm }))
      dmGet.mockResolvedValue({ room_id: '!dm:rest.example', exists: true })

      const result = await matrixFriendService.getFriendDmRoom('@alice:example.com')

      expect(getFriendDm).toHaveBeenCalledWith('@alice:example.com')
      expect(dmGet).toHaveBeenCalledWith('@alice:example.com')
      expect(result).toEqual({ room_id: '!dm:rest.example', exists: true })
    })

    it('getFriendDmRoom manager 缺失时降级 REST', async () => {
      dmGet.mockResolvedValue({ room_id: '!dm:rest.example', exists: true })

      const result = await matrixFriendService.getFriendDmRoom('@alice:example.com')

      expect(dmGet).toHaveBeenCalledWith('@alice:example.com')
      expect(result).toEqual({ room_id: '!dm:rest.example', exists: true })
    })

    it('getFriendDmRoom SDK 与 REST 均失败时返回空结果', async () => {
      const getFriendDm = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ getFriendDm }))
      dmGet.mockRejectedValue(new Error('rest boom'))

      const result = await matrixFriendService.getFriendDmRoom('@alice:example.com')

      expect(result).toEqual({ room_id: null, exists: false })
    })

    it('createFriendDmRoom 默认显式传 isPrivate=false 给 SDK', async () => {
      const createFriendDm = vi.fn(async () => ({
        room_id: '!dm:sdk.example',
        user_id: '@alice:example.com',
        created: true,
        is_private: false
      }))
      setManager(makeManager({ createFriendDm }))

      const roomId = await matrixFriendService.createFriendDmRoom('@alice:example.com')

      expect(createFriendDm).toHaveBeenCalledWith('@alice:example.com', { isPrivate: false })
      expect(roomId).toBe('!dm:sdk.example')
      expect(dmCreate).not.toHaveBeenCalled()
    })

    it('createFriendDmRoom 透传 isPrivate=true', async () => {
      const createFriendDm = vi.fn(async () => ({
        room_id: '!dm:private.example',
        user_id: '@alice:example.com',
        created: true,
        is_private: true
      }))
      setManager(makeManager({ createFriendDm }))

      const roomId = await matrixFriendService.createFriendDmRoom('@alice:example.com', { isPrivate: true })

      expect(createFriendDm).toHaveBeenCalledWith('@alice:example.com', { isPrivate: true })
      expect(roomId).toBe('!dm:private.example')
      expect(dmCreate).not.toHaveBeenCalled()
    })

    it('createFriendDmRoom SDK 未返回 room_id 时返回 null 且不回退 REST', async () => {
      const createFriendDm = vi.fn(async () => ({
        room_id: '',
        user_id: '@alice:example.com',
        created: false,
        is_private: false
      }))
      setManager(makeManager({ createFriendDm }))

      const roomId = await matrixFriendService.createFriendDmRoom('@alice:example.com')

      expect(roomId).toBeNull()
      expect(dmCreate).not.toHaveBeenCalled()
    })

    it('createFriendDmRoom SDK 抛错时降级 REST 并保留 isPrivate 默认值', async () => {
      const createFriendDm = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ createFriendDm }))
      dmCreate.mockResolvedValue({ room_id: '!dm:rest.example', created: true })

      const roomId = await matrixFriendService.createFriendDmRoom('@alice:example.com')

      expect(createFriendDm).toHaveBeenCalledWith('@alice:example.com', { isPrivate: false })
      expect(dmCreate).toHaveBeenCalledWith('@alice:example.com', false)
      expect(roomId).toBe('!dm:rest.example')
    })

    it('createFriendDmRoom manager 缺失时降级 REST', async () => {
      dmCreate.mockResolvedValue({ room_id: '!dm:rest.example', created: true })

      const roomId = await matrixFriendService.createFriendDmRoom('@alice:example.com', { isPrivate: true })

      expect(dmCreate).toHaveBeenCalledWith('@alice:example.com', true)
      expect(roomId).toBe('!dm:rest.example')
    })

    it('createFriendDmRoom SDK 与 REST 均失败时返回 null', async () => {
      const createFriendDm = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ createFriendDm }))
      dmCreate.mockRejectedValue(new Error('rest boom'))

      const roomId = await matrixFriendService.createFriendDmRoom('@alice:example.com')

      expect(roomId).toBeNull()
    })
  })

  describe('好友搜索（searchFriendsAdvanced）', () => {
    it('优先调用 SDK 并归一 displayname -> display_name', async () => {
      const searchFriendsAdvanced = vi.fn(async () => ({
        results: [
          { user_id: '@alice:example.com', displayname: 'Alice', avatar_url: 'mxc://a' },
          { user_id: '@bob:example.com', displayname: 'Bob' }
        ],
        count: 2,
        retry_after_seconds: 0
      }))
      setManager(makeManager({ searchFriendsAdvanced }))

      const results = await matrixFriendService.searchFriendsViaApi('alice')

      expect(searchFriendsAdvanced).toHaveBeenCalledWith({ q: 'alice', mode: 'fuzzy', limit: 20 })
      expect(results).toEqual([
        { user_id: '@alice:example.com', display_name: 'Alice', avatar_url: 'mxc://a' },
        { user_id: '@bob:example.com', display_name: 'Bob', avatar_url: undefined }
      ])
      expect(restSearch).not.toHaveBeenCalled()
    })

    it('透传自定义 mode 与 limit', async () => {
      const searchFriendsAdvanced = vi.fn(async () => ({ results: [], retry_after_seconds: 0 }))
      setManager(makeManager({ searchFriendsAdvanced }))

      await matrixFriendService.searchFriendsViaApi('  alice ', { mode: 'exact', limit: 5 })

      expect(searchFriendsAdvanced).toHaveBeenCalledWith({ q: 'alice', mode: 'exact', limit: 5 })
    })

    it('查询字符串为空白时直接返回空数组，不调用 SDK 或 REST', async () => {
      const searchFriendsAdvanced = vi.fn(async () => ({ results: [], retry_after_seconds: 0 }))
      setManager(makeManager({ searchFriendsAdvanced }))

      const results = await matrixFriendService.searchFriendsViaApi('   ')

      expect(results).toEqual([])
      expect(searchFriendsAdvanced).not.toHaveBeenCalled()
      expect(restSearch).not.toHaveBeenCalled()
    })

    it('manager 缺失时降级 REST', async () => {
      restSearch.mockResolvedValue([
        { user_id: '@alice:example.com', displayname: 'Alice', avatar_url: 'mxc://a' }
      ] as never)

      const results = await matrixFriendService.searchFriendsViaApi('alice', { limit: 10 })

      expect(restSearch).toHaveBeenCalledWith('alice', { limit: 10 })
      expect(results).toEqual([{ user_id: '@alice:example.com', display_name: 'Alice', avatar_url: 'mxc://a' }])
    })

    it('SDK 搜索失败时降级 REST', async () => {
      const searchFriendsAdvanced = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ searchFriendsAdvanced }))
      restSearch.mockResolvedValue([{ user_id: '@alice:example.com', displayname: 'Alice' }] as never)

      const results = await matrixFriendService.searchFriendsViaApi('alice')

      expect(searchFriendsAdvanced).toHaveBeenCalled()
      expect(restSearch).toHaveBeenCalledWith('alice', undefined)
      expect(results).toEqual([{ user_id: '@alice:example.com', display_name: 'Alice', avatar_url: undefined }])
    })

    it('SDK 与 REST 均失败时向上抛错', async () => {
      const searchFriendsAdvanced = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ searchFriendsAdvanced }))
      restSearch.mockRejectedValue(new Error('rest boom'))

      await expect(matrixFriendService.searchFriendsViaApi('alice')).rejects.toThrow('rest boom')
    })
  })

  describe('好友分页（getFriendsPage）', () => {
    it('优先调用 SDK getFriendsPage 并透传游标与 limit=200', async () => {
      const getFriendsPage = vi
        .fn()
        .mockResolvedValueOnce({
          friends: [{ user_id: '@alice:example.com', displayname: 'Alice', since: 100 }],
          total: 2,
          nextBatch: 'cursor-1'
        })
        .mockResolvedValueOnce({
          friends: [{ user_id: '@bob:example.com', displayname: 'Bob', since: 200 }],
          total: 2
        })
      setManager(makeManager({ getFriendsPage }))

      const pages = []
      for await (const page of streamFriendsPages()) {
        pages.push(page)
      }

      expect(getFriendsPage).toHaveBeenNthCalledWith(1, { limit: 200 })
      expect(getFriendsPage).toHaveBeenNthCalledWith(2, { limit: 200, from: 'cursor-1' })
      expect(pages).toHaveLength(2)
      expect(pages[0]?.friends.map((f) => ({ id: f.user_id, name: f.display_name }))).toEqual([
        { id: '@alice:example.com', name: 'Alice' }
      ])
      expect(pages[0]?.nextBatch).toBe('cursor-1')
      expect(pages[1]?.friends.map((f) => ({ id: f.user_id, name: f.display_name }))).toEqual([
        { id: '@bob:example.com', name: 'Bob' }
      ])
      expect(pages[1]?.nextBatch).toBeNull()
      expect(restGetPage).not.toHaveBeenCalled()
    })

    it('SDK 返回与入参相同的游标时终止分页', async () => {
      const getFriendsPage = vi
        .fn()
        .mockResolvedValueOnce({
          friends: [{ user_id: '@alice:example.com' }],
          total: 1,
          nextBatch: 'cursor-1'
        })
        .mockResolvedValueOnce({
          friends: [{ user_id: '@bob:example.com' }],
          total: 1,
          nextBatch: 'cursor-1'
        })
      setManager(makeManager({ getFriendsPage }))

      const pages = []
      for await (const page of streamFriendsPages()) {
        pages.push(page)
      }

      expect(getFriendsPage).toHaveBeenCalledTimes(2)
      expect(pages[1]?.nextBatch).toBeNull()
    })

    it('SDK 分页失败时降级 REST', async () => {
      const getFriendsPage = vi.fn(async () => {
        throw new Error('sdk boom')
      })
      setManager(makeManager({ getFriendsPage }))
      restGetPage.mockResolvedValue({
        friends: [{ user_id: '@alice:example.com', display_name: 'Alice', since: 1 }],
        nextBatch: null
      })

      const pages = []
      for await (const page of streamFriendsPages()) {
        pages.push(page)
      }

      expect(restGetPage).toHaveBeenCalledWith(undefined)
      expect(pages).toHaveLength(1)
      expect(pages[0]?.friends[0]?.user_id).toBe('@alice:example.com')
    })
  })
})
