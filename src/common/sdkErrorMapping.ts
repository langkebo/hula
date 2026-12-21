import { I18N_KEY_MAP } from './errorCodeMaps'
import type { AppError } from './errors'

export interface SdkErrorMappingInput {
  name: string
  errcode?: string | undefined
  httpStatus?: number | undefined
  retryAfterMs?: number | undefined
  field?: string | undefined
  resource?: string | undefined
  message: string
  options: { resource?: string; field?: string }
  createCorrelationId: () => string
}

/**
 * SDK `.10` typed errors（`SdkError` 子类）映射。
 *
 * 这些错误的合成码（VALIDATION_ERROR / NOT_FOUND / RETRYABLE / AUTH_ERROR 等）
 * 不在 Matrix errcode 表中，若不显式映射会落入 fatal/unknown，展示原始英文或空文案。
 * 返回 `undefined` 表示不是已知 typed error，由调用方继续走 HTTP 状态兜底。
 */
export function mapSdkTypedError(input: SdkErrorMappingInput): AppError | undefined {
  const { name, errcode, httpStatus, retryAfterMs, field, resource, message, options, createCorrelationId } = input

  if (name === 'ValidationError' || name === 'InvalidParamError' || errcode === 'VALIDATION_ERROR') {
    return {
      kind: 'validation',
      field: options.field ?? field,
      code: errcode || name,
      message: message || 'Invalid parameter',
      i18nKey: 'error.matrix.bad_request'
    }
  }
  if (name === 'NotFoundError' || errcode === 'NOT_FOUND') {
    return {
      kind: 'not_found',
      resource: options.resource ?? resource ?? 'resource',
      message: message || 'Not found',
      i18nKey: I18N_KEY_MAP['M_NOT_FOUND']
    }
  }
  if (name === 'RetryableError' || errcode === 'RETRYABLE') {
    // `statusCode === 0` 表示传输层连接失败（DNS/连接被拒/无响应），不是服务端 5xx。
    const connectionFailure = httpStatus === 0
    return {
      kind: 'retryable',
      code: errcode || name,
      retryAfterMs,
      message: message || (connectionFailure ? 'Network error' : 'Service unavailable'),
      i18nKey: connectionFailure ? 'error.matrix.network' : 'error.matrix.server_unavailable'
    }
  }
  if (name === 'ConnectionError') {
    return {
      kind: 'retryable',
      code: 'NETWORK_ERROR',
      message: message || 'Network error',
      i18nKey: 'error.matrix.network'
    }
  }
  if (name === 'AuthError' || errcode === 'AUTH_ERROR') {
    return {
      kind: 'auth',
      code: errcode || 'AUTH_ERROR',
      recoverable: true,
      message: message || 'Authentication failed',
      i18nKey: I18N_KEY_MAP['M_UNKNOWN_TOKEN']
    }
  }
  if (name === 'UIAError' || errcode === 'M_UIA_REQUIRED') {
    // UIA 是交互式认证流程信号，不是会话过期；不能落入 HTTP 401 被误报为「请重新登录」。
    return {
      kind: 'auth',
      code: 'M_UIA_REQUIRED',
      recoverable: true,
      message: message || 'Additional authentication required',
      i18nKey: 'error.matrix.uia_required'
    }
  }
  if (name === 'SamlBindingRequiredError' || errcode === 'M_SAML_BINDING_REQUIRED') {
    return {
      kind: 'auth',
      code: 'M_SAML_BINDING_REQUIRED',
      recoverable: false,
      message: message || 'SAML account binding required',
      i18nKey: 'error.matrix.saml_binding_required'
    }
  }
  if (name === 'OidcNotEnabledError') {
    return {
      kind: 'fatal',
      code: 'OIDC_NOT_ENABLED',
      message: message || 'OIDC is not enabled',
      correlationId: createCorrelationId(),
      i18nKey: 'error.matrix.oidc_not_enabled'
    }
  }
  if (name === 'CasNotEnabledError') {
    return {
      kind: 'fatal',
      code: 'CAS_NOT_ENABLED',
      message: message || 'CAS is not enabled',
      correlationId: createCorrelationId(),
      i18nKey: 'error.matrix.cas_not_enabled'
    }
  }

  return undefined
}
