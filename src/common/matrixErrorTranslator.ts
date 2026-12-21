import { createLogger } from '@/utils/Logger'

const logger = createLogger('MatrixErrorTranslator')

/**
 * @deprecated Use `AppError` from `@/common/errors` instead. This interface will be removed in a future version.
 */
interface TranslatedError {
  userMessage: string
  level: 'toast' | 'dialog' | 'page'
  recoverable: boolean
  action?: 'retry' | 'relogin' | 'check_network' | 'none'
  retryAfterMs?: number
}

type MatrixErrorTranslationContext = 'default' | 'login'

const ERROR_MAP: Record<string, TranslatedError> = {
  M_FORBIDDEN: {
    userMessage: 'error.matrix.forbidden',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_UNKNOWN_TOKEN: {
    userMessage: 'error.matrix.unknown_token',
    level: 'dialog',
    recoverable: true,
    action: 'relogin'
  },
  M_USER_DEACTIVATED: {
    userMessage: 'error.matrix.user_deactivated',
    level: 'dialog',
    recoverable: false,
    action: 'none'
  },
  M_MISSING_TOKEN: {
    userMessage: 'error.matrix.missing_token',
    level: 'dialog',
    recoverable: true,
    action: 'relogin'
  },
  M_LIMIT_EXCEEDED: {
    userMessage: 'error.matrix.rate_limited',
    level: 'toast',
    recoverable: true,
    action: 'retry',
    retryAfterMs: 5000
  },
  M_NOT_FOUND: {
    userMessage: 'error.matrix.not_found',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_BAD_JSON: {
    userMessage: 'error.matrix.bad_request',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_NOT_JSON: {
    userMessage: 'error.matrix.bad_request',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_USER_IN_USE: {
    userMessage: 'error.matrix.user_in_use',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_INVALID_USERNAME: {
    userMessage: 'error.matrix.invalid_username',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_WEAK_PASSWORD: {
    userMessage: 'error.matrix.weak_password',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_EXCLUSIVE: {
    userMessage: 'error.matrix.exclusive',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  M_GUEST_ACCESS_FORBIDDEN: {
    userMessage: 'error.matrix.guest_forbidden',
    level: 'dialog',
    recoverable: false,
    action: 'relogin'
  },
  FRIEND_ALREADY_EXISTS: {
    userMessage: 'error.matrix.friend_exists',
    level: 'toast',
    recoverable: false,
    action: 'none'
  },
  FRIEND_REQUEST_PENDING: {
    userMessage: 'error.matrix.friend_pending',
    level: 'toast',
    recoverable: false,
    action: 'none'
  }
}

const NETWORK_ERROR: TranslatedError = {
  userMessage: 'error.matrix.network',
  level: 'toast',
  recoverable: true,
  action: 'check_network'
}

const UNKNOWN_ERROR: TranslatedError = {
  userMessage: 'error.matrix.unknown',
  level: 'toast',
  recoverable: false,
  action: 'none'
}

const LOGIN_FORBIDDEN_ERROR: TranslatedError = {
  userMessage: 'error.matrix.invalid_credentials',
  level: 'toast',
  recoverable: false,
  action: 'none'
}

/**
 * K-38：阅后即焚准入失败的原因码 → 对应 i18n key。
 *
 * 服务端按「成员数 → 唯一 peer → 私密标记 → 互为好友 → 已加密」顺序返回 403
 * 与具体原因码；保留旧的 `burn_after_read_requires_direct_room` 兼容旧服务端。
 */
const BURN_AFTER_READ_ERROR_I18N_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['burn_after_read_requires_two_members', 'error.matrix.burn_requires_two_members'],
  ['burn_after_read_requires_unique_peer', 'error.matrix.burn_requires_unique_peer'],
  ['burn_after_read_requires_private_room', 'error.matrix.burn_requires_private_room'],
  ['burn_after_read_requires_mutual_friend', 'error.matrix.burn_requires_mutual_friend'],
  ['burn_after_read_requires_encryption', 'error.matrix.burn_requires_encryption'],
  ['burn_after_read_requires_direct_room', 'error.matrix.burn_requires_direct_room']
]

/**
 * 从任意错误对象中提取后端错误描述文本，用于匹配非标准原因码。
 * 同时覆盖 `{ error }`、`{ data: { error } }`、Error.message 以及 SDK 序列化后的 message。
 */
function extractErrorDetail(err: unknown): string {
  if (!err) return ''
  if (typeof err === 'string') return err
  const errObj = err as Record<string, unknown>
  const data = (errObj.data ?? {}) as Record<string, unknown>
  const parts = [errObj.error, data.error, err instanceof Error ? err.message : errObj.message]
  return parts.filter((value): value is string => typeof value === 'string').join(' ')
}

/** 识别阅后即焚准入失败的 i18n key；非该类错误返回 undefined。 */
export function resolveBurnAfterReadErrorI18nKey(err: unknown): string | undefined {
  const detail = extractErrorDetail(err)
  if (!detail) return undefined
  return BURN_AFTER_READ_ERROR_I18N_KEYS.find(([code]) => detail.includes(code))?.[1]
}

/**
 * @deprecated Use `toAppError()` from `@/common/errors` instead. This function will be removed in a future version.
 */
export function translateMatrixError(
  err: unknown,
  options: { context?: MatrixErrorTranslationContext } = {}
): TranslatedError {
  if (!err) return UNKNOWN_ERROR

  if (err instanceof TypeError && err.message.includes('fetch')) {
    return NETWORK_ERROR
  }

  if (err instanceof Error && err.message.includes('NetworkError')) {
    return NETWORK_ERROR
  }

  const errObj = err as Record<string, unknown>

  let errcode = (errObj.errcode as string) || (errObj.errorCode as string) || (errObj.code as string) || ''
  // SDK 有时把 errcode 放在 Error.message 的 JSON 字符串里（如 "Error: {"errcode":"M_FORBIDDEN",...}"），
  // 而非对象属性。此时 errObj.errcode 为 undefined，需要从 message 解析提取。
  if (!errcode && err instanceof Error && err.message) {
    const jsonMatch = err.message.match(/\{[\s\S]*\}/)
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
        errcode = (parsed.errcode as string) || ''
        // 同步 httpStatus 到 errObj，供下方 httpStatus 分支使用
        if (parsed.httpStatus && !errObj.httpStatus) {
          errObj.httpStatus = parsed.httpStatus
        }
      } catch {
        // JSON 解析失败，忽略
      }
    }
  }
  if (options.context === 'login' && errcode === 'M_FORBIDDEN') {
    return LOGIN_FORBIDDEN_ERROR
  }

  // K-38：阅后即焚准入失败返回具体原因码，给出明确提示而不是笼统的「权限不足」。
  const burnI18nKey = resolveBurnAfterReadErrorI18nKey(err)
  if (burnI18nKey) {
    return {
      userMessage: burnI18nKey,
      level: 'toast',
      recoverable: false,
      action: 'none'
    }
  }

  if (errcode && ERROR_MAP[errcode]) {
    const translated = { ...ERROR_MAP[errcode] }
    if (errcode === 'M_LIMIT_EXCEEDED') {
      const retryMs = (errObj.retry_after_ms as number) || (errObj.retry_after as number)
      if (retryMs) {
        translated.retryAfterMs = retryMs
      }
    }
    return translated
  }

  const errorName = err instanceof Error ? err.name : ''
  // SDK `.10` typed errors：无 Matrix errcode（或被包装成合成码）时按类名兜底，
  // 避免登录/参数/重试失败落到「未知错误」或原始英文。
  if (errorName === 'OidcNotEnabledError') {
    return { userMessage: 'error.matrix.oidc_not_enabled', level: 'toast', recoverable: false, action: 'none' }
  }
  if (errorName === 'CasNotEnabledError') {
    return { userMessage: 'error.matrix.cas_not_enabled', level: 'toast', recoverable: false, action: 'none' }
  }
  if (errorName === 'SamlBindingRequiredError' || errcode === 'M_SAML_BINDING_REQUIRED') {
    return { userMessage: 'error.matrix.saml_binding_required', level: 'toast', recoverable: false, action: 'none' }
  }
  if (errorName === 'UIAError' || errcode === 'M_UIA_REQUIRED') {
    return { userMessage: 'error.matrix.uia_required', level: 'toast', recoverable: true, action: 'none' }
  }
  if (errorName === 'NotFoundError') return ERROR_MAP.M_NOT_FOUND
  if (errorName === 'ValidationError' || errorName === 'InvalidParamError') return ERROR_MAP.M_BAD_JSON
  if (errorName === 'AuthError') return ERROR_MAP.M_UNKNOWN_TOKEN
  if (errorName === 'TimeoutError') {
    return { ...NETWORK_ERROR, userMessage: 'error.matrix.timeout' }
  }
  if (errorName === 'RetryableError' || errorName === 'ConnectionError') {
    const status = (errObj.httpStatus ?? errObj.statusCode) as number | undefined
    if (errorName === 'ConnectionError' || status === 0) return NETWORK_ERROR
    return { ...NETWORK_ERROR, userMessage: 'error.matrix.server_unavailable' }
  }

  const httpStatus = (errObj.httpStatus ?? errObj.statusCode) as number | undefined
  if (httpStatus) {
    switch (httpStatus) {
      case 401:
        return ERROR_MAP.M_UNKNOWN_TOKEN
      case 403:
        if (options.context === 'login') {
          return LOGIN_FORBIDDEN_ERROR
        }
        return ERROR_MAP.M_FORBIDDEN
      case 404:
        return ERROR_MAP.M_NOT_FOUND
      case 429:
        return ERROR_MAP.M_LIMIT_EXCEEDED
      case 502:
      case 503:
      case 504:
        return { ...NETWORK_ERROR, userMessage: 'error.matrix.server_unavailable' }
    }
  }

  logger.warn('未识别的 Matrix 错误:', err)
  return UNKNOWN_ERROR
}

/**
 * @deprecated Use `isRetryable()` from `@/common/errors` instead.
 */
export function isRecoverableError(err: unknown): boolean {
  return translateMatrixError(err).recoverable
}

/**
 * @deprecated Use `toAppError()` and inspect the resulting `AppError` directly.
 */
export function getErrorAction(err: unknown): TranslatedError['action'] {
  return translateMatrixError(err).action
}

/**
 * 将任意错误格式化为简短可读字符串, 主要用于日志输出。
 * 优先使用 errcode + error 字段, 回退到 message / String(err)。
 */
export function formatMatrixError(err: unknown): string {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  if (err instanceof Error) {
    const errObj = err as Error & { errcode?: string; errorCode?: string; data?: { error?: string } }
    const errcode = errObj.errcode || errObj.errorCode
    if (errcode) {
      const detail = errObj.data?.error ?? errObj.message
      return detail ? `${errcode}: ${detail}` : errcode
    }
    return err.message
  }
  if (typeof err === 'object') {
    const obj = err as { errcode?: string; errorCode?: string; error?: string; message?: string }
    const errcode = obj.errcode || obj.errorCode
    if (errcode) return obj.error ? `${errcode}: ${obj.error}` : errcode
    if (obj.message) return obj.message
    if (obj.error) return obj.error
  }
  return String(err)
}
