import { initializeManagerExtensions, type MatrixClient } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { createTemporaryMatrixClient } from './authHelpers'

const logger = createLogger('OidcDiscoveryCache')

type OidcManager = ReturnType<MatrixClient['getOidcManager']>
type SdkOidcDiscovery = NonNullable<ReturnType<OidcManager['getCachedDiscovery']>>

/**
 * OIDC 发现文档（`/.well-known/openid-configuration`）。
 *
 * 由 SDK `OidcManager.discover()` 的校验结果映射而来，保持既有消费方字段约定。
 */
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

interface CachedOidcManager {
  homeserverUrl: string
  manager: OidcManager
}

interface PendingOidcManager {
  homeserverUrl: string
  promise: Promise<OidcManager>
}

interface InFlightDiscovery {
  homeserverUrl: string
  promise: Promise<OidcDiscoveryDocument>
}

let cachedOidcManager: CachedOidcManager | null = null
let pendingOidcManager: PendingOidcManager | null = null
let inFlightDiscovery: InFlightDiscovery | null = null

/** 重置 OIDC discovery 的临时客户端与并发缓存（仅测试使用）。 */
export function __resetOidcDiscoveryCacheForTests(): void {
  cachedOidcManager = null
  pendingOidcManager = null
  inFlightDiscovery = null
}

function normalizeHomeserverUrl(homeserverUrl: string): string {
  return homeserverUrl.trim().replace(/\/+$/, '')
}

async function getOidcManager(homeserverUrl: string): Promise<OidcManager> {
  if (cachedOidcManager?.homeserverUrl === homeserverUrl) {
    return cachedOidcManager.manager
  }
  if (pendingOidcManager?.homeserverUrl === homeserverUrl) {
    return pendingOidcManager.promise
  }

  const promise = (async () => {
    const client = createTemporaryMatrixClient(homeserverUrl)
    // Vitest 环境跳过异步 manager 自动初始化；显式初始化保证 `getOidcManager` 已挂载（生产环境已有初始化时复用同一 promise）。
    await initializeManagerExtensions()
    await client.whenManagerExtensionsReady?.()
    const manager = client.getOidcManager()
    cachedOidcManager = { homeserverUrl, manager }
    return manager
  })().finally(() => {
    if (pendingOidcManager?.promise === promise) {
      pendingOidcManager = null
    }
  })
  pendingOidcManager = { homeserverUrl, promise }
  return promise
}

type ExtendedOidcDiscovery = SdkOidcDiscovery & {
  response_modes_supported?: string[]
  subject_types_supported?: string[]
  id_token_signing_alg_values_supported?: string[]
  token_endpoint_auth_methods_supported?: string[]
}

function toOidcDiscoveryDocument(discovery: SdkOidcDiscovery): OidcDiscoveryDocument {
  const extended = discovery as ExtendedOidcDiscovery
  return {
    issuer: discovery.issuer,
    authorization_endpoint: discovery.authorization_endpoint,
    token_endpoint: discovery.token_endpoint,
    userinfo_endpoint: discovery.userinfo_endpoint ?? '',
    jwks_uri: discovery.jwks_uri ?? '',
    ...(discovery.registration_endpoint !== undefined
      ? { registration_endpoint: discovery.registration_endpoint }
      : {}),
    ...(discovery.scopes_supported !== undefined ? { scopes_supported: discovery.scopes_supported } : {}),
    response_types_supported: discovery.response_types_supported ?? ['code'],
    ...(extended.response_modes_supported !== undefined
      ? { response_modes_supported: extended.response_modes_supported }
      : {}),
    ...(discovery.grant_types_supported !== undefined
      ? { grant_types_supported: discovery.grant_types_supported }
      : {}),
    subject_types_supported: extended.subject_types_supported ?? ['public'],
    ...(extended.id_token_signing_alg_values_supported !== undefined
      ? { id_token_signing_alg_values_supported: extended.id_token_signing_alg_values_supported }
      : {}),
    ...(extended.token_endpoint_auth_methods_supported !== undefined
      ? { token_endpoint_auth_methods_supported: extended.token_endpoint_auth_methods_supported }
      : {}),
    ...(discovery.code_challenge_methods_supported !== undefined
      ? { code_challenge_methods_supported: discovery.code_challenge_methods_supported }
      : {})
  }
}

/**
 * 通过 SDK `OidcManager` 获取指定 homeserver 的 OIDC 发现文档。
 *
 * 优先读取 `getCachedDiscovery()` 命中缓存以跳过网络请求；未命中时调用 `discover()`，
 * 并按 homeserver 合并并发请求，避免登录页重复拉取 `/.well-known/openid-configuration`。
 *
 * @param homeserverUrl homeserver 根地址
 */
export async function discoverOidcWithCache(homeserverUrl: string): Promise<OidcDiscoveryDocument> {
  const normalizedUrl = normalizeHomeserverUrl(homeserverUrl)
  if (!normalizedUrl) {
    throw new Error('OIDC discovery requires a homeserver URL')
  }

  const manager = await getOidcManager(normalizedUrl)
  const cached = manager.getCachedDiscovery()
  if (cached) {
    logger.info(`[OidcDiscoveryCache] Reusing cached OIDC discovery for ${normalizedUrl}`)
    return toOidcDiscoveryDocument(cached)
  }

  if (inFlightDiscovery?.homeserverUrl === normalizedUrl) {
    return inFlightDiscovery.promise
  }

  const promise = manager
    .discover()
    .then((discovery) => toOidcDiscoveryDocument(discovery))
    .finally(() => {
      if (inFlightDiscovery?.promise === promise) {
        inFlightDiscovery = null
      }
    })
  inFlightDiscovery = { homeserverUrl: normalizedUrl, promise }
  return promise
}
