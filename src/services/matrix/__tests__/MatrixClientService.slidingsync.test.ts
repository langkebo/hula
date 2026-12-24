import type { MatrixClient, SlidingSync } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatrixClientConfig } from '../MatrixClientService'
import { matrixClientService } from '../MatrixClientService'

// Mock matrix-js-sdk
vi.mock('matrix-js-sdk', () => ({
  createClient: vi.fn(() => ({
    login: vi.fn(),
    loginRequest: vi.fn(),
    startClient: vi.fn(),
    stopClient: vi.fn(),
    logout: vi.fn(),
    whoami: vi.fn().mockResolvedValue({ user_id: '@test:example.com', device_id: 'DEVICE123' }),
    getCrypto: vi.fn(() => undefined),
    initRustCrypto: vi.fn().mockResolvedValue(undefined),
    getUserId: vi.fn(() => '@test:example.com'),
    getDeviceId: vi.fn(() => 'DEVICE123'),
    isSlidingSyncSupported: vi.fn().mockResolvedValue(true),
    on: vi.fn(),
    off: vi.fn()
  })),
  SlidingSync: class {
    start = vi.fn()
    stop = vi.fn()
    on = vi.fn()
    off = vi.fn()
    /** R-11：MatrixSyncManager.create() 注册 profile_updates 扩展，桩必须实现 */
    registerExtension = vi.fn()
    /** 房间订阅：MatrixSyncManager.create() 会重放订阅，桩必须实现 */
    modifyRoomSubscriptions = vi.fn()
  },
  SlidingSyncEvent: {
    RoomData: 'SlidingSync.RoomData',
    Lifecycle: 'SlidingSync.Lifecycle'
  },
  SlidingSyncState: {
    RequestFinished: 'FINISHED',
    Complete: 'COMPLETE'
  },
  PendingEventOrdering: {
    Detached: 'detached'
  },
  // MatrixEventRouter 订阅 RoomMemberEvent.Typing（根出口枚举），mock 需补齐
  RoomMemberEvent: {
    Typing: 'RoomMember.typing'
  },
  // W2: storeFactory 走 MemoryStore fallback 时需要这些类。
  MemoryStore: class {},
  IndexedDBStore: class {}
}))

// Mock logger（hoisted 共享对象，便于断言 error 被调用）
const { loggerMocks } = vi.hoisted(() => ({
  loggerMocks: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => loggerMocks
}))

vi.mock('../sdk-compat', () => ({
  ensureMatrixSdkCompat: vi.fn(),
  extendMatrixClientWithManagers: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('matrix-js-sdk/friend', () => ({
  extendMatrixClient: vi.fn()
}))

// Mock runtime fetch
vi.mock('@/services/matrix/network/runtimeFetch', () => ({
  getRuntimeAwareFetch: vi.fn(() => global.fetch),
  getRuntimeAwareFetchFn: vi.fn(() => undefined)
}))

// Mock crypto storage key：测试环境无 keychain / 本地解锁密钥，真实实现会 fail-closed
// 直接跳过 initRustCrypto（不落明文）。此处返回稳定 32 字节密钥以覆盖初始化路径。
vi.mock('@/services/secure/cryptoStorageKey', () => ({
  getOrCreateCryptoStorageKey: vi.fn(async () => new Uint8Array(32)),
  logCryptoStorageKeyBackend: vi.fn(async () => undefined)
}))

describe('MatrixClientService - SlidingSync 初始化修复', () => {
  type RustCryptoCapableClient = MatrixClient & {
    initRustCrypto?: ReturnType<typeof vi.fn>
    getCrypto?: ReturnType<typeof vi.fn>
  }

  type MatrixClientServiceInternals = {
    connectionManager: { setClient: (c: unknown) => void; getClient: () => unknown }
    slidingSyncInstance: SlidingSync | null
    config: MatrixClientConfig | null
    observedClient: MatrixClient | null
    eventListeners: Map<string, Set<(...args: unknown[]) => void>>
    connectionState: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR'
  }

  const testConfig: MatrixClientConfig = {
    homeserverUrl: 'http://localhost:28008',
    accessToken: 'test_token_123',
    userId: '@test:example.com',
    deviceId: 'DEVICE123'
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    // 完整重置连接管理器（含 config），确保幂等守卫从干净状态判断
    ;(
      matrixClientService as unknown as {
        connectionManager: { resetState: () => void }
      }
    ).connectionManager.resetState()
    ;(matrixClientService as unknown as MatrixClientServiceInternals).slidingSyncInstance = null
    ;(matrixClientService as unknown as MatrixClientServiceInternals).config = null
    ;(matrixClientService as unknown as MatrixClientServiceInternals).observedClient = null
    ;(matrixClientService as unknown as MatrixClientServiceInternals).eventListeners = new Map()
    ;(matrixClientService as unknown as MatrixClientServiceInternals).connectionState = 'DISCONNECTED'
  })

  afterEach(async () => {
    await matrixClientService.stopClient()
  })

  describe('initialize()', () => {
    it('应该在没有 accessToken 的情况下也能初始化', async () => {
      const configWithoutToken: MatrixClientConfig = {
        homeserverUrl: 'http://localhost:28008'
      }

      await expect(matrixClientService.initialize(configWithoutToken)).resolves.not.toThrow()

      const client = matrixClientService.getClient()
      expect(client).not.toBeNull()
    })

    it('应该在有 accessToken 的情况下初始化', async () => {
      await expect(matrixClientService.initialize(testConfig)).resolves.not.toThrow()

      const client = matrixClientService.getClient()
      expect(client).not.toBeNull()
    })

    it('不应该在 initialize() 阶段创建 SlidingSync', async () => {
      await matrixClientService.initialize(testConfig)

      // SlidingSync 应该还没有创建
      const slidingSync = matrixClientService.getSlidingSync()
      expect(slidingSync).toBeNull()
    })
  })

  describe('startClient()', () => {
    it('应该在启动客户端前初始化 Rust Crypto', async () => {
      await matrixClientService.initialize(testConfig)
      await matrixClientService.startClient()

      const client = matrixClientService.getClient() as RustCryptoCapableClient | null
      expect(client?.initRustCrypto).toHaveBeenCalledTimes(1)
      expect(client?.initRustCrypto).toHaveBeenCalledWith(
        expect.objectContaining({
          useIndexedDB: typeof globalThis.indexedDB !== 'undefined',
          storageKey: expect.any(Uint8Array)
        })
      )
    })

    it('应该在缺少 deviceId 时跳过 Rust Crypto 初始化但继续启动', async () => {
      await matrixClientService.initialize(testConfig)

      const client = matrixClientService.getClient() as RustCryptoCapableClient | null
      if (client) {
        // D9：ensureCrypto 入口的 bindClient 会先读一次 deviceId 判定状态归属，
        // 不能用 mockReturnValueOnce（会被入口消耗，随后误判为有 deviceId 而初始化 crypto）。
        vi.mocked(client.getDeviceId).mockReturnValue(null)
      }

      await expect(matrixClientService.startClient()).resolves.toBeUndefined()
      expect(client?.initRustCrypto).not.toHaveBeenCalled()
      expect(client?.startClient).toHaveBeenCalledTimes(1)
    })

    it('应该在 startClient() 时创建 SlidingSync 实例', async () => {
      await matrixClientService.initialize(testConfig)
      await matrixClientService.startClient()

      const slidingSync = matrixClientService.getSlidingSync()
      expect(slidingSync).not.toBeNull()
    })

    it('应该通过 startClient 选项把 SlidingSync 交给 SDK', async () => {
      await matrixClientService.initialize(testConfig)
      await matrixClientService.startClient()

      const client = matrixClientService.getClient()
      const slidingSync = matrixClientService.getSlidingSync() as { start: ReturnType<typeof vi.fn> } | null
      expect(client?.startClient).toHaveBeenCalledTimes(1)
      expect(client?.startClient).toHaveBeenCalledWith(
        expect.objectContaining({
          initialSyncLimit: 20,
          pendingEventOrdering: 'detached',
          slidingSync
        })
      )
      expect(slidingSync?.start).not.toHaveBeenCalled()
    })

    it('应该在没有 accessToken 时不创建 SlidingSync', async () => {
      const configWithoutToken: MatrixClientConfig = {
        homeserverUrl: 'http://localhost:28008'
      }

      await matrixClientService.initialize(configWithoutToken)
      await matrixClientService.startClient()

      const slidingSync = matrixClientService.getSlidingSync()
      expect(slidingSync).toBeNull()
    })

    it('应该在客户端未初始化时抛出错误', async () => {
      await expect(matrixClientService.startClient()).rejects.toThrow('客户端未初始化')
    })
  })

  describe('login()', () => {
    it('应该在登录成功后更新凭据但不自动创建 SlidingSync', async () => {
      await matrixClientService.initialize({
        homeserverUrl: 'http://localhost:28008'
      })

      // Mock 登录响应
      const mockClient = matrixClientService.getClient()
      if (mockClient) {
        vi.mocked(mockClient.loginRequest).mockResolvedValue({
          access_token: 'new_token',
          user_id: '@test:example.com',
          device_id: 'DEVICE123'
        })
      }

      const result = await matrixClientService.login('test', 'password')

      expect(result.success).toBe(true)
      expect(result.accessToken).toBe('new_token')

      // 登录只更新凭据，实际启动由外层 store 调用 startClient()
      const slidingSync = matrixClientService.getSlidingSync()
      expect(slidingSync).toBeNull()
    })
  })

  describe('loginWithToken()', () => {
    it('应该在 token 恢复缺少 deviceId 时于首次 initialize 前通过 SDK whoami 预解析（只 init 一次）', async () => {
      const { createClient } = await import('matrix-js-sdk')
      // 模拟 SDK whoami（临时 client 带 token 调用，无需已初始化的 client）
      const whoamiMock = vi.fn().mockResolvedValue({
        user_id: '@restore:example.com',
        device_id: 'RESTOREDEVICE'
      })
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)

      vi.mocked(createClient).mockImplementation(
        () =>
          ({
            login: vi.fn(),
            loginRequest: vi.fn(),
            startClient: vi.fn(),
            stopClient: vi.fn(),
            logout: vi.fn(),
            whoami: whoamiMock,
            getCrypto: vi.fn(() => undefined),
            initRustCrypto: vi.fn().mockResolvedValue(undefined),
            getUserId: vi.fn(() => '@restore:example.com'),
            getDeviceId: vi.fn(() => null),
            on: vi.fn(),
            off: vi.fn()
          }) as any
      )

      await matrixClientService.initialize({
        homeserverUrl: 'http://localhost:28008'
      })

      const result = await matrixClientService.loginWithToken('restore-token', '@restore:example.com')

      // whoami 应在首次 initialize 前通过 SDK client 调用一次，不再自建 HTTP 请求
      expect(whoamiMock).toHaveBeenCalledTimes(1)
      expect(fetchSpy).not.toHaveBeenCalled()
      // deviceId 在首次 init 前已解析：临时 whoami client + pre-init 无 deviceId + loginWithToken 带 deviceId 共 3 次，
      // 但绝不出现「无 deviceId 建 client 后又带 deviceId 二次 init」的泄漏
      const initCalls = vi.mocked(createClient).mock.calls
      const preInitCall = initCalls.find((c) => !(c[0] as { deviceId?: string }).deviceId)
      const tokenInitCall = initCalls.find((c) => (c[0] as { deviceId?: string }).deviceId === 'RESTOREDEVICE')
      expect(preInitCall).toBeDefined()
      expect(tokenInitCall).toBeDefined()
      // 不应出现「先无 deviceId 的 loginWithToken init，再带 deviceId 的二次 init」
      expect(initCalls.length).toBe(3)

      expect(result).toEqual({
        success: true,
        userId: '@restore:example.com',
        deviceId: 'RESTOREDEVICE',
        accessToken: 'restore-token'
      })
    })

    it('已持久化 deviceId 时应短路，不发起 whoami 请求', async () => {
      const { createClient } = await import('matrix-js-sdk')
      const whoamiMock = vi.fn()
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)

      vi.mocked(createClient).mockImplementation(
        () =>
          ({
            login: vi.fn(),
            loginRequest: vi.fn(),
            startClient: vi.fn(),
            stopClient: vi.fn(),
            logout: vi.fn(),
            whoami: whoamiMock,
            getCrypto: vi.fn(() => undefined),
            initRustCrypto: vi.fn().mockResolvedValue(undefined),
            getUserId: vi.fn(() => '@restore:example.com'),
            getDeviceId: vi.fn(() => 'PERSISTED_DEVICE'),
            on: vi.fn(),
            off: vi.fn()
          }) as any
      )

      // 预置带 deviceId 的配置（模拟会话恢复时已持久化设备）
      await matrixClientService.initialize({
        homeserverUrl: 'http://localhost:28008',
        deviceId: 'PERSISTED_DEVICE'
      })

      const result = await matrixClientService.loginWithToken('restore-token', '@restore:example.com')

      // 已有 deviceId → 不应产生任何 whoami 往返
      expect(whoamiMock).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(result.deviceId).toBe('PERSISTED_DEVICE')
    })
  })

  describe('错误处理', () => {
    it('应该在同步错误时记录详细日志', async () => {
      await matrixClientService.initialize(testConfig)
      await matrixClientService.startClient()

      // 触发同步错误（非限流/超时，应输出 error 级日志）
      const client = matrixClientService.getClient()
      const syncListener = vi.mocked(client!.on).mock.calls.find((call) => call[0] === 'sync')?.[1] as
        | ((state: string, prevState?: string, data?: unknown) => void)
        | undefined
      expect(syncListener).toBeTypeOf('function')

      syncListener?.('ERROR', 'SYNCING', { errcode: 'M_UNKNOWN', error: 'Test error' })

      // ConnectionManager.mapSyncState 对非限流/超时错误输出 error 级日志
      expect(loggerMocks.error).toHaveBeenCalledWith(expect.stringContaining('同步错误'), expect.anything())
    })
  })

  describe('连接状态管理', () => {
    it('应该正确更新连接状态', async () => {
      await matrixClientService.initialize(testConfig)

      expect(matrixClientService.getConnectionState()).toBe('CONNECTING')

      await matrixClientService.startClient()
      const client = matrixClientService.getClient()
      const syncListener = vi.mocked(client!.on).mock.calls.find((call) => call[0] === 'sync')?.[1] as
        | ((state: string, prevState?: string, data?: unknown) => void)
        | undefined

      syncListener?.('SYNCING', 'CONNECTING')

      expect(matrixClientService.getConnectionState()).toBe('CONNECTED')
    })

    it('应该在启用 SlidingSync 时仍由 sync 事件驱动连接状态', async () => {
      await matrixClientService.initialize(testConfig)
      await matrixClientService.startClient()

      const states: string[] = []
      matrixClientService.on('connectionState', (data: unknown) => {
        states.push((data as { state: string }).state)
      })

      const client = matrixClientService.getClient()
      const syncListener = vi.mocked(client!.on).mock.calls.find((call) => call[0] === 'sync')?.[1] as
        | ((state: string, prevState?: string, data?: unknown) => void)
        | undefined

      syncListener?.('RECONNECTING', 'SYNCING')
      expect(matrixClientService.getConnectionState()).toBe('RECONNECTING')

      syncListener?.('SYNCING', 'RECONNECTING')
      expect(matrixClientService.getConnectionState()).toBe('CONNECTED')

      syncListener?.('STOPPED', 'SYNCING')
      expect(matrixClientService.getConnectionState()).toBe('DISCONNECTED')
      expect(states).toEqual(['RECONNECTING', 'CONNECTED', 'DISCONNECTED'])
    })

    it('应该在初始化异常时设置 ERROR 状态', async () => {
      const { createClient } = await import('matrix-js-sdk')
      vi.mocked(createClient).mockImplementationOnce(() => {
        throw new Error('init failed')
      })

      await expect(
        matrixClientService.initialize({
          homeserverUrl: 'http://localhost:28008'
        })
      ).rejects.toThrow('init failed')

      expect(matrixClientService.getConnectionState()).toBe('ERROR')
    })
  })
})
