import type { MatrixClient } from '@/services/matrix/sdk'

type ReadyCrypto = NonNullable<ReturnType<MatrixClient['getCrypto']>>

/**
 * 验证前置：本机交叉签名私钥必须已缓存本地。
 *
 * 全局 `isCrossSigningReady()` 在私钥仅存于 SSSS 时也为 true，但此时本机无法
 * 立即签名设备；必须用 `isCrossSigningReadyLocally()` 尽早失败并给出明确提示。
 */
export async function requireLocallyReadyCrypto(
  client: MatrixClient,
  t: (key: string) => string
): Promise<ReadyCrypto> {
  const crypto = client.getCrypto()
  if (!crypto) {
    throw new Error(t('matrix_error.crypto.not_enabled'))
  }
  if (!(await crypto.isCrossSigningReadyLocally())) {
    throw new Error(t('matrix_error.crypto.cross_signing_not_ready'))
  }
  return crypto
}
