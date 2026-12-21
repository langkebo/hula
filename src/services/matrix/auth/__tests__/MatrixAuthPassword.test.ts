import { beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetPassword, requestPasswordEmailToken, resetPassword } from '../MatrixAuthPassword'

const helpers = vi.hoisted(() => ({
  buildResetPasswordAuth: vi.fn(),
  createTemporaryMatrixClient: vi.fn(),
  generateClientSecret: vi.fn(),
  withClientSecret: vi.fn()
}))

vi.mock('../authHelpers', () => helpers)

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

const mockBuildResetPasswordAuth = helpers.buildResetPasswordAuth
const mockCreateTemporaryMatrixClient = helpers.createTemporaryMatrixClient
const mockGenerateClientSecret = helpers.generateClientSecret
const mockWithClientSecret = helpers.withClientSecret

const sdkRequestPasswordEmailToken = vi.fn()
const sdkSetPassword = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()

  mockWithClientSecret.mockImplementation((result, clientSecret) => ({
    ...result,
    client_secret: clientSecret
  }))

  mockCreateTemporaryMatrixClient.mockReturnValue({
    requestPasswordEmailToken: sdkRequestPasswordEmailToken,
    setPassword: sdkSetPassword
  })
})

describe('requestPasswordEmailToken', () => {
  it('uses provided clientSecret and returns SDK result wrapped with client_secret', async () => {
    sdkRequestPasswordEmailToken.mockResolvedValue({
      sid: 'sid-1',
      submit_url: 'https://matrix.org/submit',
      expires_in: 3600
    })

    const result = await requestPasswordEmailToken('a@b.com', 1, 'fixed-secret')

    expect(mockGenerateClientSecret).not.toHaveBeenCalled()
    expect(sdkRequestPasswordEmailToken).toHaveBeenCalledWith('a@b.com', 'fixed-secret', 1)
    expect(result).toEqual({
      sid: 'sid-1',
      submit_url: 'https://matrix.org/submit',
      expires_in: 3600,
      client_secret: 'fixed-secret'
    })
  })

  it('auto-generates clientSecret when not provided', async () => {
    mockGenerateClientSecret.mockReturnValue('auto-secret')
    sdkRequestPasswordEmailToken.mockResolvedValue({ sid: 'sid-2' })

    const result = await requestPasswordEmailToken('a@b.com')

    expect(mockGenerateClientSecret).toHaveBeenCalled()
    expect(sdkRequestPasswordEmailToken).toHaveBeenCalledWith('a@b.com', 'auto-secret', 1)
    expect(result.client_secret).toBe('auto-secret')
  })

  it('wraps SDK failure with failure label and does not replay HTTP', async () => {
    mockGenerateClientSecret.mockReturnValue('failed-secret')
    sdkRequestPasswordEmailToken.mockRejectedValue(new Error('sdk network down'))

    await expect(requestPasswordEmailToken('a@b.com', 2)).rejects.toThrow('请求找回密码邮箱令牌失败: sdk network down')
    expect(mockCreateTemporaryMatrixClient).toHaveBeenCalledTimes(1)
  })

  it('propagates Matrix standard error message', async () => {
    mockGenerateClientSecret.mockReturnValue('matrix-secret')
    sdkRequestPasswordEmailToken.mockRejectedValue(
      Object.assign(new Error('forbidden'), { errcode: 'M_FORBIDDEN', httpStatus: 403 })
    )

    await expect(requestPasswordEmailToken('a@b.com')).rejects.toThrow('请求找回密码邮箱令牌失败')
  })
})

describe('forgetPassword', () => {
  it('delegates to requestPasswordEmailToken with the same arguments', async () => {
    sdkRequestPasswordEmailToken.mockResolvedValue({ sid: 'sid-4' })

    const result = await forgetPassword('a@b.com', 3, 'delegated-secret')

    expect(sdkRequestPasswordEmailToken).toHaveBeenCalledWith('a@b.com', 'delegated-secret', 3)
    expect(result.client_secret).toBe('delegated-secret')
  })
})

describe('resetPassword', () => {
  it('calls SDK setPassword directly when no auth is built', async () => {
    mockBuildResetPasswordAuth.mockReturnValue(undefined)
    sdkSetPassword.mockResolvedValue({ success: true })

    const result = await resetPassword('new-pass', undefined, undefined, undefined, 'secret')

    expect(sdkSetPassword).toHaveBeenCalledWith(undefined, 'new-pass')
    expect(result).toEqual({ success: true })
  })

  it('resets password via SDK when an auth object is built', async () => {
    const auth = { type: 'm.login.recaptcha', session: 's', token: 't' }
    mockBuildResetPasswordAuth.mockReturnValue(auth)
    sdkSetPassword.mockResolvedValue({ ok: true })

    const result = await resetPassword('new-pass', 's', 'm.login.recaptcha', 't')

    expect(sdkSetPassword).toHaveBeenCalledWith(auth, 'new-pass')
    expect(result).toEqual({ ok: true })
  })

  it('wraps SDK failure with failure label and does not replay HTTP', async () => {
    const auth = { type: 'm.login.recaptcha', session: 's', token: 't' }
    mockBuildResetPasswordAuth.mockReturnValue(auth)
    sdkSetPassword.mockRejectedValue(new Error('sdk down'))

    await expect(resetPassword('new-pass', 's', 'm.login.recaptcha', 't', 'secret')).rejects.toThrow(
      '重置密码失败: sdk down'
    )
  })

  it('wraps Matrix standard error from SDK setPassword', async () => {
    const auth = { type: 'm.login.recaptcha', session: 's', token: 't' }
    mockBuildResetPasswordAuth.mockReturnValue(auth)
    sdkSetPassword.mockRejectedValue(
      Object.assign(new Error('rate limited'), { errcode: 'M_LIMIT_EXCEEDED', httpStatus: 429 })
    )

    await expect(resetPassword('new-pass', 's', 'm.login.recaptcha', 't')).rejects.toThrow('重置密码失败')
  })
})
