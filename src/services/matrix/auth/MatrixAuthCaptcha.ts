import { useI18nGlobal } from '@/services/i18n'
import { matrixClientService } from '../MatrixClientService'
import type { CaptchaStatusResponse } from '../sdk'
import { normalizeSdkMatrixError } from './authErrors'
import { createTemporaryMatrixClient } from './authHelpers'

export interface CaptchaSendResult {
  captchaId: string
  expiresIn: number
  captchaType: string
}

export interface CaptchaVerifyResult {
  success: boolean
}

export interface CaptchaStatusResult {
  captchaId: string
  captchaType: string
  target: string
  status: string
  attemptCount: number
  maxAttempts: number
  expiresAt: number
  createdAt: number
  verified: boolean
}

function isVerificationServiceUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const matrixErr = err as Error & { errcode?: unknown; httpStatus?: unknown }
  if (matrixErr.httpStatus === 422 || matrixErr.errcode === 'M_UNKNOWN') {
    return true
  }
  return err.message.includes('422') || err.message.includes('M_UNKNOWN')
}

/** 发送验证码
 */
export async function sendCaptcha(
  captchaType: string,
  target: string,
  templateName?: string
): Promise<CaptchaSendResult> {
  try {
    const result = await createTemporaryMatrixClient()
      .getCaptchaManager()
      .sendCaptcha(captchaType, target, templateName)
    return {
      captchaId: result.captcha_id,
      expiresIn: result.expires_in,
      captchaType: result.captcha_type
    }
  } catch (err) {
    if (isVerificationServiceUnavailable(err)) {
      throw new Error(useI18nGlobal().t('matrix_error.auth.verification_service_unavailable'))
    }
    throw normalizeSdkMatrixError(err, '获取验证码失败')
  }
}

/** 启动注册验证码会话
 */
export async function startRegistrationSession(): Promise<{
  session: string
  flows: Array<{ type: string; stages?: string[] }>
}> {
  try {
    const result = await createTemporaryMatrixClient().registerRequest({})
    const r = result as {
      session?: string
      flows?: Array<{ type: string; stages?: string[] }>
    }
    if (!r.session) {
      throw new Error(useI18nGlobal().t('matrix_error.auth.register_no_session'))
    }
    return { session: r.session, flows: r.flows ?? [] }
  } catch (err) {
    const matrixErr = err as {
      errcode?: string
      session?: string
      flows?: Array<{ type: string; stages?: string[] }>
    }
    if (matrixErr.session && matrixErr.flows) {
      return { session: matrixErr.session, flows: matrixErr.flows }
    }
    throw normalizeSdkMatrixError(err, '启动注册会话失败')
  }
}

/** 验证验证码
 */
export async function verifyCaptcha(captchaId: string, code: string): Promise<CaptchaVerifyResult> {
  try {
    const result = await createTemporaryMatrixClient().getCaptchaManager().verifyCaptcha(captchaId, code)
    return { success: result.verified }
  } catch (err) {
    throw normalizeSdkMatrixError(err, '验证验证码失败')
  }
}

/** 获取验证码状态
 */
export async function getCaptchaStatus(captchaId: string): Promise<CaptchaStatusResult> {
  let result: CaptchaStatusResponse
  try {
    result = await createTemporaryMatrixClient().getCaptchaManager().getCaptchaStatus(captchaId)
  } catch {
    throw new Error(useI18nGlobal().t('matrix_error.auth.query_code_status_failed'))
  }
  return {
    captchaId: result.captcha_id,
    captchaType: result.captcha_type,
    target: result.target,
    status: result.status,
    attemptCount: result.attempt_count,
    maxAttempts: result.max_attempts,
    expiresAt: result.expires_at,
    createdAt: result.created_at,
    verified: result.status === 'verified'
  }
}

/** 清理过期的验证码会话
 */
export async function cleanupExpiredCaptchas(): Promise<{ cleaned: number }> {
  const client = matrixClientService.getClient()
  if (!client) {
    throw new Error(useI18nGlobal().t('matrix_error.common.client_not_initialized'))
  }

  try {
    const result = await client.getCaptchaManager().deleteExpiredCaptchas()
    return { cleaned: result.cleaned_count ?? 0 }
  } catch (err) {
    throw normalizeSdkMatrixError(err, '清理过期验证码失败')
  }
}
