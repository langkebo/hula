import type { MatrixClient } from 'matrix-js-sdk'
import { createLogger } from '@/utils/Logger'
import { AI_EXTENSION_ENABLED, AIExtensionDisabledError, isAiExtensionEndpoint } from './MatrixHttpClientAiGate'
import { buildAbsoluteEndpointUrl, type MatrixRawRequestOptions, performRawUpload } from './MatrixRawUploadChannel'
import { createMatrixTransportError } from './MatrixRequestHelper'
import { getMatrixAccessToken, getMatrixClient, getMatrixHomeserverUrl } from './matrixClientAccessor'
import { getRuntimeAwareFetch } from './network/runtimeFetch'
import { PREFIX_V3 } from './paths/prefixes'

/**
 * Matrix 请求体：结构由具体端点决定，统一以 JSON 对象透传。
 *
 * 具名类型用于替代散落的 Record 泛型，明确语义是「任意 JSON 对象请求体」，
 * 而非可随意扩散的全局动态包。
 */
interface MatrixRequestBody {
  [key: string]: unknown
}

interface MatrixHttpRequestOptions {
  queryParams?: Record<string, string | number> | undefined
  body?: MatrixRequestBody | undefined
  headers?: Record<string, string> | undefined
  throwOnError?: boolean | undefined
  logPrefix?: string | undefined
  defaultValue?: unknown
  quiet?: boolean | undefined
  retries?: number | undefined
  retryDelay?: number | undefined
}

type MatrixHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS'

/**
 * SDK manager 的前缀感知请求入口。
 *
 * `Method` 是 SDK 字符串枚举，前端以字符串字面量调用，故此处经本地结构类型收敛。
 */
interface MatrixAuthedRequestWithPrefixInvoker {
  authedRequestWithPrefix<T>(
    method: string,
    path: string,
    queryParams?: Record<string, string>,
    body?: MatrixRequestBody
  ): Promise<T>
}

/**
 * 使用 SDK BaseManager.authedRequestWithPrefix 发送带完整前缀的 Matrix 请求。
 *
 * 用于 path 含完整前缀（如 MATRIX_PATHS.ROOM.REPORT_SCANNER_INFO，含 PREFIX_VENDOR_V1）的场景：
 * SDK 内部按 `KNOWN_PREFIXES`（21 条，长前缀优先）单遍剥离路径中已有的
 * `/_matrix/...` 完整前缀，并以命中前缀作为请求 `prefix`，避免默认 v3 前缀二次
 * 拼接导致 URL 翻倍（双前缀 → 404）。相比旧的本地 12 条前缀表，SDK 表额外覆盖
 * federation / key / identity / msc3575 / msc4186 等命名空间，是前缀解析的单一权威来源。
 *
 * 短路径（不含前缀）直接用 SDK 默认 v3 前缀，行为等价于直接调用 authedRequest。
 * `getRoomManager()` 在 `createClient()` 返回后即同步可用（SDK 会同步安装核心 manager 扩展）。
 */
export async function authedRequestWithPath<T>(
  client: MatrixClient,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  fullPath: string,
  queryParams?: Record<string, string>,
  body?: object
): Promise<T> {
  const requester = client.getRoomManager() as MatrixAuthedRequestWithPrefixInvoker
  return await requester.authedRequestWithPrefix<T>(
    method,
    fullPath,
    queryParams,
    body as MatrixRequestBody | undefined
  )
}

const logger = createLogger('MatrixHttpClient')

/** 媒体/文件下载的默认超时（与旧 `HttpClient` 的 30s 对齐，避免下载悬挂） */
const MATRIX_DOWNLOAD_TIMEOUT_MS = 30_000

/** 绝对 URL（媒体下载、OIDC 端点）不参与 SDK 的 homeserver 前缀拼接 */
const ABSOLUTE_URL_RE = /^https?:\/\//i

class MatrixHttpClient {
  private hasWarnedAiDisabled = false

  /**
   * Issue an HTTP request through the Matrix SDK client.
   *
   * @throws {MatrixError} with errcode M_UNKNOWN_TOKEN if the access token is invalid.
   * @throws {MatrixError} with errcode M_LIMIT_EXCEEDED if rate-limited.
   * @throws {MatrixError} with httpStatus 5xx for server errors (retried internally).
   */
  async request<T>(
    methodOrOptions:
      | MatrixHttpMethod
      | {
          url: string
          method?: MatrixHttpMethod
          body?: MatrixRequestBody
          params?: Record<string, string | number>
          headers?: Record<string, string>
          retries?: number
          retryDelay?: number
        },
    path?: string,
    options: Omit<MatrixHttpRequestOptions, 'throwOnError' | 'defaultValue'> = {}
  ): Promise<T> {
    let method: MatrixHttpMethod
    let requestPath: string
    let requestOptions: Omit<MatrixHttpRequestOptions, 'throwOnError' | 'defaultValue'>

    if (typeof methodOrOptions === 'object') {
      method = methodOrOptions.method || 'GET'
      requestPath = methodOrOptions.url
      requestOptions = {
        ...options,
        body: methodOrOptions.body,
        queryParams: methodOrOptions.params,
        headers: methodOrOptions.headers,
        retries: methodOrOptions.retries,
        retryDelay: methodOrOptions.retryDelay
      }
    } else {
      method = methodOrOptions
      requestPath = path!
      requestOptions = options
    }

    let retries = requestOptions.retries ?? 0
    const retryDelay = requestOptions.retryDelay ?? 1000

    while (true) {
      try {
        const result = await this._doRequest<T>(method, requestPath, requestOptions)
        return result
      } catch (err: unknown) {
        const status = (err as { httpStatus?: unknown }).httpStatus
        // Retry only on network errors or 5xx server errors
        const isRetryable = err instanceof TypeError || (typeof status === 'number' && status >= 500)
        if (!isRetryable || retries <= 0) {
          throw err
        }
        retries--
        logger.warn(`请求失败，准备重试 (${retries} 次剩余): ${requestPath}`, err)
        await new Promise((resolve) => setTimeout(resolve, retryDelay))
      }
    }
  }

  private async _doRequest<T>(
    method: MatrixHttpMethod,
    requestPath: string,
    requestOptions: Omit<MatrixHttpRequestOptions, 'throwOnError' | 'defaultValue'>
  ): Promise<T> {
    if (!AI_EXTENSION_ENABLED && isAiExtensionEndpoint(requestPath)) {
      if (!this.hasWarnedAiDisabled) {
        this.hasWarnedAiDisabled = true
        logger.warn(`AI 扩展接口已禁用 (VITE_AI_EXTENSION_ENABLED=false)，跳过请求: ${requestPath}`)
      }
      throw new AIExtensionDisabledError(requestPath)
    }

    const client = getMatrixClient()
    const queryParams = requestOptions.queryParams
      ? Object.fromEntries(Object.entries(requestOptions.queryParams).map(([k, v]) => [k, String(v)]))
      : undefined

    // 绝对 URL（OIDC 端点、媒体地址）不是 homeserver 相对路径，
    // 交给 SDK 的 authedRequestWithPrefix 会被二次拼接前缀 ⇒ 必须走下面的原始传输。
    if (client && !ABSOLUTE_URL_RE.test(requestPath)) {
      // 经 SDK manager 统一入口：内部自动处理 accessToken / baseUrl，
      // 并按 KNOWN_PREFIXES 剥离路径中已有的完整前缀，避免二次拼接默认 v3 前缀。
      const requester = client.getRoomManager() as MatrixAuthedRequestWithPrefixInvoker
      return await requester.authedRequestWithPrefix<T>(method, requestPath, queryParams, requestOptions.body)
    }

    // 未鉴权回退传输（client 尚未初始化时进入）。
    //
    // 仅承载**登录前**的未认证请求（如新设备扫码登录的 `/_matrix/client/v3/login`
    // 令牌交换，见 auth/qrLoginHelpers.postJson）。此路径不持有、也不注入 access token：
    // accessor 的 token 与 client 同源（MatrixConnectionManager 注册
    // `getAccessToken: () => this.client?.getAccessToken()`），client 为 null 时 token
    // 必为 null，故显式标注为「未鉴权」语义；错误仍经 MatrixRequestHelper 的
    // createMatrixTransportError 统一归一。
    const urlWithParams = buildAbsoluteEndpointUrl(requestPath, queryParams)

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...requestOptions.headers
    }

    const runtimeFetch = getRuntimeAwareFetch()
    const bodyInit = requestOptions.body ? JSON.stringify(requestOptions.body) : undefined
    const response = await runtimeFetch(urlWithParams, {
      method,
      headers,
      ...(bodyInit !== undefined ? { body: bodyInit } : {})
    })

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      throw createMatrixTransportError({
        status: response.status,
        statusText: response.statusText,
        bodyText: errorText,
        headers: response.headers,
        method,
        url: urlWithParams
      })
    }

    const responseText = await response.text()
    return (responseText ? JSON.parse(responseText) : {}) as T
  }

  /**
   * 发送带错误处理的 HTTP 请求
   *
   * @throws {Error} Re-throws the underlying error when throwOnError is true.
   * @throws {MatrixError} See {@link request} for error details.
   */
  async safeRequest<T>(
    method: MatrixHttpMethod,
    path: string,
    options: MatrixHttpRequestOptions = {}
  ): Promise<T | null> {
    const { logPrefix = 'MatrixHttpClient', defaultValue = null, quiet = false, throwOnError = false } = options

    try {
      const result = await this.request<T>(method, path, options)
      if (!quiet && method !== 'GET') {
        logger.info(`[${logPrefix}] ${method} ${path} 成功`)
      }
      return result
    } catch (err) {
      if (!quiet) {
        logger.error(`[${logPrefix}] ${method} ${path} 失败`, err)
      }
      if (throwOnError) {
        throw err
      }
      return defaultValue as T | null
    }
  }

  /**
   * 发送**原始 body**（`Blob` / `File` / `ArrayBuffer`）的请求。
   *
   * 与 {@link request} 的分工：`request` 会把 body `JSON.stringify` 并假定响应是 JSON；
   * 媒体上传必须把文件字节原样发出、显式指定 `Content-Type`，故单列一条通道。
   * 认证、URL 解析（含 dev 同源改写）、限流/重试与错误归一化都在通道模块里复用既有逻辑 ——
   * 调用点不再需要自己 `new XMLHttpRequest`（那会绕过限流熔断，见图谱 §8.5 C5）。
   *
   * @throws {MatrixError} 非 2xx 时抛出（经 `createMatrixTransportError` 归一化，带 `httpStatus`）。
   */
  async uploadRaw<T>(path: string, body: BodyInit, options: MatrixRawRequestOptions = {}): Promise<T> {
    return performRawUpload<T>(path, body, options)
  }

  /**
   * 下载**原始字节**（媒体/文件）。
   *
   * 与 {@link request} 共用同一条底层传输（`getRuntimeAwareFetch`：限流/重试/原生通道回退），
   * 只是不做 JSON 解析。认证头由调用点按需传入（query token / MSC3916 header）。
   *
   * @throws {MatrixError} 非 2xx 时抛出（经 `createMatrixTransportError` 归一化，带 `httpStatus`）。
   */
  async downloadRaw(
    url: string,
    options: { headers?: Record<string, string>; timeoutMs?: number } = {}
  ): Promise<ArrayBuffer> {
    const timeoutMs = options.timeoutMs ?? MATRIX_DOWNLOAD_TIMEOUT_MS
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const init: RequestInit = { method: 'GET', signal: controller.signal }
      if (options.headers) {
        init.headers = options.headers
      }
      const response = await getRuntimeAwareFetch()(url, init)
      if (!response.ok) {
        const errorText = await response.text().catch(() => '')
        throw createMatrixTransportError({
          status: response.status,
          statusText: response.statusText,
          bodyText: errorText,
          headers: response.headers,
          method: 'GET',
          url
        })
      }
      return await response.arrayBuffer()
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 兼容旧版 HttpClient 的 requestResult
   */
  async requestResult<T = unknown>(options: {
    url: string
    method?: MatrixHttpMethod
    body?: MatrixRequestBody
    params?: Record<string, string | number>
    headers?: Record<string, string>
  }): Promise<{ ok: boolean; data?: T; error?: string }> {
    try {
      const responseBody = await this.request<T>(options.method || 'GET', options.url, {
        body: options.body,
        queryParams: options.params,
        headers: options.headers
      })
      return { ok: true, data: responseBody }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async get<T>(path: string, options: MatrixHttpRequestOptions = {}): Promise<T | null> {
    return this.safeRequest<T>('GET', path, options)
  }

  async post<T>(path: string, body?: MatrixRequestBody, options: MatrixHttpRequestOptions = {}): Promise<T | null> {
    return this.safeRequest<T>('POST', path, {
      ...options,
      body
    })
  }

  async put<T>(path: string, body?: MatrixRequestBody, options: MatrixHttpRequestOptions = {}): Promise<T | null> {
    return this.safeRequest<T>('PUT', path, {
      ...options,
      body
    })
  }

  async patch<T>(path: string, body?: MatrixRequestBody, options: MatrixHttpRequestOptions = {}): Promise<T | null> {
    return this.safeRequest<T>('PATCH', path, {
      ...options,
      body
    })
  }

  /** 发送 DELETE 请求并返回是否成功 */
  async delete(path: string, options: MatrixHttpRequestOptions = {}): Promise<boolean> {
    const result = await this.safeRequest<unknown>('DELETE', path, {
      ...options,
      defaultValue: false
    })
    return Boolean(result !== false)
  }

  /**
   * 获取当前 Access Token
   */
  getAccessToken(): string | null {
    return getMatrixAccessToken()
  }

  /**
   * 获取当前 Homeserver URL
   */
  getHomeserverUrl(): string | null {
    return getMatrixHomeserverUrl()
  }

  /** 对 Matrix 标识符进行 URL 编码 */
  encodeMatrixId(id: string): string {
    return encodeURIComponent(id)
  }

  /**
   * 房间短路径构造。
   *
   * `prefix` 缺省为 SDK 默认的 v3 前缀（`PREFIX_V3`）；room-scoped **私有**端点
   * （unread_count / capabilities 等，后端 2026-10-08 M3 迁走）必须显式传
   * `PREFIX_VENDOR_V1`，否则会 404。
   */
  buildRoomPath(roomId: string, suffix: string, prefix = PREFIX_V3): string {
    return `${prefix}/rooms/${encodeURIComponent(roomId)}/${suffix}`
  }

  /** 构造用户作用域的请求路径 */
  buildUserPath(userId: string, suffix: string): string {
    return `${PREFIX_V3}/user/${encodeURIComponent(userId)}/${suffix}`
  }
}

export const matrixHttpClient = new MatrixHttpClient()
