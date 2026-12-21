import { describe, expect, it, vi } from 'vitest'
import type { MatrixEmailTokenResult } from '../authHelpers'
import { buildRegisterAuth, buildResetPasswordAuth, generateClientSecret, withClientSecret } from '../authHelpers'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('@/services/backend/config', () => ({
  resolveMatrixRuntimeEndpointConfig: () => ({
    homeserverUrl: 'https://matrix.example.com/',
    identityServerUrl: 'https://matrix.example.com/'
  })
}))

vi.mock('@/services/matrix/network/runtimeFetch', () => ({
  getRuntimeAwareFetch: vi.fn(),
  getRuntimeAwareFetchFn: vi.fn()
}))

// 部分 mock：只替换 createClient，其余导出（尤其 `SDK_CONTRACT_ROUTE_TABLES`，
// `paths/sdk-paths.ts` 在模块加载期就会读取）必须保留真实实现。
// 旧写法 `() => ({ createClient: vi.fn() })` 会把该导出抹掉，报
// "No SDK_CONTRACT_ROUTE_TABLES export is defined on the mock"。
vi.mock('@/services/matrix/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/matrix/sdk')>()),
  createClient: vi.fn()
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getClient: vi.fn(),
    login: vi.fn()
  }
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

describe('buildRegisterAuth', () => {
  it('returns m.login.email.identity auth with threepid_creds for email registration', () => {
    const result = buildRegisterAuth('session-123', 'm.login.email.identity', 'token-abc', 'secret-xyz')
    expect(result).toEqual({
      type: 'm.login.email.identity',
      threepid_creds: {
        sid: 'session-123',
        client_secret: 'secret-xyz'
      }
    })
  })

  it('uses authToken as client_secret fallback when clientSecret is absent', () => {
    const result = buildRegisterAuth('session-123', 'm.login.email.identity', 'token-abc')
    expect(result).toEqual({
      type: 'm.login.email.identity',
      threepid_creds: {
        sid: 'session-123',
        client_secret: 'token-abc'
      }
    })
  })

  it('returns session-based auth for non-email auth types', () => {
    const result = buildRegisterAuth('session-456', 'm.login.recaptcha', 'captcha-token')
    expect(result).toEqual({
      session: 'session-456',
      type: 'm.login.recaptcha',
      token: 'captcha-token'
    })
  })

  it('returns m.login.dummy when session and authType are absent (synapse-rust single-step)', () => {
    const result = buildRegisterAuth()
    expect(result).toEqual({ type: 'm.login.dummy' })
  })

  it('returns m.login.dummy when only session is absent', () => {
    const result = buildRegisterAuth(undefined, 'm.login.recaptcha', 'token')
    expect(result).toEqual({ type: 'm.login.dummy' })
  })

  it('returns m.login.dummy when only authType is absent', () => {
    const result = buildRegisterAuth('session-789')
    expect(result).toEqual({ type: 'm.login.dummy' })
  })
})

describe('buildResetPasswordAuth', () => {
  it('returns email.identity auth for password reset via email', () => {
    const result = buildResetPasswordAuth('reset-session', 'm.login.email.identity', 'token', 'secret')
    expect(result).toEqual({
      type: 'm.login.email.identity',
      threepid_creds: {
        sid: 'reset-session',
        client_secret: 'secret'
      }
    })
  })

  it('uses authToken as client_secret fallback', () => {
    const result = buildResetPasswordAuth('reset-session', 'm.login.email.identity', 'fallback-token')
    expect(result).toEqual({
      type: 'm.login.email.identity',
      threepid_creds: {
        sid: 'reset-session',
        client_secret: 'fallback-token'
      }
    })
  })

  it('returns session-based auth for non-email types', () => {
    const result = buildResetPasswordAuth('reset-session', 'm.login.recaptcha', 'captcha')
    expect(result).toEqual({
      session: 'reset-session',
      type: 'm.login.recaptcha',
      token: 'captcha'
    })
  })

  it('returns undefined when both session and authType are absent', () => {
    expect(buildResetPasswordAuth()).toBeUndefined()
    expect(buildResetPasswordAuth(undefined, undefined, 'token')).toBeUndefined()
  })
})

describe('withClientSecret', () => {
  it('adds client_secret to an email token result', () => {
    const input: MatrixEmailTokenResult = {
      sid: 'sid-123',
      submit_url: 'https://matrix.org/submit',
      expires_in: 3600
    }
    const result = withClientSecret(input, 'my-secret')
    expect(result).toEqual({
      sid: 'sid-123',
      submit_url: 'https://matrix.org/submit',
      expires_in: 3600,
      client_secret: 'my-secret'
    })
  })

  it('does not mutate the original object', () => {
    const input: MatrixEmailTokenResult = { sid: 'sid-456' }
    const result = withClientSecret(input, 'secret')
    expect(input).toEqual({ sid: 'sid-456' })
    expect(result.client_secret).toBe('secret')
  })
})

describe('generateClientSecret', () => {
  it('generates a 43-character string', () => {
    const secret = generateClientSecret()
    expect(secret).toHaveLength(43)
  })

  it('generates different values on successive calls', () => {
    const s1 = generateClientSecret()
    const s2 = generateClientSecret()
    expect(s1).not.toBe(s2)
  })

  it('only contains alphanumeric characters', () => {
    for (let i = 0; i < 10; i++) {
      const secret = generateClientSecret()
      expect(secret).toMatch(/^[A-Za-z0-9]+$/)
    }
  })
})
