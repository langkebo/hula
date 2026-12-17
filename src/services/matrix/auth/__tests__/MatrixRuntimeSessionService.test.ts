import { createPinia, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { RoomTypeEnum } from '@/enums'
import type { SessionItem } from '@/stores/domains/chat/chat'
import { useSessionUnreadStore } from '@/stores/domains/chat/sessionUnread'
import type { SessionStorePort } from '../MatrixRuntimeSessionService'
import { makeStoredTokens } from './fixtures/session'

const mockInvoke = vi.fn()
const mockEmit = vi.fn()
const mockEnsureAppStateReady = vi.fn()
const mockResizeWindow = vi.fn()
const mockCreateWebviewWindow = vi.fn()
const mockSetBadgeCount = vi.fn()

const mockPort = {
  matrix: {
    getClient: vi.fn(),
    getUserId: vi.fn(() => ''),
    isLoggedIn: vi.fn(() => false),
    isInitialized: vi.fn(() => false),
    getLastError: vi.fn(() => undefined),
    getAccessToken: vi.fn<() => string | undefined>(() => undefined),
    getHomeserverUrl: vi.fn(() => undefined),
    initialize: vi.fn(),
    login: vi.fn(),
    completeSSOLogin: vi.fn(),
    loginWithToken: vi.fn(),
    logout: vi.fn()
  },
  user: {
    getUserInfo: vi.fn(),
    initUserInfo: vi.fn(),
    setUserInfo: vi.fn(),
    clearUser: vi.fn(),
    fetchUserProfile: vi.fn(),
    updateProfileFields: vi.fn()
  },
  room: {
    getRoomList: vi.fn(() => []),
    getMessages: vi.fn(() => []),
    resetState: vi.fn(),
    setupEventListeners: vi.fn(),
    loadRooms: vi.fn()
  },
  chat: {
    getSessionList: vi.fn(),
    getSessionListValue: vi.fn<() => Array<{ roomId: string }>>(() => []),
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
    getCurrentSessionRoomId: vi.fn(() => undefined),
    updateCurrentSessionRoomId: vi.fn(),
    setTrayMenuShow: vi.fn()
  },
  loginHistory: {
    addLoginHistory: vi.fn()
  },
  emoji: {
    initEmojis: vi.fn(),
    prefetchEmojiToLocal: vi.fn()
  },
  setting: {
    closeAutoLogin: vi.fn()
  },
  location: {
    reset: vi.fn()
  }
}

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke
}))

vi.mock('@tauri-apps/api/event', () => ({
  emit: mockEmit
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getByLabel: vi.fn(async (label: string) => {
      if (label === 'home') {
        return {
          setBadgeCount: mockSetBadgeCount
        }
      }
      return null
    })
  }
}))

vi.mock('@/utils/AppStateReady', () => ({
  ensureAppStateReady: mockEnsureAppStateReady
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: () => true
}))

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({
    resizeWindow: mockResizeWindow,
    createWebviewWindow: mockCreateWebviewWindow
  })
}))

vi.mock('@/services/backend/config', () => ({
  resolveMatrixRuntimeEndpointConfig: () => ({
    homeserverUrl: 'https://matrix.example.com',
    identityServerUrl: 'https://identity.example.com'
  }),
  resolveMatrixSessionEndpointConfig: () => ({
    homeserverUrl: 'https://matrix-session.example.com',
    identityServerUrl: 'https://identity-session.example.com'
  }),
  resolveMatrixEndpointConfig: () => ({
    homeserverUrl: 'https://matrix.example.com',
    identityServerUrl: 'https://identity.example.com'
  }),
  saveMatrixSessionEndpointConfig: vi.fn(),
  clearMatrixSessionEndpointConfig: vi.fn()
}))

vi.mock('@/utils/PlatformConstants', () => ({
  isDesktop: () => true,
  isMac: () => true
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: {
    getAvatarUrl: vi.fn((avatar?: string) => avatar || '')
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}))

vi.mock('@/composables/user/usePresenceHeartbeat', () => ({
  startPresenceHeartbeat: vi.fn(),
  stopPresenceHeartbeat: vi.fn()
}))

vi.mock('@/services/matrix/MatrixWsBridge', () => ({
  matrixWsBridge: {
    start: vi.fn(),
    stop: vi.fn()
  }
}))

vi.mock('@/services/matrix/MatrixWorkerHost', () => ({
  matrixWorkerHost: {
    start: vi.fn().mockResolvedValue(undefined),
    terminate: vi.fn(),
    get isStarted() {
      return false
    }
  }
}))

vi.mock('@/services/matrix/user/MatrixPresenceService', () => ({
  matrixPresenceService: {
    setPresence: vi.fn().mockResolvedValue(undefined),
    onPresenceChange: vi.fn()
  }
}))

vi.mock('@/services/matrix/MatrixClientService', () => {
  const stub = {
    getClient: vi.fn(() => null),
    getConnectionState: vi.fn(() => 'CONNECTED'),
    startClient: vi.fn().mockResolvedValue(undefined),
    waitForClientReady: vi.fn().mockResolvedValue(undefined),
    on: vi.fn((event: string, cb: (data: unknown) => void) => {
      // 模拟 sync 事件立即触发，避免 waitSyncPrepared 超时
      if (event === 'sync') {
        Promise.resolve().then(() => cb({ state: 'PREPARED' }))
      }
    }),
    off: vi.fn()
  }
  return { matrixClientService: stub, default: stub }
})

const { MatrixRuntimeSessionService } = await import('../MatrixRuntimeSessionService')

function createService(port: SessionStorePort = mockPort as unknown as SessionStorePort) {
  return new MatrixRuntimeSessionService(port)
}

describe('MatrixRuntimeSessionService', () => {
  beforeEach(() => {
    // bootstrap 的 startPresencePipeline 读取「显示在线状态」偏好（默认开启），需要激活 Pinia
    setActivePinia(createPinia())
    vi.clearAllMocks()
    localStorage.clear()
    localStorage.setItem('chat', 'cached-chat')
    localStorage.setItem('group', 'cached-group')

    mockPort.matrix.getClient.mockReturnValue({})
    mockPort.matrix.getUserId.mockReturnValue('')
    mockPort.matrix.isLoggedIn.mockReturnValue(false)
    mockPort.matrix.isInitialized.mockReturnValue(false)
    mockPort.matrix.getLastError.mockReturnValue(undefined)
    mockPort.matrix.getAccessToken.mockReturnValue(undefined)
    mockPort.matrix.getHomeserverUrl.mockReturnValue(undefined)
    mockPort.matrix.initialize.mockResolvedValue(undefined)
    mockPort.matrix.login.mockResolvedValue({ success: true, refreshToken: 'login-refresh-token' })
    mockPort.matrix.completeSSOLogin.mockResolvedValue({ success: true, refreshToken: 'sso-refresh-token' })
    mockPort.matrix.loginWithToken.mockResolvedValue(true)
    mockPort.matrix.logout.mockResolvedValue(undefined)

    mockPort.user.getUserInfo.mockReturnValue(undefined)
    mockPort.user.initUserInfo.mockReset()
    mockPort.user.setUserInfo.mockReset()
    mockPort.user.clearUser.mockReset()
    mockPort.user.fetchUserProfile.mockResolvedValue(null)
    mockPort.user.updateProfileFields.mockReset()

    mockPort.room.getRoomList.mockReturnValue([])
    mockPort.room.getMessages.mockReturnValue([])
    mockPort.room.resetState.mockReset()
    mockPort.room.setupEventListeners.mockResolvedValue(undefined)
    mockPort.room.loadRooms.mockResolvedValue(undefined)

    mockPort.chat.getSessionList.mockResolvedValue(undefined)
    mockPort.chat.getSessionListValue.mockReturnValue([{ roomId: '!room:example.com' }])

    mockPort.group.clearGroupDetails.mockReset()
    mockPort.group.clearGroupStore.mockReset()
    mockPort.group.updateUserPresence.mockReset()

    mockPort.contact.updateContactPresence.mockReset()

    mockPort.global.getCurrentSessionRoomId.mockReturnValue(undefined)
    mockPort.global.updateCurrentSessionRoomId.mockReset()
    mockPort.global.setTrayMenuShow.mockReset()

    mockPort.loginHistory.addLoginHistory.mockReset()

    mockPort.emoji.initEmojis.mockResolvedValue(undefined)
    mockPort.emoji.prefetchEmojiToLocal.mockResolvedValue(undefined)

    mockPort.setting.closeAutoLogin.mockReset()

    mockPort.location.reset.mockReset()

    mockEnsureAppStateReady.mockResolvedValue(undefined)
    mockInvoke.mockResolvedValue(undefined)
    mockEmit.mockResolvedValue(undefined)
    mockResizeWindow.mockResolvedValue(undefined)
    mockCreateWebviewWindow.mockResolvedValue(undefined)
    mockSetBadgeCount.mockResolvedValue(undefined)
  })

  it('persists tokens and bootstraps post-login runtime state after password login', async () => {
    mockPort.matrix.getUserId.mockReturnValue('@alice:example.com')
    mockPort.matrix.getAccessToken.mockReturnValue('access-token')

    const service = createService()
    const result = await service.loginWithPassword({
      username: 'alice',
      password: 'secret',
      homeserverUrl: 'https://matrix.example.com',
      identityServerUrl: 'https://identity.example.com',
      deviceName: 'Tjg Client',
      account: 'alice',
      displayName: 'Alice',
      avatar: 'mxc://avatar',
      client: 'PC'
    })

    expect(mockPort.matrix.initialize).toHaveBeenCalledWith({
      homeserverUrl: 'https://matrix.example.com',
      identityServerUrl: 'https://identity.example.com',
      allowInsecureHttp: false
    })
    expect(mockPort.matrix.login).toHaveBeenCalledWith('alice', 'secret', 'Tjg Client', undefined)
    expect(mockInvoke).toHaveBeenCalledWith('switch_user_database', { uid: '@alice:example.com' })
    expect(mockInvoke).toHaveBeenCalledWith('update_token', {
      req: {
        uid: '@alice:example.com',
        token: 'access-token',
        refreshToken: 'login-refresh-token'
      }
    })
    expect(mockInvoke).toHaveBeenCalledWith('save_user_info', {
      userInfo: {
        uid: '@alice:example.com'
      }
    })
    expect(mockPort.room.loadRooms).toHaveBeenCalled()
    expect(mockPort.room.resetState).toHaveBeenCalled()
    expect(mockPort.room.setupEventListeners).toHaveBeenCalled()
    expect(mockPort.chat.getSessionList).toHaveBeenCalledWith(true)
    expect(mockPort.global.updateCurrentSessionRoomId).toHaveBeenCalledWith('!room:example.com')
    expect(mockPort.loginHistory.addLoginHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: '@alice:example.com',
        name: 'Alice',
        account: 'alice',
        avatar: 'mxc://avatar',
        client: 'PC'
      })
    )
    expect(mockPort.user.setUserInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: '@alice:example.com',
        name: 'Alice',
        account: 'alice',
        avatar: 'mxc://avatar',
        client: 'PC'
      })
    )
    expect(localStorage.getItem('chat')).toBeNull()
    expect(localStorage.getItem('group')).toBeNull()
    expect(result).toEqual({
      uid: '@alice:example.com',
      accessToken: 'access-token'
    })
  })

  it('restores runtime state after sso token login with session-bound endpoints', async () => {
    mockPort.matrix.getUserId.mockReturnValue('@sso:example.com')
    mockPort.matrix.getAccessToken.mockReturnValue('sso-access-token')

    const service = createService()
    const result = await service.loginWithSsoToken({
      loginToken: 'login-token',
      account: 'alice',
      displayName: 'Alice SSO',
      avatar: 'mxc://sso-avatar',
      client: 'PC'
    })

    expect(mockPort.matrix.initialize).toHaveBeenCalledWith({
      homeserverUrl: 'https://matrix-session.example.com',
      identityServerUrl: 'https://identity-session.example.com',
      allowInsecureHttp: false
    })
    expect(mockPort.matrix.completeSSOLogin).toHaveBeenCalledWith('login-token')
    expect(mockInvoke).toHaveBeenCalledWith('switch_user_database', { uid: '@sso:example.com' })
    expect(mockInvoke).toHaveBeenCalledWith('update_token', {
      req: {
        uid: '@sso:example.com',
        token: 'sso-access-token',
        refreshToken: 'sso-refresh-token'
      }
    })
    expect(mockPort.loginHistory.addLoginHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: '@sso:example.com',
        name: 'Alice SSO',
        account: 'alice',
        avatar: 'mxc://sso-avatar',
        client: 'PC'
      })
    )
    expect(result).toEqual({
      uid: '@sso:example.com',
      accessToken: 'sso-access-token'
    })
  })

  it('bootstraps runtime state after access-token restore when requested', async () => {
    mockPort.matrix.getUserId.mockReturnValue('@bob:example.com')

    const service = createService()
    await service.restoreWithAccessToken({
      uid: '@bob:example.com',
      accessToken: 'restored-token',
      refreshToken: 'refresh-token',
      displayName: 'Bob',
      account: 'bob',
      client: 'PC',
      persistTokens: true,
      bootstrapAfterRestore: true
    })

    expect(mockPort.matrix.initialize).toHaveBeenCalledWith({
      homeserverUrl: 'https://matrix-session.example.com',
      identityServerUrl: 'https://identity-session.example.com',
      accessToken: 'restored-token',
      userId: '@bob:example.com',
      allowInsecureHttp: false
    })
    expect(mockPort.matrix.loginWithToken).toHaveBeenCalledWith('restored-token', '@bob:example.com', 'refresh-token')
    expect(mockPort.user.initUserInfo).toHaveBeenCalledWith('@bob:example.com', 'Bob')
    expect(mockInvoke).toHaveBeenCalledWith('update_token', {
      req: {
        uid: '@bob:example.com',
        token: 'restored-token',
        refreshToken: 'refresh-token'
      }
    })
    expect(mockPort.user.setUserInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: '@bob:example.com',
        name: 'Bob',
        account: 'bob',
        client: 'PC'
      })
    )
    expect(mockPort.room.resetState).toHaveBeenCalled()
    expect(mockPort.room.loadRooms).toHaveBeenCalled()
    expect(mockPort.room.setupEventListeners).toHaveBeenCalled()
    expect(mockPort.chat.getSessionList).toHaveBeenCalledWith(true)
    expect(mockPort.global.updateCurrentSessionRoomId).toHaveBeenCalledWith('!room:example.com')
  })

  it('uses the latest persisted tokens from the user database after switching databases', async () => {
    // 缺陷：冷启动拿到的默认库 refresh token 已被运行期轮换；切库后若继续用它刷新，
    // 服务端会判定 refresh_token_reuse_detected 并吊销会话。
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_user_tokens') {
        return {
          uid: '@bob:example.com',
          token: 'latest-access-token',
          refreshToken: 'latest-refresh-token'
        }
      }
      return undefined
    })

    const service = createService()
    await service.restoreWithAccessToken({
      uid: '@bob:example.com',
      accessToken: 'stale-access-token',
      refreshToken: 'stale-refresh-token'
    })

    expect(mockInvoke).toHaveBeenCalledWith('switch_user_database', { uid: '@bob:example.com' })
    expect(mockInvoke).not.toHaveBeenCalledWith('update_token', expect.anything())
    expect(mockPort.matrix.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'latest-access-token',
        userId: '@bob:example.com'
      })
    )
    expect(mockPort.matrix.loginWithToken).toHaveBeenCalledWith(
      'latest-access-token',
      '@bob:example.com',
      'latest-refresh-token'
    )
  })

  it('restores matrix client before bootstrapping when current window client is missing', async () => {
    mockPort.matrix.getClient.mockReturnValue(null)
    mockPort.matrix.getUserId.mockReturnValue('@carol:example.com')
    mockPort.user.getUserInfo.mockReturnValue({
      uid: '@carol:example.com',
      name: 'Carol',
      account: 'carol',
      email: 'carol@example.com',
      avatar: 'mxc://carol',
      client: 'PC'
    } as any)
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_user_tokens') {
        return {
          token: 'stored-token',
          refreshToken: 'stored-refresh-token'
        }
      }
      return undefined
    })

    const service = createService()
    await service.bootstrapPostLoginState({
      account: 'carol',
      displayName: 'Carol',
      avatar: 'mxc://carol',
      client: 'PC'
    })

    expect(mockPort.matrix.initialize).toHaveBeenCalledWith({
      homeserverUrl: 'https://matrix-session.example.com',
      identityServerUrl: 'https://identity-session.example.com',
      accessToken: 'stored-token',
      userId: '@carol:example.com',
      allowInsecureHttp: false
    })
    expect(mockPort.matrix.loginWithToken).toHaveBeenCalledWith(
      'stored-token',
      '@carol:example.com',
      'stored-refresh-token'
    )
    expect(mockPort.room.resetState).toHaveBeenCalled()
    expect(mockPort.room.loadRooms).toHaveBeenCalled()
    expect(mockPort.room.setupEventListeners).toHaveBeenCalled()
    expect(mockPort.chat.getSessionList).toHaveBeenCalledWith(true)
    expect(mockPort.global.updateCurrentSessionRoomId).toHaveBeenCalledWith('!room:example.com')
  })

  it('reads stored tokens even if the port advertises a runtime token without a client', async () => {
    // 生产里 accessToken 直读 SDK client（AR-07b / B1）⇒ client 为 null 时运行时 token 必然不可用。
    // 这里故意让 port 谎报一个 token，锁住「不得把它当凭证来源」这条约束：
    // 一旦有人重新引入「配置/快照里的 token 兜底」，就会多出刷新后必然陈旧的第二真相。
    mockPort.matrix.getClient.mockReturnValue(null)
    mockPort.matrix.getUserId.mockReturnValue('@dave:example.com')
    mockPort.matrix.getAccessToken.mockReturnValue('runtime-token')
    mockPort.user.getUserInfo.mockReturnValue({
      uid: '@dave:example.com',
      name: 'Dave',
      account: 'dave',
      email: 'dave@example.com',
      avatar: 'mxc://dave',
      client: 'PC'
    } as any)
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_user_tokens') {
        return { token: 'stored-token', refreshToken: 'stored-refresh-token' }
      }
      return undefined
    })

    const service = createService()
    await service.bootstrapPostLoginState({
      account: 'dave',
      displayName: 'Dave',
      avatar: 'mxc://dave',
      client: 'PC'
    })

    expect(mockPort.matrix.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'stored-token', userId: '@dave:example.com' })
    )
    expect(mockPort.matrix.loginWithToken).toHaveBeenCalledWith(
      'stored-token',
      '@dave:example.com',
      'stored-refresh-token'
    )
    // 未做迁移（同一 uid 复用同一库）
    expect(mockInvoke).not.toHaveBeenCalledWith('switch_user_database', expect.anything())
  })

  it('resets local state and completes desktop logout flow', async () => {
    localStorage.setItem('user', 'alice')
    localStorage.setItem('TOKEN', 'access-token')
    localStorage.setItem('REFRESH_TOKEN', 'refresh-token')

    const service = createService()
    await service.logoutCurrentSession()

    expect(mockInvoke).toHaveBeenCalledWith('remove_tokens', undefined)
    expect(mockPort.setting.closeAutoLogin).toHaveBeenCalledTimes(1)
    expect(mockPort.user.clearUser).toHaveBeenCalledTimes(1)
    expect(mockPort.global.updateCurrentSessionRoomId).toHaveBeenCalledWith('')
    expect(mockPort.matrix.logout).toHaveBeenCalledTimes(1)
    expect(mockCreateWebviewWindow).toHaveBeenCalledWith('登录', 'login', 420, 580, undefined, false, 420, 580)
    expect(mockEmit).toHaveBeenCalledWith('logout')
    expect(mockResizeWindow).toHaveBeenCalledWith('tray', 130, 44)
    expect(mockSetBadgeCount).toHaveBeenCalledWith(undefined)
    expect(localStorage.getItem('user')).toBeNull()
    expect(localStorage.getItem('TOKEN')).toBeNull()
    expect(localStorage.getItem('REFRESH_TOKEN')).toBeNull()
  })

  it('treats logged-in runtime as authenticated without reading tokens', async () => {
    mockPort.matrix.isLoggedIn.mockReturnValue(true)

    const service = createService()
    const authenticated = await service.hasAuthenticatedSession()

    expect(authenticated).toBe(true)
    expect(mockInvoke).not.toHaveBeenCalledWith('get_user_tokens')
  })

  it('allows startup token fallback before runtime initialization', async () => {
    mockPort.matrix.isLoggedIn.mockReturnValue(false)
    mockPort.matrix.isInitialized.mockReturnValue(false)
    mockInvoke.mockResolvedValueOnce(makeStoredTokens(null, 'startup-token'))

    const service = createService()
    const authenticated = await service.hasAuthenticatedSession()

    expect(authenticated).toBe(true)
    expect(mockInvoke).toHaveBeenCalledWith('get_user_tokens', undefined)
  })

  it('rejects token-only auth after runtime initialized', async () => {
    mockPort.matrix.isLoggedIn.mockReturnValue(false)
    mockPort.matrix.isInitialized.mockReturnValue(true)
    mockInvoke.mockResolvedValueOnce(makeStoredTokens(null, 'stale-token'))

    const service = createService()
    const authenticated = await service.hasAuthenticatedSession()

    expect(authenticated).toBe(false)
    expect(mockInvoke).not.toHaveBeenCalledWith('get_user_tokens')
  })

  describe('bootstrapPostLoginState 幂等守卫', () => {
    const bootstrapOptions = {
      account: 'alice',
      displayName: 'Alice',
      avatar: 'mxc://alice',
      client: 'PC' as const
    }

    beforeEach(() => {
      mockPort.matrix.getUserId.mockReturnValue('@alice:example.com')
      mockPort.matrix.getAccessToken.mockReturnValue('access-token')
    })

    it('串行调用两次，pipeline 步骤各只执行一次', async () => {
      const service = createService()

      await service.bootstrapPostLoginState(bootstrapOptions)
      await service.bootstrapPostLoginState(bootstrapOptions)

      expect(mockPort.room.setupEventListeners).toHaveBeenCalledTimes(1)
      expect(mockPort.room.loadRooms).toHaveBeenCalledTimes(1)
      expect(mockPort.chat.getSessionList).toHaveBeenCalledTimes(1)
    })

    it('并发调用两次，pipeline 步骤各只执行一次（Promise 复用）', async () => {
      const service = createService()

      await Promise.all([
        service.bootstrapPostLoginState(bootstrapOptions),
        service.bootstrapPostLoginState(bootstrapOptions)
      ])

      expect(mockPort.room.setupEventListeners).toHaveBeenCalledTimes(1)
      expect(mockPort.room.loadRooms).toHaveBeenCalledTimes(1)
    })

    it('resetLocalSessionState 后再次 bootstrap 应重新执行 pipeline', async () => {
      const service = createService()

      await service.bootstrapPostLoginState(bootstrapOptions)
      expect(mockPort.room.setupEventListeners).toHaveBeenCalledTimes(1)

      await service.resetLocalSessionState()
      mockPort.room.setupEventListeners.mockClear()

      await service.bootstrapPostLoginState(bootstrapOptions)
      expect(mockPort.room.setupEventListeners).toHaveBeenCalledTimes(1)
    })
  })
})

/**
 * 回归守门（Task 2b 评审补修 2）：sessionUnread 记录必须活过「水合 -> bootstrap 清理」的启动顺序。
 *
 * 真实启动顺序是 App.vue 先 useSessionStore()（内部 useSessionUnreadStore() 完成 localStorage 水合），
 * 随后 mounted 里的 bootstrapPostLoginState 才执行 clearUserLocalStorage()。若该清理例程把
 * sessionUnread 一起删掉，记录在本次运行仍然留着内存里，但下一次冷启动就没有东西可水合，
 * 跨重启的未读纠正只生效一次。这里完整驱动这条顺序：写入记录 -> 换 pinia 水合 -> 跑真实 bootstrap
 * -> 再换 pinia 水合，确认记录仍在且仍能把服务端脏未读数纠正为 0。
 */
describe('sessionUnread 记录与 bootstrap 清理顺序', () => {
  const UID = '@alice:example.com'
  const ROOM = '!unread:example.com'

  const buildSession = (): SessionItem =>
    ({
      roomId: ROOM,
      name: 'unread-room',
      type: RoomTypeEnum.SINGLE,
      unreadCount: 3,
      activeTime: 100
    }) as SessionItem

  // 与 src/stores/index.ts 一致：独立 pinia + 持久化插件，挂在一次性 app 上插件才真正注册。
  const bootPersistedPinia = () => {
    const pinia = createPinia()
    pinia.use(createPersistedState({ auto: false }))
    createApp({}).use(pinia)
    setActivePinia(pinia)
  }

  it('冷启动 bootstrap 不抹掉 sessionUnread 记录，再次重启后仍能纠正服务端脏未读数', async () => {
    localStorage.clear()
    // 预置其它 user-scoped 键：下面断言它们被清理，用来证明 bootstrap 的清理例程确实执行了
    localStorage.setItem('chat', 'cached-chat')
    localStorage.setItem('group', 'cached-group')

    // 第 1 次运行：记录「已读到 activeTime=100」并持久化
    bootPersistedPinia()
    useSessionUnreadStore().setLastRead(UID, ROOM, 100)
    await nextTick()
    expect(localStorage.getItem('sessionUnread')).not.toBeNull()

    // 重启（第 2 次启动）：先水合，再执行真实 bootstrap 清理例程
    bootPersistedPinia()
    expect(useSessionUnreadStore().lastReadActiveTimeStore[UID]?.[ROOM]).toBe(100)

    mockPort.matrix.getUserId.mockReturnValue(UID)
    mockPort.matrix.getAccessToken.mockReturnValue('access-token')
    const service = createService()
    await service.bootstrapPostLoginState({ account: 'alice', displayName: 'Alice', client: 'PC' })

    // 清理例程确实跑了（chat/group 被删），但它不能碰未读账本
    expect(localStorage.getItem('chat')).toBeNull()
    expect(localStorage.getItem('group')).toBeNull()
    expect(localStorage.getItem('sessionUnread')).not.toBeNull()

    // 再重启一次：记录仍能水合，且 apply 的情况 1 把服务端旧计数纠正为 0
    bootPersistedPinia()
    const restarted = useSessionUnreadStore()
    expect(restarted.lastReadActiveTimeStore[UID]?.[ROOM]).toBe(100)
    expect(restarted.apply(UID, [buildSession()])[ROOM]).toBe(0)
  })

  it('冷启动后 cacheStore 与 lastReadActiveTimeStore 都水合，bootstrap 清理不删 sessionUnread', async () => {
    localStorage.clear()
    localStorage.setItem('chat', 'cached-chat')

    // 第 1 次运行：未读账本的两半（本机计数 + 已读水位）都写入并持久化
    bootPersistedPinia()
    useSessionUnreadStore().set(UID, ROOM, 2)
    useSessionUnreadStore().setLastRead(UID, ROOM, 100)
    await nextTick()
    expect(localStorage.getItem('sessionUnread')).not.toBeNull()

    // 重启（第 2 次启动）：两半都必须能从 localStorage 水合
    bootPersistedPinia()
    expect(useSessionUnreadStore().cacheStore[UID]?.[ROOM]?.count).toBe(2)
    expect(useSessionUnreadStore().lastReadActiveTimeStore[UID]?.[ROOM]).toBe(100)

    mockPort.matrix.getUserId.mockReturnValue(UID)
    mockPort.matrix.getAccessToken.mockReturnValue('access-token')
    const service = createService()
    await service.bootstrapPostLoginState({ account: 'alice', displayName: 'Alice', client: 'PC' })

    // 清理例程确实跑了（chat 被删），但它不能碰未读账本
    expect(localStorage.getItem('chat')).toBeNull()
    expect(localStorage.getItem('sessionUnread')).not.toBeNull()

    // 再重启一次：账本两半仍在
    bootPersistedPinia()
    expect(useSessionUnreadStore().cacheStore[UID]?.[ROOM]?.count).toBe(2)
    expect(useSessionUnreadStore().lastReadActiveTimeStore[UID]?.[ROOM]).toBe(100)
  })

  it('显式登出/账号重置时清除 sessionUnread 记录', async () => {
    localStorage.clear()
    localStorage.setItem('sessionUnread', JSON.stringify({ lastReadActiveTimeStore: { [UID]: { [ROOM]: 100 } } }))

    const service = createService()
    await service.resetLocalSessionState({ preserveTokens: true })

    expect(localStorage.getItem('sessionUnread')).toBeNull()
  })
})
