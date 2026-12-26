/**
 * M-2 / P0-5 回归测试：MatrixSpaceService.getUserSpaces 在冷启动与浏览器模式下的行为
 *
 * 验证：
 *   1. 冷启动 client 未就绪：等待客户端就绪超时后抛出 SpaceClientNotReadyError（不再误返回空数组）
 *   2. manager.getUserSpaces() 挂起：3s 超时后抛出 SpaceQueryTimeoutError，供 UI 展示重试
 *   3. manager 抛错且本地有空间缓存：fallback 到 client.getRooms() 返回空间房间
 *   4. manager 抛错且本地无缓存：向上抛错，与「确实没有空间」区分
 */
import type { MatrixClient } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../../MatrixClientService'
import { matrixSpaceService } from '../MatrixSpaceService'
import { SpaceClientNotReadyError, SpaceQueryTimeoutError } from '../spaceQueries'

const asMatrixClient = <T extends object>(client: T) => client as unknown as MatrixClient

describe('MatrixSpaceService M-2 / P0-5: 冷启动 getUserSpaces 就绪等待与抗挂起', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
  })

  it('client 未就绪时应等待就绪超时并抛出 SpaceClientNotReadyError', async () => {
    vi.mocked(matrixClientService.getClient).mockReturnValue(null)
    vi.spyOn(matrixClientService, 'waitForClientReady').mockRejectedValue(new Error('client ready timeout'))

    await expect(matrixSpaceService.getUserSpaces()).rejects.toBeInstanceOf(SpaceClientNotReadyError)
  })

  it('manager.getUserSpaces() 永不 resolve 且无本地缓存时，应在 3s 后抛出 SpaceQueryTimeoutError', async () => {
    // 模拟浏览器模式下 SDK 等待 sync 导致的挂起
    const hangingPromise = new Promise<never>(() => {
      // 永不 resolve
    })
    const mockClient = asMatrixClient({
      getSpaceManager: () => ({
        query: {
          getUserSpaces: () => hangingPromise
        }
      }),
      getRooms: () => []
    })
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient)

    const start = Date.now()
    await expect(matrixSpaceService.getUserSpaces()).rejects.toBeInstanceOf(SpaceQueryTimeoutError)
    expect(Date.now() - start).toBeLessThan(4000)
  }, 10000)

  it('manager.getUserSpaces() 抛错时，应 fallback 到 client.getRooms() 并返回空间房间', async () => {
    const mockSpaceRoom = {
      roomId: '!space:server',
      name: 'Main Space',
      topic: 'Topic',
      getMxcAvatarUrl: () => 'mxc://avatar',
      getJoinedMembers: () => [{ userId: '@u:server' }],
      currentState: { getStateEvents: () => [] },
      isSpaceRoom: () => true
    }
    const mockNormalRoom = {
      isSpaceRoom: () => false
    }
    const mockClient = asMatrixClient({
      getSpaceManager: () => ({
        query: {
          getUserSpaces: () => Promise.reject(new Error('sync not ready'))
        }
      }),
      getRooms: () => [mockSpaceRoom, mockNormalRoom]
    })
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient)

    const result = await matrixSpaceService.getUserSpaces()

    expect(result).toHaveLength(1)
    expect(result[0].spaceId).toBe('!space:server')
  })

  it('manager.getUserSpaces() 抛错且 client.getRooms() 也失败时，应向上抛错', async () => {
    const mockClient = asMatrixClient({
      getSpaceManager: () => ({
        query: {
          getUserSpaces: () => Promise.reject(new Error('manager error'))
        }
      }),
      getRooms: () => {
        throw new Error('client not ready')
      }
    })
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient)

    await expect(matrixSpaceService.getUserSpaces()).rejects.toThrow('manager error')
  })
})
