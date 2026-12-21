import type { AuthDict } from '../sdk'
import { logger, normalizeSdkMatrixError } from './authErrors'
import {
  buildResetPasswordAuth,
  createTemporaryMatrixClient,
  generateClientSecret,
  type MatrixRequestedEmailTokenResult,
  type PasswordResetResponse,
  withClientSecret
} from './authHelpers'

/** 请求密码重置邮箱令牌
 */
export async function requestPasswordEmailToken(
  email: string,
  sendAttempt: number = 1,
  clientSecret?: string
): Promise<MatrixRequestedEmailTokenResult> {
  const resolvedClientSecret = clientSecret || generateClientSecret()
  try {
    const result = await createTemporaryMatrixClient().requestPasswordEmailToken(
      email,
      resolvedClientSecret,
      sendAttempt
    )
    return withClientSecret(result, resolvedClientSecret)
  } catch (err) {
    logger.warn(`请求找回密码邮箱令牌失败: ${err instanceof Error ? err.message : String(err)}`)
    throw normalizeSdkMatrixError(err, '请求找回密码邮箱令牌失败')
  }
}

/** 发起忘记密码流程
 */
export async function forgetPassword(
  email: string,
  sendAttempt: number = 1,
  clientSecret?: string
): Promise<MatrixRequestedEmailTokenResult> {
  return requestPasswordEmailToken(email, sendAttempt, clientSecret)
}

/** 重置密码
 */
export async function resetPassword(
  newPassword: string,
  authSession?: string,
  authType?: string,
  authToken?: string,
  clientSecret?: string
): Promise<PasswordResetResponse> {
  const auth = buildResetPasswordAuth(authSession, authType, authToken, clientSecret)

  try {
    return await createTemporaryMatrixClient().setPassword(auth as AuthDict, newPassword)
  } catch (err) {
    logger.warn(`重置密码失败: ${err instanceof Error ? err.message : String(err)}`)
    throw normalizeSdkMatrixError(err, '重置密码失败')
  }
}
