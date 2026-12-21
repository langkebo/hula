import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../../MatrixClientService'
import { normalizeSdkMatrixError } from '../authErrors'
import { createTemporaryMatrixClient } from '../authHelpers'
import {
  cleanupExpiredCaptchas,
  getCaptchaStatus,
  sendCaptcha,
  startRegistrationSession,
  verifyCaptcha
} from '../MatrixAuthCaptcha'

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

vi.mock('../../MatrixClientService', () => ({
  matrixClientService: { getClient: vi.fn() }
}))

vi.mock('../authErrors', () => ({
  normalizeSdkMatrixError: vi.fn((_err: unknown, label: string) => new Error(label))
}))

vi.mock('../authHelpers', () => ({
  createTemporaryMatrixClient: vi.fn()
}))

const mockGetClient = vi.mocked(matrixClientService.getClient)
const mockNormalizeSdkMatrixError = vi.mocked(normalizeSdkMatrixError)
const mockCreateTemporaryMatrixClient = vi.mocked(createTemporaryMatrixClient)

const registerRequest = vi.fn()
const mockCaptchaManager = {
  sendCaptcha: vi.fn(),
  verifyCaptcha: vi.fn(),
  getCaptchaStatus: vi.fn(),
  deleteExpiredCaptchas: vi.fn()
}
const dummyClient = {
  getCaptchaManager: () => mockCaptchaManager
} as unknown as ReturnType<typeof createTemporaryMatrixClient>

beforeEach(() => {
  vi.clearAllMocks()
  mockGetClient.mockReturnValue(dummyClient as never)
  mockCreateTemporaryMatrixClient.mockReturnValue({
    registerRequest,
    getCaptchaManager: () => mockCaptchaManager
  } as unknown as ReturnType<typeof createTemporaryMatrixClient>)
})

describe('sendCaptcha', () => {
  it('delegates to the SDK CaptchaManager and maps to camelCase fields', async () => {
    mockCaptchaManager.sendCaptcha.mockResolvedValue({
      captcha_id: 'cid-1',
      expires_in: 300,
      captcha_type: 'email'
    })
    const result = await sendCaptcha('email', 'user@example.com', 'tpl-1')
    expect(mockCaptchaManager.sendCaptcha).toHaveBeenCalledWith('email', 'user@example.com', 'tpl-1')
    expect(result).toEqual({ captchaId: 'cid-1', expiresIn: 300, captchaType: 'email' })
  })

  it('maps verification service unavailable errors', async () => {
    const err = Object.assign(new Error('422'), { httpStatus: 422 })
    mockCaptchaManager.sendCaptcha.mockRejectedValue(err)
    await expect(sendCaptcha('email', 'user@example.com')).rejects.toThrow(
      'matrix_error.auth.verification_service_unavailable'
    )
    expect(mockNormalizeSdkMatrixError).not.toHaveBeenCalled()
  })

  it('normalizes generic errors', async () => {
    mockCaptchaManager.sendCaptcha.mockRejectedValue(new Error('boom'))
    await expect(sendCaptcha('email', 'user@example.com')).rejects.toThrow('获取验证码失败')
    expect(mockNormalizeSdkMatrixError).toHaveBeenCalled()
  })
})

describe('startRegistrationSession', () => {
  it('returns session and flows from the SDK register response', async () => {
    registerRequest.mockResolvedValue({
      session: 'reg-session',
      flows: [{ type: 'm.login.dummy' }]
    })
    const result = await startRegistrationSession()
    expect(result).toEqual({ session: 'reg-session', flows: [{ type: 'm.login.dummy' }] })
  })

  it('defaults flows to an empty array when the SDK omits them', async () => {
    registerRequest.mockResolvedValue({ session: 'reg-session' })
    const result = await startRegistrationSession()
    expect(result).toEqual({ session: 'reg-session', flows: [] })
  })

  it('throws a normalized error when the SDK response has no session', async () => {
    registerRequest.mockResolvedValue({})
    await expect(startRegistrationSession()).rejects.toThrow('启动注册会话失败')
    expect(mockNormalizeSdkMatrixError).toHaveBeenCalled()
  })

  it('recovers session and flows from a rejected Matrix error that carries them', async () => {
    registerRequest.mockRejectedValue({ errcode: 'M_UNAUTHORIZED', session: 'err-session', flows: [{ type: 'x' }] })
    const result = await startRegistrationSession()
    expect(result).toEqual({ session: 'err-session', flows: [{ type: 'x' }] })
  })

  it('normalizes the error when the rejected error carries no session', async () => {
    registerRequest.mockRejectedValue(new Error('down'))
    await expect(startRegistrationSession()).rejects.toThrow('启动注册会话失败')
    expect(mockNormalizeSdkMatrixError).toHaveBeenCalled()
  })
})

describe('verifyCaptcha', () => {
  it('delegates captchaId and code to the SDK CaptchaManager', async () => {
    mockCaptchaManager.verifyCaptcha.mockResolvedValue({ verified: true })
    const result = await verifyCaptcha('cid-1', '123456')
    expect(mockCaptchaManager.verifyCaptcha).toHaveBeenCalledWith('cid-1', '123456')
    expect(result).toEqual({ success: true })
  })

  it('normalizes errors when verification fails', async () => {
    mockCaptchaManager.verifyCaptcha.mockRejectedValue(new Error('boom'))
    await expect(verifyCaptcha('cid-1', '123456')).rejects.toThrow('验证验证码失败')
    expect(mockNormalizeSdkMatrixError).toHaveBeenCalled()
  })
})

describe('getCaptchaStatus', () => {
  it('maps the SDK status response to camelCase fields', async () => {
    mockCaptchaManager.getCaptchaStatus.mockResolvedValue({
      captcha_id: 'cid-1',
      captcha_type: 'email',
      target: 'user@example.com',
      status: 'verified',
      attempt_count: 1,
      max_attempts: 5,
      expires_at: 1700000300000,
      created_at: 1700000000000
    })
    const result = await getCaptchaStatus('cid-1')
    expect(mockCaptchaManager.getCaptchaStatus).toHaveBeenCalledWith('cid-1')
    expect(result).toEqual({
      captchaId: 'cid-1',
      captchaType: 'email',
      target: 'user@example.com',
      status: 'verified',
      attemptCount: 1,
      maxAttempts: 5,
      expiresAt: 1700000300000,
      createdAt: 1700000000000,
      verified: true
    })
  })

  it('derives verified=false for non-verified status', async () => {
    mockCaptchaManager.getCaptchaStatus.mockResolvedValue({
      captcha_id: 'cid-1',
      captcha_type: 'email',
      target: 'user@example.com',
      status: 'pending',
      attempt_count: 0,
      max_attempts: 5,
      expires_at: 1700000300000,
      created_at: 1700000000000
    })
    const result = await getCaptchaStatus('cid-1')
    expect(result.verified).toBe(false)
    expect(result.status).toBe('pending')
  })

  it('throws query_code_status_failed when the request fails', async () => {
    mockCaptchaManager.getCaptchaStatus.mockRejectedValue(new Error('boom'))
    await expect(getCaptchaStatus('cid-1')).rejects.toThrow('matrix_error.auth.query_code_status_failed')
    expect(mockNormalizeSdkMatrixError).not.toHaveBeenCalled()
  })
})

describe('cleanupExpiredCaptchas', () => {
  it('throws when the client is not initialized', async () => {
    mockGetClient.mockReturnValue(null)
    await expect(cleanupExpiredCaptchas()).rejects.toThrow('matrix_error.common.client_not_initialized')
  })

  it('returns the cleaned count from the homeserver', async () => {
    mockCaptchaManager.deleteExpiredCaptchas.mockResolvedValue({ cleaned_count: 3, message: 'ok' })
    const result = await cleanupExpiredCaptchas()
    expect(result).toEqual({ cleaned: 3 })
    expect(mockCaptchaManager.deleteExpiredCaptchas).toHaveBeenCalled()
  })

  it('defaults cleaned to 0 when absent', async () => {
    mockCaptchaManager.deleteExpiredCaptchas.mockResolvedValue({})
    await expect(cleanupExpiredCaptchas()).resolves.toEqual({ cleaned: 0 })
  })

  it('normalizes the error when cleanup fails', async () => {
    mockCaptchaManager.deleteExpiredCaptchas.mockRejectedValue(new Error('boom'))
    await expect(cleanupExpiredCaptchas()).rejects.toThrow('清理过期验证码失败')
    expect(mockNormalizeSdkMatrixError).toHaveBeenCalled()
  })
})
