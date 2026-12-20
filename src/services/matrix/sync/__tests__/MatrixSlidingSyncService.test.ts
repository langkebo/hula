import type { MatrixClient, Room } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlidingSync } from '@/types/matrix-js-sdk'
import { SlidingSyncEvent } from '@/types/matrix-js-sdk'
import { matrixClientService } from '../../MatrixClientService'
import matrixSlidingSyncService from '../MatrixSlidingSyncService'

const { loggerSpy } = vi.hoisted(() => ({
  loggerSpy: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => loggerSpy
}))

vi.mock('@tauri-apps/plugin-log', () => ({
  debug: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('../../MatrixClientService', () => {
  const mockService = {
    getSlidingSync: vi.fn(() => null as SlidingSync | null),
    getClient: vi.fn(() => null as MatrixClient | null),
    getRoom: vi.fn(() => null),
    subscribeRoomForSync: vi.fn(),
    updateConnectionState: vi.fn()
  }
  return {
    default: mockService,
    matrixClientService: mockService
  }
})

describe('MatrixSlidingSyncService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rebinds listeners when sliding sync instance changes', async () => {
    const oldSync = {
      on: vi.fn(),
      off: vi.fn()
    }
    const newSync = {
      on: vi.fn(),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(oldSync as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(newSync as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    expect(oldSync.on).toHaveBeenCalledTimes(2)
    expect(oldSync.off).toHaveBeenCalledTimes(2)
    expect(newSync.on).toHaveBeenCalledTimes(2)
  })

  it('invokes onUnreadCountsUpdate callback on sync complete', async () => {
    const onUnreadCountsUpdate = vi.fn()
    matrixSlidingSyncService.registerCallbacks({ onUnreadCountsUpdate })

    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.Lifecycle) {
          setTimeout(() => cb('COMPLETE', { rooms: { '!room:1': { notification_count: 5, highlight_count: 2 } } }), 0)
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(onUnreadCountsUpdate).toHaveBeenCalledWith([
      { roomId: '!room:1', unreadCount: 5, highlightCount: 2, notificationCount: 5 }
    ])
  })

  it('invokes onRoomListRefresh callback on list update', async () => {
    const onRoomListRefresh = vi.fn()
    matrixSlidingSyncService.registerCallbacks({ onRoomListRefresh })

    let lifecycleCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.Lifecycle) {
          lifecycleCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    lifecycleCallback('COMPLETE', { rooms: { '!room:1': { timeline: [{}] } } })
    lifecycleCallback('COMPLETE', { rooms: { '!room:1': { timeline: [{}] } } })

    expect(onRoomListRefresh).toHaveBeenCalled()
  })

  it('does not invoke onRoomListRefresh on initial list update', async () => {
    const onRoomListRefresh = vi.fn()
    matrixSlidingSyncService.registerCallbacks({ onRoomListRefresh })

    let lifecycleCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.Lifecycle) {
          lifecycleCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    lifecycleCallback('COMPLETE', { rooms: { '!room:1': { timeline: [{}] } } })

    expect(onRoomListRefresh).not.toHaveBeenCalled()
  })

  it('subscribes unknown rooms exactly once so the server sends initial data', async () => {
    let roomDataCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.RoomData) {
          roomDataCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    roomDataCallback('!unknown-room:example.com', {})
    roomDataCallback('!unknown-room:example.com', {})

    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(1)
    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledWith('!unknown-room:example.com')
  })

  it('does not subscribe rooms already present in the local store', async () => {
    vi.mocked(matrixClientService.getRoom).mockReturnValue({ roomId: '!known-room:example.com' } as unknown as Room)

    let roomDataCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.RoomData) {
          roomDataCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    roomDataCallback('!known-room:example.com', {})

    expect(matrixClientService.subscribeRoomForSync).not.toHaveBeenCalled()
  })

  it('retries subscribing when the previous attempt throws', async () => {
    vi.mocked(matrixClientService.getRoom).mockReturnValue(null)
    vi.mocked(matrixClientService.subscribeRoomForSync).mockImplementationOnce(() => {
      throw new Error('subscribe failed')
    })

    let roomDataCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.RoomData) {
          roomDataCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    roomDataCallback('!retry-room:example.com', {})
    roomDataCallback('!retry-room:example.com', {})

    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(2)
  })

  it('retries after the TTL and stops after the max attempt count', async () => {
    vi.mocked(matrixClientService.getRoom).mockReturnValue(null)
    vi.mocked(matrixClientService.subscribeRoomForSync).mockReset().mockReturnValue(true)

    const nowSpy = vi.spyOn(Date, 'now')
    let now = 1_000_000
    nowSpy.mockImplementation(() => now)

    let roomDataCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.RoomData) {
          roomDataCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    roomDataCallback('!slow-room:example.com', {})
    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(1)
    expect(loggerSpy.warn).not.toHaveBeenCalled()

    for (let attempt = 2; attempt <= 3; attempt += 1) {
      now += 61_000
      roomDataCallback('!slow-room:example.com', {})
      expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(attempt)
    }

    now += 61_000
    roomDataCallback('!slow-room:example.com', {})
    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(3)
    expect(loggerSpy.warn).toHaveBeenCalledWith('补订阅 3 次后房间仍未进入 store，停止重试: !slow-room:example.com')

    // 合并告警只出现一次：后续同步包不再刷日志
    loggerSpy.warn.mockClear()
    now += 61_000
    roomDataCallback('!slow-room:example.com', {})
    expect(loggerSpy.warn).not.toHaveBeenCalled()

    nowSpy.mockRestore()
  })

  it('clears the retry marker once the room appears in the store', async () => {
    vi.mocked(matrixClientService.getRoom).mockReturnValue(null)
    vi.mocked(matrixClientService.subscribeRoomForSync).mockReset().mockReturnValue(true)

    let roomDataCallback: (...args: unknown[]) => void = () => {}
    const syncInstance = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === SlidingSyncEvent.RoomData) {
          roomDataCallback = cb
        }
      }),
      off: vi.fn()
    }

    vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
    await matrixSlidingSyncService.initialize()

    roomDataCallback('!arriving-room:example.com', {})
    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(1)

    // 房间已进入 store：同一时间窗口内不会重复订阅，并清除标记
    vi.mocked(matrixClientService.getRoom).mockReturnValue({
      roomId: '!arriving-room:example.com'
    } as unknown as Room)
    roomDataCallback('!arriving-room:example.com', {})
    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(1)

    // 房间里再次消失时不受旧 TTL 标记影响，立即补订阅
    vi.mocked(matrixClientService.getRoom).mockReturnValue(null)
    roomDataCallback('!arriving-room:example.com', {})
    expect(matrixClientService.subscribeRoomForSync).toHaveBeenCalledTimes(2)
  })

  describe('lifecycle error log level', () => {
    const setupLifecycle = async () => {
      let lifecycleCallback: (...args: unknown[]) => void = () => {}
      const syncInstance = {
        on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
          if (event === SlidingSyncEvent.Lifecycle) {
            lifecycleCallback = cb
          }
        }),
        off: vi.fn()
      }

      vi.mocked(matrixClientService.getSlidingSync).mockReturnValue(syncInstance as unknown as SlidingSync)
      await matrixSlidingSyncService.initialize()
      return lifecycleCallback
    }

    it('downgrades expired position 400 lifecycle error to warn', async () => {
      const lifecycleCallback = await setupLifecycle()
      const expiredPositionError = Object.assign(
        new Error('Cl.POST /sync failed: MatrixError: [400] Invalid or expired position token'),
        { errcode: 'M_UNKNOWN_POS', httpStatus: 400 }
      )

      lifecycleCallback('ERROR', null, expiredPositionError)

      expect(loggerSpy.warn).toHaveBeenCalledWith(expect.stringContaining('expired position'))
      expect(loggerSpy.error).not.toHaveBeenCalled()
    })

    it('recognizes expired position error by message only', async () => {
      const lifecycleCallback = await setupLifecycle()
      const expiredPositionError = new Error('Invalid or expired position token')

      lifecycleCallback('ERROR', null, expiredPositionError)

      expect(loggerSpy.warn).toHaveBeenCalledWith(expect.stringContaining('Invalid or expired position'))
      expect(loggerSpy.error).not.toHaveBeenCalled()
    })

    it('keeps non-recoverable lifecycle errors at error level', async () => {
      const lifecycleCallback = await setupLifecycle()

      lifecycleCallback('ERROR', null, new Error('Internal server error'))

      expect(loggerSpy.error).toHaveBeenCalledWith('Lifecycle error: Internal server error')
      expect(loggerSpy.warn).not.toHaveBeenCalled()
    })

    it('keeps rate limit errors silent', async () => {
      const lifecycleCallback = await setupLifecycle()
      const rateLimitError = Object.assign(new Error('Rate limited'), {
        errcode: 'M_LIMIT_EXCEEDED',
        httpStatus: 429
      })

      lifecycleCallback('ERROR', null, rateLimitError)

      expect(loggerSpy.error).not.toHaveBeenCalled()
      expect(loggerSpy.warn).not.toHaveBeenCalled()
    })
  })
})
