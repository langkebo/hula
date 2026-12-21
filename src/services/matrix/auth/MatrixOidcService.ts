import { createLogger } from '@/utils/Logger'
import { requireSubtleCrypto } from '@/utils/webCompat'
import { matrixClientService } from '../MatrixClientService'
import { matrixHttpClient } from '../MatrixHttpClient'
import { MATRIX_PATHS } from '../paths'
import { createTemporaryMatrixClient } from './authHelpers'
import { exchangeOidcTokenForMatrixToken, type MatrixTokenExchangeResult } from './oidcTokenExchange'

const logger = createLogger('MatrixOidcService')

export interface OidcDiscoveryDocument {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  userinfo_endpoint: string
  jwks_uri: string
  registration_endpoint?: string
  scopes_supported?: string[]
  response_types_supported: string[]
  response_modes_supported?: string[]
  grant_types_supported?: string[]
  subject_types_supported: string[]
  id_token_signing_alg_values_supported?: string[]
  token_endpoint_auth_methods_supported?: string[]
  code_challenge_methods_supported?: string[]
}

export interface OidcUserInfo {
  sub: string
  name?: string
  picture?: string
  email?: string
}

export interface OidcAuthorizationUrlParams {
  redirectUri: string
  state?: string
  codeChallenge?: string
  codeChallengeMethod?: string
  clientId?: string
}

export interface OidcTokenResponse {
  access_token: string
  token_type: string
  expires_in: number
  refresh_token?: string
  id_token?: string
}

/** `auth_metadata` 探测结果（CAP-03）：404/未实现时 `supported=false` */
interface OidcAuthMetadataSummary {
  supported: boolean
  issuer?: string
  authorizationEndpoint?: string
}

/** 回调失败分类（CAP-03）：服务端未启用 OIDC 时不再提供「重试」 */
type OidcCallbackFailureReason = 'unsupported' | 'exchange-failed'

const DEFAULT_OIDC_SCOPES = ['openid', 'profile', 'email']
const OIDC_HOMESERVER_STORAGE_KEY = 'oidc_homeserver_url'

/** auth_metadata 探测缓存：同一 homeserver 的 OIDC 支持情况在进程内基本不变，缓存结果并合并并发探测，避免重复请求与重复「未通过」日志。 */
const AUTH_METADATA_PROBE_TTL_MS = 5 * 60 * 1000
let authMetadataProbeCache: {
  homeserverUrl: string
  result: OidcAuthMetadataSummary
  checkedAt: number
} | null = null
let authMetadataProbeInFlight: {
  homeserverUrl: string
  promise: Promise<OidcAuthMetadataSummary>
} | null = null

export function __resetAuthMetadataProbeCacheForTests(): void {
  authMetadataProbeCache = null
  authMetadataProbeInFlight = null
}

class MatrixOidcService {
  private discovery: OidcDiscoveryDocument | null = null
  private homeserverUrl: string = ''
  private callbackFailureReason: OidcCallbackFailureReason | null = null

  /**
   * 拉取并缓存指定 homeserver 的 OIDC 发现文档，同时记录 homeserver 地址。
   *
   * @returns 发现文档；请求失败时返回 `null`
   */
  async discoverOidc(homeserverUrl: string): Promise<OidcDiscoveryDocument | null> {
    try {
      logger.info(`[MatrixOidcService] Discovering OIDC for ${homeserverUrl}`)
      this.setHomeserverUrl(homeserverUrl)

      const url = `${homeserverUrl}${MATRIX_PATHS.WELL_KNOWN.OIDC_DISCOVERY}`

      // 绝对 URL 由 MatrixHttpClient 原样透传（不参与 homeserver 前缀拼接）
      const discovery = await matrixHttpClient.request<OidcDiscoveryDocument>('GET', url)
      this.discovery = discovery
      logger.info(`[MatrixOidcService] OIDC discovered successfully. Issuer: ${discovery.issuer}`)
      return discovery
    } catch (err) {
      logger.error(`[MatrixOidcService] OIDC Discovery failed: ${err}`)
      return null
    }
  }

  /** 是否已完成 OIDC 发现且存在可用的 homeserver 地址 */
  isOidcEnabled(): boolean {
    return this.discovery !== null && this.resolveHomeserverUrl() !== ''
  }

  /** 最近一次回调失败的原因（CAP-03）。回调页据此区分「服务端未启用 OIDC」与「令牌交换失败」：前者重试无意义，只保留返回登录。 */
  getLastCallbackFailureReason(): OidcCallbackFailureReason | null {
    return this.callbackFailureReason
  }

  /** 识别「服务端未启用 OIDC」类错误。 SDK 在服务端未实现 OIDC 时抛 `OidcNotEnabledError`；部分版本回退为 `M_UNRECOGNIZED` 或 404，这里按 name / errcode / HTTP 状态统一归类。 */
  private isOidcUnsupportedError(err: unknown): boolean {
    if (!err || typeof err !== 'object') {
      return false
    }
    const candidate = err as { name?: string; errcode?: string; httpStatus?: number; status?: number }
    return (
      candidate.name === 'OidcNotEnabledError' ||
      candidate.errcode === 'M_UNRECOGNIZED' ||
      candidate.httpStatus === 404 ||
      candidate.status === 404
    )
  }

  /** 获取当前 OIDC 使用的 homeserver 地址（内存值优先，缺失时回退 sessionStorage） */
  getHomeserverUrl(): string {
    return this.resolveHomeserverUrl()
  }

  /** 探测服务端 auth_metadata（CAP-03）：经 SDK getAuthMetadata()，未鉴权临时客户端即可调用；服务端未实现时按不支持处理，登录页据此隐藏 OIDC 入口。 */
  async probeAuthMetadata(): Promise<OidcAuthMetadataSummary> {
    const homeserverUrl = this.resolveHomeserverUrl()
    const cached = authMetadataProbeCache
    if (
      cached &&
      cached.homeserverUrl === homeserverUrl &&
      Date.now() - cached.checkedAt < AUTH_METADATA_PROBE_TTL_MS
    ) {
      return cached.result
    }
    if (authMetadataProbeInFlight?.homeserverUrl === homeserverUrl) {
      return authMetadataProbeInFlight.promise
    }

    const promise = this.probeAuthMetadataOnce()
      .then((result) => {
        authMetadataProbeCache = { homeserverUrl, result, checkedAt: Date.now() }
        return result
      })
      .finally(() => {
        authMetadataProbeInFlight = null
      })
    authMetadataProbeInFlight = { homeserverUrl, promise }
    return promise
  }

  private async probeAuthMetadataOnce(): Promise<OidcAuthMetadataSummary> {
    try {
      const client = createTemporaryMatrixClient()
      // `getAuthMetadata` 内部走 `isVersionSupported`，该方法由异步注入的
      // server-capabilities manager 扩展挂载；未等待就绪会抛 TypeError。
      await client.whenManagerExtensionsReady?.()
      const metadata = await client.getAuthMetadata()
      if (!metadata?.issuer) {
        return { supported: false }
      }
      return {
        supported: true,
        issuer: metadata.issuer,
        authorizationEndpoint: metadata.authorization_endpoint
      }
    } catch (err) {
      logger.info(`[MatrixOidcService] auth_metadata 探测未通过，按不支持处理: ${err}`)
      return { supported: false }
    }
  }

  /**
   * 基于发现文档构造 OIDC 授权 URL（PKCE），并把 state 与 code_verifier 写入 sessionStorage。
   *
   * @returns 授权 URL；未发现 OIDC 或构造失败时返回 `null`
   */
  async getAuthorizationUrl(params: OidcAuthorizationUrlParams): Promise<string | null> {
    if (!this.discovery) {
      logger.error('[MatrixOidcService] OIDC not discovered. Call discoverOidc first.')
      return null
    }

    try {
      const state = params.state || this.generateRandomString(32)
      const codeChallenge =
        params.codeChallenge || (await this.generateCodeChallenge(params.codeChallengeMethod || 'S256'))

      const clientId = params.clientId || this.resolveClientId()

      const url = new URL(this.discovery.authorization_endpoint)
      url.searchParams.set('client_id', clientId)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('scope', DEFAULT_OIDC_SCOPES.join(' '))
      url.searchParams.set('redirect_uri', params.redirectUri)
      url.searchParams.set('state', state)
      url.searchParams.set('code_challenge', codeChallenge)
      url.searchParams.set('code_challenge_method', params.codeChallengeMethod || 'S256')

      sessionStorage.setItem('oidc_state', state)
      sessionStorage.setItem('oidc_code_verifier', await this.getCodeVerifier())

      logger.info(`[MatrixOidcService] Generated authorization URL with client_id: ${clientId}`)
      return url.toString()
    } catch (err) {
      logger.error(`[MatrixOidcService] Error generating auth URL: ${err}`)
      return null
    }
  }

  /** 校验回调 state 与 code_verifier 后用授权码换取 OIDC 令牌；失败时记录 callbackFailureReason 供回调页区分 unsupported 与 exchange-failed。 */
  async handleCallback(code: string, state: string): Promise<OidcTokenResponse | null> {
    this.callbackFailureReason = null
    const savedState = sessionStorage.getItem('oidc_state')
    const codeVerifier = sessionStorage.getItem('oidc_code_verifier')
    const homeserverUrl = this.resolveHomeserverUrl()

    if (!savedState || savedState !== state) {
      logger.error('[MatrixOidcService] Invalid OIDC state')
      return null
    }

    if (!codeVerifier) {
      logger.error('[MatrixOidcService] Missing code verifier')
      return null
    }

    if (!homeserverUrl) {
      logger.error('[MatrixOidcService] Missing homeserver URL for OIDC callback')
      return null
    }

    try {
      logger.info(`[MatrixOidcService] Exchanging authorization code for tokens`)

      const client = this.getClient()
      if (!client) return null

      const oidcManager = client.getOidcManager()
      const tokenResponse = await oidcManager.token({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${window.location.origin}/oidc/callback`,
        code_verifier: codeVerifier
      })

      logger.info(`[MatrixOidcService] Token exchange successful`)

      sessionStorage.removeItem('oidc_state')
      sessionStorage.removeItem('oidc_code_verifier')

      return tokenResponse
    } catch (err) {
      logger.error(`[MatrixOidcService] Error handling callback: ${err}`)
      this.callbackFailureReason = this.isOidcUnsupportedError(err) ? 'unsupported' : 'exchange-failed'
      return null
    }
  }

  private getClient() {
    const client = matrixClientService.getClient()
    if (!client) {
      logger.info('[MatrixOidcService] Matrix client not initialized, service unavailable.')
      return null
    }
    return client
  }

  /**
   * 通过 SDK 的 OIDC Manager 获取当前登录用户信息。
   *
   * @returns 用户信息；未发现 OIDC、客户端未就绪或请求失败时返回 `null`
   */
  async getUserInfo(): Promise<OidcUserInfo | null> {
    if (!this.discovery) {
      logger.error('[MatrixOidcService] OIDC not discovered')
      return null
    }

    try {
      const client = this.getClient()
      if (!client) return null

      const userInfo = await client.getOidcManager().getUserInfo()
      return userInfo as OidcUserInfo
    } catch (err) {
      logger.error(`[MatrixOidcService] Error getting user info: ${err}`)
      return null
    }
  }

  /**
   * 通过 OIDC Manager 注销当前会话（按 device_id 吊销）。
   *
   * @returns 注销成功返回 `true`，失败返回 `false`
   */
  async logout(): Promise<boolean> {
    try {
      logger.info(`[MatrixOidcService] Logging out via OIDC`)

      const client = await matrixClientService.waitForClientReady()
      // SDK 要求以 refresh_token 或 device_id 标识要吊销的会话（RP-Initiated Logout 字段不参与会话识别）
      const deviceId = client.getDeviceId()
      await client.getOidcManager().logout(deviceId ? { device_id: deviceId } : {})

      logger.info(`[MatrixOidcService] OIDC logout successful`)
      return true
    } catch (err) {
      logger.error(`[MatrixOidcService] Error during OIDC logout: ${err}`)
      return false
    }
  }

  private generateRandomString(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'
    let result = ''
    const randomValues = new Uint8Array(length)
    crypto.getRandomValues(randomValues)
    for (let i = 0; i < length; i++) {
      result += chars[randomValues[i] % chars.length]
    }
    return result
  }

  private async generateCodeChallengeMethodS256(codeVerifier: string): Promise<string> {
    const encoder = new TextEncoder()
    const data = encoder.encode(codeVerifier)
    const hashBuffer = await requireSubtleCrypto().digest('SHA-256', data)
    const hashArray = new Uint8Array(hashBuffer)
    return btoa(String.fromCharCode(...hashArray))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=/g, '')
  }

  private async generateCodeChallenge(method: string = 'S256'): Promise<string> {
    const codeVerifier = this.generateRandomString(64)
    sessionStorage.setItem('oidc_code_verifier', codeVerifier)

    if (method === 'S256') {
      return this.generateCodeChallengeMethodS256(codeVerifier)
    }
    return codeVerifier
  }

  private async getCodeVerifier(): Promise<string> {
    return sessionStorage.getItem('oidc_code_verifier') || this.generateRandomString(64)
  }

  async exchangeOidcForMatrixToken(
    oidcAccessToken: string,
    oidcRefreshToken?: string
  ): Promise<MatrixTokenExchangeResult | null> {
    this.callbackFailureReason = null
    const homeserverUrl = this.resolveHomeserverUrl()
    if (!homeserverUrl) {
      logger.error('[MatrixOidcService] Missing homeserver URL for OIDC token exchange')
      return null
    }

    try {
      logger.info(`[MatrixOidcService] Exchanging OIDC token for Matrix token`)

      const client = this.getClient()
      if (!client) {
        this.callbackFailureReason = 'exchange-failed'
        return null
      }

      const result = await exchangeOidcTokenForMatrixToken(client, oidcAccessToken, oidcRefreshToken)
      logger.info(`[MatrixOidcService] OIDC to Matrix token exchange successful`)
      return result
    } catch (err) {
      logger.error(`[MatrixOidcService] Error exchanging OIDC for Matrix token: ${err}`)
      this.callbackFailureReason = this.isOidcUnsupportedError(err) ? 'unsupported' : 'exchange-failed'
      return null
    }
  }

  private resolveClientId(): string {
    return 'matrix-client'
  }

  private setHomeserverUrl(homeserverUrl: string): void {
    this.homeserverUrl = homeserverUrl
    sessionStorage.setItem(OIDC_HOMESERVER_STORAGE_KEY, homeserverUrl)
  }

  private resolveHomeserverUrl(): string {
    if (this.homeserverUrl) {
      return this.homeserverUrl
    }

    const storedHomeserverUrl = sessionStorage.getItem(OIDC_HOMESERVER_STORAGE_KEY)?.trim() || ''
    if (storedHomeserverUrl) {
      this.homeserverUrl = storedHomeserverUrl
    }

    return this.homeserverUrl
  }
}

export const matrixOidcService = new MatrixOidcService()
