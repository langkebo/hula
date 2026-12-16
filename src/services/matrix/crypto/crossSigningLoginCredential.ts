/**
 * 登录密码一次性内存桥（K-22）
 *
 * 后端交叉签名上传强制 UIA（m.login.password），而密码登录完成后 E2EE 引导在
 * startClient 之后异步触发。为了在自动交叉签名 bootstrap 时提供 UIA 凭据，
 * 这里仅在内存中短暂暂存登录密码：由 E2EE 引导一次性消费，或 TTL 过期后丢弃。
 * 不落盘、不写日志。
 */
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
