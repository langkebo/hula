import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { createRateLimitedFetch } from '@/services/matrix/MatrixRateLimitInterceptor'
import {
  __resetSessionInvalidNotifierForTests,
  extractAccessToken,
  notifySessionInvalid
} from '@/services/matrix/network/sessionInvalidNotifier'
import { MATRIX_ROOT, PREFIX_VENDOR_V1 } from '@/services/matrix/paths/prefixes'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { computeBackoffDelay, sleep } from '@/utils/backoff'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('RuntimeFetch')
const RELAXED_TLS_HOST_SUFFIXES = ['.test', '.localhost', '.local']
const FETCH_RETRY_COUNT = 2
const FETCH_RETRY_BASE_DELAY_MS = 200
/**
 * R-08：首次加密发送会同步等待 `/keys/claim`（建立 Olm 会话）与 `/sendToDevice`
 * （分发 Megolm 房间密钥）。原生通道在弱网/切网时可能长时间不返回，导致 SDK
 * `RoomEncryptor.currentEncryptionPromise` 永久 pending，后续重试全部排队卡在
 * encrypting。对密钥类请求加硬超时并主动 abort，让 SDK promise 失败后可以重新走
 * 加密流程（SDK 不可修改，超时必须落在 HTTP 边界）。
 */
const CRYPTO_CRITICAL_REQUEST_TIMEOUT_MS = 8000

/**
 * 原生通道异常按 host 聚合。
 *
 * 背景（2026-10-13 实测日志）：capability `http:default.allow` 缺 homeserver host 时，
 * `tauri-plugin-http` 会**对每一个请求**抛出同一条
 * `url not allowed on the configured scope`。homeserver 上跑着 /sync 长轮询与
 * presence 心跳 ⇒ 该 WARN 每几十秒刷一条，把 `logToTauriPlugin` 通道淹掉，
 * 真正的关键行反而看不见。scope 类错误是**配置性**的（同一 host 恒真），
 * 按 host 聚合一次即可定位；重复出现只留 debug + 计数。
 *
 * 用 host（含端口）而不是 URL 作为键：同一 host 上不同路径的失败属同一根因。
 */
const nativeFetchFailureCounts = new Map<string, number>()
const warnedNativeFetchHosts = new Set<string>()
const warnedNativeRetryRecoveryHosts = new Set<string>()
const warnedFallbackHosts = new Set<string>()
const warnedFallbackFailureHosts = new Set<string>()
/**
 * 浏览器 fallback 失败后按 host 冷却，避免 CORS/CSP 拦截时每条请求都再走一遍
 * 浏览器通道重试（原生通道已重试 2 次，fallback 再重试只会放大失败延迟与日志噪声）。
 */
const FALLBACK_FAILURE_COOLDOWN_MS = 60_000
const fallbackCooldownUntilByHost = new Map<string, number>()

type RuntimeFetchCounterKey =
  | 'nativeAttempts'
  | 'nativeFailures'
  | 'nativeRetries'
  | 'nativeRetryRecoveries'
  | 'nativeExhausted'
  | 'cryptoTimeouts'
  | 'aborts'
  | 'browserFallbacks'
  | 'browserFallbackSuccesses'
  | 'browserFallbackFailures'
  | 'browserFallbackRetries'
  | 'browserFallbackSkipped'

const RUNTIME_FETCH_COUNTER_KEYS: readonly RuntimeFetchCounterKey[] = [
  'nativeAttempts',
  'nativeFailures',
  'nativeRetries',
  'nativeRetryRecoveries',
  'nativeExhausted',
  'cryptoTimeouts',
  'aborts',
  'browserFallbacks',
  'browserFallbackSuccesses',
  'browserFallbackFailures',
  'browserFallbackRetries',
  'browserFallbackSkipped'
]

export type RuntimeFetchCounters = Record<RuntimeFetchCounterKey, number>

export interface RuntimeFetchHostMetrics extends RuntimeFetchCounters {
  lastNativeError?: string
  lastFallbackError?: string
}

export interface RuntimeFetchMetricsSnapshot {
  totals: RuntimeFetchCounters
  hosts: Record<string, RuntimeFetchHostMetrics>
}

const runtimeFetchMetricsByHost = new Map<string, RuntimeFetchHostMetrics>()

function emptyCounters(): RuntimeFetchCounters {
  return {
    nativeAttempts: 0,
    nativeFailures: 0,
    nativeRetries: 0,
    nativeRetryRecoveries: 0,
    nativeExhausted: 0,
    cryptoTimeouts: 0,
    aborts: 0,
    browserFallbacks: 0,
    browserFallbackSuccesses: 0,
    browserFallbackFailures: 0,
    browserFallbackRetries: 0,
    browserFallbackSkipped: 0
  }
}

function metricsForHost(host: string): RuntimeFetchHostMetrics {
  let metrics = runtimeFetchMetricsByHost.get(host)
  if (!metrics) {
    metrics = emptyCounters()
    runtimeFetchMetricsByHost.set(host, metrics)
  }
  return metrics
}

function metricsForUrl(url: string): RuntimeFetchHostMetrics {
  return metricsForHost(nativeFetchHostKey(url))
}

function sanitizeDiagnosticText(value: string): string {
  return value
    .replace(/access_token=[^&\s"'()]+/gi, 'access_token=***')
    .replace(/Authorization:\s*Bearer\s+\S+/gi, 'Authorization: Bearer ***')
    .slice(0, 240)
}

function describeFetchError(error: unknown): string {
  return sanitizeDiagnosticText(String((error as { message?: unknown })?.message ?? error))
}

function metricsSummary(host: string, metrics: RuntimeFetchHostMetrics): string {
  return (
    `host=${host} nativeAttempts=${metrics.nativeAttempts} nativeFailures=${metrics.nativeFailures}` +
    ` nativeRetries=${metrics.nativeRetries} retryRecoveries=${metrics.nativeRetryRecoveries}` +
    ` nativeExhausted=${metrics.nativeExhausted} timeouts=${metrics.cryptoTimeouts} aborts=${metrics.aborts}` +
    ` fallbacks=${metrics.browserFallbacks} fallbackOk=${metrics.browserFallbackSuccesses}` +
    ` fallbackFail=${metrics.browserFallbackFailures} fallbackRetries=${metrics.browserFallbackRetries}` +
    ` fallbackSkipped=${metrics.browserFallbackSkipped}`
  )
}

/** 网络观测快照：汇总原生重试、超时、取消、浏览器 fallback 与冷却跳过次数（不含请求 URL/token） */
export function getRuntimeFetchMetrics(): RuntimeFetchMetricsSnapshot {
  const totals = emptyCounters()
  const hosts: Record<string, RuntimeFetchHostMetrics> = {}
  for (const [host, metrics] of runtimeFetchMetricsByHost) {
    hosts[host] = { ...metrics }
    for (const key of RUNTIME_FETCH_COUNTER_KEYS) {
      totals[key] += metrics[key]
    }
  }
  return { totals, hosts }
}

export type FetchEndpointKind = 'matrix' | 'vendor' | 'other'

/** 端点分类：用于观测与 fallback 语义判断，不介入 SDK 请求路由 */
export function classifyFetchEndpoint(url: string): FetchEndpointKind {
  if (url.includes(PREFIX_VENDOR_V1)) return 'vendor'
  if (url.includes(`${MATRIX_ROOT}/`)) return 'matrix'
  return 'other'
}

function nativeFetchHostKey(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function logNativeRetryRecovery(url: string, attempt: number, error: unknown): void {
  const host = nativeFetchHostKey(url)
  const metrics = metricsForHost(host)
  if (warnedNativeRetryRecoveryHosts.has(host)) {
    logger.debug(
      `nativeFetch 重试恢复 ${metricsSummary(host, metrics)} attempts=${attempt} lastError=${describeFetchError(error)}`
    )
    return
  }
  warnedNativeRetryRecoveryHosts.add(host)
  logger.warn(
    `[网络观测] nativeFetch 瞬时失败后重试恢复（每 host 首次告警） attempts=${attempt} ${metricsSummary(host, metrics)} lastError=${describeFetchError(error)}`
  )
}

function logFallbackStart(url: string, error: unknown): void {
  const host = nativeFetchHostKey(url)
  const metrics = metricsForHost(host)
  if (warnedFallbackHosts.has(host)) return
  warnedFallbackHosts.add(host)
  logger.warn(
    `Tauri native fetch failed, falling back to browser fetch (endpoint=${classifyFetchEndpoint(url)}, ${metricsSummary(host, metrics)}): ${describeFetchError(error)}`
  )
}

function logFallbackFailure(url: string, error: unknown): void {
  const host = nativeFetchHostKey(url)
  const metrics = metricsForHost(host)
  if (warnedFallbackFailureHosts.has(host)) {
    logger.debug(`浏览器 fallback 失败（host 已告警过，冷却期内跳过后续 fallback）: ${describeFetchError(error)}`)
    return
  }
  warnedFallbackFailureHosts.add(host)
  logger.warn(
    `浏览器 fallback 失败（常见原因：CORS 未放通或 CSP 拦截，host=${host} 暂停浏览器 fallback ${FALLBACK_FAILURE_COOLDOWN_MS / 1000}s）: ${describeFetchError(error)}; ${metricsSummary(host, metrics)}`
  )
}

function warnNativeFetchFailure(url: string, error: unknown): void {
  const host = nativeFetchHostKey(url)
  const count = (nativeFetchFailureCounts.get(host) ?? 0) + 1
  nativeFetchFailureCounts.set(host, count)

  if (warnedNativeFetchHosts.has(host)) {
    logger.debug(`nativeFetch 抛出异常 for ${url} (host=${host} 累计 ${count} 次，已降为 debug): ${error}`)
    return
  }

  warnedNativeFetchHosts.add(host)
  logger.warn(`nativeFetch 抛出异常 for ${url}（同一 host 后续异常降为 debug）: ${error}`)
}

function withOmittedCredentials(init?: RequestInit): RequestInit {
  return {
    ...init,
    credentials: init?.credentials ?? 'omit'
  }
}

/** 信令事件 JSON 包：字段随 SDK `m.call.*` 事件内容变化，这里只声明需要归一化的 `version` */
interface VoipSignalPayload {
  version?: unknown
  [key: string]: unknown
}

/**
 * synapse-rust 的 rtc 路由用 serde 把 `version` 严格反序列化为 `i32`，
 * 而 matrix-js-sdk 的信令事件（invite/answer/candidates/hangup）按
 * `VOIP_PROTO_VERSION` 发送字符串 `"1"`，服务端会一律返回 400 `M_BAD_JSON`。
 * SDK 以 tarball 固定、不允许就地修改，因此在 HTTP 边界把该字段归一化为数字。
 */
function normalizeVoipSignalBody(url: string, init: RequestInit): RequestInit {
  if (!url.includes('/send/m.call.') || typeof init.body !== 'string') return init

  try {
    const payload = JSON.parse(init.body) as VoipSignalPayload
    if (typeof payload.version !== 'string') return init
    const version = Number(payload.version)
    if (!Number.isInteger(version)) return init
    return { ...init, body: JSON.stringify({ ...payload, version }) }
  } catch {
    return init
  }
}

function resolveRequestUrl(input: URL | RequestInfo): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
}

/**
 * 浏览器 fallback 语义（O-3）：
 * - Tauri 运行时主通道恒为 nativeFetch（瞬时失败先原地重试 2 次，200/400ms 退避）；
 * - 仅当请求是 http(s) 且 WebView 提供 browser fetch 时，才允许作为最后兜底；
 * - 跨源 Matrix API 能否走通取决于服务端 CORS（synapse-rust 已为 `http://tauri.localhost`
 *   放通）与 WebView CSP；一旦 fallback 失败按 host 冷却 60s，直接返回原生错误，
 *   避免 CORS/CSP 拦截时对每条请求重复尝试并产生日志噪声。
 */
function shouldUseBrowserFallback(url: string): boolean {
  return /^https?:\/\//i.test(url) && typeof globalThis.fetch === 'function'
}

/**
 * 把 dev 域名的 `/_matrix/**` 绝对 URL 改写到同源 Vite proxy。
 * 浏览器 dev 下回退 fetch 必须走 proxy，否则跨域直接失败。
 */
function rewriteToDevProxyUrl(url: string): string {
  // Tauri 桌面端 dev 模式下 nativeFetch 偶发失败（resource id invalid），
  // 回退到浏览器 fetch 时需要走 Vite proxy 避免 CORS/自签名证书问题
  if (!import.meta.env.DEV) return url
  try {
    const parsed = new URL(url)
    // 只重写 matrix.test 等 dev 域名的 _matrix 请求
    if (
      parsed.pathname.startsWith(`${MATRIX_ROOT}/`) &&
      RELAXED_TLS_HOST_SUFFIXES.some((s) => parsed.hostname.endsWith(s))
    ) {
      return `${window.location.origin}${parsed.pathname}${parsed.search}`
    }
  } catch {
    // ignore
  }
  return url
}

/**
 * Tauri plugin-http 通过 Rust 资源表（resource id）管理在途请求：
 * `fetch` 返回 rid → signal abort 触发 `fetch_cancel(rid)` 丢弃资源 →
 * 随后的 `fetch_send(rid)` / `fetch_read_body(rid)` 会抛出 "resource id invalid"。
 * 插件自身在若干分支直接抛出普通 Error("Request cancelled")。
 *
 * 这两类错误本质是"请求已被主动取消"，不是网络故障：
 * - 不能回退到浏览器 fetch（会把 SDK 已放弃的请求重新发出去，产生幽灵重复请求）
 * - 必须归一化为 AbortError，否则 matrix-js-sdk 的 sync 循环会误判为网络异常并进入错误退避
 */
function isSignalAborted(init?: RequestInit): boolean {
  return init?.signal?.aborted === true
}

/**
 * 判断错误是否来自 Tauri plugin-http 的"请求已被放弃"语义。
 * 两类典型报错：
 * - "The resource id <rid> is invalid."（abort 触发 fetch_cancel 丢弃资源后，
 *   插件在 fetch_send/fetch_read_body 阶段拿到失效 rid 抛出；注意中间夹着真实数字，
 *   不能简单用 includes('resource id invalid') 匹配）
 * - "Request cancelled"（插件在若干分支直接抛出的普通 Error）
 * 这类错误本质是请求已被主动取消（或插件自身资源表竞态），不是网络故障：
 * 应归一化为 AbortError，不回退浏览器 fetch、不重试。
 */
function isTauriCancelError(error: unknown): boolean {
  const errorObj = error as { message?: unknown }
  const message = String(errorObj?.message ?? error).toLowerCase()
  return (message.includes('resource id') && message.includes('invalid')) || message.includes('request cancelled')
}

function createAbortError(url: string): Error {
  if (typeof DOMException === 'function') {
    return new DOMException(`Request aborted: ${url}`, 'AbortError') as Error
  }
  const error = new Error(`Request aborted: ${url}`)
  error.name = 'AbortError'
  return error
}

function isCryptoCriticalRequest(url: string): boolean {
  return /\/(?:keys\/(?:claim|query|upload|backup)|sendToDevice\/)/.test(url)
}

function isCryptoRequestTimeoutError(error: unknown): boolean {
  return (error as { name?: unknown })?.name === 'CryptoRequestTimeoutError'
}

function createCryptoRequestTimeoutError(url: string): Error {
  const error = new Error(`nativeFetch timed out after ${CRYPTO_CRITICAL_REQUEST_TIMEOUT_MS}ms: ${url}`)
  error.name = 'CryptoRequestTimeoutError'
  return error
}

/**
 * 判断错误是否为可重试的网络错误（连接拒绝、超时、网络中断等）
 * HTTP 状态码错误（4xx/5xx）不属于此类，不应重试
 */
function isRetryableNetworkError(error: unknown): boolean {
  if (!error) return false
  const errorObj = error as { message?: unknown }
  const message = String(errorObj?.message ?? error).toLowerCase()
  return (
    message.includes('failed to fetch') ||
    message.includes('network error') ||
    message.includes('err_connection_refused') ||
    message.includes('err_connection_reset') ||
    message.includes('err_internet_disconnected') ||
    message.includes('timeout') ||
    message.includes('aborted')
  )
}

/**
 * 带重试的 fetch 包装器：仅对网络级错误重试，HTTP 4xx/5xx 不重试
 */
async function fetchWithRetry(
  fetchFn: typeof globalThis.fetch,
  input: URL | RequestInfo,
  init: RequestInit | undefined,
  retries: number = FETCH_RETRY_COUNT,
  onRetry?: () => void
): Promise<Response> {
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (isSignalAborted(init)) {
      throw createAbortError(resolveRequestUrl(input))
    }
    try {
      const response = await fetchFn(input, init)
      return response
    } catch (error) {
      lastError = error
      // 请求已被主动取消：立即归一化为 AbortError，不再退避重试
      if (isSignalAborted(init)) {
        throw createAbortError(resolveRequestUrl(input))
      }
      if (attempt < retries && isRetryableNetworkError(error)) {
        onRetry?.()
        const delay = computeBackoffDelay({ baseDelayMs: FETCH_RETRY_BASE_DELAY_MS, attempt })
        logger.warn(`fetch 失败，${delay}ms 后重试 (${attempt + 1}/${retries}): ${resolveRequestUrl(input)}`)
        await sleep(delay)
        continue
      }
      throw error
    }
  }
  throw lastError
}

/**
 * 判断非 2xx 响应是否属于「预期结果」，从而不按异常告警记录。
 *
 * 这些状态码都是调用方已按正常分支处理的探测/权限结论，记 WARN 只会掩盖真正的问题：
 * - 404：Matrix 端点或资源不存在（含能力探测），调用方按缺失处理；
 * - presence 403：未与目标用户共享房间，MatrixPresenceService 已返回 offline；
 * - /account/guest 401/403：访客能力探测，登录页挂载即触发一次；
 * - admin whoami 403：非管理员用户的常态（普通用户都会访问一次）；
 * - vendor 扩展 + limit=0 的 400/404：EndpointCapabilityService 的能力探测结论。
 */
export function isExpectedNonSuccess(url: string, status: number): boolean {
  if (status === 404) return true
  if (status === 403 && url.includes('/presence/')) return true
  if ((status === 401 || status === 403) && url.includes('/account/guest')) return true
  if (status === 403 && url.includes('/admin/v1/whoami')) return true
  if (status === 400 && url.includes(PREFIX_VENDOR_V1) && url.includes('limit=0')) return true
  return false
}

/**
 * 判断原生通道异常是否值得原地重试。
 * 配置类错误（scope/certificate 等）重试不会改变结果，直接走原有降级链。
 */
function isRetryableNativeFetchError(error: unknown): boolean {
  const message = String((error as { message?: unknown })?.message ?? error).toLowerCase()
  return !(
    message.includes('not allowed on the configured scope') ||
    message.includes('scope') ||
    message.includes('certificate') ||
    message.includes('invalid url')
  )
}

async function nativeFetchOnce(
  input: URL | RequestInfo,
  init: RequestInit | undefined,
  url: string
): Promise<Response> {
  if (!isCryptoCriticalRequest(url)) {
    return nativeFetch(input as URL | Request | string, init)
  }
  const callerSignal = init?.signal ?? undefined
  if (callerSignal?.aborted) {
    throw createAbortError(url)
  }
  const controller = new AbortController()
  const forwardCallerAbort = () => controller.abort()
  callerSignal?.addEventListener('abort', forwardCallerAbort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, CRYPTO_CRITICAL_REQUEST_TIMEOUT_MS)
  try {
    return await nativeFetch(input as URL | Request | string, { ...init, signal: controller.signal })
  } catch (error) {
    if (timedOut) {
      metricsForUrl(url).cryptoTimeouts += 1
      logger.warn(`密钥类请求超时（${CRYPTO_CRITICAL_REQUEST_TIMEOUT_MS}ms），主动 abort: ${url}`)
      throw createCryptoRequestTimeoutError(url)
    }
    if (callerSignal?.aborted) {
      throw createAbortError(url)
    }
    throw error
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', forwardCallerAbort)
  }
}

async function nativeFetchWithRetry(input: URL | RequestInfo, init: RequestInit | undefined): Promise<Response> {
  let lastError: unknown
  const url = resolveRequestUrl(input)
  const metrics = metricsForUrl(url)
  for (let attempt = 0; attempt <= FETCH_RETRY_COUNT; attempt++) {
    if (isSignalAborted(init)) {
      throw createAbortError(url)
    }
    metrics.nativeAttempts += 1
    try {
      const response = await nativeFetchOnce(input, init, url)
      if (attempt > 0) {
        metrics.nativeRetryRecoveries += 1
        logNativeRetryRecovery(url, attempt + 1, lastError)
      }
      return response
    } catch (error) {
      lastError = error
      metrics.nativeFailures += 1
      metrics.lastNativeError = describeFetchError(error)
      if (isSignalAborted(init) || isTauriCancelError(error) || isCryptoRequestTimeoutError(error)) {
        throw error
      }
      if (attempt < FETCH_RETRY_COUNT && isRetryableNativeFetchError(error)) {
        metrics.nativeRetries += 1
        const delay = computeBackoffDelay({ baseDelayMs: FETCH_RETRY_BASE_DELAY_MS, attempt })
        logger.debug(`nativeFetch 失败，${delay}ms 后重试 (${attempt + 1}/${FETCH_RETRY_COUNT}): ${url}: ${error}`)
        await sleep(delay)
        continue
      }
      metrics.nativeExhausted += 1
      throw error
    }
  }
  metrics.nativeExhausted += 1
  throw lastError
}

function createTauriFetchWithBrowserFallback(): typeof globalThis.fetch {
  return (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = resolveRequestUrl(input)
    const normalizedInit = normalizeVoipSignalBody(url, withOmittedCredentials(init))

    if (isSignalAborted(init)) {
      metricsForUrl(url).aborts += 1
      throw createAbortError(url)
    }

    try {
      const response = await nativeFetchWithRetry(input, normalizedInit)
      // 访客能力探测：未鉴权 GET /account/guest 期望 401/403 —— 能回这两个状态恰说明
      // 端点存在，MatrixAuthService.getGuestSupport() 已按「支持访客」处理。
      // 登录页挂载即触发一次，不应记成异常告警。
      const isGuestCapabilityProbe =
        (response.status === 401 || response.status === 403) && url.includes('/account/guest')
      if (isGuestCapabilityProbe) {
        logger.debug(`nativeFetch GET ${url} -> ${response.status} (guest capability probe, expected)`)
      } else if (!response.ok && !isExpectedNonSuccess(url, response.status)) {
        const method = normalizedInit?.method || 'GET'
        // 429 需要区分来源以便排查：Rust 限流中间件会带 x-ratelimit-remaining 头，
        // nginx limit_req 的 429 没有该头；retry-after 反映服务端建议的退避时长
        if (response.status === 429) {
          const retryAfter = response.headers.get('retry-after')
          const remaining = response.headers.get('x-ratelimit-remaining')
          logger.warn(
            `nativeFetch ${method} ${url} -> 429 (retry-after: ${retryAfter ?? 'n/a'}s, x-ratelimit-remaining: ${remaining ?? 'n/a'})`
          )
        } else {
          logger.warn(`nativeFetch ${method} ${url} -> ${response.status}`)
        }
      }
      notifySessionInvalid(url, response, extractAccessToken(url, input, normalizedInit))
      return response
    } catch (error) {
      // Tauri plugin-http 在请求被主动取消（SDK 显式 abort 或插件自身资源表竞态）时，
      // 会抛出 "resource id invalid" / "Request cancelled"。这类错误的本质是请求已被放弃，
      // 不是网络故障：归一化为 AbortError，且不回退浏览器 fetch、不重试
      // （否则会重放 SDK 已放弃的 /sync 长轮询，产生幽灵重复请求）。
      // 注意：不能仅依赖 init.signal.aborted —— 当取消由插件资源表竞态引发、或 /sync 长轮询
      // 在自激循环里被挤掉时，JS 信号未必被置位，必须按错误内容识别。
      const metrics = metricsForUrl(url)
      if (isSignalAborted(init) || isTauriCancelError(error)) {
        metrics.aborts += 1
        throw createAbortError(url)
      }
      if (isCryptoRequestTimeoutError(error)) {
        throw error
      }

      warnNativeFetchFailure(url, error)
      if (!shouldUseBrowserFallback(url)) {
        throw error
      }
      const host = nativeFetchHostKey(url)
      const now = Date.now()
      const cooldownUntil = fallbackCooldownUntilByHost.get(host) ?? 0
      if (cooldownUntil > now) {
        metrics.browserFallbackSkipped += 1
        logger.debug(`浏览器 fallback 处于冷却期（剩余 ${cooldownUntil - now}ms），跳过并返回原生错误: ${url}`)
        throw error
      }
      metrics.browserFallbacks += 1
      logFallbackStart(url, error)

      // 回退到浏览器 fetch 时重写 dev 域名 URL 为 Vite proxy URL，避免 CORS/SSL 问题
      const fallbackInput = import.meta.env.DEV ? rewriteToDevProxyUrl(url) : input
      const fallbackInit = normalizeVoipSignalBody(url, withOmittedCredentials(init))

      try {
        // 对网络级错误（如 ERR_CONNECTION_REFUSED）进行有限重试
        const fallbackResponse = await fetchWithRetry(
          globalThis.fetch,
          fallbackInput,
          fallbackInit,
          FETCH_RETRY_COUNT,
          () => {
            metrics.browserFallbackRetries += 1
          }
        )
        metrics.browserFallbackSuccesses += 1
        notifySessionInvalid(url, fallbackResponse, extractAccessToken(url, fallbackInput, fallbackInit))
        return fallbackResponse
      } catch (fallbackError) {
        if (isSignalAborted(init) || (fallbackError as { name?: unknown })?.name === 'AbortError') {
          metrics.aborts += 1
          throw fallbackError
        }
        metrics.browserFallbackFailures += 1
        metrics.lastFallbackError = describeFetchError(fallbackError)
        fallbackCooldownUntilByHost.set(host, Date.now() + FALLBACK_FAILURE_COOLDOWN_MS)
        logFallbackFailure(url, fallbackError)
        throw fallbackError
      }
    }
  }) as typeof globalThis.fetch
}

/**
 * 获取运行时感知的 fetch 实现。
 *
 * Tauri 环境下使用原生 HTTP 通道（失败回退浏览器 fetch），浏览器环境直接使用
 * 全局 fetch；两者均会省略凭据、上报会话失效，并包裹限流拦截器。
 *
 * @returns 可直接交给 matrix-js-sdk 使用的 fetch 函数
 */
export function getRuntimeAwareFetch(): typeof globalThis.fetch {
  let baseFetch: typeof globalThis.fetch

  if (hasTauriRuntime()) {
    baseFetch = createTauriFetchWithBrowserFallback()
  } else {
    baseFetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const response = await globalThis.fetch(input, withOmittedCredentials(init))
      notifySessionInvalid(
        resolveRequestUrl(input),
        response,
        extractAccessToken(resolveRequestUrl(input), input, init)
      )
      return response
    }) as typeof globalThis.fetch
  }

  return createRateLimitedFetch(baseFetch)
}

/**
 * 返回运行时感知 fetch 的便捷入口。
 *
 * 无论是否处于 Tauri 运行时均返回带限流的 fetch（非 Tauri 环境也避免使用 SDK
 * 默认实现可能带来的超时/中止问题）。
 *
 * @returns 运行时感知的 fetch 函数
 */
export function getRuntimeAwareFetchFn(): typeof globalThis.fetch | undefined {
  if (!hasTauriRuntime()) {
    // 非 Tauri 环境也返回带限流的 browser fetch，避免 SDK 使用可能超时/中止的默认实现
    return getRuntimeAwareFetch()
  }

  return getRuntimeAwareFetch()
}

export function __resetRuntimeFetchWarningForTests(): void {
  nativeFetchFailureCounts.clear()
  warnedNativeFetchHosts.clear()
  warnedNativeRetryRecoveryHosts.clear()
  warnedFallbackHosts.clear()
  warnedFallbackFailureHosts.clear()
  fallbackCooldownUntilByHost.clear()
  runtimeFetchMetricsByHost.clear()
  __resetSessionInvalidNotifierForTests()
}

if (typeof window !== 'undefined') {
  const metricsWindow = window as Window & {
    __TJG_RUNTIME_FETCH_METRICS__?: typeof getRuntimeFetchMetrics
  }
  metricsWindow.__TJG_RUNTIME_FETCH_METRICS__ = getRuntimeFetchMetrics
}
