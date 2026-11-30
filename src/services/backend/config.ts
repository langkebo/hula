import { hasTauriRuntime } from '@/utils/AppHarness'
import {
  MATRIX_HOMESERVER_STORAGE_KEY,
  MATRIX_IDENTITY_SERVER_STORAGE_KEY,
  MATRIX_SESSION_HOMESERVER_STORAGE_KEY,
  MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY
} from '@/utils/storageKeys'
import type { MatrixEndpointConfig, StorageLike } from './types'

export {
  MATRIX_HOMESERVER_STORAGE_KEY,
  MATRIX_IDENTITY_SERVER_STORAGE_KEY,
  MATRIX_SESSION_HOMESERVER_STORAGE_KEY,
  MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY
}

/**
 * 本机 homeserver 示例地址（M-3），也是 dev 环境兜底默认值的唯一来源。
 *
 * 全仓（含 UI 示例文案、旧值迁移白名单）一律引用该常量，避免同一地址多处硬编码漂移。
 * 仅当构建期未注入 `VITE_HOMESERVER_URL` 且处于 dev 时才作为默认值；
 * 生产包不再静默回退到 localhost，避免缺省配置下误连本机地址。
 */
export const MATRIX_DEFAULT_HOMESERVER_EXAMPLE = 'http://localhost:8008'

/** 默认 homeserver 地址：优先构建期注入的环境变量。 */
export const DEFAULT_MATRIX_HOMESERVER_URL =
  import.meta.env.VITE_HOMESERVER_URL || (import.meta.env.DEV ? MATRIX_DEFAULT_HOMESERVER_EXAMPLE : '')
export const DEFAULT_MATRIX_IDENTITY_SERVER_URL = ''
const MATRIX_DEV_PROXY_PORT = '6130'
const MATRIX_DEV_PROXY_TARGET_PORT = '8008'
const LEGACY_LOCAL_MATRIX_HOMESERVER_URLS = new Set([
  MATRIX_DEFAULT_HOMESERVER_EXAMPLE,
  'http://127.0.0.1:8008',
  'http://localhost:28008',
  'http://127.0.0.1:28008',
  'https://localhost:28008',
  'https://127.0.0.1:28008'
])

function getStorage(storage?: StorageLike): StorageLike | undefined {
  if (storage) {
    return storage
  }

  if (typeof window === 'undefined') {
    return undefined
  }

  return window.localStorage
}

/** 归一化 URL，补齐协议并把通配地址换成 localhost */
export function normalizeHttpUrl(value: string): string {
  let trimmed = value.trim()
  if (!trimmed) {
    return ''
  }

  // 13.4.2: homeserver.base_url 拿到 0.0.0.0 或 :: 时回退到 localhost
  if (trimmed === '0.0.0.0' || trimmed === '::') {
    trimmed = 'localhost'
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const url = new URL(trimmed)
      if (url.hostname === '0.0.0.0' || url.hostname === '::') {
        url.hostname = 'localhost'
        trimmed = url.toString()
      }
    } catch {
      // 忽略无效的 URL 格式
    }
    return trimmed
  }

  return `http://${trimmed}`
}

/** 校验字符串是否为合法 http/https URL */
export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 判断用户输入是否可能是有效的 homeserver 地址。
 * 接受三种格式：
 *  - 完整 URL：http(s)://host[:port][/path]
 *  - 无协议域名：host[:port]（会自动补 http:// 后校验）
 *  - 含点号的域名：example.com（用于 .well-known 发现）
 */
export function isPotentialHomeserverInput(value: string): boolean {
  return isValidHttpUrl(value) || isValidHttpUrl(`http://${value}`) || /^[^/\s]+\.[^/\s]+$/.test(value)
}

/** 返回默认的 Matrix 端点配置 */
export function getDefaultMatrixEndpointConfig(): MatrixEndpointConfig {
  return {
    homeserverUrl: DEFAULT_MATRIX_HOMESERVER_URL,
    identityServerUrl: import.meta.env.VITE_IDENTITY_SERVER_URL || DEFAULT_MATRIX_IDENTITY_SERVER_URL
  }
}

function shouldMigrateLegacyHomeserverUrl(storedHomeserverUrl: string, defaultHomeserverUrl: string): boolean {
  if (!LEGACY_LOCAL_MATRIX_HOMESERVER_URLS.has(storedHomeserverUrl)) {
    return false
  }

  try {
    const defaultUrl = new URL(defaultHomeserverUrl)
    return defaultUrl.hostname !== 'localhost' && defaultUrl.hostname !== '127.0.0.1'
  } catch {
    return false
  }
}

/** 从存储读取端点配置，迁移旧版地址后回退默认值 */
export function resolveMatrixEndpointConfig(storage?: StorageLike): MatrixEndpointConfig {
  const targetStorage = getStorage(storage)
  const defaults = getDefaultMatrixEndpointConfig()
  const storedHomeserverUrl = targetStorage?.getItem(MATRIX_HOMESERVER_STORAGE_KEY)?.trim()

  if (storedHomeserverUrl && shouldMigrateLegacyHomeserverUrl(storedHomeserverUrl, defaults.homeserverUrl)) {
    targetStorage?.removeItem(MATRIX_HOMESERVER_STORAGE_KEY)

    return {
      homeserverUrl: defaults.homeserverUrl,
      identityServerUrl: targetStorage?.getItem(MATRIX_IDENTITY_SERVER_STORAGE_KEY) || defaults.identityServerUrl
    }
  }

  return {
    homeserverUrl: storedHomeserverUrl || defaults.homeserverUrl,
    identityServerUrl: targetStorage?.getItem(MATRIX_IDENTITY_SERVER_STORAGE_KEY) || defaults.identityServerUrl
  }
}

function shouldUseMatrixDevProxy(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') {
    return false
  }

  if (hasTauriRuntime()) {
    return false
  }

  return (
    window.location.protocol.startsWith('http') &&
    (window.location.port === MATRIX_DEV_PROXY_PORT || window.location.port === '5210')
  )
}

function shouldRewriteHomeserverToDevProxy(homeserverUrl: string): boolean {
  if (!shouldUseMatrixDevProxy()) {
    return false
  }

  try {
    const targetUrl = new URL(homeserverUrl)
    const appOrigin = window.location.origin

    // Already pointing to the app origin, no rewrite needed
    if (targetUrl.origin === appOrigin) {
      return false
    }

    // Rewrite localhost:8008 (standard Matrix dev proxy target)
    if (
      (targetUrl.hostname === 'localhost' || targetUrl.hostname === '127.0.0.1') &&
      targetUrl.port === MATRIX_DEV_PROXY_TARGET_PORT &&
      targetUrl.protocol === window.location.protocol
    ) {
      return true
    }

    // Rewrite any HTTPS homeserver URL when running in HTTP dev mode
    // (browser cannot reach HTTPS endpoints directly; Vite proxy handles it)
    if (targetUrl.protocol === 'https:' && window.location.protocol === 'http:') {
      return true
    }

    return false
  } catch {
    return false
  }
}

/** 按开发代理规则返回运行时 homeserver 地址 */
export function resolveMatrixRuntimeHomeserverUrl(homeserverUrl: string): string {
  if (!shouldRewriteHomeserverToDevProxy(homeserverUrl)) {
    return homeserverUrl
  }

  return window.location.origin
}

/** 解析端点配置并应用运行时 homeserver 改写 */
export function resolveMatrixRuntimeEndpointConfig(storage?: StorageLike): MatrixEndpointConfig {
  const config = resolveMatrixEndpointConfig(storage)

  return {
    ...config,
    homeserverUrl: resolveMatrixRuntimeHomeserverUrl(config.homeserverUrl)
  }
}

/** 解析会话级端点配置，缺失时回退运行时配置 */
export function resolveMatrixSessionEndpointConfig(storage?: StorageLike): MatrixEndpointConfig {
  const targetStorage = getStorage(storage)
  const runtimeConfig = resolveMatrixRuntimeEndpointConfig(storage)
  const sessionHomeserverUrl = targetStorage?.getItem(MATRIX_SESSION_HOMESERVER_STORAGE_KEY)?.trim()
  const sessionIdentityServerUrl = targetStorage?.getItem(MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY)?.trim()

  if (!sessionHomeserverUrl) {
    return runtimeConfig
  }

  if (shouldMigrateLegacyHomeserverUrl(sessionHomeserverUrl, runtimeConfig.homeserverUrl)) {
    targetStorage?.removeItem(MATRIX_SESSION_HOMESERVER_STORAGE_KEY)
    targetStorage?.removeItem(MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY)
    return runtimeConfig
  }

  return {
    homeserverUrl: resolveMatrixRuntimeHomeserverUrl(sessionHomeserverUrl),
    identityServerUrl: sessionIdentityServerUrl || runtimeConfig.identityServerUrl
  }
}

/** 归一化并保存 homeserver URL */
export function saveMatrixHomeserverUrl(url: string, storage?: StorageLike): string {
  const normalizedUrl = normalizeHttpUrl(url)
  getStorage(storage)?.setItem(MATRIX_HOMESERVER_STORAGE_KEY, normalizedUrl)
  return normalizedUrl
}

/** 归一化并保存 identity server URL，空值则清除 */
export function saveMatrixIdentityServerUrl(url: string, storage?: StorageLike): string {
  const trimmedUrl = url.trim()
  const targetStorage = getStorage(storage)

  if (!trimmedUrl) {
    targetStorage?.removeItem(MATRIX_IDENTITY_SERVER_STORAGE_KEY)
    return ''
  }

  const normalizedUrl = normalizeHttpUrl(trimmedUrl)
  targetStorage?.setItem(MATRIX_IDENTITY_SERVER_STORAGE_KEY, normalizedUrl)
  return normalizedUrl
}

/** 归一化并保存会话级端点配置 */
export function saveMatrixSessionEndpointConfig(
  config: MatrixEndpointConfig,
  storage?: StorageLike
): MatrixEndpointConfig {
  const targetStorage = getStorage(storage)
  const normalizedHomeserverUrl = normalizeHttpUrl(config.homeserverUrl)
  targetStorage?.setItem(MATRIX_SESSION_HOMESERVER_STORAGE_KEY, normalizedHomeserverUrl)

  const normalizedIdentityServerUrl = config.identityServerUrl ? normalizeHttpUrl(config.identityServerUrl) : ''

  if (normalizedIdentityServerUrl) {
    targetStorage?.setItem(MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY, normalizedIdentityServerUrl)
  } else {
    targetStorage?.removeItem(MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY)
  }

  return {
    homeserverUrl: normalizedHomeserverUrl,
    identityServerUrl: normalizedIdentityServerUrl
  }
}

/** 清除会话级端点配置 */
export function clearMatrixSessionEndpointConfig(storage?: StorageLike): void {
  const targetStorage = getStorage(storage)
  targetStorage?.removeItem(MATRIX_SESSION_HOMESERVER_STORAGE_KEY)
  targetStorage?.removeItem(MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY)
}
