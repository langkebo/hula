/**
 * Matrix 客户端认证登录结果与设备 ID 解析。
 *
 * 从 `MatrixClientAuth.ts` 拆出，保持服务文件聚焦于登录流程。
 */

import type { MatrixClientConfig } from '../MatrixConnectionManager'

/** 登录结果接口 */
export interface LoginResult {
  /** 是否成功 */
  success: boolean
  /** 用户 ID */
  userId?: string | undefined
  /** 设备 ID */
  deviceId?: string | undefined
  /** 访问令牌 */
  accessToken?: string | undefined
  /** 刷新令牌（用于自动续期） */
  refreshToken?: string | undefined
  /** 错误信息 */
  error?: string | undefined
  /** Matrix 错误码（如 M_FORBIDDEN），用于上层区分失败类型 */
  errcode?: string | undefined
  /** HTTP 状态码（如 403），用于识别管理员 MFA 挑战 */
  httpStatus?: number | undefined
}

/**
 * P0-#2：解析 token 登录应使用的 deviceId。
 * 优先复用配置中已持久化的 deviceId，避免每次 token 登录都生成新设备，
 * 否则 Rust Crypto 存储会因「账号不匹配」而清空并降级为非加密模式。
 * 仅当配置中无 deviceId 时，才回退到 sdk 初始化时生成的设备（或 whoami 回填）。
 */
export function resolveStableDeviceId(
  config: MatrixClientConfig,
  clientGeneratedId: string | undefined
): string | undefined {
  return config.deviceId ?? clientGeneratedId
}
