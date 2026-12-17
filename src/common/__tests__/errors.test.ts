import { describe, expect, it, vi } from 'vitest'

// Mock translateMatrixError before importing errors.ts；保留真实的
// resolveBurnAfterReadErrorI18nKey，避免 K-38 映射被 mock 掩盖。
vi.mock('@/common/matrixErrorTranslator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/common/matrixErrorTranslator')>()
  return {
    ...actual,
    translateMatrixError: vi.fn().mockReturnValue({ recoverable: false, userMessage: 'translated error' })
  }
})

// Mock useActionFeedback (used by AppException)
vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: vi.fn()
  })
}))

// Mock tauri plugin-log
vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn()
}))

import {
  type AppError,
  type AppErrorAuth,
  type AppErrorFatal,
  type AppErrorNotFound,
  type AppErrorRetryable,
  type AppErrorValidation,
  fingerprint,
  isAuthError,
  isRetryable,
  resolveDisplayMessage,
  toAppError
} from '@/common/errors'
import { AppException, ErrorType } from '@/common/exception'
import { translateMatrixError } from '@/common/matrixErrorTranslator'
import { makeTranslatedError } from './fixtures/translatedError'

describe('errors', () => {
  describe('fingerprint', () => {
    it('returns fingerprint for Error objects', () => {
      const err = new Error('test message')
      const fp = fingerprint(err)
      expect(fp).toContain('Error')
      expect(fp).toContain('test message')
    })

    it('returns fingerprint with errcode', () => {
      const err = Object.assign(new Error('rate limit'), { errcode: 'M_LIMIT_EXCEEDED' })
      const fp = fingerprint(err)
      expect(fp).toContain('M_LIMIT_EXCEEDED')
    })

    it('returns fingerprint with httpStatus', () => {
      const err = Object.assign(new Error('not found'), { httpStatus: 404 })
      const fp = fingerprint(err)
      expect(fp).toContain('404')
    })

    it('returns fingerprint for non-Error values', () => {
      const fp = fingerprint('plain string error')
      expect(fp).toContain('raw:')
      expect(fp).toContain('plain string error')
    })

    it('returns fingerprint for null/undefined', () => {
      const fp = fingerprint(null)
      expect(fp).toBe('raw:null')
    })

    it('truncates long messages', () => {
      const longMessage = 'x'.repeat(200)
      const err = new Error(longMessage)
      const fp = fingerprint(err)
      expect(fp.length).toBeLessThan(150)
    })

    it('uses name field from error object', () => {
      const err = Object.assign(new Error('msg'), { name: 'CustomError' })
      const fp = fingerprint(err)
      expect(fp).toContain('CustomError')
    })
  })

  describe('toAppError', () => {
    it('returns fatal error for null input', () => {
      const result = toAppError(null)
      expect(result.kind).toBe('fatal')
      expect((result as AppErrorFatal).code).toBe('UNKNOWN')
    })

    it('returns fatal error for undefined input', () => {
      const result = toAppError(undefined)
      expect(result.kind).toBe('fatal')
      expect((result as AppErrorFatal).code).toBe('UNKNOWN')
      expect((result as AppErrorFatal).correlationId).toMatch(
        /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|corr-\d+-[0-9a-f]+)$/
      )
    })

    it('returns same AppError if already an AppError (idempotent)', () => {
      const existing: AppError = {
        kind: 'auth',
        code: 'M_UNKNOWN_TOKEN',
        recoverable: true,
        message: 'token error'
      }
      const result = toAppError(existing)
      expect(result).toBe(existing)
    })

    it('converts AppException.Auth to AppError auth', () => {
      const ex = new AppException('auth failed', { type: ErrorType.Authentication })
      const result = toAppError(ex)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).code).toBe(ErrorType.Authentication)
      expect((result as AppErrorAuth).recoverable).toBe(true)
    })

    it('converts AppException.NotFound to AppError not_found', () => {
      const ex = new AppException('not found', { type: ErrorType.NotFound })
      const result = toAppError(ex, { resource: 'user' })
      expect(result.kind).toBe('not_found')
      expect((result as AppErrorNotFound).resource).toBe('user')
    })

    it('converts AppException.Validation to AppError validation', () => {
      const ex = new AppException('invalid', { type: ErrorType.Validation })
      const result = toAppError(ex, { field: 'username' })
      expect(result.kind).toBe('validation')
      expect((result as AppErrorValidation).field).toBe('username')
    })

    it('converts AppException.RateLimit to AppError retryable', () => {
      const ex = new AppException('rate limited', {
        type: ErrorType.RateLimit,
        details: { retryAfterMs: 5000 }
      })
      const result = toAppError(ex)
      expect(result.kind).toBe('retryable')
      expect((result as AppErrorRetryable).retryAfterMs).toBe(5000)
    })

    it('converts AppException.Network to AppError retryable', () => {
      const ex = new AppException('network error', { type: ErrorType.Network })
      const result = toAppError(ex)
      expect(result.kind).toBe('retryable')
    })

    it('converts AppException.Permission to AppError auth (non-recoverable)', () => {
      const ex = new AppException('forbidden', { type: ErrorType.Permission })
      const result = toAppError(ex)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(false)
    })

    it('converts TlsError to fatal', () => {
      const err = Object.assign(new Error('TLS handshake failed'), { name: 'TlsError' })
      const result = toAppError(err)
      expect(result.kind).toBe('fatal')
      expect((result as AppErrorFatal).code).toBe('TLS_ERROR')
    })

    it('converts NetworkError to retryable', () => {
      const err = Object.assign(new Error('fetch failed'), { name: 'NetworkError' })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
      expect((result as AppErrorRetryable).code).toBe('NETWORK_ERROR')
    })

    it('converts TimeoutError to retryable', () => {
      const err = Object.assign(new Error('request timeout'), { name: 'TimeoutError' })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
      expect((result as AppErrorRetryable).code).toBe('TIMEOUT')
    })

    it('converts AbortError to retryable', () => {
      const err = Object.assign(new Error('aborted'), { name: 'AbortError' })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
      expect((result as AppErrorRetryable).code).toBe('ABORT')
    })

    it('converts M_LIMIT_EXCEEDED to retryable', () => {
      const err = Object.assign(new Error('rate limit exceeded'), { errcode: 'M_LIMIT_EXCEEDED' })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
      expect((result as AppErrorRetryable).code).toBe('M_LIMIT_EXCEEDED')
    })

    it('converts HTTP 429 to retryable', () => {
      const err = Object.assign(new Error('too many requests'), { httpStatus: 429 })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
    })

    it('converts M_UNKNOWN_TOKEN to auth (recoverable)', () => {
      const err = Object.assign(new Error('unknown token'), { errcode: 'M_UNKNOWN_TOKEN' })
      const result = toAppError(err)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(true)
    })

    it('converts M_FORBIDDEN to auth (non-recoverable)', () => {
      const err = Object.assign(new Error('forbidden'), { errcode: 'M_FORBIDDEN' })
      const result = toAppError(err)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(false)
    })

    it('keeps burn after read reason instead of generic M_FORBIDDEN (K-38)', () => {
      const err = Object.assign(new Error('burn_after_read_requires_private_room'), {
        errcode: 'M_FORBIDDEN',
        httpStatus: 403,
        error: 'burn_after_read_requires_private_room'
      })
      const result = toAppError(err)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(false)
      expect((result as AppErrorAuth).i18nKey).toBe('error.matrix.burn_requires_private_room')
    })

    it('converts M_NOT_FOUND to not_found', () => {
      const err = Object.assign(new Error('not found'), { errcode: 'M_NOT_FOUND' })
      const result = toAppError(err, { resource: 'room' })
      expect(result.kind).toBe('not_found')
      expect((result as AppErrorNotFound).resource).toBe('room')
    })

    it('converts HTTP 404 to not_found', () => {
      const err = Object.assign(new Error('page not found'), { httpStatus: 404 })
      const result = toAppError(err)
      expect(result.kind).toBe('not_found')
    })

    it('converts M_INVALID_USERNAME to validation', () => {
      const err = Object.assign(new Error('bad username'), { errcode: 'M_INVALID_USERNAME' })
      const result = toAppError(err, { field: 'username' })
      expect(result.kind).toBe('validation')
      expect((result as AppErrorValidation).code).toBe('M_INVALID_USERNAME')
    })

    it('converts M_USER_IN_USE to validation', () => {
      const err = Object.assign(new Error('already registered'), { errcode: 'M_USER_IN_USE' })
      const result = toAppError(err)
      expect(result.kind).toBe('validation')
    })

    it('converts HTTP 401 to auth (recoverable)', () => {
      const err = Object.assign(new Error('unauthorized'), { httpStatus: 401 })
      const result = toAppError(err)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(true)
    })

    it('converts HTTP 403 to auth (non-recoverable)', () => {
      const err = Object.assign(new Error('forbidden'), { httpStatus: 403 })
      const result = toAppError(err)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(false)
    })

    it('converts HTTP 500 to retryable', () => {
      const err = Object.assign(new Error('server error'), { httpStatus: 500 })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
      expect((result as AppErrorRetryable).code).toBe('HTTP_500')
    })

    it('converts HTTP 503 to retryable', () => {
      const err = Object.assign(new Error('unavailable'), { httpStatus: 503 })
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
    })

    it('falls back to translateMatrixError for unrecognized errors', () => {
      const err = new Error('some random error')
      const result = toAppError(err)
      expect(translateMatrixError).toHaveBeenCalled()
      expect(result.kind).toBe('fatal')
      expect((result as AppErrorFatal).correlationId).toMatch(
        /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|corr-\d+-[0-9a-f]+)$/
      )
    })

    it('falls back to retryable when translateMatrixError says recoverable', () => {
      vi.mocked(translateMatrixError).mockReturnValueOnce(
        makeTranslatedError({ recoverable: true, userMessage: 'retry plz' })
      )
      const err = new Error('transient')
      const result = toAppError(err)
      expect(result.kind).toBe('retryable')
    })

    it('converts plain string input to fatal', () => {
      const result = toAppError('plain text error')
      expect(result.kind).toBe('fatal')
    })

    it('sets i18nKey for known matrix errors', () => {
      const err = Object.assign(new Error('token unknown'), { errcode: 'M_UNKNOWN_TOKEN' })
      const result = toAppError(err)
      expect((result as AppErrorAuth).i18nKey).toBe('error.matrix.unknown_token')
    })

    it('does not store a non-key sentence in i18nKey on the fallback path', () => {
      // 修 267/275：`translateMatrixError`（deprecated）的 userMessage 字段语义是「用户文案」。
      // 一旦它返回的是已翻译的句子而不是 key，i18nKey 必须留空，展示层回落 message。
      vi.mocked(translateMatrixError).mockReturnValueOnce(
        makeTranslatedError({ recoverable: false, userMessage: '已经翻译好的整句文案' })
      )
      const result = toAppError(new Error('boom'))
      expect(result.i18nKey).toBeUndefined()
      expect(result.message).toBe('boom')
    })

    it('keeps a real key from the fallback translator', () => {
      vi.mocked(translateMatrixError).mockReturnValueOnce(
        makeTranslatedError({ recoverable: true, userMessage: 'error.matrix.network' })
      )
      const result = toAppError(new Error('transient'))
      expect(result.i18nKey).toBe('error.matrix.network')
    })
  })

  describe('resolveDisplayMessage', () => {
    it('prefers the localized i18nKey text when the key resolves', () => {
      const translate = vi.fn((key: string) => `T:${key}`)
      const err: AppError = {
        kind: 'auth',
        code: 'M_FORBIDDEN',
        recoverable: false,
        message: 'raw sdk message',
        i18nKey: 'error.matrix.forbidden'
      }
      expect(resolveDisplayMessage(err, translate)).toBe('T:error.matrix.forbidden')
      expect(translate).toHaveBeenCalledWith('error.matrix.forbidden')
    })

    it('falls back to message when i18nKey is absent', () => {
      const translate = vi.fn((key: string) => `T:${key}`)
      const err: AppError = { kind: 'retryable', message: 'network down' }
      expect(resolveDisplayMessage(err, translate)).toBe('network down')
      expect(translate).not.toHaveBeenCalled()
    })

    it('falls back to message when the key does not resolve (translate echoes the key)', () => {
      const err: AppError = {
        kind: 'fatal',
        code: 'UNKNOWN',
        message: 'raw fallback message',
        correlationId: 'c1',
        i18nKey: 'error.matrix.ghost_key'
      }
      expect(resolveDisplayMessage(err, (key) => key)).toBe('raw fallback message')
    })

    it('falls back to message when the key resolves to an empty string', () => {
      const err: AppError = {
        kind: 'auth',
        code: 'M_FORBIDDEN',
        recoverable: false,
        message: 'raw fallback message',
        i18nKey: 'error.matrix.forbidden'
      }
      expect(resolveDisplayMessage(err, () => '')).toBe('raw fallback message')
    })
  })

  describe('isRetryable', () => {
    it('returns true for retryable kind', () => {
      const err: AppError = { kind: 'retryable', message: 'retry' }
      expect(isRetryable(err)).toBe(true)
    })

    it('returns false for auth kind', () => {
      const err: AppError = { kind: 'auth', code: 'x', recoverable: true, message: 'auth' }
      expect(isRetryable(err)).toBe(false)
    })

    it('returns false for fatal kind', () => {
      const err: AppError = { kind: 'fatal', code: 'x', message: 'fatal', correlationId: 'abc' }
      expect(isRetryable(err)).toBe(false)
    })

    it('narrows type', () => {
      const err: AppError = { kind: 'retryable', message: 'retry' }
      if (isRetryable(err)) {
        expect(err.kind).toBe('retryable')
      }
    })
  })

  describe('isAuthError', () => {
    it('returns true for auth kind', () => {
      const err: AppError = { kind: 'auth', code: 'x', recoverable: true, message: 'auth' }
      expect(isAuthError(err)).toBe(true)
    })

    it('returns false for retryable kind', () => {
      const err: AppError = { kind: 'retryable', message: 'retry' }
      expect(isAuthError(err)).toBe(false)
    })

    it('returns false for validation kind', () => {
      const err: AppError = { kind: 'validation', code: 'x', message: 'bad' }
      expect(isAuthError(err)).toBe(false)
    })

    it('narrows type', () => {
      const err: AppError = { kind: 'auth', code: 'M_FORBIDDEN', recoverable: false, message: 'nope' }
      if (isAuthError(err)) {
        expect(err.recoverable).toBe(false)
      }
    })
  })

  /**
   * 契约守护（FE-1）：errcode → AppError.kind 的映射是「后端错误码」与「前端 UI 分支」
   * 之间唯一的转换层，必须逐码锁住。
   *
   * 样本来源：synapse-rust `6.3.0-7914e4630` 实测响应
   * （`GET /friends?limit=0` → M_INVALID_PARAM；无 token → M_MISSING_TOKEN）。
   */
  describe('errcode → AppError.kind 契约（实测样本）', () => {
    const cases: Array<{ errcode: string; httpStatus?: number; kind: string; note: string }> = [
      { errcode: 'M_INVALID_PARAM', httpStatus: 400, kind: 'validation', note: '参数校验失败（limit 越界）' },
      { errcode: 'M_MISSING_PARAM', httpStatus: 400, kind: 'validation', note: '缺参' },
      { errcode: 'M_BAD_JSON', httpStatus: 400, kind: 'validation', note: '请求体非 JSON' },
      { errcode: 'M_UNAUTHORIZED', httpStatus: 401, kind: 'auth', note: '非规范码，旧后端在用' },
      { errcode: 'M_MISSING_TOKEN', httpStatus: 401, kind: 'auth', note: '未带 token' },
      { errcode: 'M_UNKNOWN_TOKEN', httpStatus: 401, kind: 'auth', note: 'token 失效' },
      { errcode: 'M_FORBIDDEN', httpStatus: 403, kind: 'auth', note: '无权限' },
      { errcode: 'M_NOT_FOUND', httpStatus: 404, kind: 'not_found', note: '资源不存在' },
      { errcode: 'M_LIMIT_EXCEEDED', httpStatus: 429, kind: 'retryable', note: '限流' },
      { errcode: 'M_UNKNOWN', httpStatus: 500, kind: 'retryable', note: '5xx 一律可重试' }
    ]

    for (const c of cases) {
      it(`${c.errcode} (HTTP ${c.httpStatus}) → ${c.kind}（${c.note}）`, () => {
        const err = Object.assign(new Error(c.errcode), { errcode: c.errcode, httpStatus: c.httpStatus })
        expect(toAppError(err).kind).toBe(c.kind)
      })
    }

    it('M_INVALID_PARAM 不再是 fatal（回归：曾因未收录被归为未知错误）', () => {
      const err = Object.assign(new Error('limit must be between 1 and 200'), {
        errcode: 'M_INVALID_PARAM',
        httpStatus: 400
      })
      const result = toAppError(err)
      expect(result.kind).toBe('validation')
      expect((result as AppErrorValidation).i18nKey).toBe('error.matrix.bad_request')
    })

    it('M_UNAUTHORIZED 归 auth 且可恢复（回归：曾落到 fatal+correlationId）', () => {
      const err = Object.assign(new Error('Missing access token'), {
        errcode: 'M_UNAUTHORIZED',
        httpStatus: 401
      })
      const result = toAppError(err)
      expect(result.kind).toBe('auth')
      expect((result as AppErrorAuth).recoverable).toBe(true)
    })
  })
})

/**
 * BE-7 客户端侧（F-1）：后端把 400/409/501/503 全映射到 catch-all `M_UNKNOWN`，
 * 判别口径是「结合 HTTP 状态」（见后端 `M_UNKNOWN_MEANINGS` 的注释与守卫测试）。
 *
 * 修复前：这些响应落到 fallback → `kind:'fatal'` + correlationId，用户看到「未知错误 + 支持编号」。
 */
describe('M_UNKNOWN 按 HTTP 状态补语义（BE-7 客户端侧）', () => {
  const make = (httpStatus: number, message: string) =>
    Object.assign(new Error(message), { errcode: 'M_UNKNOWN', httpStatus })

  it('400 → validation（请求内容不被接受），文案走 bad_request', () => {
    const result = toAppError(make(400, 'field is not supported here'))
    expect(result.kind).toBe('validation')
    expect((result as AppErrorValidation).i18nKey).toBe('error.matrix.bad_request')
  })

  it('409 → validation，code 标为 M_CONFLICT 且保留后端原因（不套 generic 文案）', () => {
    const result = toAppError(make(409, 'Already friends'))
    expect(result.kind).toBe('validation')
    expect((result as AppErrorValidation).code).toBe('M_CONFLICT')
    expect((result as AppErrorValidation).i18nKey).toBeUndefined()
    expect(result.message).toBe('Already friends')
  })

  it('501 → fatal 而非 retryable（未实现重试无意义）', () => {
    const result = toAppError(make(501, 'Not supported'))
    expect(result.kind).toBe('fatal')
  })

  it('500 / 503 仍为 retryable（回归：不能被 501 分支误伤）', () => {
    expect(toAppError(make(500, 'boom')).kind).toBe('retryable')
    expect(toAppError(make(503, 'maintenance')).kind).toBe('retryable')
  })
})
