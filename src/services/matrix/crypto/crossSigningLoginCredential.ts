/**
 * 登录密码一次性内存桥（K-22）
 *
 * 后端交叉签名上传强制 UIA（m.login.password），而密码登录完成后 E2EE 引导在
 * startClient 之后异步触发。为了在自动交叉签名 bootstrap 时提供 UIA 凭据，
 * 这里仅在内存中短暂暂存登录密码：由 E2EE 引导一次性消费，或 TTL 过期后丢弃。
 * 不落盘、不写日志。
 */
import type { MatrixAuthData } from '@/types/matrix-extensions'

const DEFAULT_TTL_MS = 2 * 60 * 1000

let pending: { password: string; expiresAt: number } | null = null

/** 暂存登录密码供 E2EE 引导一次性消费（空密码忽略；TTL 默认 2 分钟） */
export function armCrossSigningLoginPassword(password: string, ttlMs = DEFAULT_TTL_MS): void {
  if (!password) return
  pending = { password, expiresAt: Date.now() + Math.max(0, ttlMs) }
}

/** 取走密码（无论是否过期都会清空暂存，保证只能消费一次） */
export function takeCrossSigningLoginPassword(): string | null {
  if (!pending) return null
  const current = pending
  pending = null
  if (Date.now() > current.expiresAt) return null
  return current.password
}

/** 丢弃暂存的登录密码（登录失败 / 引导异常 / 重置时调用） */
export function clearCrossSigningLoginPassword(): void {
  pending = null
}

/**
 * 会话级 UIA 密码（K-55）
 *
 * 与上面「一次性消费」的桥不同：密钥备份 / 安全密钥创建（resetKeyBackup）在用户
 * 进入设置页时才触发，可能距离登录已过去很久，需要在整个登录会话内保留登录密码
 * 用于构造 UIA authData。仅内存保存，不落盘、不写日志；登出 / 登录失败时清理。
 */
let sessionUiaPassword: string | null = null

/** 记录当前会话的登录密码（供 UIA 使用；空密码忽略） */
export function setSessionUiaPassword(password: string): void {
  if (!password) return
  sessionUiaPassword = password
}

/** 读取当前会话的登录密码（无则返回 null） */
export function getSessionUiaPassword(): string | null {
  return sessionUiaPassword
}

/** 清除会话级 UIA 密码（登出 / 登录失败时调用） */
export function clearSessionUiaPassword(): void {
  sessionUiaPassword = null
}

/**
 * 用会话级密码构造 UIA authData。
 *
 * 无 userId 或无可用密码（如 OIDC / 访客登录）时返回 undefined，由调用方按无凭据处理。
 */
export function buildSessionUiaAuthData(userId: string | null | undefined): MatrixAuthData | undefined {
  const password = sessionUiaPassword
  if (!password || !userId) return undefined
  return {
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: userId },
    user: userId,
    password
  }
}
