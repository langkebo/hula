import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { MatrixClientLifecycle } from '@/services/matrix/MatrixClientLifecycle'
import { getRuntimeAwareFetch } from '@/services/matrix/network/runtimeFetch'
import { AvatarUtils } from '@/utils/AvatarUtils'

/**
 * `startClient()` 的两个用例走的是真实的重试/退避与 sync 启动编排。
 * 实测（2026-10-11）：串行 12.5s / 0.8s，全量并行时被拖到 30.7s / 5.0s
 * 而触发默认 5s 超时。这里只对这两个用例放宽（保留其余 18 例的 5s 挂起检测）。
 * 见审计报告 §12.2 / §13。
 */
const SLOW_ASYNC_START_TIMEOUT_MS = 60_000

// ---- 依赖 mock（白盒：不依赖真实 SDK / 网络）-----------------------------------

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() })
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

vi.mock('@/services/matrix/matrixClientPlatform', () => ({
  persistRefreshedToken: vi.fn(),
  setupSystemResumeListener: vi.fn(() => vi.fn())
}))

vi.mock('@/types/matrix-js-sdk', () => ({
  PendingEventOrdering: { Detached: 'detached' }
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: { setMxcResolver: vi.fn() }
}))

vi.mock('@/services/matrix/paths', () => ({
  PREFIX_V3: '/_matrix/client/v3'
}))

vi.mock('@/services/matrix/network/runtimeFetch', () => ({
  getRuntimeAwareFetch: vi.fn()
}))

// ---- 测试工具 ----------------------------------------------------------------

function makeClient(overrides: Record<string, unknown> = {}) {
  return {
    isSlidingSyncSupported: vi.fn(async () => true),
    startClient: vi.fn(async () => undefined),
    stopClient: vi.fn(),
    getProfileManager: vi.fn(() => ({ mxcUrlToHttp: vi.fn(() => 'http://resolved') })),
    getDeviceId: vi.fn(() => 'DEV1'),
    ...overrides
  }
}

function makeConnectionManager() {
  const cm = {
    client: null as ReturnType<typeof makeClient> | null,
    config: null as Record<string, unknown> | null,
    getClient: vi.fn(),
    getConfig: vi.fn(),
    shouldReuse: vi.fn(() => false),
    initialize: vi.fn(async () => undefined),
    setupResumeListener: vi.fn(),
    cleanupResumeListener: vi.fn(),
    getConnectionState: vi.fn(() => 'CONNECTED'),
    updateConnectionState: vi.fn(),
    mapSyncState: vi.fn(() => ({ connectionState: undefined, isReady: false })),
    handleSyncLifecycleError: vi.fn(),
    resetSyncErrorCount: vi.fn(),
    waitForClientReady: vi.fn<() => Promise<ReturnType<typeof makeClient> | null>>(async () => null)
  }
  cm.getClient.mockImplementation(() => cm.client)
  cm.getConfig.mockImplementation(() => cm.config)
  return cm
}

function makeEventRouter() {
  return {
    getObservedClient: vi.fn<() => ReturnType<typeof makeClient> | null>(() => null),
    detach: vi.fn(),
    setup: vi.fn(),
    setSyncStateHandler: vi.fn(),
    setLifecycleErrorHandler: vi.fn(),
    setLifecycleResetHandler: vi.fn(),
    setEventDecryptedHandler: vi.fn()
  }
}

function makeSyncManager() {
  const slidingSync = { test: true }
  const syncManager: {
    stop: ReturnType<typeof vi.fn>
    create: ReturnType<typeof vi.fn>
    get: ReturnType<typeof vi.fn>
    resetReady: ReturnType<typeof vi.fn>
    markReady: ReturnType<typeof vi.fn>
    waitForReady: ReturnType<typeof vi.fn>
    syncObj: unknown
  } = {
    stop: vi.fn(),
    create: vi.fn(() => {
      syncManager.syncObj = slidingSync
    }),
    get: vi.fn(() => syncManager.syncObj),
    resetReady: vi.fn(),
    markReady: vi.fn(),
    waitForReady: vi.fn(async () => true),
    syncObj: null
  }
  return syncManager
}

function makeGuard() {
  return {
    run: vi.fn(async (factory: () => Promise<void>) => factory()),
    reset: vi.fn(),
    isSettled: false
  }
}

function makeLifecycle(overrides: Record<string, unknown> = {}) {
  const connectionManager = makeConnectionManager()
  const eventRouter = makeEventRouter()
  const syncManager = makeSyncManager()
  const cryptoTracker = {
    resetState: vi.fn(),
    ensureCrypto: vi.fn(async () => undefined),
    releaseStoppedCryptoBinding: vi.fn(() => true),
    handleEventDecrypted: vi.fn(),
    setLateCryptoReadyHandler: vi.fn()
  }
  const tokenManager = { clear: vi.fn(), schedule: vi.fn() }
  const startClientGuard = makeGuard()
  const deps = {
    connectionManager,
    eventRouter,
    syncManager,
    cryptoTracker,
    tokenManager,
    startClientGuard,
    ...overrides
  }
  const lifecycle = new MatrixClientLifecycle(deps as never)
  return { lifecycle, deps, connectionManager, eventRouter, syncManager, cryptoTracker, tokenManager, startClientGuard }
}

describe('MatrixClientLifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('initialize', () => {
    it('shouldReuse=false 时清理旧监听器并初始化新 client', async () => {
      const { lifecycle, connectionManager, eventRouter, syncManager, cryptoTracker, startClientGuard } =
        makeLifecycle()
      const observed = makeClient()
      const newClient = makeClient()
      eventRouter.getObservedClient.mockReturnValue(observed)
      connectionManager.client = newClient
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      await lifecycle.initialize({ homeserverUrl: 'https://hs', accessToken: 'tok' } as never)

      expect(eventRouter.detach).toHaveBeenCalledWith(observed, syncManager)
      expect(syncManager.stop).toHaveBeenCalled()
      expect(cryptoTracker.resetState).toHaveBeenCalled()
      expect(startClientGuard.reset).toHaveBeenCalled()
      expect(connectionManager.initialize).toHaveBeenCalled()
      expect(AvatarUtils.setMxcResolver).toHaveBeenCalled()
    })

    it('shouldReuse=true 时跳过清理直接初始化', async () => {
      const { lifecycle, connectionManager, eventRouter, syncManager, cryptoTracker, startClientGuard } =
        makeLifecycle()
      connectionManager.shouldReuse.mockReturnValue(true)
      connectionManager.client = makeClient()

      await lifecycle.initialize({ homeserverUrl: 'https://hs' } as never)

      expect(eventRouter.detach).not.toHaveBeenCalled()
      expect(syncManager.stop).not.toHaveBeenCalled()
      expect(cryptoTracker.resetState).not.toHaveBeenCalled()
      expect(startClientGuard.reset).not.toHaveBeenCalled()
    })

    it('fallback 重建检测：client 引用变化且已 settled 时补做清理', async () => {
      const { lifecycle, connectionManager, eventRouter, syncManager, cryptoTracker, startClientGuard } =
        makeLifecycle()
      const prevClient = makeClient()
      connectionManager.client = makeClient() // 与 previousClient 不同
      connectionManager.shouldReuse.mockReturnValue(true)
      startClientGuard.isSettled = true

      // previousClient 在 initialize 前通过 getClient 获取
      connectionManager.getClient.mockReturnValueOnce(prevClient).mockReturnValue(connectionManager.client)

      await lifecycle.initialize({ homeserverUrl: 'https://hs' } as never)

      expect(eventRouter.detach).toHaveBeenCalledWith(prevClient, syncManager)
      expect(syncManager.stop).toHaveBeenCalled()
      expect(cryptoTracker.resetState).toHaveBeenCalled()
      expect(startClientGuard.reset).toHaveBeenCalled()
    })

    it('无 client 时不注册 mxc resolver', async () => {
      const { lifecycle, connectionManager } = makeLifecycle()
      connectionManager.client = null
      await lifecycle.initialize({ homeserverUrl: 'https://hs' } as never)
      expect(AvatarUtils.setMxcResolver).not.toHaveBeenCalled()
    })
  })

  describe('startClient', () => {
    const baseConfig = () => ({ homeserverUrl: 'https://hs', accessToken: 'tok' })

    it('无 client 时抛出未初始化错误', async () => {
      const { lifecycle } = makeLifecycle()
      await expect(lifecycle.startClient()).rejects.toThrow('matrix_error.common.client_not_initialized')
    })

    it(
      'Sliding Sync 可用时创建实例并启动',
      async () => {
        const made = makeLifecycle()
        const { lifecycle, connectionManager, eventRouter, syncManager, cryptoTracker } = made
        connectionManager.client = makeClient()
        connectionManager.config = baseConfig()

        await lifecycle.startClient()

        expect(syncManager.create).toHaveBeenCalled()
        expect(syncManager.resetReady).toHaveBeenCalled()
        expect(syncManager.get).toHaveBeenCalled()
        expect(cryptoTracker.ensureCrypto).toHaveBeenCalled()
        expect(eventRouter.setSyncStateHandler).toHaveBeenCalled()
        expect(eventRouter.setLifecycleErrorHandler).toHaveBeenCalled()
        expect(eventRouter.setLifecycleResetHandler).toHaveBeenCalled()
        expect(eventRouter.setEventDecryptedHandler).toHaveBeenCalled()
        expect(eventRouter.setup).toHaveBeenCalled()
        expect(connectionManager.getClient().startClient).toHaveBeenCalledWith(
          expect.objectContaining({ slidingSync: expect.any(Object), threadSupport: true })
        )
      },
      SLOW_ASYNC_START_TIMEOUT_MS
    )

    it(
      'Sliding Sync 不可用时降级到传统 /sync',
      async () => {
        const { lifecycle, connectionManager, syncManager, client } = makeStartClientEnv()
        client.isSlidingSyncSupported.mockResolvedValue(false)
        connectionManager.config = baseConfig()

        await lifecycle.startClient()

        expect(syncManager.stop).toHaveBeenCalled()
        expect(syncManager.create).not.toHaveBeenCalled()
        expect(client.startClient).toHaveBeenCalled()
      },
      SLOW_ASYNC_START_TIMEOUT_MS
    )

    it('Sliding Sync 探测抛错时保守降级', async () => {
      const { lifecycle, connectionManager, syncManager, client } = makeStartClientEnv()
      client.isSlidingSyncSupported.mockRejectedValue(new Error('probe failed'))
      connectionManager.config = baseConfig()

      await lifecycle.startClient()

      expect(syncManager.stop).toHaveBeenCalled()
      expect(syncManager.create).not.toHaveBeenCalled()
    })

    it('无 accessToken 时直接停止 sync', async () => {
      const { lifecycle, connectionManager, syncManager } = makeStartClientEnv()
      connectionManager.config = { homeserverUrl: 'https://hs' }

      await lifecycle.startClient()

      expect(syncManager.stop).toHaveBeenCalled()
      expect(syncManager.create).not.toHaveBeenCalled()
    })

    it('启动失败时置 ERROR 状态并重新抛出', async () => {
      const { lifecycle, connectionManager, client } = makeStartClientEnv()
      connectionManager.config = baseConfig()
      client.startClient.mockRejectedValue(new Error('start failed'))

      await expect(lifecycle.startClient()).rejects.toThrow('start failed')
      expect(connectionManager.updateConnectionState).toHaveBeenCalledWith('ERROR')
    })
  })

  describe('stopClient', () => {
    it('有 client 时注销监听器并停止', async () => {
      const made = makeLifecycle()
      const { lifecycle, connectionManager, eventRouter, syncManager, tokenManager, startClientGuard, cryptoTracker } =
        made
      const client = makeClient()
      connectionManager.client = client

      await lifecycle.stopClient()

      expect(tokenManager.clear).toHaveBeenCalled()
      expect(eventRouter.detach).toHaveBeenCalledWith(client, syncManager)
      expect(syncManager.stop).toHaveBeenCalled()
      expect(client.stopClient).toHaveBeenCalled()
      // D9：SDK 的 stopClient() 会清空 cryptoBackend，状态必须同步作废，
      // 否则会出现 initialized=true 而 getCrypto() 为 undefined 的脱钩。
      expect(cryptoTracker.resetState).toHaveBeenCalled()
      expect(AvatarUtils.setMxcResolver).toHaveBeenCalledWith(null)
      expect(connectionManager.updateConnectionState).toHaveBeenCalledWith('DISCONNECTED')
      expect(startClientGuard.reset).toHaveBeenCalled()
    })

    it('无 client 时仅清理 token 并返回', async () => {
      const { lifecycle, tokenManager, eventRouter } = makeLifecycle()
      await lifecycle.stopClient()
      expect(tokenManager.clear).toHaveBeenCalled()
      expect(eventRouter.detach).not.toHaveBeenCalled()
    })

    it('停止失败时重新抛出，但仍作废 crypto 状态（D9）', async () => {
      const { lifecycle, connectionManager, cryptoTracker, client } = makeStartClientEnv()
      connectionManager.client = client
      client.stopClient.mockImplementation(() => {
        throw new Error('stop failed')
      })

      await expect(lifecycle.stopClient()).rejects.toThrow('stop failed')
      expect(cryptoTracker.resetState).toHaveBeenCalled()
    })
  })

  describe('waitForClientReady / waitForSlidingSyncReady', () => {
    it('waitForClientReady 委托给 connectionManager', async () => {
      const { lifecycle, connectionManager } = makeLifecycle()
      const client = makeClient()
      connectionManager.waitForClientReady.mockResolvedValue(client)
      const result = await lifecycle.waitForClientReady({ timeoutMs: 100 })
      expect(connectionManager.waitForClientReady).toHaveBeenCalledWith({ timeoutMs: 100 })
      expect(result).toBe(client)
    })

    it('waitForSlidingSyncReady 委托给 syncManager', async () => {
      const { lifecycle, syncManager } = makeLifecycle()
      const result = await lifecycle.waitForSlidingSyncReady(5000)
      expect(syncManager.waitForReady).toHaveBeenCalledWith(5000)
      expect(result).toBe(true)
    })
  })

  describe('resolveDeviceIdByWhoami', () => {
    type FetchMock = Mock<(...args: unknown[]) => Promise<unknown>>
    const getRuntimeAwareFetchMock = getRuntimeAwareFetch as unknown as Mock<() => FetchMock>

    beforeEach(() => {
      getRuntimeAwareFetchMock.mockReset()
      getRuntimeAwareFetchMock.mockReturnValue(vi.fn() as FetchMock)
    })

    it('ok 且含 device_id 时返回 device_id', async () => {
      const fetchMock = getRuntimeAwareFetchMock() as Mock<(...args: unknown[]) => Promise<unknown>>
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ device_id: 'WHOAMI-DEV' }) })

      const { lifecycle } = makeLifecycle()
      const result = await lifecycle.resolveDeviceIdByWhoami('tok', 'https://hs/')

      expect(fetchMock).toHaveBeenCalledWith('https://hs/_matrix/client/v3/account/whoami', {
        method: 'GET',
        headers: { Authorization: 'Bearer tok' }
      })
      expect(result).toBe('WHOAMI-DEV')
    })

    it('ok 但无 device_id 时返回 undefined', async () => {
      const fetchMock = getRuntimeAwareFetchMock() as Mock<(...args: unknown[]) => Promise<unknown>>
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ user_id: '@u' }) })

      const { lifecycle } = makeLifecycle()
      expect(await lifecycle.resolveDeviceIdByWhoami('tok', 'https://hs')).toBeUndefined()
    })

    it('非 ok 非鉴权响应（503）时返回 undefined', async () => {
      const fetchMock = getRuntimeAwareFetchMock() as Mock<(...args: unknown[]) => Promise<unknown>>
      fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) })

      const { lifecycle } = makeLifecycle()
      expect(await lifecycle.resolveDeviceIdByWhoami('tok', 'https://hs')).toBeUndefined()
    })

    it('whoami 返回 401 时抛错（token 已失效，不得兜底生成随机设备）', async () => {
      const fetchMock = getRuntimeAwareFetchMock() as Mock<(...args: unknown[]) => Promise<unknown>>
      fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })

      const { lifecycle } = makeLifecycle()
      await expect(lifecycle.resolveDeviceIdByWhoami('tok', 'https://hs')).rejects.toThrow('401')
    })

    it('fetch 异常时返回 undefined', async () => {
      const fetchMock = getRuntimeAwareFetchMock() as Mock<(...args: unknown[]) => Promise<unknown>>
      fetchMock.mockRejectedValue(new Error('network error'))

      const { lifecycle } = makeLifecycle()
      expect(await lifecycle.resolveDeviceIdByWhoami('tok', 'https://hs')).toBeUndefined()
    })
  })

  describe('系统恢复重连 (forceReconnect)', () => {
    it('CONNECTED 状态下系统恢复时重建滑动同步并重启', async () => {
      vi.useFakeTimers()
      const made = makeLifecycle()
      const { lifecycle, connectionManager, eventRouter, syncManager } = made
      const client = makeClient()
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      // 进入 doStartClient 以注册 resume listener，然后触发 onResume
      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      const resumeCall = connectionManager.setupResumeListener.mock.calls[0]
      expect(resumeCall).toBeDefined()
      const onResume = resumeCall[0] as () => void

      // 触发系统恢复回调 → forceReconnect
      onResume()
      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(0)

      expect(connectionManager.updateConnectionState).toHaveBeenCalledWith('RECONNECTING')
      expect(eventRouter.detach).toHaveBeenCalledWith(client, syncManager)
      expect(syncManager.create).toHaveBeenCalled()
      expect(eventRouter.setup).toHaveBeenCalled()
      // 重连后也必须保留线程支持，否则 getThread() 失效（D14）
      expect(client.startClient).toHaveBeenCalledWith(expect.objectContaining({ threadSupport: true }))
    })

    /**
     * SDK 契约（fork `0824bb23a`，实测 node_modules/matrix-js-sdk/lib/client-lifecycle-stop.js
     * 与 lib/client.js）：
     * client.stopClient() 会 `cryptoBackend.stop()` → `RustCrypto.stop()` → `olmMachine.close()`
     * （IndexedDB 连接关闭），**并清空** client.cryptoBackend（A3）；而 `initRustCrypto()` 见
     * cryptoBackend 非空即 warn+return，`getCrypto()` 只返回该字段。
     * ⇒ 复用同一 client 重启时必须重新初始化 crypto，否则 E2EE 静默失效（系统唤醒后解不开新消息）。
     * 其中"解绑"一步（`releaseStoppedCryptoBinding`）自 A3 起是兜底，正常时序下是 no-op。
     */
    it('复用 client 重启前必须：解除已停止的 crypto 绑定 → 重新初始化 → 再 startClient', async () => {
      vi.useFakeTimers()
      const made = makeLifecycle()
      const { lifecycle, connectionManager, cryptoTracker } = made
      const client = makeClient({ getCrypto: vi.fn(() => ({ stopped: true })), cryptoBackend: { stopped: true } })
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      // 只观察 forceReconnect 这一段（清掉 doStartClient 期间的调用）
      vi.mocked(client.stopClient).mockClear()
      vi.mocked(client.startClient).mockClear()
      cryptoTracker.ensureCrypto.mockClear()
      cryptoTracker.releaseStoppedCryptoBinding.mockClear()
      cryptoTracker.resetState.mockClear()

      const onResume = connectionManager.setupResumeListener.mock.calls[0][0] as () => void
      onResume()
      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(0)

      expect(cryptoTracker.releaseStoppedCryptoBinding).toHaveBeenCalledWith(client)
      expect(cryptoTracker.ensureCrypto).toHaveBeenCalledWith(client, true)

      const orderOf = (mock: Mock) => mock.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
      expect(orderOf(vi.mocked(client.stopClient))).toBeLessThan(orderOf(cryptoTracker.releaseStoppedCryptoBinding))
      // D9：停止后必须立刻作废旧 crypto 状态，否则「重连窗口」里会读到
      // initialized=true 而 getCrypto() 为 undefined（真机脚本会直接判失败）。
      expect(orderOf(cryptoTracker.releaseStoppedCryptoBinding)).toBeLessThan(orderOf(cryptoTracker.resetState))
      expect(orderOf(cryptoTracker.resetState)).toBeLessThan(orderOf(cryptoTracker.ensureCrypto))
      expect(orderOf(cryptoTracker.ensureCrypto)).toBeLessThan(orderOf(vi.mocked(client.startClient)))
    })

    it('K-45 延迟 crypto 就绪后立即重建 sync 绑定 cryptoCallbacks（跳过退避等待）', async () => {
      vi.useFakeTimers()
      const { lifecycle, connectionManager, cryptoTracker, syncManager } = makeLifecycle()
      const client = makeClient()
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      const handler = cryptoTracker.setLateCryptoReadyHandler.mock.calls[0]?.[0] as
        | ((lateClient: unknown) => void)
        | undefined
      expect(typeof handler).toBe('function')

      vi.mocked(client.stopClient).mockClear()
      vi.mocked(client.startClient).mockClear()
      syncManager.create.mockClear()
      cryptoTracker.ensureCrypto.mockClear()

      handler!(client)
      // 不推进 1s 退避计时器，应当立即完成重建
      await vi.advanceTimersByTimeAsync(0)

      expect(client.stopClient).toHaveBeenCalledTimes(1)
      expect(cryptoTracker.ensureCrypto).toHaveBeenCalledWith(client, true)
      expect(syncManager.create).toHaveBeenCalledTimes(1)
      expect(client.startClient).toHaveBeenCalledTimes(1)
      expect(connectionManager.updateConnectionState).toHaveBeenCalledWith('RECONNECTING')
    })

    it('K-45 延迟 crypto 就绪回调忽略非当前会话 client', async () => {
      vi.useFakeTimers()
      const { lifecycle, connectionManager, cryptoTracker } = makeLifecycle()
      const client = makeClient()
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      const handler = cryptoTracker.setLateCryptoReadyHandler.mock.calls[0]?.[0] as
        | ((lateClient: unknown) => void)
        | undefined
      expect(typeof handler).toBe('function')
      vi.mocked(client.stopClient).mockClear()
      cryptoTracker.ensureCrypto.mockClear()

      handler!(makeClient())
      await vi.advanceTimersByTimeAsync(0)

      expect(client.stopClient).not.toHaveBeenCalled()
      expect(cryptoTracker.ensureCrypto).not.toHaveBeenCalled()
    })

    it('并发唤醒只触发一次重连（single-flight，H-11）', async () => {
      vi.useFakeTimers()
      const made = makeLifecycle()
      const { lifecycle, connectionManager, syncManager } = made
      const client = makeClient()
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      vi.mocked(client.stopClient).mockClear()
      vi.mocked(client.startClient).mockClear()
      syncManager.create.mockClear()

      const onResume = connectionManager.setupResumeListener.mock.calls[0][0] as () => void
      // 系统唤醒可能同时触发多个监听器回调
      onResume()
      onResume()
      onResume()

      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(0)

      expect(client.stopClient).toHaveBeenCalledTimes(1)
      expect(client.startClient).toHaveBeenCalledTimes(1)
      expect(syncManager.create).toHaveBeenCalledTimes(1)
    })

    it('连续重连失败按指数退避（1s → 2s，H-11）', async () => {
      vi.useFakeTimers()
      const made = makeLifecycle()
      const { lifecycle, connectionManager } = made
      const client = makeClient()
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      vi.mocked(client.startClient).mockReset()
      vi.mocked(client.startClient).mockRejectedValue(new Error('boom'))

      const onResume = connectionManager.setupResumeListener.mock.calls[0][0] as () => void

      // 首次重连：等待 1000ms
      onResume()
      await vi.advanceTimersByTimeAsync(999)
      expect(client.startClient).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.startClient).toHaveBeenCalledTimes(1)

      // 第二次重连（首次失败后计数未归零）：退避翻倍到 2000ms
      onResume()
      await vi.advanceTimersByTimeAsync(1999)
      expect(client.startClient).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.startClient).toHaveBeenCalledTimes(2)
    })

    it('退避期间客户端已被替换时放弃本次重连（H-11）', async () => {
      vi.useFakeTimers()
      const made = makeLifecycle()
      const { lifecycle, connectionManager, eventRouter, syncManager } = made
      const client = makeClient()
      connectionManager.client = client
      connectionManager.config = { homeserverUrl: 'https://hs', accessToken: 'tok' }

      const startPromise = lifecycle.startClient()
      await vi.advanceTimersByTimeAsync(0)
      await startPromise

      vi.mocked(client.stopClient).mockClear()
      vi.mocked(client.startClient).mockClear()
      eventRouter.detach.mockClear()

      const onResume = connectionManager.setupResumeListener.mock.calls[0][0] as () => void
      onResume()
      // 退避等待期间客户端被替换（如登出后重新登录）
      connectionManager.client = makeClient()

      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(0)

      expect(client.startClient).not.toHaveBeenCalled()
      expect(eventRouter.detach).not.toHaveBeenCalledWith(client, syncManager)
    })
  })
})

// 辅助：构造带 client 的 startClient 环境
function makeStartClientEnv() {
  const made = makeLifecycle()
  const client = makeClient()
  made.connectionManager.client = client
  return { ...made, client }
}
