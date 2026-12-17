import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomStateEvent } from '@/services/matrix/sdk'
import { isPrivateRoom, loadPrivateRoomRegistry } from '../privateRoomRegistry'

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  getUserId: vi.fn(),
  waitForClientReady: vi.fn()
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getClient: mocks.getClient,
    getUserId: mocks.getUserId,
    waitForClientReady: mocks.waitForClientReady
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() })
}))

type Handler = (event: unknown) => void

function createFakeClient(initialPrivate: boolean) {
  let isPrivate = initialPrivate
  const handlers = new Map<string, Set<Handler>>()
  const client = {
    getRooms: () => [
      {
        roomId: '!secret:test',
        currentState: {
          getStateEvents: (type: string, stateKey: string) =>
            type === 'com.hula.privacy' && stateKey === ''
              ? { getContent: () => ({ is_private: isPrivate }) }
              : undefined
        }
      }
    ],
    on: vi.fn((event: string, handler: Handler) => {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event)?.add(handler)
    }),
    off: vi.fn((event: string, handler: Handler) => {
      handlers.get(event)?.delete(handler)
    })
  }
  return {
    client,
    setPrivate: (value: boolean) => {
      isPrivate = value
    },
    emit: (event: string, ev: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler(ev)
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('privateRoomRegistry（K-49）', () => {
  it('client 未就绪时返回 false，便于调用方重试', async () => {
    mocks.getClient.mockReturnValue(null)
    await expect(loadPrivateRoomRegistry()).resolves.toBe(false)
  })

  it('按房间状态重建投影，并监听 com.hula.privacy 状态变化自动刷新', async () => {
    mocks.getUserId.mockReturnValue('@alice:test')
    const fake = createFakeClient(true)
    mocks.getClient.mockReturnValue(fake.client)

    await expect(loadPrivateRoomRegistry()).resolves.toBe(true)
    expect(isPrivateRoom('!secret:test')).toBe(true)

    // 无关状态事件不触发重建
    fake.setPrivate(false)
    fake.emit(RoomStateEvent.Events, { getType: () => 'm.room.topic' })
    await Promise.resolve()
    expect(isPrivateRoom('!secret:test')).toBe(true)

    // 私密标记被移除（如其它端修改）后，投影应随状态事件自动纠正
    fake.emit(RoomStateEvent.Events, { getType: () => 'com.hula.privacy' })
    await vi.waitFor(() => {
      expect(isPrivateRoom('!secret:test')).toBe(false)
    })
  })

  it('重复加载不重复注册状态监听', async () => {
    mocks.getUserId.mockReturnValue('@bob:test')
    const fake = createFakeClient(true)
    mocks.getClient.mockReturnValue(fake.client)

    await loadPrivateRoomRegistry()
    await loadPrivateRoomRegistry()

    const stateRegistrations = fake.client.on.mock.calls.filter((call) => call[0] === RoomStateEvent.Events)
    expect(stateRegistrations).toHaveLength(1)
  })
})
