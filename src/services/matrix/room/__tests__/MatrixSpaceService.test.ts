import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMswServer } from '@/../tests/msw'
import { matrixClientService } from '../../MatrixClientService'
import { type MatrixClient, Visibility } from '../../sdk'
import { matrixSpaceService } from '../MatrixSpaceService'
import { matrixRoomActionFacade, matrixRoomMemberFacade } from '../RoomFacade'

const TEST_BASE_URL = 'https://matrix.example.com'
const PREFIX_V3 = '/_matrix/client/v3'

setupMswServer(
  http.get(`${TEST_BASE_URL}${PREFIX_V3}/spaces/search`, () => {
    return HttpResponse.json({
      spaces: [{ space_id: '!space1:server', name: 'Space 1', member_count: 5, child_count: 2 }]
    })
  }),
  http.get(`${TEST_BASE_URL}/_matrix/client/v1/spaces/:spaceId/hierarchy`, () => {
    return HttpResponse.json({
      rooms: [{ room_id: '!room1:server', name: 'Room 1' }],
      next_batch: 'batch_token'
    })
  }),
  http.get(`${TEST_BASE_URL}${PREFIX_V3}/spaces/:spaceId/tree_path`, () => {
    return HttpResponse.json({
      path: [
        { space_id: '!root:server', name: 'Root' },
        { space_id: '!child:server', name: 'Child' }
      ]
    })
  }),
  http.get(`${TEST_BASE_URL}${PREFIX_V3}/spaces/room/:roomId/parents`, () => {
    return HttpResponse.json([{ space_id: '!parent:server', name: 'Parent Space', member_count: 8, child_count: 2 }])
  })
)

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn()
}))

const asMatrixClient = <T extends object>(client: T) => client as unknown as MatrixClient

const authedRequestImpl = vi.fn()

describe('MatrixSpaceService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authedRequestImpl.mockImplementation(
      async (method: string, path: string, queryParams?: unknown, body?: unknown, opts?: { prefix?: string }) => {
        const defaultPrefix = path.startsWith('/_') ? '' : PREFIX_V3
        const prefix = opts?.prefix ?? defaultPrefix
        const url = new URL(`${TEST_BASE_URL}${prefix}${path}`)
        if (queryParams && typeof queryParams === 'object') {
          for (const [key, value] of Object.entries(queryParams as Record<string, string>)) {
            url.searchParams.set(key, value)
          }
        }
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-access-token'
        }
        const response = await fetch(url.toString(), {
          method,
          headers,
          ...(body ? { body: JSON.stringify(body) } : {})
        })
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        return response.json()
      }
    )
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
  })

  it('should throw when client is not initialized', async () => {
    vi.mocked(matrixClientService.getClient).mockReturnValue(null)

    await expect(
      matrixSpaceService.createSpace({
        name: 'Test Space'
      })
    ).rejects.toThrow('客户端未初始化')
  })

  it('should create space successfully and subscribe the new room for sync', async () => {
    const mockCreateRoom = vi.fn().mockResolvedValue({ room_id: '!space:server' })
    const subscribeRoomMock = vi.spyOn(matrixClientService, 'subscribeRoomForSync').mockReturnValue(true)
    const waitForRoomMock = vi.spyOn(matrixClientService, 'waitForRoomAvailable').mockResolvedValue(null)
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        createRoom: mockCreateRoom,
        getUserId: vi.fn().mockReturnValue('@admin:matrix.test')
      })
    )

    const result = await matrixSpaceService.createSpace({
      name: 'Team Space',
      topic: 'For team',
      visibility: Visibility.Private
    })

    expect(result).toEqual({
      spaceId: '!space:server',
      name: 'Team Space',
      topic: 'For team',
      avatarUrl: undefined,
      memberCount: 1,
      childCount: 0
    })
    expect(mockCreateRoom).toHaveBeenCalled()
    // 契约：不得把 m.room.create 放进 initial_state（服务端会拒绝并返回 400）。
    // 创建 Space 必须走 creation_content.type（MSC1772）；
    // `room_types` 会被 SDK 原样发给 synapse-rust，严格 schema 直接 400 M_BAD_JSON。
    const createRoomArg = mockCreateRoom.mock.calls[0][0]
    expect(createRoomArg.creation_content).toEqual({ type: 'm.space' })
    expect(createRoomArg.room_types).toBeUndefined()
    expect(createRoomArg.initial_state).not.toContainEqual(expect.objectContaining({ type: 'm.room.create' }))
    // 契约：不得把 m.room.member 放进 initial_state（synapse-rust 同样返回 400）。
    // 创建者由服务端自动设为 joined 成员，无需显式声明。
    expect(createRoomArg.initial_state).not.toContainEqual(expect.objectContaining({ type: 'm.room.member' }))
    // 私有空间不会自动进入目录，必须主动订阅滑窗，否则房间不会进入客户端 store，
    // 创建后子房间/空间设置入口会因读不到房间权限而全部缺失。
    expect(subscribeRoomMock).toHaveBeenCalledWith('!space:server')
    expect(waitForRoomMock).toHaveBeenCalledWith('!space:server')
  })

  it('should register public space with public join_rule to keep vendor record aligned with room state', async () => {
    const mockCreateRoom = vi.fn().mockResolvedValue({ room_id: '!pubspace:server' })
    const createSpaceMock = vi.fn().mockResolvedValue({})
    vi.spyOn(matrixClientService, 'subscribeRoomForSync').mockReturnValue(true)
    vi.spyOn(matrixClientService, 'waitForRoomAvailable').mockResolvedValue(null)
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        createRoom: mockCreateRoom,
        getUserId: vi.fn().mockReturnValue('@admin:matrix.test'),
        getSpaceManager: () => ({
          query: { getUserSpaces: vi.fn().mockResolvedValue([]) },
          lifecycle: { createSpace: createSpaceMock }
        })
      })
    )

    await matrixSpaceService.createSpace({
      name: 'Public Space',
      visibility: Visibility.Public
    })

    expect(createSpaceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        room_id: '!pubspace:server',
        join_rule: 'public',
        visibility: 'public'
      })
    )
  })

  it('should return null when target space room does not exist', async () => {
    vi.mocked(matrixClientService.getClient).mockReturnValue(asMatrixClient({ getRoom: vi.fn().mockReturnValue(null) }))

    const result = await matrixSpaceService.getSpace('!missing:server')

    expect(result).toBeNull()
  })

  it('should return only user spaces', async () => {
    const mockSpaceRoom = {
      roomId: '!space:server',
      name: 'Main Space',
      topic: 'Topic',
      getMxcAvatarUrl: vi.fn().mockReturnValue('mxc://avatar'),
      getJoinedMembers: vi.fn().mockReturnValue([{ userId: '@u:server' }]),
      currentState: {
        getStateEvents: vi.fn().mockReturnValue([])
      },
      isSpaceRoom: vi.fn().mockReturnValue(true)
    }
    const mockNormalRoom = {
      isSpaceRoom: vi.fn().mockReturnValue(false)
    }

    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        getRooms: vi.fn().mockReturnValue([mockSpaceRoom, mockNormalRoom])
      })
    )

    const result = await matrixSpaceService.getUserSpaces()

    expect(result).toHaveLength(1)
    expect(result[0].spaceId).toBe('!space:server')
  })

  describe('getSpaceHierarchy', () => {
    it('委托 SpaceManager.getSpaceHierarchyPage 并透传选项', async () => {
      const getSpaceHierarchyPage = vi.fn().mockResolvedValue({
        rooms: [{ room_id: '!room1:server', name: 'Room 1' }],
        next_batch: 'batch_token'
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({ getSpaceManager: () => ({ hierarchy: { getSpaceHierarchyPage } }) })
      )

      const result = await matrixSpaceService.getSpaceHierarchy('!space:server', { maxDepth: 3 })

      expect(getSpaceHierarchyPage).toHaveBeenCalledWith('!space:server', {
        max_depth: 3
      })
      expect(result.rooms).toHaveLength(1)
      expect(result.next_batch).toBe('batch_token')
    })

    it('should return empty rooms on error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({
            hierarchy: { getSpaceHierarchyPage: vi.fn().mockRejectedValue(new Error('boom')) }
          })
        })
      )

      const result = await matrixSpaceService.getSpaceHierarchy('!space:server')

      expect(result.rooms).toEqual([])
    })
  })

  describe('getSpaceTreePath', () => {
    it('委托 SpaceManager.getSpaceTreePath', async () => {
      const getSpaceTreePath = vi.fn().mockResolvedValue({
        path: [
          { space_id: '!root:server', name: 'Root' },
          { space_id: '!child:server', name: 'Child' }
        ]
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({ getSpaceManager: () => ({ hierarchy: { getSpaceTreePath } }) })
      )

      const result = await matrixSpaceService.getSpaceTreePath('!child:server')

      expect(getSpaceTreePath).toHaveBeenCalledWith('!child:server')
      expect(result).toHaveLength(2)
      expect(result[0].space_id).toBe('!root:server')
    })

    it('should return empty array when getSpaceTreePath fails', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({
            hierarchy: { getSpaceTreePath: vi.fn().mockRejectedValue(new Error('boom')) }
          })
        })
      )

      const result = await matrixSpaceService.getSpaceTreePath('!space:server')

      expect(result).toEqual([])
    })
  })

  it('updateSpace 透传 join_rule / visibility / is_public', async () => {
    const mockUpdate = vi.fn().mockResolvedValue({})
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({ getSpaceManager: () => ({ lifecycle: { updateSpace: mockUpdate } }) })
    )

    await matrixSpaceService.updateSpace('!space:hs', {
      name: '新名',
      topic: '新简介',
      avatarUrl: 'mxc://avatar',
      joinRule: 'invite',
      visibility: Visibility.Private,
      isPublic: false
    })

    expect(mockUpdate).toHaveBeenCalledWith('!space:hs', {
      name: '新名',
      topic: '新简介',
      avatar_url: 'mxc://avatar',
      join_rule: 'invite',
      visibility: 'private',
      is_public: false
    })
  })

  it('updateSpace 同步写入房间名称与简介状态事件', async () => {
    const mockUpdate = vi.fn().mockResolvedValue({})
    const setRoomName = vi.fn().mockResolvedValue(undefined)
    const setRoomTopic = vi.fn().mockResolvedValue(undefined)
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        getSpaceManager: () => ({ lifecycle: { updateSpace: mockUpdate } }),
        setRoomName,
        setRoomTopic
      })
    )

    await matrixSpaceService.updateSpace('!space:hs', { name: '新名', topic: '新简介' })

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(setRoomName).toHaveBeenCalledWith('!space:hs', '新名')
    expect(setRoomTopic).toHaveBeenCalledWith('!space:hs', '新简介')
  })

  it('joinSpace 成功后清理用户空间查询缓存', async () => {
    const joinSpace = vi.fn().mockResolvedValue({})
    const clearCache = vi.fn()
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        getSpaceManager: () => ({ member: { joinSpace }, query: { clearCache } })
      })
    )

    await matrixSpaceService.joinSpace('!space:hs', ['hs'])

    expect(joinSpace).toHaveBeenCalledWith('!space:hs')
    expect(clearCache).toHaveBeenCalledTimes(1)
  })

  it('joinSpace 成功后优先调用顶层 clearCache（同时清理层级缓存）', async () => {
    const joinSpace = vi.fn().mockResolvedValue({})
    const clearCache = vi.fn()
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        getSpaceManager: () => ({ member: { joinSpace }, clearCache })
      })
    )

    await matrixSpaceService.joinSpace('!space:hs', ['hs'])

    expect(clearCache).toHaveBeenCalledTimes(1)
  })

  it('joinSpace manager 失败后回退 joinRoom 成功也清理查询缓存', async () => {
    vi.useFakeTimers()
    try {
      const joinSpace = vi.fn().mockRejectedValue(new Error('server error'))
      const clearCache = vi.fn()
      const joinRoom = vi.fn().mockResolvedValue({ room_id: '!space:hs' })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ member: { joinSpace }, query: { clearCache } }),
          joinRoom
        })
      )

      const pending = matrixSpaceService.joinSpace('!space:hs', ['hs'])
      await vi.advanceTimersByTimeAsync(3000)
      await pending

      expect(joinRoom).toHaveBeenCalledWith('!space:hs', { viaServers: ['hs'] })
      expect(clearCache).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaveSpace 回退客户端 leave 成功后清理查询缓存', async () => {
    const leaveSpace = vi.fn().mockRejectedValue(new Error('vendor 404'))
    const clearCache = vi.fn()
    const leave = vi.fn().mockResolvedValue(undefined)
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        getSpaceManager: () => ({ member: { leaveSpace }, query: { clearCache } }),
        leave
      })
    )

    await matrixSpaceService.leaveSpace('!space:hs')

    expect(leave).toHaveBeenCalledWith('!space:hs')
    expect(clearCache).toHaveBeenCalledTimes(1)
  })

  it('deleteSpace 回退客户端 leave 成功后清理查询缓存', async () => {
    const deleteSpace = vi.fn().mockRejectedValue(new Error('vendor 500'))
    const clearCache = vi.fn()
    const leave = vi.fn().mockResolvedValue(undefined)
    vi.mocked(matrixClientService.getClient).mockReturnValue(
      asMatrixClient({
        getSpaceManager: () => ({ lifecycle: { deleteSpace }, query: { clearCache } }),
        leave
      })
    )

    await matrixSpaceService.deleteSpace('!space:hs')

    expect(leave).toHaveBeenCalledWith('!space:hs')
    expect(clearCache).toHaveBeenCalledTimes(1)
  })

  describe('addChildToSpace', () => {
    it('manager 调用成功且服务端存在子房间状态时不再回退写入', async () => {
      const addChild = vi.fn().mockResolvedValue(undefined)
      const sendStateEvent = vi.fn()
      const getStateEvent = vi.fn().mockResolvedValue({ via: ['matrix.test'], suggested: false })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ child: { addChild } }),
          getStateEvent,
          sendStateEvent
        })
      )

      await matrixSpaceService.addChildToSpace('!space:matrix.test', '!room:matrix.test', { via: ['matrix.test'] })

      expect(addChild).toHaveBeenCalledWith('!space:matrix.test', {
        room_id: '!room:matrix.test',
        via_servers: ['matrix.test'],
        suggested: false
      })
      expect(getStateEvent).toHaveBeenCalledWith('!space:matrix.test', 'm.space.child', '!room:matrix.test')
      expect(sendStateEvent).not.toHaveBeenCalled()
    })

    it('manager 静默失败（未写入服务端状态）时回退 sendStateEvent', async () => {
      const addChild = vi.fn().mockResolvedValue(undefined)
      const sendStateEvent = vi.fn().mockResolvedValue({ event_id: '$evt' })
      const getStateEvent = vi.fn().mockRejectedValue(new Error('M_NOT_FOUND'))
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ child: { addChild } }),
          getStateEvent,
          sendStateEvent
        })
      )

      await matrixSpaceService.addChildToSpace('!space:matrix.test', '!room:matrix.test', {
        via: ['matrix.test'],
        suggested: true,
        order: '01'
      })

      expect(addChild).toHaveBeenCalled()
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!space:matrix.test',
        'm.space.child',
        { via: ['matrix.test'], suggested: true, order: '01' },
        '!room:matrix.test'
      )
    })

    it('服务端子房间状态为空对象时视为未写入并回退', async () => {
      const addChild = vi.fn().mockResolvedValue(undefined)
      const sendStateEvent = vi.fn().mockResolvedValue({ event_id: '$evt' })
      const getStateEvent = vi.fn().mockResolvedValue({})
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ child: { addChild } }),
          getStateEvent,
          sendStateEvent
        })
      )

      await matrixSpaceService.addChildToSpace('!space:matrix.test', '!room:matrix.test')

      expect(sendStateEvent).toHaveBeenCalledWith(
        '!space:matrix.test',
        'm.space.child',
        { via: [], suggested: false },
        '!room:matrix.test'
      )
    })

    it('manager 抛错时直接回退 sendStateEvent', async () => {
      const addChild = vi.fn().mockRejectedValue(new Error('vendor endpoint 404'))
      const sendStateEvent = vi.fn().mockResolvedValue({ event_id: '$evt' })
      const getStateEvent = vi.fn()
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ child: { addChild } }),
          getStateEvent,
          sendStateEvent
        })
      )

      await matrixSpaceService.addChildToSpace('!space:matrix.test', '!room:matrix.test', { via: ['matrix.test'] })

      expect(getStateEvent).not.toHaveBeenCalled()
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!space:matrix.test',
        'm.space.child',
        { via: ['matrix.test'], suggested: false },
        '!room:matrix.test'
      )
    })

    it('回退写入成功后清理 SpaceManager 查询缓存', async () => {
      const addChild = vi.fn().mockRejectedValue(new Error('vendor endpoint 404'))
      const clearCache = vi.fn()
      const sendStateEvent = vi.fn().mockResolvedValue({ event_id: '$evt' })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ child: { addChild }, clearCache }),
          sendStateEvent
        })
      )

      await matrixSpaceService.addChildToSpace('!space:matrix.test', '!room:matrix.test')

      expect(sendStateEvent).toHaveBeenCalled()
      expect(clearCache).toHaveBeenCalledTimes(1)
    })

    it('回退写入也失败时向上抛出错误', async () => {
      const addChild = vi.fn().mockResolvedValue(undefined)
      const sendStateEvent = vi.fn().mockRejectedValue(new Error('M_FORBIDDEN'))
      const getStateEvent = vi.fn().mockResolvedValue({})
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        asMatrixClient({
          getSpaceManager: () => ({ child: { addChild } }),
          getStateEvent,
          sendStateEvent
        })
      )

      await expect(matrixSpaceService.addChildToSpace('!space:matrix.test', '!room:matrix.test')).rejects.toThrow(
        'M_FORBIDDEN'
      )
    })
  })

  describe('空间成员权限管理', () => {
    it('removeFromSpace 复用 kickUser', async () => {
      const kickSpy = vi.spyOn(matrixRoomActionFacade, 'kickUser').mockResolvedValue()

      await matrixSpaceService.removeFromSpace('!space:server', '@bob:server')

      expect(kickSpy).toHaveBeenCalledWith('!space:server', '@bob:server')
      kickSpy.mockRestore()
    })

    it.each([
      ['admin', 100],
      ['moderator', 50],
      ['member', 0]
    ] as const)('setSpaceMemberRole(%s) 调用 setMemberPowerLevel(..., %i)', async (role, powerLevel) => {
      const powerLevelSpy = vi.spyOn(matrixRoomMemberFacade, 'setMemberPowerLevel').mockResolvedValue()

      await matrixSpaceService.setSpaceMemberRole('!space:server', '@bob:server', role)

      expect(powerLevelSpy).toHaveBeenCalledWith('!space:server', '@bob:server', powerLevel)
      powerLevelSpy.mockRestore()
    })
  })
})
