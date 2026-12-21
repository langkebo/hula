import type { MatrixClientExtended } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import type { MatrixClient } from '../sdk'
import type { KeyBackupTrustStatus } from './keyBackupTypes'

const logger = createLogger('MatrixKeyBackupService')

/**
 * 读取服务端备份的信任健康态（SDK CryptoApi.getKeyBackupInfo + isKeyBackupTrusted）。
 *
 * - trusted：备份已受当前身份信任且与本地解密密钥匹配
 * - degraded：存在备份，但未受信任或解密密钥不匹配，需要引导用户修复
 * - not_configured：服务端尚无备份
 * - unavailable：加密模块不可用或读取失败
 *
 * @param getClient 延迟获取已连接的 Matrix 客户端
 * @returns 归一化后的备份信任状态
 */
export async function fetchKeyBackupTrustStatus(getClient: () => MatrixClient): Promise<KeyBackupTrustStatus> {
  const unavailable: KeyBackupTrustStatus = {
    level: 'unavailable',
    trusted: false,
    matchesDecryptionKey: false,
    version: null
  }
  try {
    const client = getClient() as MatrixClient & MatrixClientExtended
    const crypto = client.getCrypto?.()
    if (!crypto?.getKeyBackupInfo || !crypto.isKeyBackupTrusted) return unavailable
    const info = await crypto.getKeyBackupInfo()
    if (!info) {
      return { level: 'not_configured', trusted: false, matchesDecryptionKey: false, version: null }
    }
    const trust = await crypto.isKeyBackupTrusted(info)
    const trusted = Boolean(trust?.trusted)
    const matchesDecryptionKey = Boolean(trust?.matchesDecryptionKey)
    return {
      level: trusted && matchesDecryptionKey ? 'trusted' : 'degraded',
      trusted,
      matchesDecryptionKey,
      version: info.version ?? null
    }
  } catch (err) {
    logger.warn(`[KeyBackup] 获取备份信任状态失败: ${err}`)
    return unavailable
  }
}
