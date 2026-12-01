/**
 * 锁屏密码凭据：只在本地持久化 PBKDF2 派生结果，绝不落盘明文密码。
 * 复用 secretChat 的 verifier 编解码，并以 `lock-screen:` 前缀隔离命名空间，
 * 避免锁屏凭据被误用为私聊加密口令。
 */
import { createSecretChatVerifier, verifySecretChatVerifier } from '@/services/matrix/privateChat/secretChatCrypto'

const LOCK_SCREEN_PREFIX = 'lock-screen:'

/** 生成可直接持久化的锁屏凭据。 */
export async function createLockScreenVerifier(password: string): Promise<string> {
  const { encodedVerifier } = await createSecretChatVerifier(password)
  return `${LOCK_SCREEN_PREFIX}${encodedVerifier}`
}

/** 设置锁屏密码：写入 verifier 并同时开启锁屏。 */
export async function setLockScreenPassword(
  state: { enable: boolean; passwordHash: string },
  password: string
): Promise<void> {
  state.passwordHash = await createLockScreenVerifier(password)
  state.enable = true
}

/** 校验锁屏密码；凭据缺失、前缀不符或载荷损坏一律返回 false，不抛异常。 */
export async function verifyLockScreenVerifier(password: string, encoded: string): Promise<boolean> {
  if (!encoded.startsWith(LOCK_SCREEN_PREFIX)) return false
  const payload = encoded.slice(LOCK_SCREEN_PREFIX.length)
  if (!payload) return false
  const { valid } = await verifySecretChatVerifier(password, payload)
  return valid
}
