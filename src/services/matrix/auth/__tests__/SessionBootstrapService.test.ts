import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MsgEnum, OnlineEnum } from '@/enums'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { SessionBootstrapService } from '../SessionBootstrapService'
import type { MatrixPostLoginBootstrapOptions, SessionRuntimeHost } from '../sessionRuntimeInternal'
import { SessionRuntimeState } from '../sessionRuntimeInternal'
import { makeStoredTokens, makeWhoamiIdentity } from './fixtures/session'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('@/composables/user/usePresenceHeartbeat', () => ({
  startPresenceHeartbeat: vi.fn()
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

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getClient: vi.fn().mockReturnValue(null),
    waitForClientReady: vi.fn().mockResolvedValue({}),
    startClient: vi.fn().mockResolvedValue(undefined),
    getUserId: vi.fn().mockReturnValue('@alice:matrix.test'),
    getDeviceId: vi.fn().mockReturnValue('DEV1'),
    resolveIdentityByWhoami: vi.fn().mockResolvedValue({})
  }
}))

// 搜索索引加密密钥依赖安全存储（IPC）；测试环境无 keychain，返回 null 让
// configureSearchIndexKey 走「不落盘」分支，避免真实 invoke 干扰用例。
vi.mock('@/services/secure/cryptoStorageKey', () => ({
  getOrCreateCryptoStorageKey: vi.fn().mockResolvedValue(null)
}))

const { syncDndFromAccountDataMock } = vi.hoisted(() => ({
  syncDndFromAccountDataMock: vi.fn().mockResolvedValue(null)
}))

vi.mock('@/services/matrix/notifications/MatrixNotificationService', () => ({
  matrixNotificationService: {
    syncDndFromAccountData: (...args: unknown[]) => syncDndFromAccountDataMock(...args)
  }
}))

vi.mock('@/services/matrix/MatrixWorkerHost', () => ({
  matrixWorkerHost: {
    start: vi.fn().mockResolvedValue(undefined),
    bootstrapSearchRooms: vi.fn().mockResolvedValue(undefined),
    bootstrapSearchEvents: vi.fn().mockResolvedValue(undefined),
    setSearchIndexKey: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('@/services/matrix/MatrixWsBridge', () => ({
  matrixWsBridge: {
    start: vi.fn()
  }
}))

vi.mock('@/services/matrix/user/MatrixPresenceService', () => ({
  matrixPresenceService: {
    // 服务返回生效值：默认开关开启返回 online，关闭场景由用例覆盖返回值
    setPresence: vi.fn().mockResolvedValue('online'),
    onPresenceChange: vi.fn().mockReturnValue(vi.fn())
  }
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: {
    getAvatarUrl: (url?: string) => url ?? ''
  }
}))

vi.mock('@/utils/extensionHealth', () => ({
  reportExtensionDegradationToUi: vi.fn()
}))

vi.mock('@/utils/PlatformConstants', () => ({
  isDesktop: () => true,
  // 真实 useSettingStore 经 settings-helpers 依赖 isMac，缺失会让 store 初始化抛错
  isMac: () => true
}))

vi.mock('@/utils/presenceStatus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/presenceStatus')>()
  return {
    ...actual,
    buildPresenceStorePatch: (presence: { presence?: string }) => ({
      activeStatus: OnlineEnum.ONLINE,
      lastOptTime: 12345,
      presence: presence.presence
    })
  }
})

vi.mock('@/utils/userIdentity', () => ({
  toLocalpart: (s: string) => s.split(':')[0].replace('@', '')
}))

function createMockHost(overrides?: Partial<SessionRuntimeHost>): {
  host: SessionRuntimeHost
  mocks: Record<string, ReturnType<typeof vi.fn>>
} {
  const mocks = {
    getClient: vi.fn().mockReturnValue(null),
    getUserId: vi.fn().mockReturnValue('@alice:matrix.test'),
    getAccessToken: vi.fn().mockReturnValue(undefined),
    getHomeserverUrl: vi.fn().mockReturnValue('https://matrix.test'),
    restoreWithAccessToken: vi.fn().mockResolvedValue(undefined),
    getStoredTokens: vi
      .fn()
      .mockResolvedValue({ uid: '@alice:matrix.test', token: 'stored-token', refreshToken: null }),
    waitSyncPrepared: vi.fn().mockResolvedValue(undefined),
    resolveDisplayName: vi.fn().mockReturnValue('Alice'),
    clearUserLocalStorage: vi.fn(),
    clearMessageCache: vi.fn(),
    getCurrentClientDeviceId: vi.fn().mockReturnValue('DEV1'),
    resetLocalSessionState: vi.fn().mockResolvedValue(undefined),
    bootstrapPostLoginState: vi.fn().mockResolvedValue(undefined),
    getUserInfo: vi.fn().mockReturnValue(undefined),
    setUserInfo: vi.fn(),
    fetchUserProfile: vi.fn().mockResolvedValue(null),
    updateProfileFields: vi.fn(),
    addLoginHistory: vi.fn(),
    getRoomList: vi.fn().mockReturnValue([]),
    getMessages: vi.fn().mockReturnValue([]),
    resetState: vi.fn(),
    setupEventListeners: vi.fn().mockResolvedValue(undefined),
    loadRooms: vi.fn().mockResolvedValue(true),
    getSessionList: vi.fn().mockResolvedValue(undefined),
    getSessionListValue: vi.fn().mockReturnValue([]),
    getCurrentSessionRoomId: vi.fn().mockReturnValue(undefined),
    updateCurrentSessionRoomId: vi.fn(),
    clearGroupDetails: vi.fn(),
    clearGroupStore: vi.fn(),
    updateUserPresence: vi.fn(),
    updateContactPresence: vi.fn(),
    initEmojis: vi.fn().mockResolvedValue(undefined),
    prefetchEmojiToLocal: vi.fn().mockResolvedValue(undefined),
    closeAutoLogin: vi.fn(),
    setTrayMenuShow: vi.fn(),
    initUserInfo: vi.fn(),
    clearUser: vi.fn()
  }

  const port = {
    matrix: {
      getClient: mocks.getClient,
      getUserId: mocks.getUserId,
      isLoggedIn: vi.fn().mockReturnValue(true),
      isInitialized: vi.fn().mockReturnValue(true),
      getLastError: vi.fn().mockReturnValue(undefined),
      getAccessToken: mocks.getAccessToken,
      getHomeserverUrl: mocks.getHomeserverUrl,
      initialize: vi.fn().mockResolvedValue(undefined),
      login: vi.fn().mockResolvedValue(true),
      completeSSOLogin: vi.fn().mockResolvedValue(true),
      loginWithToken: vi.fn().mockResolvedValue(true),
      logout: vi.fn().mockResolvedValue(undefined)
    },
    user: {
      getUserInfo: mocks.getUserInfo,
      setUserInfo: mocks.setUserInfo,
      initUserInfo: mocks.initUserInfo,
      clearUser: mocks.clearUser,
      fetchUserProfile: mocks.fetchUserProfile,
      updateProfileFields: mocks.updateProfileFields
    },
    room: {
      getRoomList: mocks.getRoomList,
      getMessages: mocks.getMessages,
      resetState: mocks.resetState,
      setupEventListeners: mocks.setupEventListeners,
      loadRooms: mocks.loadRooms
    },
    chat: {
      getSessionList: mocks.getSessionList,
      getSessionListValue: mocks.getSessionListValue,
      clearMessages: vi.fn()
    },
    group: {
      clearGroupDetails: mocks.clearGroupDetails,
      clearGroupStore: mocks.clearGroupStore,
      updateUserPresence: mocks.updateUserPresence
    },
    unread: {
      reset: vi.fn()
    },
    contact: {
      updateContactPresence: mocks.updateContactPresence
    },
    global: {
      getCurrentSessionRoomId: mocks.getCurrentSessionRoomId,
      updateCurrentSessionRoomId: mocks.updateCurrentSessionRoomId,
      setTrayMenuShow: mocks.setTrayMenuShow
    },
    loginHistory: {
      addLoginHistory: mocks.addLoginHistory
    },
    emoji: {
      initEmojis: mocks.initEmojis,
      prefetchEmojiToLocal: mocks.prefetchEmojiToLocal
    },
    setting: {
      closeAutoLogin: mocks.closeAutoLogin
    }
  }

  const host = {
    port,
    getCurrentClientDeviceId: mocks.getCurrentClientDeviceId,
    resolveDisplayName: mocks.resolveDisplayName,
    clearUserLocalStorage: mocks.clearUserLocalStorage,
    clearMessageCache: mocks.clearMessageCache,
    getStoredTokens: mocks.getStoredTokens,
    restoreWithAccessToken: mocks.restoreWithAccessToken,
    bootstrapPostLoginState: mocks.bootstrapPostLoginState,
    waitSyncPrepared: mocks.waitSyncPrepared,
    resetLocalSessionState: mocks.resetLocalSessionState,
    ...overrides
  } as unknown as SessionRuntimeHost

  return { host, mocks }
}

describe('SessionBootstrapService', () => {
  let state: SessionRuntimeState

  beforeEach(() => {
    // startPresencePipeline 读取「显示在线状态」偏好（默认开启），需要激活 Pinia
    setActivePinia(createPinia())
    state = new SessionRuntimeState()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('ensureClientReady', () => {
    it('returns immediately when client already exists', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(mocks.getStoredTokens).not.toHaveBeenCalled()
      expect(mocks.restoreWithAccessToken).not.toHaveBeenCalled()
    })

    it('restores session using stored tokens when no runtime token', async () => {
      const { host, mocks } = createMockHost()
      mocks.getAccessToken.mockReturnValue(undefined)

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(mocks.getStoredTokens).toHaveBeenCalled()
      expect(mocks.restoreWithAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: '@alice:matrix.test',
          accessToken: 'stored-token',
          persistTokens: false,
          bootstrapAfterRestore: false
        })
      )
    })

    it('后端 token 归属与当前 uid 不一致时切换用户库重读（冷启动跨账号污染）', async () => {
      const { host, mocks } = createMockHost()
      mocks.getStoredTokens
        .mockResolvedValueOnce(makeStoredTokens('@bob:matrix.test', 'bob-token'))
        .mockResolvedValueOnce(makeStoredTokens('@alice:matrix.test', 'alice-token', 'alice-rt'))
      const { switchUserDatabase } = await import('@/services/backend/tauriCommand')

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(switchUserDatabase).toHaveBeenCalledWith('@alice:matrix.test')
      expect(mocks.restoreWithAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({ uid: '@alice:matrix.test', accessToken: 'alice-token' })
      )
    })

    it('切换用户库后仍无匹配 token 时抛错，不拿他人 token 恢复', async () => {
      const { host, mocks } = createMockHost()
      mocks.getStoredTokens
        .mockResolvedValueOnce(makeStoredTokens('@bob:matrix.test', 'bob-token'))
        .mockResolvedValueOnce(makeStoredTokens('@bob:matrix.test', 'bob-token'))

      const service = new SessionBootstrapService(host, state)
      await expect(service.ensureClientReady()).rejects.toThrow('matrix_error.auth.session_restore_failed')
      expect(mocks.restoreWithAccessToken).not.toHaveBeenCalled()
    })

    it('starts the client after restoring a session (D12 cold start)', async () => {
      const { host } = createMockHost()
      const { matrixClientService } = await import('@/services/matrix/MatrixClientService')

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      // 恢复会话只建 client + loginWithToken；没有 startClient 就不会 sync / 初始化 crypto。
      expect(matrixClientService.startClient).toHaveBeenCalledTimes(1)
    })

    it('attaches room realtime listeners when the client is already available (cold start)', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      // 冷启动不经过 bootstrapPostLoginState：不补挂监听器就永远收不到新消息。
      expect(mocks.setupEventListeners).toHaveBeenCalledTimes(1)
    })

    it('starts search runtime once when client is available (D-14 cold start)', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      const { matrixWorkerHost } = await import('@/services/matrix/MatrixWorkerHost')
      vi.mocked(matrixWorkerHost.start).mockClear()

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()
      await service.ensureClientReady()

      expect(vi.mocked(matrixWorkerHost.start)).toHaveBeenCalledTimes(1)
    })

    it('does not start search runtime when no session can be restored', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: null, token: null })
      const { matrixWorkerHost } = await import('@/services/matrix/MatrixWorkerHost')
      vi.mocked(matrixWorkerHost.start).mockClear()

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(vi.mocked(matrixWorkerHost.start)).not.toHaveBeenCalled()
    })

    it('does not attach room realtime listeners when no session can be restored', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: null, token: null })

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(mocks.setupEventListeners).not.toHaveBeenCalled()
    })

    it('always reads stored tokens when no client exists (runtime token implies a client)', async () => {
      const { host, mocks } = createMockHost()
      // 生产里 accessToken 直读 SDK client（AR-07b / B1）⇒ client 为 null 时不可能有运行时 token。
      // 这里故意让 port 返回一个 token，验证这段代码**不再**拿它当凭证来源：
      // 否则又会多出「配置/快照里的 token」这第二条真相（刷新后必然陈旧）。
      mocks.getAccessToken.mockReturnValue('runtime-token')

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(mocks.getStoredTokens).toHaveBeenCalled()
      expect(mocks.restoreWithAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: 'stored-token' })
      )
    })

    it('recovers uid via whoami when local uid is missing but token exists (D2/D12)', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: null, token: 'tok' })
      const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
      vi.mocked(matrixClientService.resolveIdentityByWhoami).mockResolvedValueOnce(
        makeWhoamiIdentity({ userId: '@whoami:matrix.test' })
      )

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(vi.mocked(matrixClientService.resolveIdentityByWhoami).mock.calls[0]?.[0]).toBe('tok')
      expect(mocks.restoreWithAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({ uid: '@whoami:matrix.test', accessToken: 'tok' })
      )
    })

    it('throws when uid cannot be recovered via whoami (retryable error, not no-session)', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: null, token: 'tok' })

      const service = new SessionBootstrapService(host, state)
      await expect(service.ensureClientReady()).rejects.toThrow('matrix_error.auth.user_id_missing')
      expect(mocks.restoreWithAccessToken).not.toHaveBeenCalled()
    })

    it('returns early when uid is empty and no token exists', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: null, token: null })

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(mocks.restoreWithAccessToken).not.toHaveBeenCalled()
    })

    it('uses stored uid when runtime uid is empty', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: '@stored:matrix.test', token: 'tok' })

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady()

      expect(mocks.restoreWithAccessToken).toHaveBeenCalledWith(expect.objectContaining({ uid: '@stored:matrix.test' }))
    })

    it('throws when stored token is missing', async () => {
      const { host, mocks } = createMockHost()
      mocks.getAccessToken.mockReturnValue(undefined)
      mocks.getStoredTokens.mockResolvedValue({ uid: '@alice:matrix.test', token: null })

      const service = new SessionBootstrapService(host, state)
      await expect(service.ensureClientReady()).rejects.toThrow('matrix_error.auth.access_token_missing')
    })

    it('passes options through to restoreWithAccessToken', async () => {
      const { host, mocks } = createMockHost()
      mocks.getAccessToken.mockReturnValue('runtime-token')
      const opts: MatrixPostLoginBootstrapOptions = {
        displayName: 'Alice',
        account: 'alice',
        avatar: 'mxc://test/abc',
        client: 'PC'
      }

      const service = new SessionBootstrapService(host, state)
      await service.ensureClientReady(opts)

      expect(mocks.restoreWithAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({
          displayName: 'Alice',
          account: 'alice',
          avatar: 'mxc://test/abc',
          client: 'PC'
        })
      )
    })
  })

  describe('bootstrapPostLoginState', () => {
    it('throws when uid is missing', async () => {
      const { host, mocks } = createMockHost()
      mocks.getUserId.mockReturnValue('')
      mocks.getUserInfo.mockReturnValue(undefined)

      const service = new SessionBootstrapService(host, state)
      await expect(service.bootstrapPostLoginState()).rejects.toThrow('matrix_error.auth.user_id_missing_for_init')
    })

    it('completes the full bootstrap flow', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
      vi.mocked(matrixClientService.waitForClientReady).mockResolvedValue({} as never)

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState({ displayName: 'Alice', account: 'alice' })

      expect(mocks.waitSyncPrepared).toHaveBeenCalled()
      expect(mocks.clearUserLocalStorage).toHaveBeenCalled()
      expect(mocks.clearMessageCache).toHaveBeenCalled()
      expect(mocks.resetState).toHaveBeenCalled()
      expect(mocks.setupEventListeners).toHaveBeenCalled()
      expect(mocks.loadRooms).toHaveBeenCalled()
      expect(mocks.getSessionList).toHaveBeenCalledWith(true)
      expect(mocks.setUserInfo).toHaveBeenCalled()
      expect(mocks.addLoginHistory).toHaveBeenCalled()
    })

    it('sets the new account info before loading sessions (K-34)', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
      vi.mocked(matrixClientService.waitForClientReady).mockResolvedValue({} as never)

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState({ account: 'alice' })

      const setUserInfoIndex = mocks.setUserInfo.mock.calls.findIndex(
        (call: unknown[]) => (call[0] as { uid?: string } | undefined)?.uid === '@alice:matrix.test'
      )
      expect(setUserInfoIndex).toBeGreaterThanOrEqual(0)
      expect(mocks.setUserInfo.mock.invocationCallOrder[setUserInfoIndex]).toBeLessThan(
        mocks.getSessionList.mock.invocationCallOrder[0]
      )
    })

    it('pulls the DND window from account data once after sync is prepared', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState()

      // 仅 DND 跨设备：展示配置保持设备本地，冷启动只拉一次勿扰时段
      expect(syncDndFromAccountDataMock).toHaveBeenCalledTimes(1)
      expect(syncDndFromAccountDataMock.mock.invocationCallOrder[0]).toBeGreaterThan(
        mocks.waitSyncPrepared.mock.invocationCallOrder[0]
      )
    })

    it('does not let a failing DND pull break the bootstrap', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      syncDndFromAccountDataMock.mockRejectedValueOnce(new Error('account data unavailable'))

      const service = new SessionBootstrapService(host, state)

      await expect(service.bootstrapPostLoginState()).resolves.toBeUndefined()
      expect(mocks.loadRooms).toHaveBeenCalled()
    })

    it('sets current session room id when none is set and sessions exist', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      mocks.getCurrentSessionRoomId.mockReturnValue(undefined)
      mocks.getSessionListValue.mockReturnValue([{ roomId: '!room1:matrix.test' }])

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState()

      expect(mocks.updateCurrentSessionRoomId).toHaveBeenCalledWith('!room1:matrix.test')
    })

    it('does not set current session room id when already set', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      mocks.getCurrentSessionRoomId.mockReturnValue('!existing:matrix.test')

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState()

      expect(mocks.updateCurrentSessionRoomId).not.toHaveBeenCalled()
    })

    it('uses idempotency guard for concurrent invocations', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})

      const service = new SessionBootstrapService(host, state)
      const p1 = service.bootstrapPostLoginState()
      const p2 = service.bootstrapPostLoginState()

      await Promise.all([p1, p2])

      // IdempotencyGuard should ensure bootstrap only runs once
      expect(mocks.waitSyncPrepared).toHaveBeenCalledTimes(1)
    })

    it('rethrows errors from bootstrap sub-steps', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      mocks.waitSyncPrepared.mockRejectedValue(new Error('sync failed'))

      const service = new SessionBootstrapService(host, state)
      await expect(service.bootstrapPostLoginState()).rejects.toThrow('sync failed')
    })
  })

  describe('bootstrapPostLoginState - 在线状态开关', () => {
    it('只把 online 意图交给门控服务；服务返回 offline 时本地不置为在线', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      // 开关必须真的关掉：否则调用点若重新加回 resolveOutgoingPresence 也会照传 online，
      // 「只传意图」的断言就永远为真、无法失败。
      useSettingStore().setShowOnlineStatusEnabled(false)

      const { matrixPresenceService } = await import('@/services/matrix/user/MatrixPresenceService')
      const setPresence = vi.mocked(matrixPresenceService.setPresence)
      // 桌面关闭「显示在线状态」时服务返回 offline
      setPresence.mockResolvedValueOnce('offline')

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState()

      expect(setPresence).toHaveBeenCalledWith('online')
      expect(mocks.updateProfileFields).toHaveBeenCalledWith(
        expect.objectContaining({ activeStatus: OnlineEnum.OFFLINE })
      )
      expect(mocks.updateProfileFields).not.toHaveBeenCalledWith(
        expect.objectContaining({ activeStatus: OnlineEnum.ONLINE })
      )
    })

    it('setPresence 失败时本地保守按离线处理，且失败被吞掉不中断引导', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})
      // 开关开启，排除「因偏好关闭而降级」这条路径，单独钉住失败回退
      useSettingStore().setShowOnlineStatusEnabled(true)

      const { matrixPresenceService } = await import('@/services/matrix/user/MatrixPresenceService')
      vi.mocked(matrixPresenceService.setPresence).mockRejectedValueOnce(new Error('presence unavailable'))

      const service = new SessionBootstrapService(host, state)
      // 上报失败不应把整个登录引导打挂
      await expect(service.bootstrapPostLoginState()).resolves.toBeUndefined()

      expect(mocks.updateProfileFields).toHaveBeenCalledWith(
        expect.objectContaining({ activeStatus: OnlineEnum.OFFLINE })
      )
      expect(mocks.updateProfileFields).not.toHaveBeenCalledWith(
        expect.objectContaining({ activeStatus: OnlineEnum.ONLINE })
      )
    })

    it('服务返回 online（开关开启）时上报 online，并把本地置为在线', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({})

      const { matrixPresenceService } = await import('@/services/matrix/user/MatrixPresenceService')
      vi.mocked(matrixPresenceService.setPresence).mockResolvedValueOnce('online')

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState()

      expect(vi.mocked(matrixPresenceService.setPresence)).toHaveBeenCalledWith('online')
      expect(mocks.updateProfileFields).toHaveBeenCalledWith(
        expect.objectContaining({ activeStatus: OnlineEnum.ONLINE })
      )
    })
  })

  describe('bootstrapPostLoginState - search index', () => {
    it('bootstraps search index with rooms and messages', async () => {
      const { host, mocks } = createMockHost()
      mocks.getClient.mockReturnValue({
        getRoom: () => ({ getJoinedMembers: () => [] })
      })
      const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({ getJoinedMembers: () => [] })
      } as never)
      mocks.getRoomList.mockReturnValue([
        {
          roomId: '!room1:matrix.test',
          name: 'Room 1',
          avatarUrl: '',
          detail: { joinedCount: 5 }
        }
      ])
      mocks.getMessages.mockReturnValue([
        {
          message: {
            id: 'evt1',
            roomId: '!room1:matrix.test',
            type: MsgEnum.TEXT,
            body: { content: 'hello' },
            sendTime: 1700000000
          },
          fromUser: { uid: '@alice:matrix.test' }
        }
      ])

      const service = new SessionBootstrapService(host, state)
      await service.bootstrapPostLoginState()

      const { matrixWorkerHost } = await import('@/services/matrix/MatrixWorkerHost')
      expect(vi.mocked(matrixWorkerHost.bootstrapSearchRooms)).toHaveBeenCalled()
      expect(vi.mocked(matrixWorkerHost.bootstrapSearchEvents)).toHaveBeenCalledWith([
        expect.objectContaining({
          eventId: 'evt1',
          roomId: '!room1:matrix.test',
          sender: '@alice:matrix.test',
          body: 'hello'
        })
      ])
    })
  })
})
