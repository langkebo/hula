import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { err, ok } from '@/common/result'
import { TauriCommand } from '@/enums'
import type { UserInfoType } from '@/services/types/user'
import { SessionRestoreService } from '../SessionRestoreService'
import type { SessionRuntimeHost } from '../sessionRuntimeInternal'
import { SessionRuntimeState } from '../sessionRuntimeInternal'
import { makeStoredTokens } from './fixtures/session'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

vi.mock('@/services/backend/config', () => ({
  resolveMatrixSessionEndpointConfig: () => ({
    homeserverUrl: 'https://matrix.test',
    identityServerUrl: 'https://id.test'
  })
}))

vi.mock('@/services/backend/tauriCommand', () => ({
  switchUserDatabase: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/services/matrix/matrixSessionState', () => ({
  patchMatrixSessionSnapshot: vi.fn()
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: vi.fn().mockReturnValue(true)
}))

vi.mock('@/utils/AppStateReady', () => ({
  ensureAppStateReady: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/utils/TauriInvokeHandler', () => ({
  invokeWithErrorHandler: vi.fn().mockResolvedValue(undefined),
  invokeWithResult: vi.fn()
}))

// matrixClientService 仅用于 waitSyncPrepared 的事件监听与 poll 轮询
vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    on: vi.fn(),
    off: vi.fn(),
    getClient: vi.fn()
  }
}))

const { switchUserDatabase } = await import('@/services/backend/tauriCommand')
const { patchMatrixSessionSnapshot } = await import('@/services/matrix/matrixSessionState')
const { hasTauriRuntime } = await import('@/utils/AppHarness')
const { ensureAppStateReady } = await import('@/utils/AppStateReady')
const { invokeWithErrorHandler, invokeWithResult } = await import('@/utils/TauriInvokeHandler')
const { matrixClientService } = await import('@/services/matrix/MatrixClientService')

const switchUserDatabaseMock = vi.mocked(switchUserDatabase)
const patchMatrixSessionSnapshotMock = vi.mocked(patchMatrixSessionSnapshot)
const hasTauriRuntimeMock = vi.mocked(hasTauriRuntime)
const ensureAppStateReadyMock = vi.mocked(ensureAppStateReady)
const invokeWithErrorHandlerMock = vi.mocked(invokeWithErrorHandler)
const invokeWithResultMock = vi.mocked(invokeWithResult)
const clientOnMock = vi.mocked(matrixClientService.on)
const clientOffMock = vi.mocked(matrixClientService.off)
const clientGetMock = vi.mocked(matrixClientService.getClient)

function createMockHost(overrides?: Partial<SessionRuntimeHost>): {
  host: SessionRuntimeHost
  mocks: Record<string, ReturnType<typeof vi.fn>>
} {
  const mocks = {
    isLoggedIn: vi.fn().mockReturnValue(true),
    isInitialized: vi.fn().mockReturnValue(true),
    getAccessToken: vi.fn().mockReturnValue('access-token'),
    getCurrentClientDeviceId: vi.fn().mockReturnValue('DEV1'),
    resolveDisplayName: vi.fn().mockReturnValue('Alice'),
    initUserInfo: vi.fn(),
    bootstrapPostLoginState: vi.fn().mockResolvedValue(undefined),
    initialize: vi.fn().mockResolvedValue(undefined),
    loginWithToken: vi.fn().mockResolvedValue(true)
  }

  const port = {
    matrix: {
      getClient: vi.fn(),
      getUserId: vi.fn().mockReturnValue('@alice:test'),
      isLoggedIn: mocks.isLoggedIn,
      isInitialized: mocks.isInitialized,
      getLastError: vi.fn(),
      getAccessToken: mocks.getAccessToken,
      getRefreshToken: vi.fn().mockReturnValue('refresh-token'),
      getHomeserverUrl: vi.fn(),
      initialize: mocks.initialize,
      login: vi.fn().mockResolvedValue(true),
      completeSSOLogin: vi.fn().mockResolvedValue(true),
      loginWithToken: mocks.loginWithToken,
      logout: vi.fn().mockResolvedValue(undefined)
    },
    user: {
      getUserInfo: vi.fn(),
      setUserInfo: vi.fn(),
      initUserInfo: mocks.initUserInfo,
      clearUser: vi.fn(),
      fetchUserProfile: vi.fn().mockResolvedValue(null),
      updateProfileFields: vi.fn()
    },
    room: {
      getRoomList: vi.fn().mockReturnValue([]),
      getMessages: vi.fn().mockReturnValue([]),
      resetState: vi.fn(),
      setupEventListeners: vi.fn().mockResolvedValue(undefined),
      loadRooms: vi.fn().mockResolvedValue(true)
    },
    chat: {
      getSessionList: vi.fn().mockResolvedValue(undefined),
      getSessionListValue: vi.fn().mockReturnValue([]),
      clearMessages: vi.fn()
    },
    group: {
      clearGroupDetails: vi.fn(),
      clearGroupStore: vi.fn(),
      updateUserPresence: vi.fn()
    },
    unread: {
      reset: vi.fn()
    },
    contact: {
      updateContactPresence: vi.fn()
    },
    global: {
      getCurrentSessionRoomId: vi.fn(),
      updateCurrentSessionRoomId: vi.fn(),
      setTrayMenuShow: vi.fn()
    },
    loginHistory: {
      addLoginHistory: vi.fn()
    },
    emoji: {
      initEmojis: vi.fn().mockResolvedValue(undefined),
      prefetchEmojiToLocal: vi.fn().mockResolvedValue(undefined)
    },
    setting: {
      closeAutoLogin: vi.fn()
    }
  }

  const host = {
    port,
    getCurrentClientDeviceId: mocks.getCurrentClientDeviceId,
    resolveDisplayName: mocks.resolveDisplayName,
    clearUserLocalStorage: vi.fn(),
    clearMessageCache: vi.fn(),
    getStoredTokens: vi.fn().mockResolvedValue({ token: null, refreshToken: null }),
    restoreWithAccessToken: vi.fn().mockResolvedValue(undefined),
    bootstrapPostLoginState: mocks.bootstrapPostLoginState,
    waitSyncPrepared: vi.fn().mockResolvedValue(undefined),
    resetLocalSessionState: vi.fn().mockResolvedValue(undefined),
    ...overrides
  } as unknown as SessionRuntimeHost

  return { host, mocks }
}

describe('SessionRestoreService.getStoredTokens', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hasTauriRuntimeMock.mockReturnValue(true)
  })

  it('returns the runtime access token in non-Tauri environments', async () => {
    hasTauriRuntimeMock.mockReturnValue(false)
    const { host, mocks } = createMockHost()
    mocks.getAccessToken.mockReturnValue('web-token')

    const service = new SessionRestoreService(host, new SessionRuntimeState())
    const result = await service.getStoredTokens()

    expect(result).toEqual({ token: 'web-token', refreshToken: null })
    expect(ensureAppStateReadyMock).not.toHaveBeenCalled()
  })

  it('returns null tokens in non-Tauri environments without a token', async () => {
    hasTauriRuntimeMock.mockReturnValue(false)
    const { host, mocks } = createMockHost()
    mocks.getAccessToken.mockReturnValue(undefined)

    const service = new SessionRestoreService(host, new SessionRuntimeState())
    const result = await service.getStoredTokens()

    expect(result).toEqual({ token: null, refreshToken: null })
  })

  it('returns stored tokens from the backend in Tauri environments', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok({ token: 'stored', refreshToken: 'refresh' }) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
    )
    const { host } = createMockHost()

    const service = new SessionRestoreService(host, new SessionRuntimeState())
    const result = await service.getStoredTokens()

    expect(invokeWithResultMock).toHaveBeenCalledWith(TauriCommand.GET_USER_TOKENS)
    expect(result).toEqual({ token: 'stored', refreshToken: 'refresh' })
  })

  it('returns null tokens when the backend request fails', async () => {
    invokeWithResultMock.mockResolvedValue(
      err(new Error('backend down')) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
    )
    const { host } = createMockHost()

    const service = new SessionRestoreService(host, new SessionRuntimeState())
    const result = await service.getStoredTokens()

    expect(result).toEqual({ token: null, refreshToken: null })
  })

  // ── 浏览器 Tauri shim：hasTauriRuntime() 为真但 Rust 存储不可用 ──────────────
  // 这是「刷新页面必掉登录」的根因场景：IPC 拿不到 token，必须回退到 at-rest 凭证。
  describe('Rust 侧无令牌时回退浏览器 at-rest token', () => {
    beforeEach(() => {
      window.localStorage.clear()
      // shim 场景需要显式开关（真机默认不落 localStorage）
      window.localStorage.setItem('tjg:session:web-fallback', '1')
      window.localStorage.setItem('tjg.matrix.accessToken', 'web-fallback-token')
    })

    afterEach(() => {
      window.localStorage.clear()
    })

    it('IPC 返回空令牌时用 localStorage 兜底', async () => {
      invokeWithResultMock.mockResolvedValue(
        ok({ token: null, refreshToken: null }) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
      )
      const { host } = createMockHost()

      const service = new SessionRestoreService(host, new SessionRuntimeState())
      const result = await service.getStoredTokens()

      expect(result.token).toBe('web-fallback-token')
    })

    it('IPC 直接失败时同样兜底（不能因为一次 IPC 失败就判定未登录）', async () => {
      invokeWithResultMock.mockResolvedValue(
        err(new Error('shim: command not found')) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
      )
      const { host } = createMockHost()

      const service = new SessionRestoreService(host, new SessionRuntimeState())
      const result = await service.getStoredTokens()

      expect(result.token).toBe('web-fallback-token')
    })

    it('开关关闭时不回退（真机语义：凭证只由 Rust 保管）', async () => {
      window.localStorage.removeItem('tjg:session:web-fallback')
      invokeWithResultMock.mockResolvedValue(
        ok({ token: null, refreshToken: null }) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
      )
      const { host } = createMockHost()

      const service = new SessionRestoreService(host, new SessionRuntimeState())
      const result = await service.getStoredTokens()

      expect(result).toEqual({ token: null, refreshToken: null })
    })
  })
})

describe('SessionRestoreService.hasAuthenticatedSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns true when already logged in', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(true)
    const state = new SessionRuntimeState()
    state.cachedHasSession = false

    const service = new SessionRestoreService(host, state)
    const result = await service.hasAuthenticatedSession()

    expect(result).toBe(true)
    // 已登录快速路径会清空缓存
    expect(state.cachedHasSession).toBeNull()
    expect(service.getStoredTokens).toBeDefined()
    expect(invokeWithResultMock).not.toHaveBeenCalled()
  })

  it('returns false when initialized but not logged in', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(true)

    const service = new SessionRestoreService(host, new SessionRuntimeState())
    const result = await service.hasAuthenticatedSession()

    expect(result).toBe(false)
  })

  it('returns the cached value when not logged in and not initialized', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(false)
    const state = new SessionRuntimeState()
    state.cachedHasSession = true

    const service = new SessionRestoreService(host, state)
    const result = await service.hasAuthenticatedSession()

    expect(result).toBe(true)
  })

  it('computes hasSession from stored tokens and caches it', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(false)
    const state = new SessionRuntimeState()
    const service = new SessionRestoreService(host, state)
    const getStoredTokensSpy = vi
      .spyOn(service, 'getStoredTokens')
      .mockResolvedValue({ token: 'found', refreshToken: null })

    const result = await service.hasAuthenticatedSession()

    expect(result).toBe(true)
    expect(state.cachedHasSession).toBe(true)
    expect(getStoredTokensSpy).toHaveBeenCalled()
    getStoredTokensSpy.mockRestore()
  })

  it('does not cache a negative result so a transient failure can be retried (D2/D12)', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(false)
    const state = new SessionRuntimeState()
    const service = new SessionRestoreService(host, state)
    const getStoredTokensSpy = vi
      .spyOn(service, 'getStoredTokens')
      .mockResolvedValueOnce(makeStoredTokens(null, null))
      .mockResolvedValueOnce(makeStoredTokens(null, 'found'))

    expect(await service.hasAuthenticatedSession()).toBe(false)
    // 冷启动早期的瞬时 IPC/DB 失败不能固化成永久「无会话」
    expect(state.cachedHasSession).toBeNull()

    expect(await service.hasAuthenticatedSession()).toBe(true)
    expect(state.cachedHasSession).toBe(true)
    expect(getStoredTokensSpy).toHaveBeenCalledTimes(2)
  })

  it('冷启动门禁阶段持久化账号与默认库旧账号 token 不一致时切换用户库并保持已登录（K-48）', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(false)
    vi.mocked(host.port.user.getUserInfo).mockReturnValue({ uid: '@alice:test' } as UserInfoType)
    let activeAccount = '@bob:test'
    switchUserDatabaseMock.mockImplementationOnce(async (uid: string) => {
      activeAccount = uid
    })
    invokeWithResultMock.mockImplementation(
      async () =>
        ok(
          activeAccount === '@alice:test'
            ? makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
            : makeStoredTokens('@bob:test', 'token-b', 'refresh-b')
        ) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
    )
    const state = new SessionRuntimeState()
    const service = new SessionRestoreService(host, state)

    expect(await service.hasAuthenticatedSession()).toBe(true)
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
    expect(invokeWithResultMock).toHaveBeenCalledTimes(3)
    expect(state.cachedHasSession).toBe(true)
  })

  it('门禁未解锁导致当前用户库凭证暂不可读时保持乐观已登录，不采用旧账号 token（K-48）', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(false)
    vi.mocked(host.port.user.getUserInfo).mockReturnValue({ uid: '@alice:test' } as UserInfoType)
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@bob:test', 'token-b', 'refresh-b')) as unknown as Awaited<
        ReturnType<typeof invokeWithResult>
      >
    )
    const state = new SessionRuntimeState()
    const service = new SessionRestoreService(host, state)

    expect(await service.hasAuthenticatedSession()).toBe(true)
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
    expect(state.cachedHasSession).toBe(true)
  })

  it('returns false when getStoredTokens throws', async () => {
    const { host, mocks } = createMockHost()
    mocks.isLoggedIn.mockReturnValue(false)
    mocks.isInitialized.mockReturnValue(false)
    const state = new SessionRuntimeState()
    const service = new SessionRestoreService(host, state)
    vi.spyOn(service, 'getStoredTokens').mockRejectedValue(new Error('boom'))

    const result = await service.hasAuthenticatedSession()

    expect(result).toBe(false)
  })
})

describe('SessionRestoreService.restoreWithAccessToken', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    hasTauriRuntimeMock.mockReturnValue(true)
  })

  it('throws when uid is missing', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.restoreWithAccessToken({ uid: '', accessToken: 'token' })).rejects.toThrow(
      'matrix_error.auth.user_id_missing'
    )
  })

  it('throws when accessToken is missing', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.restoreWithAccessToken({ uid: '@a:test', accessToken: '' })).rejects.toThrow(
      'matrix_error.auth.access_token_missing'
    )
  })

  it('restores the session and initializes user info', async () => {
    const { host, mocks } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({
      uid: '@alice:test',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      displayName: 'Alice',
      account: 'alice'
    })

    expect(ensureAppStateReadyMock).toHaveBeenCalled()
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
    expect(mocks.initialize).toHaveBeenCalledWith({
      homeserverUrl: 'https://matrix.test',
      identityServerUrl: 'https://id.test',
      accessToken: 'access-token',
      userId: '@alice:test',
      allowInsecureHttp: false
    })
    expect(mocks.loginWithToken).toHaveBeenCalledWith('access-token', '@alice:test', 'refresh-token')
    expect(patchMatrixSessionSnapshotMock).toHaveBeenCalled()
    expect(mocks.resolveDisplayName).toHaveBeenCalledWith('@alice:test', 'Alice', 'alice')
    expect(mocks.initUserInfo).toHaveBeenCalledWith('@alice:test', 'Alice')
    expect(invokeWithErrorHandlerMock).toHaveBeenCalledWith(TauriCommand.SAVE_USER_INFO, {
      userInfo: { uid: '@alice:test' }
    })
  })

  it('passes persisted deviceId to initialize and persists the restored device', async () => {
    localStorage.setItem('tjg.persistedDeviceId:alice', 'PERSISTED-DEV')
    const { host, mocks } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({
      uid: '@alice:test',
      accessToken: 'access-token',
      switchDatabase: false
    })

    expect(mocks.initialize).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'PERSISTED-DEV' }))
    expect(localStorage.getItem('tjg.persistedDeviceId:@alice:test')).toBe('DEV1')
  })

  it('skips database switch when switchDatabase is false', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({
      uid: '@alice:test',
      accessToken: 'token',
      switchDatabase: false
    })

    expect(switchUserDatabaseMock).not.toHaveBeenCalled()
  })

  it('persists tokens when persistTokens is true and on Tauri runtime', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({
      uid: '@alice:test',
      accessToken: 'token',
      persistTokens: true
    })

    expect(invokeWithErrorHandlerMock).toHaveBeenCalledWith(TauriCommand.UPDATE_TOKEN, {
      req: { uid: '@alice:test', token: 'token', refreshToken: '' }
    })
  })

  it('skips token persistence outside Tauri or when persistTokens is false', async () => {
    hasTauriRuntimeMock.mockReturnValue(true)
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({ uid: '@alice:test', accessToken: 'token' })

    expect(invokeWithErrorHandlerMock).not.toHaveBeenCalledWith(TauriCommand.UPDATE_TOKEN, expect.anything())
  })

  it('bootstraps the session after restore when bootstrapAfterRestore is true', async () => {
    const { host, mocks } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({
      uid: '@alice:test',
      accessToken: 'token',
      bootstrapAfterRestore: true,
      account: 'alice',
      avatar: 'mxc://test/abc',
      client: 'PC'
    })

    expect(mocks.bootstrapPostLoginState).toHaveBeenCalledWith({
      account: 'alice',
      displayName: 'Alice',
      avatar: 'mxc://test/abc',
      client: 'PC'
    })
  })

  it('does not bootstrap when bootstrapAfterRestore is false', async () => {
    const { host, mocks } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await service.restoreWithAccessToken({ uid: '@alice:test', accessToken: 'token' })

    expect(mocks.bootstrapPostLoginState).not.toHaveBeenCalled()
  })

  it('throws when loginWithToken fails', async () => {
    const { host, mocks } = createMockHost()
    mocks.loginWithToken.mockResolvedValue(false)
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.restoreWithAccessToken({ uid: '@alice:test', accessToken: 'token' })).rejects.toThrow(
      'matrix_error.auth.session_restore_failed'
    )
  })

  it('rethrows the original failure', async () => {
    const { host, mocks } = createMockHost()
    mocks.loginWithToken.mockRejectedValue(new Error('restore down'))
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.restoreWithAccessToken({ uid: '@alice:test', accessToken: 'token' })).rejects.toThrow(
      'restore down'
    )
  })
})

describe('SessionRestoreService.waitSyncPrepared', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves when the sync event reports PREPARED', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    const promise = service.waitSyncPrepared(1000)
    const syncCallback = clientOnMock.mock.calls[0][1] as (data: { state?: string }) => void
    syncCallback({ state: 'PREPARED' })
    await expect(promise).resolves.toBeUndefined()

    expect(clientOffMock).toHaveBeenCalledWith('sync', expect.any(Function))
  })

  it('resolves when the sync event reports SYNCING', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    const promise = service.waitSyncPrepared(1000)
    const syncCallback = clientOnMock.mock.calls[0][1] as (data: { state?: string }) => void
    syncCallback({ state: 'SYNCING' })
    await expect(promise).resolves.toBeUndefined()
  })

  it('resolves immediately when the client reports PREPARED via polling', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())
    clientGetMock.mockReturnValue({ getSyncState: () => 'PREPARED' } as never)

    await expect(service.waitSyncPrepared(1000)).resolves.toBeUndefined()
    expect(clientOffMock).toHaveBeenCalledWith('sync', expect.any(Function))
  })

  it('resolves via polling when the client reports SYNCING', async () => {
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())
    clientGetMock.mockReturnValue({ getSyncState: () => 'SYNCING' } as never)

    await expect(service.waitSyncPrepared(1000)).resolves.toBeUndefined()
  })

  it('resolves after timeout when sync never reaches prepared', async () => {
    vi.useFakeTimers()
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())
    clientGetMock.mockReturnValue({ getSyncState: () => 'ERROR' } as never)

    const promise = service.waitSyncPrepared(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(promise).resolves.toBeUndefined()
    expect(clientOffMock).toHaveBeenCalled()
  })
})

describe('SessionRestoreService.getStoredTokensForUser（K-36）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hasTauriRuntimeMock.mockReturnValue(true)
    switchUserDatabaseMock.mockResolvedValue(undefined)
  })

  it('未指定 uid 或令牌归属一致时直接返回当前令牌，不切换用户库', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@alice:test', 'token-a', 'refresh-a')) as unknown as Awaited<
        ReturnType<typeof invokeWithResult>
      >
    )
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.getStoredTokensForUser()).resolves.toEqual(
      makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
    )
    await expect(service.getStoredTokensForUser('@alice:test')).resolves.toEqual(
      makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
    )
    expect(switchUserDatabaseMock).not.toHaveBeenCalled()
  })

  it('令牌归属其他账号时切换用户库并重读匹配令牌', async () => {
    invokeWithResultMock
      .mockResolvedValueOnce(
        ok(makeStoredTokens('@bob:test', 'token-b', 'refresh-b')) as unknown as Awaited<
          ReturnType<typeof invokeWithResult>
        >
      )
      .mockResolvedValueOnce(
        ok(makeStoredTokens('@alice:test', 'token-a', 'refresh-a')) as unknown as Awaited<
          ReturnType<typeof invokeWithResult>
        >
      )
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.getStoredTokensForUser('@alice:test')).resolves.toEqual(
      makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
    )
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
    expect(invokeWithResultMock).toHaveBeenCalledTimes(2)
  })

  it('切换用户库后仍不匹配时返回空令牌，禁止跨账号复用', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@bob:test', 'token-b')) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
    )
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.getStoredTokensForUser('@alice:test')).resolves.toEqual({
      uid: null,
      token: null,
      refreshToken: null
    })
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
  })

  it('切换用户库失败时返回空令牌而不抛出', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@bob:test', 'token-b')) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
    )
    switchUserDatabaseMock.mockRejectedValueOnce(new Error('db switch failed'))
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.getStoredTokensForUser('@alice:test')).resolves.toEqual({
      uid: null,
      token: null,
      refreshToken: null
    })
  })

  it('非 Tauri 环境不回退切换用户库', async () => {
    hasTauriRuntimeMock.mockReturnValue(false)
    const { host, mocks } = createMockHost()
    mocks.getAccessToken.mockReturnValue('web-token')
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.getStoredTokensForUser('@alice:test')).resolves.toEqual({
      token: 'web-token',
      refreshToken: null
    })
    expect(switchUserDatabaseMock).not.toHaveBeenCalled()
  })
})

describe('SessionRestoreService.alignStoredTokensWithPersistedUser（K-48）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hasTauriRuntimeMock.mockReturnValue(true)
    switchUserDatabaseMock.mockResolvedValue(undefined)
  })

  it('无持久化用户或令牌归属一致时直接返回当前令牌，不切换用户库', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@alice:test', 'token-a', 'refresh-a')) as unknown as Awaited<
        ReturnType<typeof invokeWithResult>
      >
    )
    const { host } = createMockHost()
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.alignStoredTokensWithPersistedUser()).resolves.toEqual(
      makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
    )
    vi.mocked(host.port.user.getUserInfo).mockReturnValue({ uid: '@alice:test' } as UserInfoType)
    await expect(service.alignStoredTokensWithPersistedUser()).resolves.toEqual(
      makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
    )
    expect(switchUserDatabaseMock).not.toHaveBeenCalled()
  })

  it('旧账号 token 与持久化 uid 不一致时切换用户库并对齐重读', async () => {
    let activeAccount = '@bob:test'
    switchUserDatabaseMock.mockImplementationOnce(async (uid: string) => {
      activeAccount = uid
    })
    invokeWithResultMock.mockImplementation(
      async () =>
        ok(
          activeAccount === '@alice:test'
            ? makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
            : makeStoredTokens('@bob:test', 'token-b', 'refresh-b')
        ) as unknown as Awaited<ReturnType<typeof invokeWithResult>>
    )
    const { host } = createMockHost()
    vi.mocked(host.port.user.getUserInfo).mockReturnValue({ uid: '@alice:test' } as UserInfoType)
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.alignStoredTokensWithPersistedUser()).resolves.toEqual(
      makeStoredTokens('@alice:test', 'token-a', 'refresh-a')
    )
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
  })

  it('门禁锁定导致目标用户库凭证不可解密时返回空令牌，不暴露旧账号 token', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@bob:test', 'token-b', 'refresh-b')) as unknown as Awaited<
        ReturnType<typeof invokeWithResult>
      >
    )
    const { host } = createMockHost()
    vi.mocked(host.port.user.getUserInfo).mockReturnValue({ uid: '@alice:test' } as UserInfoType)
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.alignStoredTokensWithPersistedUser()).resolves.toEqual({
      uid: null,
      token: null,
      refreshToken: null
    })
    expect(switchUserDatabaseMock).toHaveBeenCalledWith('@alice:test')
  })

  it('切换用户库失败时返回空令牌而不抛出', async () => {
    invokeWithResultMock.mockResolvedValue(
      ok(makeStoredTokens('@bob:test', 'token-b', 'refresh-b')) as unknown as Awaited<
        ReturnType<typeof invokeWithResult>
      >
    )
    switchUserDatabaseMock.mockRejectedValueOnce(new Error('db switch failed'))
    const { host } = createMockHost()
    vi.mocked(host.port.user.getUserInfo).mockReturnValue({ uid: '@alice:test' } as UserInfoType)
    const service = new SessionRestoreService(host, new SessionRuntimeState())

    await expect(service.alignStoredTokensWithPersistedUser()).resolves.toEqual({
      uid: null,
      token: null,
      refreshToken: null
    })
  })
})
