import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums/chat'
import { MATRIX_ROOT } from '@/services/matrix/paths/prefixes'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('RuntimeFetch')

/** 401 会话失效广播的最小间隔：一次 401 风暴（多端点同时失败）只登出一次。 */
const SESSION_INVALID_NOTIFY_COOLDOWN_MS = 30_000
let sessionInvalidNotifiedAt = 0

/** 读取 HeadersInit（Headers / 数组 / 普通对象）中的指定头。 */
function readHeaderValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null
  const target = name.toLowerCase()
  if (headers instanceof Headers) return headers.get(name)
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      if (String(key).toLowerCase() === target) return String(value)
    }
    return null
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value ?? null
  }
  return null
}

/**
 * 从请求中提取 access token，随会话失效事件一起广播。
 *
 * 切换账号时旧会话的在途请求可能晚于新登录返回 401；只凭 URL 无法区分，
 * home 窗口需要用它和当前 token 比对，避免旧 token 的 401 把新会话登出。
 */
export function extractAccessToken(url: string, input: URL | RequestInfo, init?: RequestInit): string | null {
  const authorization =
    readHeaderValue(init?.headers, 'authorization') ??
    (typeof Request !== 'undefined' && input instanceof Request
      ? readHeaderValue(input.headers, 'authorization')
      : null)
  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
    if (match) return match[1].trim() || null
  }

  const fromQuery = /[?&]access_token=([^&]+)/.exec(url)
  if (fromQuery) {
    try {
      return decodeURIComponent(fromQuery[1]) || null
    } catch {
      return fromQuery[1] || null
    }
  }
  return null
}

/**
 * `401 M_UNKNOWN_TOKEN` 表示服务端已吊销 access token（改密、被踢下线、token 重置等）。
 *
 * 重启应用时若 sync 未启动或未收到 WS 的 `TOKEN_EXPIRED`，应用会永久停留在 401 故障态
 * （报告 P-01）。因此在 HTTP 边界兜底：命中即广播 `SESSION_AUTH_INVALID`，由 home 窗口
 * 统一清理会话并打开登录窗口。
 *
 * 广播携带发起请求的 access token，供接收方区分「当前会话失效」与「旧会话残留 401」。
 */
export function notifySessionInvalid(url: string, response: Response, accessToken: string | null = null): void {
  if (response.status !== 401) return
  if (!url.includes(`${MATRIX_ROOT}/`)) return
  // 登录/注册/访客探测的 401 是业务结论，不是会话失效
  if (/\/(login|register|account\/guest)(\/|\?|$)/.test(url)) return
  if (Date.now() - sessionInvalidNotifiedAt < SESSION_INVALID_NOTIFY_COOLDOWN_MS) return

  let cloned: Response
  try {
    cloned = response.clone()
  } catch {
    // 响应不可克隆（测试桩 / body 已消费）时跳过探测，不能影响正常返回
    return
  }

  void cloned
    .json()
    .then((payload: unknown) => {
      const errcode = (payload as { errcode?: unknown } | null)?.errcode
      if (errcode !== 'M_UNKNOWN_TOKEN') return
      sessionInvalidNotifiedAt = Date.now()
      logger.warn('access token 已失效（401 M_UNKNOWN_TOKEN），触发统一登出回到登录页')
      useMitt.emit(MittEnum.SESSION_AUTH_INVALID, { accessToken })
    })
    .catch(() => {
      // 响应体不是 JSON（代理/网关错误页）时无需处理
    })
}

/** 测试用：重置会话失效广播的冷却时间。 */
export function __resetSessionInvalidNotifierForTests(): void {
  sessionInvalidNotifiedAt = 0
}
