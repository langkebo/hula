import type { MatrixAuthService } from '@/services/matrix/auth/MatrixAuthService'

/**
 * 注册验证码域测试夹具。
 *
 * 类型取自 auth 服务层真实签名：
 * - `sendCaptcha` → `{ captchaId, expiresIn, captchaType }`（对应 SDK `CaptchaManager.sendCaptcha`）；
 * - `getCaptchaStatus` → `CaptchaStatusResult`（含 `status` / `attemptCount` / `verified` 等映射字段）；
 * - `startRegistrationSession` → `{ session, flows }`（失败分支也会带 flows 抛出）；
 * - `verifyCaptcha` → `{ success }`。
 */

export type RegisterSessionFixture = Awaited<ReturnType<typeof MatrixAuthService.startRegistrationSession>>

export type CaptchaSendFixture = Awaited<ReturnType<typeof MatrixAuthService.sendCaptcha>>

export type CaptchaStatusFixture = Awaited<ReturnType<typeof MatrixAuthService.getCaptchaStatus>>

export type CaptchaVerifyFixture = Awaited<ReturnType<typeof MatrixAuthService.verifyCaptcha>>

/** 生成验证码下发响应。 */
export function makeCaptchaSendResult(overrides: Partial<CaptchaSendFixture> = {}): CaptchaSendFixture {
  return {
    captchaId: 'captcha-id-001',
    expiresIn: 300,
    captchaType: 'email',
    ...overrides
  }
}

/** 生成验证码状态响应。 */
export function makeCaptchaStatusResult(overrides: Partial<CaptchaStatusFixture> = {}): CaptchaStatusFixture {
  const now = Date.now()
  return {
    captchaId: 'captcha-id-001',
    captchaType: 'email',
    target: 'user@example.com',
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 5,
    expiresAt: now + 300_000,
    createdAt: now,
    verified: false,
    ...overrides
  }
}

/** 生成注册会话响应，默认走 dummy 流程。 */
export function makeRegisterSession(overrides: Partial<RegisterSessionFixture> = {}): RegisterSessionFixture {
  return {
    session: 'reg-session-001',
    flows: [{ type: 'm.login.dummy' }],
    ...overrides
  }
}

/** 生成验证码校验响应，默认通过。 */
export function makeCaptchaVerify(overrides: Partial<CaptchaVerifyFixture> = {}): CaptchaVerifyFixture {
  return { success: true, ...overrides }
}
