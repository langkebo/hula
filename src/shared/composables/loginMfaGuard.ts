/**
 * 登录错误判定辅助：区分管理员 MFA 挑战与普通凭据错误。
 */

/**
 * 是否命中管理员 MFA 挑战。
 *
 * synapse-rust 开启 ADMIN_MFA_REQUIRED 后，缺失/错误验证码统一返回 403，
 * 服务端文案包含「MFA code」；据此区分「密码错误」与「需要动态验证码」。
 */
export const isMfaChallengeError = (err: { message?: string; errcode?: string; httpStatus?: number }): boolean => {
  if (err.httpStatus !== 403) return false
  return /mfa/i.test(err.message ?? '')
}
