import type { LoginResult, MatrixClientConfig } from '@/services/matrix/MatrixClientService'
import { matrixPresenceService } from '@/services/matrix/user/MatrixPresenceService'
import type { RoomInfo, UserInfoType } from '@/services/types'
import type { MessageType } from '@/types/message'
import { IdempotencyGuard } from '@/utils/ExecutionGuard'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MatrixRuntimeSessionService')

export interface StoredMatrixTokens {
  uid?: string | null
  token: string | null
  refreshToken?: string | null
}

export interface RestoreMatrixRuntimeSessionOptions {
  uid: string
  accessToken: string
  refreshToken?: string | undefined
  displayName?: string | undefined
  account?: string | undefined
  avatar?: string | undefined
  client?: 'PC' | 'MOBILE' | undefined
  persistTokens?: boolean
  persistUserInfo?: boolean
  switchDatabase?: boolean
  bootstrapAfterRestore?: boolean
}

export interface MatrixPostLoginBootstrapOptions {
  account?: string | undefined
  displayName?: string | undefined
  avatar?: string | undefined
  client?: 'PC' | 'MOBILE' | undefined
  /** 访客登录：写入 UserInfoType.isGuest，供全局访客横幅使用 */
  isGuest?: boolean | undefined
}

export interface MatrixGuestLoginOptions extends MatrixPostLoginBootstrapOptions {
  deviceName?: string | undefined
  persistTokens?: boolean
  persistUserInfo?: boolean
  switchDatabase?: boolean
}

export interface MatrixGuestUpgradeOptions {
  userId: string
  accessToken: string
}

export interface MatrixPasswordLoginOptions extends MatrixPostLoginBootstrapOptions {
  username: string
  password: string
  homeserverUrl: string
  identityServerUrl?: string
  deviceName?: string
  /** 管理员 MFA（TOTP）验证码；服务端开启 ADMIN_MFA_REQUIRED 时必需 */
  mfaCode?: string | undefined
  persistTokens?: boolean
  persistUserInfo?: boolean
  switchDatabase?: boolean
}

export interface MatrixSsoLoginOptions extends MatrixPostLoginBootstrapOptions {
  loginToken: string
  persistTokens?: boolean
  persistUserInfo?: boolean
  switchDatabase?: boolean
}

export interface ResetMatrixRuntimeSessionOptions {
  preserveTokens?: boolean
}

export interface LogoutMatrixRuntimeSessionOptions extends ResetMatrixRuntimeSessionOptions {
  resetLocalState?: boolean
}

export interface SessionStorePort {
  matrix: {
    getClient(): unknown
    getUserId(): string | null | undefined
    isLoggedIn(): boolean
    isInitialized(): boolean
    getLastError(): string | undefined
    getAccessToken(): string | undefined
    getHomeserverUrl(): string | undefined
    initialize(config: MatrixClientConfig): Promise<void>
    /**
     * 登录类入口返回 `LoginResult` 而非 `boolean`，是为了把 **refresh token** 交回调用方。
     *
     * 它只在登录响应里出现一次，之后只能靠 Rust 侧持久化保管；此前为了让调用方能拿到，
     * store 里额外存了一份 ref 副本 —— 而副本在 token 续期（`MatrixTokenManager`）后不会更新，
     * 属「两份真相 + 会陈旧」。改为随返回值传递后，副本与陈旧同时消失。
     */
    login(username: string, password: string, deviceName?: string, mfaCode?: string): Promise<LoginResult>
    registerGuest(deviceName?: string): Promise<LoginResult>
    applyGuestUpgrade(userId: string, accessToken: string): void
    completeSSOLogin(loginToken: string): Promise<LoginResult>
    loginWithToken(accessToken: string, userId: string, refreshToken?: string): Promise<boolean>
    stopClient(): Promise<void>
    logout(): Promise<void>
  }
  user: {
    getUserInfo(): UserInfoType | undefined
    initUserInfo(uid: string, displayName: string): void
    setUserInfo(info: UserInfoType): void
    clearUser(): void
    fetchUserProfile(uid: string): Promise<{ displayName?: string | undefined; avatarUrl?: string | undefined } | null>
    updateProfileFields(fields: Partial<Pick<UserInfoType, 'name' | 'avatar' | 'activeStatus' | 'lastOptTime'>>): void
  }
  room: {
    getRoomList(): RoomInfo[]
    getMessages(roomId: string): MessageType[]
    resetState(): void
    setupEventListeners(): Promise<void>
    loadRooms(): Promise<boolean>
  }
  location: {
    reset(): void
  }
  chat: {
    getSessionList(refresh: boolean): Promise<void>
    getSessionListValue(): Array<{ roomId: string }>
    /** 丢弃全部房间的消息缓存与会话级派生状态（登出 / 账号重置用） */
    clearMessages(): void
  }
  group: {
    clearGroupDetails(): void
    clearGroupStore(): void
  }
  unread: {
    /** 清空内存中的未读账本（sessionUnread 持久化 store，登出 / 账号重置用） */
    reset(): void
  }
  global: {
    getCurrentSessionRoomId(): string | undefined
    updateCurrentSessionRoomId(roomId: string): void
    setTrayMenuShow(show: boolean): void
  }
  loginHistory: {
    addLoginHistory(account: UserInfoType): void
  }
  emoji: {
    initEmojis(): Promise<void>
    prefetchEmojiToLocal(): Promise<void>
  }
  setting: {
    closeAutoLogin(): void
  }
}

/**
 * Internal host interface: sub-services call back into the orchestrator
 * for shared utilities and cross-cutting method delegations.
 * Not part of the public API.
 */
export interface SessionRuntimeHost {
  readonly port: SessionStorePort
  // Private utilities (kept on main class)
  getCurrentClientDeviceId(): string | null
  resolveDisplayName(uid: string, displayName?: string, account?: string): string
  clearUserLocalStorage(): void
  clearMessageCache(): void
  // Cross-cutting delegations
  getStoredTokens(): Promise<StoredMatrixTokens>
  restoreWithAccessToken(options: RestoreMatrixRuntimeSessionOptions): Promise<void>
  bootstrapPostLoginState(options: MatrixPostLoginBootstrapOptions): Promise<void>
  waitSyncPrepared(timeoutMs?: number): Promise<void>
  resetLocalSessionState(options?: ResetMatrixRuntimeSessionOptions): Promise<void>
}

/**
 * Shared mutable runtime state accessed by multiple sub-services.
 * - `bootstrapGuard` is used by SessionBootstrapService and reset by SessionLogoutService.
 * - `beforeUnloadRegistered` / `onBeforeUnload` follow the same lifecycle.
 * - `cachedHasSession` is managed by SessionRestoreService and cleared by SessionLogoutService.
 */
export class SessionRuntimeState {
  readonly bootstrapGuard = new IdempotencyGuard()
  beforeUnloadRegistered = false
  cachedHasSession: boolean | null = null
  readonly onBeforeUnload = () => {
    void matrixPresenceService.setPresence('unavailable').catch((err) => {
      logger.warn('Set presence to unavailable failed:', err)
    })
  }
}
