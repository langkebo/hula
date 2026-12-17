import { TauriCommand } from '@/enums'
import { resolveMatrixSessionEndpointConfig } from '@/services/backend/config'
import { switchUserDatabase } from '@/services/backend/tauriCommand'
import { useI18nGlobal } from '@/services/i18n'
import { persistDeviceId, resolvePersistedDeviceId } from '@/services/matrix/deviceIdPersistence'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { readWebAccessToken } from '@/services/matrix/matrixClientPlatform'
import { patchMatrixSessionSnapshot } from '@/services/matrix/matrixSessionState'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { ensureAppStateReady } from '@/utils/AppStateReady'
import { createLogger } from '@/utils/Logger'
import { invokeWithErrorHandler, invokeWithResult } from '@/utils/TauriInvokeHandler'
import type {
  RestoreMatrixRuntimeSessionOptions,
  SessionRuntimeHost,
  SessionRuntimeState,
  StoredMatrixTokens
} from './sessionRuntimeInternal'

const logger = createLogger('SessionRestoreService')

/**
 * Session restore logic: read stored tokens, probe authenticated sessions,
 * restore a session from an access token, and wait for Matrix sync to reach
 * PREPARED / SYNCING.
 */
export class SessionRestoreService {
  constructor(
    private readonly host: SessionRuntimeHost,
    private readonly state: SessionRuntimeState
  ) {}

  /**
   * Retrieve stored tokens from the Tauri backend.
   *
   * @throws Never throws (returns null tokens on error).
   */
  async getStoredTokens(): Promise<StoredMatrixTokens> {
    const port = this.host.port
    // 浏览器/E2E 环境：无 Rust 侧存储，读 at-rest 凭证（matrixClientPlatform 负责写入与刷新同步）
    if (!hasTauriRuntime()) {
      const token = port.matrix.getAccessToken() ?? readWebAccessToken()
      if (token) {
        logger.debug('从浏览器 at-rest 存储恢复 token')
        return { token, refreshToken: null }
      }
      logger.debug('浏览器端无存储的 token')
      return { token: null, refreshToken: null }
    }
    await ensureAppStateReady()
    const result = await invokeWithResult<StoredMatrixTokens>(TauriCommand.GET_USER_TOKENS)
    if (result.isErr()) {
      logger.error(`获取存储令牌失败: ${result.error}`)
      return this.withWebFallback({ token: null, refreshToken: null })
    }
    // 边界校验：IPC 返回体可能缺失（如浏览器 shim / 旧版本后端），
    // 不能让 undefined 于调用方 `tokens.token` 处抛错，否则会被误判为「未登录」而跳登录页。
    const stored = result.value
    if (!stored || typeof stored !== 'object') {
      logger.warn('获取存储令牌返回了非法载荷，按无令牌处理')
      return this.withWebFallback({ token: null, refreshToken: null })
    }
    return stored.token ? stored : this.withWebFallback(stored)
  }

  /**
   * 获取指定用户的持久化令牌（K-36）。
   *
   * 冷启动时 Rust 默认库可能按「上次活跃用户」水合出旧账号，若读取到的 token 归属
   * 与当前持久化 uid 不一致，则在 Tauri 环境下切换到该用户库后重读；仍不匹配时
   * 返回空令牌，禁止拿其他账号的 token 恢复当前会话。
   */
  async getStoredTokensForUser(uid?: string): Promise<StoredMatrixTokens> {
    const tokens = await this.getStoredTokens()
    if (!uid || !tokens.token) return tokens
    if (!tokens.uid || tokens.uid === uid) return tokens
    if (!hasTauriRuntime()) return tokens
    try {
      await switchUserDatabase(uid)
      const switched = await this.getStoredTokens()
      if (switched.token && (!switched.uid || switched.uid === uid)) {
        return switched
      }
      logger.warn(`用户库中未找到 ${uid} 的匹配令牌`)
      return { uid: null, token: null, refreshToken: null }
    } catch (err) {
      logger.error(`切换用户库读取令牌失败: ${err}`)
      return { uid: null, token: null, refreshToken: null }
    }
  }

  /**
   * 将原生账号上下文对齐到前端持久化的当前用户（K-48）。
   *
   * 冷启动时 Rust 默认库可能水合出旧账号 token；门禁解锁前当前用户库的加密凭证
   * 也可能暂时无法解密。此方法只返回归属当前持久化 uid 的令牌，切换后仍不可用
   * 时返回空令牌，绝不把旧账号 token 当作当前会话凭证。
   */
  async alignStoredTokensWithPersistedUser(): Promise<StoredMatrixTokens> {
    const expectedUid = this.host.port.user.getUserInfo()?.uid
    if (!expectedUid) return this.getStoredTokens()
    const tokens = await this.getStoredTokens()
    if (tokens.token && (!tokens.uid || tokens.uid === expectedUid)) return tokens
    if (!hasTauriRuntime()) return tokens
    try {
      await switchUserDatabase(expectedUid)
      const reloaded = await this.getStoredTokens()
      if (reloaded.token && (!reloaded.uid || reloaded.uid === expectedUid)) {
        return reloaded
      }
      logger.warn(`账号对齐后仍未读取到 ${expectedUid} 的匹配令牌`)
      return { uid: null, token: null, refreshToken: null }
    } catch (err) {
      logger.error(`切换用户库对齐账号令牌失败: ${err}`)
      return { uid: null, token: null, refreshToken: null }
    }
  }

  /**
   * Rust 侧没有 token 时，回退到浏览器 at-rest 凭证。
   *
   * 为什么需要：`hasTauriRuntime()` 为真不代表 Rust 存储可用 —— 浏览器里的 Tauri shim
   * （e2e 的 `installBrowserTauriShim`）会伪造 `__TAURI_INTERNALS__`，`GET_USER_TOKENS`
   * 要么报错要么返回空，于是刷新页面必掉登录。
   * 是否真的允许用 localStorage 作凭证源由 `isWebSessionStoreEnabled()` 决定
   * （默认在非 Tauri 环境开启；shim 场景需显式置 `tjg:session:web-fallback=1`）。
   */
  private withWebFallback(stored: StoredMatrixTokens): StoredMatrixTokens {
    if (stored.token) return stored
    const webToken = readWebAccessToken()
    if (!webToken) return stored
    logger.debug('Rust 侧无令牌，回退到浏览器 at-rest token')
    return { uid: stored.uid ?? null, token: webToken, refreshToken: stored.refreshToken ?? null }
  }

  /** 检查是否存在已认证会话
   */
  async hasAuthenticatedSession(): Promise<boolean> {
    const port = this.host.port
    try {
      // 快速路径：已登录直接返回，不走 IPC
      if (port.matrix.isLoggedIn()) {
        this.state.cachedHasSession = null
        return true
      }

      // 已初始化但未登录，无可用会话
      if (port.matrix.isInitialized()) {
        this.state.cachedHasSession = null
        return false
      }

      // 未登录+未初始化：首次走 IPC，后续导航复用缓存避免重复 IPC
      // 缓存在登出或会话恢复成功后清除
      // 只缓存肯定结果：冷启动早期一次瞬时 IPC/DB 失败会被固化成永久「无会话」，
      // 让 useWindowSessionReady 直接判 no-session 且不再重试（D2/D12）。
      if (this.state.cachedHasSession === true) {
        return true
      }

      const tokens = await this.getStoredTokens()
      if (!tokens.token) {
        this.state.cachedHasSession = null
        return false
      }
      const expectedUid = port.user.getUserInfo()?.uid
      if (expectedUid && tokens.uid && tokens.uid !== expectedUid) {
        logger.warn(
          `门禁阶段存储 token 归属 ${tokens.uid} 与当前持久化账号 ${expectedUid} 不一致，切换到当前用户库对齐`
        )
        // 本地解锁门禁未解锁时当前用户库凭证暂不可解密：保持乐观已登录（ADR-003），
        // 不把旧账号 token 当作当前会话凭证；解锁后 App 会立即对齐并重新水合。
        await this.alignStoredTokensWithPersistedUser()
      }
      this.state.cachedHasSession = true
      return true
    } catch (err) {
      logger.error(`检查认证会话失败: ${err}`)
      return false
    }
  }

  /**
   * Restore an authenticated session using an existing access token.
   *
   * @throws {Error} if uid or accessToken is empty.
   * @throws {Error} if session restore via loginWithToken fails.
   */
  async restoreWithAccessToken(options: RestoreMatrixRuntimeSessionOptions): Promise<void> {
    const port = this.host.port
    try {
      const {
        uid,
        accessToken,
        refreshToken,
        displayName,
        account,
        avatar,
        client,
        persistTokens = false,
        persistUserInfo = true,
        switchDatabase = true,
        bootstrapAfterRestore = false
      } = options

      if (!uid) {
        throw new Error(useI18nGlobal().t('matrix_error.auth.user_id_missing'))
      }

      if (!accessToken) {
        throw new Error(useI18nGlobal().t('matrix_error.auth.access_token_missing'))
      }

      const { homeserverUrl, identityServerUrl } = resolveMatrixSessionEndpointConfig()

      await ensureAppStateReady()

      let effectiveAccessToken = accessToken
      let effectiveRefreshToken = refreshToken

      if (switchDatabase) {
        await switchUserDatabase(uid)
        // 切换用户库后重读持久化凭证：运行期刷新后的最新 token 写在用户库，
        // 而冷启动调用方拿到的是默认库里的旧 token（旧 refresh token 已被轮换，
        // 重放会触发服务端 refresh_token_reuse_detected 并吊销会话）。
        // persistTokens=true 表示调用方显式要求写入传入凭证，此时不覆盖。
        if (!persistTokens && hasTauriRuntime()) {
          const latest = await this.getStoredTokens()
          if (latest.uid === uid && latest.token) {
            effectiveAccessToken = latest.token
            // 以用户库的最新凭证为准，避免回退到默认库的旧 refresh token 被服务端判定重放
            effectiveRefreshToken = latest.refreshToken ?? undefined
          }
        }
      }

      if (persistTokens && hasTauriRuntime()) {
        await invokeWithErrorHandler(TauriCommand.UPDATE_TOKEN, {
          req: {
            uid,
            token: effectiveAccessToken,
            refreshToken: effectiveRefreshToken ?? ''
          }
        })
      }

      // 冷启动恢复必须复用上次登录持久化的 deviceId：缺失时 SDK 会生成随机设备，
      // 服务器端没有该设备密钥 → keys/query 失败、sync ERROR。
      const persistedDeviceId = resolvePersistedDeviceId(uid)
      await port.matrix.initialize({
        homeserverUrl,
        identityServerUrl,
        accessToken: effectiveAccessToken,
        userId: uid,
        ...(persistedDeviceId ? { deviceId: persistedDeviceId } : {}),
        allowInsecureHttp: homeserverUrl.startsWith('http://')
      })

      const success = await port.matrix.loginWithToken(effectiveAccessToken, uid, effectiveRefreshToken)
      if (!success) {
        throw new Error(useI18nGlobal().t('matrix_error.auth.session_restore_failed'))
      }
      const restoredDeviceId = this.host.getCurrentClientDeviceId()
      if (restoredDeviceId) {
        persistDeviceId(uid, restoredDeviceId)
      }
      patchMatrixSessionSnapshot({
        userId: uid,
        deviceId: restoredDeviceId,
        homeserverUrl
      })

      const resolvedDisplayName = this.host.resolveDisplayName(uid, displayName, account)
      port.user.initUserInfo(uid, resolvedDisplayName)

      if (persistUserInfo && hasTauriRuntime()) {
        await invokeWithErrorHandler(TauriCommand.SAVE_USER_INFO, {
          userInfo: {
            uid
          }
        })
      }

      if (bootstrapAfterRestore) {
        await this.host.bootstrapPostLoginState({
          account,
          displayName: resolvedDisplayName,
          avatar,
          client
        })
      }
    } catch (err) {
      logger.error(`恢复登录会话失败: ${err}`)
      throw err
    }
  }

  /**
   * Wait for Matrix sync to reach PREPARED / SYNCING state.
   * Uses event listener + polling fallback to handle the race where sync
   * may already be prepared before the listener is registered.
   */
  waitSyncPrepared(timeoutMs = 8000): Promise<void> {
    return new Promise((resolve) => {
      let settled = false

      const finish = (state: string, source: 'event' | 'poll') => {
        if (settled) return
        settled = true
        matrixClientService.off('sync', off)
        if (pollHandle) clearTimeout(pollHandle)
        logger.info(`waitSyncPrepared: sync 状态 ${state}（${source}），继续 bootstrap`)
        resolve()
      }

      const off = (data: unknown) => {
        const state = (data as { state?: string })?.state
        if (state === 'PREPARED' || state === 'SYNCING') {
          finish(state, 'event')
        }
      }

      // 注意：不能通过 getConnectionState() 提前返回，因为 login()/loginWithToken()
      // 会在 startClient() 之前就把 connectionState 设为 'CONNECTED'，
      // 这并不代表 sync 真正进入 PREPARED/SYNCING 状态。
      // 必须等待 SDK 的 sync 事件确认 sync 已就绪，否则后续 loadRooms/getSessionList
      // 会在 sync 未完成时执行，导致空数据或卡住。
      matrixClientService.on('sync', off)

      // 竞态修复：注册监听器后立即检查 getSyncState()，避免错过已触发的 sync 事件。
      // settlePostLoginStartup 中的 startClient() 可能在 bootstrapPostLoginState
      // 注册监听器之前就已经让 sync 进入 PREPARED，此时事件已错过，只靠监听会必然超时。
      // 采用轮询兜底（与 CryptoSDKAdapter.ts:508-533 一致的范式）：
      // 立即查一次，之后每 200ms 查一次，直到状态满足或超时。
      let pollHandle: ReturnType<typeof setTimeout> | undefined
      const pollSyncState = () => {
        if (settled) return
        const client = matrixClientService.getClient()
        const currentState = client?.getSyncState?.()
        if (currentState === 'PREPARED' || currentState === 'SYNCING') {
          finish(currentState, 'poll')
          return
        }
        // 继续轮询，直到超时
        pollHandle = setTimeout(pollSyncState, 200)
      }
      // 立即查一次（不等 200ms），覆盖"sync 已在注册前 prepared"的竞态
      pollSyncState()

      setTimeout(() => {
        if (settled) return
        settled = true
        matrixClientService.off('sync', off)
        if (pollHandle) clearTimeout(pollHandle)
        logger.warn(`waitSyncPrepared 超时 ${timeoutMs}ms，使用当前状态继续 bootstrap`)
        resolve()
      }, timeoutMs)
    })
  }
}
