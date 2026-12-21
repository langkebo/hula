import type { MatrixClient } from '@/services/matrix/sdk'

type ReadyCrypto = NonNullable<ReturnType<MatrixClient['getCrypto']>>

/** 仅要求加密已启用；本人设备间 SAS 验证（含新登录设备无私钥场景）只需加密可用。 */
export function requireCryptoEnabled(client: MatrixClient, t: (key: string) => string): ReadyCrypto {
  const crypto = client.getCrypto()
  if (!crypto) {
    throw new Error(t('matrix_error.crypto.not_enabled'))
  }
  return crypto
}

/**
 * 验证其他用户设备的前置：本机交叉签名私钥必须已缓存本地。
 *
 * 全局 `isCrossSigningReady()` 在私钥仅存于 SSSS 时也为 true，但此时本机无法
 * 立即签名设备；必须用 `isCrossSigningReadyLocally()` 尽早失败并给出明确提示。
 * 本人其他设备验证不走此限制：新登录设备本就没有本地私钥，由已持钥的旧设备
 * 在验证完成后签名新设备。
 */
export async function requireLocallyReadyCrypto(
  client: MatrixClient,
  t: (key: string) => string
): Promise<ReadyCrypto> {
  const crypto = requireCryptoEnabled(client, t)
  if (!(await crypto.isCrossSigningReadyLocally())) {
    throw new Error(t('matrix_error.crypto.cross_signing_not_ready'))
  }
  return crypto
}

/**
 * 取设备验证用 crypto：验证本人其他设备仅要求加密可用，验证其他用户设备要求本机
 * 交叉签名私钥就绪（否则本机无法在完成后签名对方设备）。
 */
export async function requireVerificationCrypto(
  client: MatrixClient,
  t: (key: string) => string,
  targetUserId: string,
  currentUserId: string | null
): Promise<ReadyCrypto> {
  return targetUserId === currentUserId ? requireCryptoEnabled(client, t) : requireLocallyReadyCrypto(client, t)
}
