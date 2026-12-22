import { resolveMatrixRuntimeEndpointConfig } from '@/services/backend/config'
import { getRuntimeAwareFetchFn } from '@/services/matrix/network/runtimeFetch'
import { createClient } from '@/services/matrix/sdk'

export interface MatrixLoginResult {
  user_id: string
  access_token: string
  device_id: string
  home_server?: string
  refresh_token?: string
  expires_in?: number
}

export interface MatrixRegisterResult {
  user_id: string
  access_token?: string
  device_id?: string
  refresh_token?: string
  expires_in?: number
}

export interface MatrixEmailTokenResult {
  sid: string
  submit_url?: string
  expires_in?: number
}

export interface MatrixRequestedEmailTokenResult extends MatrixEmailTokenResult {
  client_secret: string
}

/** `POST /account/password` 响应：Matrix 规范仅定义第三方 ID 解绑结果，失败时服务端返回空对象。 */
export interface PasswordResetResponse {
  id_server_unbind_result?: 'success' | 'no-support'
}

/**
 * Matrix 认证请求体：键随登录 / 注册流程（m.login.*）变化，属真·动态包。
 */
interface MatrixAuthPayload {
  type?: string | undefined
  session?: string | undefined
  token?: string | undefined
  threepid_creds?: { sid?: string | undefined; client_secret?: string | undefined }
  [field: string]: unknown
}

// Tjg 侧流程名 → SDK `submitEmailToken(..., scope)` 的映射见 MatrixAuthService：
// `password_reset` → `password`，其余 → `register`（后端三条路径挂同一处理器）。
export type MatrixEmailTokenPurpose = 'register' | 'password_reset'

/** 构建注册认证参数
 */
export function buildRegisterAuth(
  session?: string,
  authType?: string,
  authToken?: string,
  clientSecret?: string
): MatrixAuthPayload | undefined {
  if (session && authType === 'm.login.email.identity') {
    return {
      type: authType,
      threepid_creds: {
        sid: session,
        client_secret: clientSecret || authToken
      }
    }
  }

  if (session && authType) {
    return {
      session,
      type: authType,
      token: authToken
    }
  }

  // 无 session 的单步注册：synapse-rust 要求 auth 字段标识注册流程类型，
  // 否则返回 401 要求完成 auth flow。发送 { type: 'm.login.dummy' } 即可单步注册。
  return { type: 'm.login.dummy' }
}

/** 构建重置密码认证参数
 */
export function buildResetPasswordAuth(
  authSession?: string,
  authType?: string,
  authToken?: string,
  clientSecret?: string
): MatrixAuthPayload | undefined {
  if (authSession && authType === 'm.login.email.identity') {
    return {
      type: authType,
      threepid_creds: {
        sid: authSession,
        client_secret: clientSecret || authToken
      }
    }
  }

  if (authSession && authType) {
    return {
      session: authSession,
      type: authType,
      token: authToken
    }
  }

  return undefined
}

/** 使用客户端密钥执行操作
 */
export function withClientSecret(
  result: MatrixEmailTokenResult,
  clientSecret: string
): MatrixRequestedEmailTokenResult {
  return {
    ...result,
    client_secret: clientSecret
  }
}

/** 生成客户端密钥
 */
export function generateClientSecret(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const array = new Uint8Array(43)
  crypto.getRandomValues(array)
  let result = ''
  for (let i = 0; i < 43; i++) {
    result += chars.charAt(array[i] % chars.length)
  }
  return result
}

/**
 * 创建临时 Matrix 客户端（不启动 sync）。
 *
 * @param homeserverUrl 可选显式 homeserver 地址；缺省时使用运行时配置
 */
export function createTemporaryMatrixClient(homeserverUrl?: string) {
  const targetHomeserverUrl = homeserverUrl ?? resolveMatrixRuntimeEndpointConfig().homeserverUrl
  const fetchFn = getRuntimeAwareFetchFn()
  return createClient({
    baseUrl: targetHomeserverUrl,
    allowInsecureHttp: targetHomeserverUrl.startsWith('http://'),
    ...(fetchFn !== undefined ? { fetchFn } : {})
  })
}
