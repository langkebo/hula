/**
 * 登录后 bootstrap 的搜索索引加密密钥配置。
 *
 * 从 `SessionBootstrapService.ts` 拆出，保持服务文件聚焦于初始化流程。
 */

import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixWorkerHost } from '@/services/matrix/MatrixWorkerHost'
import { getOrCreateCryptoStorageKey } from '@/services/secure/cryptoStorageKey'
import { deriveSearchIndexKey } from '@/services/secure/searchIndexCrypto'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('SessionBootstrapService')

/**
 * 把 crypto storageKey 派生出的搜索索引密钥交给 worker（F-4 / D3）。
 *
 * 派生用 HKDF（`info` 区分用途），不复用主密钥本身，避免跨用途密钥重用。
 * 失败一律传 null：宁可不落盘，也不写明文。
 */
export async function configureSearchIndexKey(): Promise<void> {
  try {
    const userId = matrixClientService.getUserId()
    const deviceId = matrixClientService.getDeviceId()
    if (!userId || !deviceId) {
      await matrixWorkerHost.setSearchIndexKey(null)
      return
    }

    const storageKey = await getOrCreateCryptoStorageKey(userId, deviceId)
    if (!storageKey) {
      await matrixWorkerHost.setSearchIndexKey(null)
      return
    }

    const searchKey = await deriveSearchIndexKey(storageKey)
    await matrixWorkerHost.setSearchIndexKey(searchKey)
    searchKey.fill(0)
  } catch (err) {
    logger.warn('[bootstrapSearchIndex] 配置索引加密密钥失败，索引将不落盘:', err)
    await matrixWorkerHost.setSearchIndexKey(null).catch(() => {})
  }
}
