import type { MatrixClient } from 'matrix-js-sdk'
import { HttpResponse, http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMswServer } from '@/../tests/msw'
import { MatrixAuthService } from '../MatrixAuthService'

const TEST_BASE_URL = 'https://matrix.test'

setupMswServer(
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/login`, () => {
    return HttpResponse.json({
      user_id: '@test:matrix.org',
      access_token: 'token123',
      device_id: 'device123'
    })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/register`, () => {
    return HttpResponse.json({
      user_id: '@newuser:matrix.org'
    })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/register/email/requestToken`, () => {
    return HttpResponse.json({
      sid: 'session-id-123',
      submit_url: 'https://matrix.org/submit',
      expires_in: 3600
    })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/account/password/email/requestToken`, () => {
    return HttpResponse.json({
      sid: 'reset-session-id-123'
    })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/account/password`, () => {
    return HttpResponse.json({ success: true })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/account/password/email/submitToken`, () => {
    return HttpResponse.json({ success: true })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/register/email/submitToken`, () => {
    return HttpResponse.json({ success: true })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/register/captcha/send`, () => {
    return HttpResponse.json({
      captcha_id: 'captcha-id-123',
      expires_in: 300,
      captcha_type: 'email'
    })
  })
)

const { mockSdk, loggerSpy } = vi.hoisted(() => ({
  mockSdk: {
    createClient: vi.fn()
  },
  loggerSpy: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => loggerSpy
}))

vi.mock('matrix-js-sdk', () => ({
  ...mockSdk,
  default: mockSdk
}))

vi.mock('@/services/backend/config', () => ({
  resolveMatrixRuntimeEndpointConfig: () => ({
    homeserverUrl: TEST_BASE_URL,
    identityServerUrl: TEST_BASE_URL
  })
}))

import * as sdk from 'matrix-js-sdk'
import { matrixClientService } from '../../MatrixClientService'
import { makeClientLoginResult } from './fixtures/session'

describe('MatrixAuthService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    vi.spyOn(matrixClientService, 'getHomeserverUrl').mockReturnValue(TEST_BASE_URL)
    vi.spyOn(matrixClientService, 'login')
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  describe('MatrixAuthService class', () => {
    describe('generateClientSecret', () => {
      it('should generate 43 character string', () => {
        const secret1 = (MatrixAuthService as unknown as { generateClientSecret: () => string }).generateClientSecret()
        const secret2 = (MatrixAuthService as unknown as { generateClientSecret: () => string }).generateClientSecret()

        expect(secret1.length).toBe(43)
        expect(secret2.length).toBe(43)
        expect(secret1).not.toBe(secret2)
      })
    })

    describe('login', () => {
      it('should prefer sdk login request when client is not initialized', async () => {
        const loginRequest = vi.fn().mockResolvedValue({
          user_id: '@test:matrix.org',
          access_token: 'token123',
          device_id: 'device123'
        })

        vi.mocked(sdk.createClient).mockReturnValue({
          loginRequest
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.login('testuser', 'password123', 'device-id', 'Device Name')

        expect(loginRequest).toHaveBeenCalledWith({
          type: 'm.login.password',
          user: 'testuser',
          password: 'password123',
          device_id: 'device-id',
          initial_display_name: 'Device Name'
        })
        expect(result).toEqual({
          user_id: '@test:matrix.org',
          access_token: 'token123',
          device_id: 'device123'
        })
      })

      it('should surface sdk login matrix error without falling back to homeserver', async () => {
        const loginRequest = vi.fn().mockRejectedValue(
          Object.assign(new Error('Invalid username or password'), {
            errcode: 'M_FORBIDDEN',
            error: 'Invalid username or password',
            httpStatus: 403
          })
        )

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          loginRequest
        } as unknown as sdk.MatrixClient)

        await expect(MatrixAuthService.login('testuser', 'wrongpassword')).rejects.toThrow(
          '登录失败 (403): Invalid username or password [M_FORBIDDEN] (认证信息无效或当前操作无权限)'
        )
      })

      it('should surface sdk runtime error without HTTP replay', async () => {
        const loginRequest = vi.fn().mockRejectedValue(new Error('sdk bootstrap failed'))
        vi.spyOn(sdk, 'createClient').mockReturnValue({
          loginRequest
        } as unknown as MatrixClient)

        await expect(MatrixAuthService.login('testuser', 'password123', 'device-id', 'Device Name')).rejects.toThrow(
          '登录失败: sdk bootstrap failed'
        )
      })

      it('should keep using matrix client service when initialized', async () => {
        vi.mocked(matrixClientService.getClient).mockReturnValue({} as unknown as MatrixClient)
        vi.mocked(matrixClientService.login).mockResolvedValueOnce(
          makeClientLoginResult({
            userId: '@test:matrix.org',
            accessToken: 'token123',
            deviceId: 'device123'
          })
        )

        const result = await MatrixAuthService.login('testuser', 'password123', 'device-id', 'Device Name')

        expect(result).toEqual({
          user_id: '@test:matrix.org',
          access_token: 'token123',
          device_id: 'device123'
        })
      })

      it('should call sdk loginRequest with correct parameters', async () => {
        const loginRequest = vi.fn().mockResolvedValue({
          user_id: '@test:matrix.org',
          access_token: 'token123',
          device_id: 'device123'
        })
        vi.mocked(sdk.createClient).mockReturnValue({
          loginRequest
        } as unknown as MatrixClient)

        const result = await MatrixAuthService.login('testuser', 'password123', 'device-id', 'Device Name')

        expect(loginRequest).toHaveBeenCalledWith({
          type: 'm.login.password',
          user: 'testuser',
          password: 'password123',
          device_id: 'device-id',
          initial_display_name: 'Device Name'
        })
        expect(result).toEqual({
          user_id: '@test:matrix.org',
          access_token: 'token123',
          device_id: 'device123'
        })
      })
    })

    describe('register', () => {
      it('should prefer sdk register request when available', async () => {
        const registerRequest = vi.fn().mockResolvedValue({
          user_id: '@newuser:matrix.org',
          access_token: 'token123'
        })

        vi.mocked(sdk.createClient).mockReturnValue({
          registerRequest
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.register('newuser', 'password123')

        expect(registerRequest).toHaveBeenCalledWith({
          type: 'm.login.dummy',
          session: undefined,
          username: 'newuser',
          password: 'password123',
          initial_device_display_name: 'Tjg Desktop',
          auth: { type: 'm.login.dummy' }
        })
        expect(result).toEqual({
          user_id: '@newuser:matrix.org',
          access_token: 'token123'
        })
      })

      it('should surface sdk register matrix error without falling back to homeserver', async () => {
        const registerRequest = vi.fn().mockRejectedValue(
          Object.assign(new Error('User ID already taken'), {
            errcode: 'M_USER_IN_USE',
            error: 'User ID already taken',
            httpStatus: 400
          })
        )

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          registerRequest
        } as unknown as sdk.MatrixClient)

        await expect(MatrixAuthService.register('newuser', 'password123')).rejects.toThrow(
          '注册失败 (400): User ID already taken [M_USER_IN_USE] (用户名已被占用)'
        )
      })

      it('should surface sdk runtime error without HTTP replay', async () => {
        const registerRequest = vi.fn().mockRejectedValue(new Error('sdk bootstrap failed'))
        vi.spyOn(sdk, 'createClient').mockReturnValue({
          registerRequest
        } as unknown as MatrixClient)

        await expect(MatrixAuthService.register('newuser', 'password123')).rejects.toThrow(
          '注册失败: sdk bootstrap failed'
        )
      })

      it('should call sdk registerRequest with correct parameters', async () => {
        const registerRequest = vi.fn().mockResolvedValue({
          user_id: '@newuser:matrix.org'
        })
        vi.mocked(sdk.createClient).mockReturnValue({
          registerRequest
        } as unknown as MatrixClient)

        const result = await MatrixAuthService.register('newuser', 'password123')

        expect(registerRequest).toHaveBeenCalledWith({
          type: 'm.login.dummy',
          username: 'newuser',
          password: 'password123',
          initial_device_display_name: 'Tjg Desktop',
          auth: { type: 'm.login.dummy' }
        })
        expect(result).toEqual({
          user_id: '@newuser:matrix.org'
        })
      })
    })

    describe('requestEmailToken', () => {
      it('should prefer sdk register email token request when available', async () => {
        const requestRegisterEmailToken = vi.fn().mockResolvedValue({
          sid: 'sdk-session-id-123',
          submit_url: 'https://matrix.org/submit'
        })

        vi.mocked(sdk.createClient).mockReturnValue({
          requestRegisterEmailToken
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.requestEmailToken('test@example.com', 2, 'secret123')

        expect(requestRegisterEmailToken).toHaveBeenCalledWith('test@example.com', 'secret123', 2)
        expect(result).toEqual({
          sid: 'sdk-session-id-123',
          submit_url: 'https://matrix.org/submit',
          client_secret: 'secret123'
        })
      })

      it('should request email token through sdk', async () => {
        const requestRegisterEmailToken = vi.fn().mockResolvedValue({
          sid: 'session-id-123',
          submit_url: 'https://matrix.org/submit',
          expires_in: 3600
        })
        vi.mocked(sdk.createClient).mockReturnValue({
          requestRegisterEmailToken
        } as unknown as MatrixClient)

        const result = await MatrixAuthService.requestEmailToken('test@example.com')

        expect(requestRegisterEmailToken).toHaveBeenCalledWith('test@example.com', expect.any(String), 1)
        expect(result).toMatchObject({
          sid: 'session-id-123',
          submit_url: 'https://matrix.org/submit',
          expires_in: 3600
        })
        expect(result.client_secret).toHaveLength(43)
      })

      it('should surface sdk matrix error without falling back to homeserver', async () => {
        const requestRegisterEmailToken = vi.fn().mockRejectedValue(
          Object.assign(new Error('Email already used'), {
            errcode: 'M_THREEPID_IN_USE',
            error: 'Email already used',
            httpStatus: 400
          })
        )

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          requestRegisterEmailToken
        } as unknown as sdk.MatrixClient)

        await expect(MatrixAuthService.requestEmailToken('test@example.com', 1, 'secret123')).rejects.toThrow(
          '请求邮箱令牌失败 (400): Email already used [M_THREEPID_IN_USE] (邮箱已被使用)'
        )
      })

      it('should accept custom sendAttempt', async () => {
        const requestRegisterEmailToken = vi.fn().mockResolvedValue({ sid: 'session-id-123' })
        vi.mocked(sdk.createClient).mockReturnValue({
          requestRegisterEmailToken
        } as unknown as MatrixClient)

        await MatrixAuthService.requestEmailToken('test@example.com', 3)

        expect(requestRegisterEmailToken).toHaveBeenCalledWith('test@example.com', expect.any(String), 3)
      })

      it('should request password reset email token through sdk', async () => {
        const requestPasswordEmailToken = vi.fn().mockResolvedValue({
          sid: 'reset-session-id-123',
          expires_in: 3600
        })
        vi.mocked(sdk.createClient).mockReturnValue({
          requestPasswordEmailToken
        } as unknown as MatrixClient)

        const result = await MatrixAuthService.requestPasswordEmailToken('test@example.com', 1, 'secret123')

        expect(requestPasswordEmailToken).toHaveBeenCalledWith('test@example.com', 'secret123', 1)
        expect(result).toEqual({
          sid: 'reset-session-id-123',
          expires_in: 3600,
          client_secret: 'secret123'
        })
      })

      it('should prefer sdk password reset email token request when available', async () => {
        const requestPasswordEmailToken = vi.fn().mockResolvedValue({
          sid: 'sdk-reset-session-id-123',
          submit_url: 'https://matrix.org/password-reset'
        })

        vi.mocked(sdk.createClient).mockReturnValue({
          requestPasswordEmailToken
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.requestPasswordEmailToken('test@example.com', 3, 'secret123')

        expect(requestPasswordEmailToken).toHaveBeenCalledWith('test@example.com', 'secret123', 3)
        expect(result).toEqual({
          sid: 'sdk-reset-session-id-123',
          submit_url: 'https://matrix.org/password-reset',
          client_secret: 'secret123'
        })
      })

      it('should surface sdk password token runtime error without HTTP replay', async () => {
        const requestPasswordEmailToken = vi.fn().mockRejectedValue(new Error('temporary sdk init failure'))
        vi.mocked(sdk.createClient).mockReturnValue({
          requestPasswordEmailToken
        } as unknown as sdk.MatrixClient)

        await expect(MatrixAuthService.requestPasswordEmailToken('test@example.com', 1, 'secret123')).rejects.toThrow(
          '请求找回密码邮箱令牌失败: temporary sdk init failure'
        )
      })
    })

    describe('sendCaptcha', () => {
      it('should delegate captcha sending to the SDK CaptchaManager', async () => {
        const sendCaptcha = vi.fn().mockResolvedValue({
          captcha_id: 'captcha-id-123',
          expires_in: 300,
          captcha_type: 'email'
        })
        vi.mocked(sdk.createClient).mockReturnValue({
          getCaptchaManager: () => ({ sendCaptcha })
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.sendCaptcha('email', 'user@example.com')

        expect(sendCaptcha).toHaveBeenCalledWith('email', 'user@example.com', undefined)
        expect(result).toEqual({
          captchaId: 'captcha-id-123',
          expiresIn: 300,
          captchaType: 'email'
        })
      })
    })

    describe('forgetPassword', () => {
      it('should prefer sdk password reset flow through service wrapper', async () => {
        const requestPasswordEmailToken = vi.fn().mockResolvedValue({
          sid: 'sdk-reset-session-id-123'
        })

        vi.mocked(sdk.createClient).mockReturnValue({
          requestPasswordEmailToken
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.forgetPassword('test@example.com', 2, 'secret123')

        expect(requestPasswordEmailToken).toHaveBeenCalledWith('test@example.com', 'secret123', 2)
        expect(result).toEqual({
          sid: 'sdk-reset-session-id-123',
          client_secret: 'secret123'
        })
      })

      it('should surface sdk forget password runtime error without HTTP replay', async () => {
        const requestPasswordEmailToken = vi.fn().mockRejectedValue(new Error('sdk bootstrap failed'))
        vi.mocked(matrixClientService.getClient).mockReturnValue(null)
        vi.spyOn(sdk, 'createClient').mockReturnValue({
          requestPasswordEmailToken
        } as unknown as sdk.MatrixClient)

        await expect(MatrixAuthService.forgetPassword('test@example.com', 1, 'secret123')).rejects.toThrow(
          '请求找回密码邮箱令牌失败: sdk bootstrap failed'
        )
      })
    })

    describe('resetPassword', () => {
      it('should prefer sdk setPassword when auth is provided', async () => {
        const setPassword = vi.fn().mockResolvedValue({
          success: true
        })

        vi.mocked(sdk.createClient).mockReturnValue({
          setPassword
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.resetPassword(
          'newPassword123',
          'sid123',
          'm.login.email.identity',
          undefined,
          'secret123'
        )

        expect(setPassword).toHaveBeenCalledWith(
          {
            type: 'm.login.email.identity',
            threepid_creds: {
              sid: 'sid123',
              client_secret: 'secret123'
            }
          },
          'newPassword123'
        )
        expect(result).toEqual({ success: true })
      })

      it('should surface sdk setPassword matrix error without falling back to homeserver', async () => {
        const setPassword = vi.fn().mockRejectedValue(
          Object.assign(new Error('Session not found'), {
            errcode: 'M_SESSION_NOT_FOUND',
            error: 'Session not found',
            httpStatus: 400
          })
        )

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          setPassword
        } as unknown as sdk.MatrixClient)

        await expect(
          MatrixAuthService.resetPassword('newPassword123', 'sid123', 'm.login.email.identity', undefined, 'secret123')
        ).rejects.toThrow('重置密码失败 (400): Session not found [M_SESSION_NOT_FOUND] (验证会话不存在或已失效)')
      })

      it('should surface sdk reset password runtime error without HTTP replay', async () => {
        const setPassword = vi.fn().mockRejectedValue(new Error('sdk bootstrap failed'))
        vi.spyOn(sdk, 'createClient').mockReturnValue({
          setPassword
        } as unknown as MatrixClient)

        await expect(
          MatrixAuthService.resetPassword('newPassword123', 'sid123', 'm.login.email.identity', undefined, 'secret123')
        ).rejects.toThrow('重置密码失败: sdk bootstrap failed')
      })

      it('should request password update through sdk setPassword', async () => {
        const setPassword = vi.fn().mockResolvedValue({ success: true })
        vi.mocked(sdk.createClient).mockReturnValue({
          setPassword
        } as unknown as MatrixClient)

        const result = await MatrixAuthService.resetPassword(
          'newPassword123',
          'session123',
          'm.login.password',
          'token123'
        )

        expect(setPassword).toHaveBeenCalledWith(
          {
            session: 'session123',
            type: 'm.login.password',
            token: 'token123'
          },
          'newPassword123'
        )
        expect(result).toEqual({ success: true })
      })

      it('should send threepid creds when reset password uses email identity auth', async () => {
        const setPassword = vi.fn().mockResolvedValue({})
        vi.spyOn(sdk, 'createClient').mockReturnValue({
          setPassword
        } as unknown as MatrixClient)

        await MatrixAuthService.resetPassword(
          'newPassword123',
          'sid123',
          'm.login.email.identity',
          undefined,
          'secret123'
        )

        expect(setPassword).toHaveBeenCalledWith(
          {
            type: 'm.login.email.identity',
            threepid_creds: {
              sid: 'sid123',
              client_secret: 'secret123'
            }
          },
          'newPassword123'
        )
      })

      it('should work without auth session', async () => {
        const setPassword = vi.fn().mockResolvedValue({})
        vi.mocked(sdk.createClient).mockReturnValue({
          setPassword
        } as unknown as MatrixClient)

        await MatrixAuthService.resetPassword('newPassword123')

        expect(setPassword).toHaveBeenCalledWith(undefined, 'newPassword123')
      })
    })

    describe('submitEmailToken', () => {
      it('should prefer sdk email token submission when available', async () => {
        const submitEmailToken = vi.fn().mockResolvedValue({
          success: true
        })

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          getAccountManager: () => ({
            submitEmailToken
          })
        } as unknown as sdk.MatrixClient)

        const result = await MatrixAuthService.submitEmailToken('code123', 'secret123', 'sid123')

        expect(submitEmailToken).toHaveBeenCalledWith('sid123', 'secret123', 'code123', 'register')
        expect(result).toEqual({
          success: true
        })
      })

      it('should submit password reset token through the SDK `password` scope', async () => {
        const submitEmailToken = vi.fn().mockResolvedValue({ success: true })

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          getAccountManager: () => ({
            submitEmailToken
          })
        } as unknown as MatrixClient)

        const result = await MatrixAuthService.submitEmailToken('code123', 'secret123', 'sid123', 'password_reset')

        // 回归守卫：`password_reset` 必须映射到 SDK 的 `password` scope
        // （后端 `POST /account/password/email/submitToken`），而不是 Tjg 自建路径。
        expect(submitEmailToken).toHaveBeenCalledWith('sid123', 'secret123', 'code123', 'password')
        expect(result).toEqual({ success: true })
      })

      it('should surface sdk submit token matrix error without falling back to homeserver', async () => {
        const submitEmailToken = vi.fn().mockRejectedValue(
          Object.assign(new Error('Token expired'), {
            errcode: 'M_TOKEN_EXPIRED',
            error: 'Token expired',
            httpStatus: 400
          })
        )

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          getAccountManager: () => ({
            submitEmailToken
          })
        } as unknown as MatrixClient)

        await expect(MatrixAuthService.submitEmailToken('code123', 'secret123', 'sid123')).rejects.toThrow(
          '提交邮箱令牌失败 (400): Token expired [M_TOKEN_EXPIRED] (验证码已过期)'
        )
      })

      it('should surface SDK runtime errors without an HTTP fallback（单一 SDK 路径）', async () => {
        const submitEmailToken = vi.fn().mockRejectedValue(new Error('sdk bootstrap failed'))

        vi.spyOn(sdk, 'createClient').mockReturnValue({
          getAccountManager: () => ({
            submitEmailToken
          })
        } as unknown as MatrixClient)

        // 回归守卫：SDK 的 `submitEmailToken(..., scope)` 已覆盖三种 scope，
        // Tjg 的 `matrixSubmitEmailToken` HTTP 回退（重复实现）已删除 ⇒ 运行时错误直接抛出。
        await expect(MatrixAuthService.submitEmailToken('code123', 'secret123', 'sid123')).rejects.toThrow(
          '提交邮箱令牌失败: sdk bootstrap failed'
        )
      })
    })

    describe('logoutAll', () => {
      it('logoutAll 委托 AccountManager.logoutAll', async () => {
        const logoutAllMock = vi.fn().mockResolvedValue(undefined)
        const client = {
          getAccountManager: () => ({ logoutAll: logoutAllMock })
        }
        vi.mocked(matrixClientService.getClient).mockReturnValue(client as never)

        await MatrixAuthService.logoutAll()

        expect(logoutAllMock).toHaveBeenCalledWith()
      })
    })

    describe('guest account', () => {
      describe('getGuestSupport', () => {
        it('returns true when the guest info endpoint responds', async () => {
          const getGuestInfoFromServer = vi.fn().mockResolvedValue({ user_id: '@guest:matrix.org' })
          vi.mocked(sdk.createClient).mockReturnValue({
            getGuestManager: () => ({ getGuestInfoFromServer })
          } as unknown as MatrixClient)

          await expect(MatrixAuthService.getGuestSupport()).resolves.toBe(true)
          expect(getGuestInfoFromServer).toHaveBeenCalledTimes(1)
        })

        it('returns true when the endpoint rejects with a missing token error', async () => {
          const getGuestInfoFromServer = vi.fn().mockRejectedValue(
            Object.assign(new Error('Missing access token'), {
              errcode: 'M_MISSING_TOKEN',
              httpStatus: 401
            })
          )
          vi.mocked(sdk.createClient).mockReturnValue({
            getGuestManager: () => ({ getGuestInfoFromServer })
          } as unknown as MatrixClient)

          await expect(MatrixAuthService.getGuestSupport()).resolves.toBe(true)
        })

        it('returns false when the homeserver does not implement the endpoint', async () => {
          const getGuestInfoFromServer = vi.fn().mockRejectedValue(
            Object.assign(new Error('Unrecognized request'), {
              errcode: 'M_UNRECOGNIZED',
              httpStatus: 404
            })
          )
          vi.mocked(sdk.createClient).mockReturnValue({
            getGuestManager: () => ({ getGuestInfoFromServer })
          } as unknown as MatrixClient)

          await expect(MatrixAuthService.getGuestSupport()).resolves.toBe(false)
        })

        it('returns false when the SDK does not expose a guest manager', async () => {
          vi.mocked(sdk.createClient).mockReturnValue({} as unknown as MatrixClient)

          await expect(MatrixAuthService.getGuestSupport()).resolves.toBe(false)
        })

        it('returns false on unexpected failures and logs the reason', async () => {
          const getGuestInfoFromServer = vi.fn().mockRejectedValue(new Error('network down'))
          vi.mocked(sdk.createClient).mockReturnValue({
            getGuestManager: () => ({ getGuestInfoFromServer })
          } as unknown as MatrixClient)

          await expect(MatrixAuthService.getGuestSupport()).resolves.toBe(false)
          expect(loggerSpy.info).toHaveBeenCalledWith(expect.stringContaining('访客能力探测失败'))
        })
      })

      describe('upgradeGuestAccount', () => {
        it('switches the client credentials to the upgraded account', async () => {
          const upgradeGuestAccountOnServer = vi.fn().mockResolvedValue({
            success: true,
            user_id: '@alice:matrix.org',
            access_token: 'new-token'
          })
          const setAccessToken = vi.fn()
          const setGuest = vi.fn()
          const credentials = { userId: '@guest:matrix.org' }
          vi.mocked(matrixClientService.getClient).mockReturnValue({
            getGuestManager: () => ({ upgradeGuestAccountOnServer }),
            setAccessToken,
            setGuest,
            credentials
          } as unknown as MatrixClient)

          const result = await MatrixAuthService.upgradeGuestAccount('alice', 'secret')

          expect(upgradeGuestAccountOnServer).toHaveBeenCalledWith({ username: 'alice', password: 'secret' })
          expect(setAccessToken).toHaveBeenCalledWith('new-token')
          expect(setGuest).toHaveBeenCalledWith(false)
          expect(credentials.userId).toBe('@alice:matrix.org')
          expect(result).toEqual({ userId: '@alice:matrix.org', accessToken: 'new-token' })
        })

        it('throws when the homeserver reports an unsuccessful upgrade', async () => {
          const upgradeGuestAccountOnServer = vi.fn().mockResolvedValue({ success: false })
          vi.mocked(matrixClientService.getClient).mockReturnValue({
            getGuestManager: () => ({ upgradeGuestAccountOnServer })
          } as unknown as MatrixClient)

          await expect(MatrixAuthService.upgradeGuestAccount('alice', 'secret')).rejects.toThrow(
            '访客账号升级失败，请稍后重试'
          )
        })

        it('throws when the client is not initialized', async () => {
          vi.mocked(matrixClientService.getClient).mockReturnValue(null)

          await expect(MatrixAuthService.upgradeGuestAccount('alice', 'secret')).rejects.toThrow('客户端未初始化')
        })
      })
    })

    it('should show readable invalid email error from sdk', async () => {
      const requestRegisterEmailToken = vi.fn().mockRejectedValue(
        Object.assign(new Error('Invalid email'), {
          errcode: 'M_INVALID_EMAIL',
          error: 'Invalid email',
          httpStatus: 400
        })
      )
      vi.spyOn(sdk, 'createClient').mockReturnValue({
        requestRegisterEmailToken
      } as unknown as MatrixClient)

      await expect(MatrixAuthService.requestEmailToken('invalid-email', 1, 'secret123')).rejects.toThrow(
        '请求邮箱令牌失败 (400): Invalid email [M_INVALID_EMAIL] (邮箱格式无效)'
      )
    })
  })
})

describe('R-20: error logging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('logs a warning when fetchWellKnown throws and returns empty object', async () => {
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue({
      getHomeserverUrl: () => {
        throw new Error('homeserver url failed')
      }
    } as unknown as MatrixClient)

    const result = await MatrixAuthService.getWellKnown()

    expect(result).toEqual({})
    expect(loggerSpy.warn).toHaveBeenCalledTimes(1)
    expect(loggerSpy.warn).toHaveBeenCalledWith('fetchWellKnown failed:', expect.any(Error))
  })
})

describe('W-04 收口守卫：SSO 登录 URL 的单一真源', () => {
  it('MatrixAuthService 不再暴露 getSsoLoginUrl —— SSO 入口唯一收敛到 MatrixClientAuth.getSSOLoginUrl()', () => {
    // 2026-10-10 W-04 删除。旧实现自带裸调：
    //   GET /login/sso/redirect + `idp_id` 查询参数，并期望 JSON `{ redirect_url }`。
    // 三处都与后端不符：
    //   ① 后端 `SsoRedirectQuery`（synapse-web/src/routes/oidc/sso.rs:19）只认
    //      `redirectUrl` / `redirect_url`，**没有** `idp_id`；且**无** `deny_unknown_fields`
    //      ⇒ 传了不报错、被 serde **静默丢弃**（"看起来在选择 IdP，实际没生效"）。
    //      本后端的 IdP 选择靠**字面量路径段**（`/login/sso/redirect/{cas|saml}`），无查询参数落点。
    //   ② 处理器返回 `Result<Redirect, ApiError>`（sso.rs:111）⇒ **302**，不是 JSON
    //      ⇒ `result.redirect_url ?? ''` 恒为空串。
    //   ③ 它走 `authedRequestWithPath`（带认证），而这是**登录前**的端点，此时还没有
    //      access_token —— 该路径在实际登录场景根本不成立。
    // 保留它 = 同一功能两份实现，且其中一份是坏的（规范实现见
    // `MatrixClientAuth.getSSOLoginUrl`，走 SDK `client.getSsoLoginUrl`）。
    expect(Object.getOwnPropertyNames(MatrixAuthService)).not.toContain('getSsoLoginUrl')
  })

  it('MatrixAuthService.ts 不再裸调后端 HTTP（不 import authedRequestWithPath）', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    // 注意：不要用 `new URL(..., import.meta.url)` —— 本机 CLI 的 fs shim 不接受 `file:`
    // URL 作为 readFileSync 入参（`TypeError: The URL must be of scheme file`）。
    const src = readFileSync(resolve(process.cwd(), 'src/services/matrix/auth/MatrixAuthService.ts'), 'utf8')
    expect(src).not.toContain('authedRequestWithPath')
  })
})
