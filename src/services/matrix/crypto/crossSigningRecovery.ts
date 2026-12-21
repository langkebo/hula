import type { CryptoApi } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('CrossSigningRecovery')

/** 从 4S（SSSS）恢复交叉签名私钥的结果 */
export type CrossSigningRestoreResult = 'restored' | 'skipped' | 'failed'

/**
 * 通过 SDK 从 4S 导入交叉签名私钥并为当前设备签名。
 *
 * 调用 SDK `bootstrapCrossSigning({ setupNewCrossSigning: false })`：
 * - 本机已有三把私钥：SDK 只做幂等检查（4S 缺 key 时补存），不新建身份；
 * - 本机缺私钥且 4S 有私钥：SDK 导入三把私钥后 `device.verify()` 并上传签名；
 * - 本机缺私钥且 4S 无私钥：vendored SDK 仍会进入 `resetCrossSigning` 新建身份，
 *   因此这里先用 `getCrossSigningStatus().privateKeysInSecretStorage` 拦截，
 *   并保留拒绝 `authUploadDeviceSigningKeys` 的回调作为第二重保护，绝不覆盖账号密钥。
 */
export async function restoreCrossSigningFromSecretStorage(
  crypto: CryptoApi | null,
  log: (msg: string) => void = (msg) => logger.info(msg)
): Promise<CrossSigningRestoreResult> {
  if (
    !crypto ||
    typeof crypto.getCrossSigningStatus !== 'function' ||
    typeof crypto.bootstrapCrossSigning !== 'function'
  ) {
    log('当前 CryptoApi 不支持从 4S 恢复交叉签名私钥')
    return 'failed'
  }

  try {
    const status = await crypto.getCrossSigningStatus()
    if (!status?.privateKeysInSecretStorage) {
      log('4S 中无交叉签名私钥，跳过交叉签名恢复')
      return 'skipped'
    }

    await crypto.bootstrapCrossSigning({
      setupNewCrossSigning: false,
      authUploadDeviceSigningKeys: async () => {
        throw new Error('恢复流程不会新建交叉签名身份')
      }
    })
    log('已从 4S 导入交叉签名私钥并签名当前设备')
    return 'restored'
  } catch (err) {
    log(`从 4S 恢复交叉签名私钥失败: ${err instanceof Error ? err.message : String(err)}`)
    return 'failed'
  }
}
