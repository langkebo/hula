import type { MatrixClient } from 'matrix-js-sdk'
import type { RecoverRoomKeysResult, RecoverSessionKeyResult, RoomSessions, SessionData } from '@/services/matrix/sdk'
import type { BackupInfo, KeyBackupManager, MatrixAuthData, MatrixClientExtended } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { fetchKeyBackupTrustStatus } from './keyBackupTrust'
import type {
  BackupVersion,
  BackupVersionInfo,
  BatchRecoverResult,
  CreateKeyBackupVersionRequest,
  ExportResult,
  ImportResult,
  KeyBackupTrustStatus,
  RecoveryProgress,
  RestoreBackupResult,
  RoomKeyBackup,
  VerifyResult
} from './keyBackupTypes'
import { isKeyBackupNotFoundError } from './keyBackupTypes'
import { extractRoomKeys } from './ssssKeyDescription'

export type {
  BackupVersionInfo,
  ImportResult,
  KeyBackupTrustLevel,
  KeyBackupTrustStatus,
  VerifyResult
} from './keyBackupTypes'

const logger = createLogger('MatrixKeyBackupService')

class MatrixKeyBackupService extends BaseMatrixService {
  initialize(client: MatrixClient): void {
    this.setFallbackClient(client)
    logger.info('[KeyBackup] 服务已初始化')
  }

  private getKeyBackupManager(): KeyBackupManager | null {
    const client: MatrixClientExtended = this.getClient() as MatrixClient & MatrixClientExtended
    return client.getKeyBackupManager?.() ?? null
  }

  async checkKeyBackup(): Promise<BackupInfo | null> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const info = await keyBackupManager.getLatestBackupVersion()
      return {
        version: info.version,
        algorithm: info.algorithm,
        auth_data: info.auth_data,
        ...(info.count !== undefined ? { count: info.count } : {}),
        ...(info.etag !== undefined ? { etag: info.etag } : {})
      }
    } catch (err: unknown) {
      if (isKeyBackupNotFoundError(err)) {
        logger.info('[KeyBackup] 尚无密钥备份版本 (404)')
        return null
      }
      logger.error(`[KeyBackup] 检查备份失败: ${err}`)
      throw err
    }
  }

  /**
   * 获取当前会话实际生效的密钥备份版本。
   *
   * 服务端存在备份版本不代表本设备已接入备份：未导入备份密钥或未信任备份时
   * SDK 返回 null，UI 不应展示“已备份”。
   */
  async getActiveSessionBackupVersion(): Promise<string | null> {
    try {
      const client: MatrixClientExtended = this.getClient() as MatrixClient & MatrixClientExtended
      const crypto = client.getCrypto?.()
      if (!crypto?.getActiveSessionBackupVersion) return null
      return (await crypto.getActiveSessionBackupVersion()) ?? null
    } catch (err) {
      logger.warn(`[KeyBackup] 获取当前会话活跃备份版本失败: ${err}`)
      return null
    }
  }

  /** 读取服务端备份的信任健康态（受信任 / 降级 / 未配置 / 不可用），详见 keyBackupTrust。 */
  getBackupTrustStatus(): Promise<KeyBackupTrustStatus> {
    return fetchKeyBackupTrustStatus(() => this.getClient())
  }

  async createKeyBackupVersion(infoRequest: CreateKeyBackupVersionRequest): Promise<{ version: string }> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      return await keyBackupManager.createBackupVersion(infoRequest.algorithm, infoRequest.auth_data)
    } catch (err) {
      logger.error(`[KeyBackup] 创建密钥备份版本失败: ${err}`)
      throw err
    }
  }

  /**
   * 删除指定备份版本。
   *
   * 服务端要求删除备份版本走 UIA 时，调用方需通过 `auth` 传入认证数据；
   * 首次无 auth 调用会收到 401 + flows，调用方收集密码后再带 auth 重试。
   */
  async deleteKeyBackupVersion(version: string, auth?: MatrixAuthData): Promise<void> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      if (auth) {
        await keyBackupManager.deleteBackupVersion(version, auth)
      } else {
        await keyBackupManager.deleteBackupVersion(version)
      }
    } catch (err) {
      logger.error(`[KeyBackup] 删除密钥备份版本失败: ${version}, ${err}`)
      throw err
    }
  }

  async restoreKeyBackup(version: string, rooms?: string[]): Promise<RestoreBackupResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.recoverKeys(version, rooms)
      return {
        total: result.total_keys ?? 0,
        imported: result.recovered_keys ?? 0
      }
    } catch (err) {
      logger.error(`[KeyBackup] 恢复密钥备份失败: ${err}`)
      throw err
    }
  }

  async getBackupVersions(): Promise<BackupVersionInfo[]> {
    const backupInfo = await this.checkKeyBackup()
    return backupInfo ? [backupInfo] : []
  }

  async createBackupVersion(algorithm: string, authData: BackupVersionInfo['auth_data']): Promise<BackupVersion> {
    const response = await this.createKeyBackupVersion({
      algorithm,
      auth_data: authData
    })

    return {
      version: response.version,
      algorithm,
      auth_data: authData
    }
  }

  async getBackupVersion(version: string): Promise<BackupVersion> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const info = await keyBackupManager.getBackupVersion(version)
      return {
        version: info.version,
        algorithm: info.algorithm,
        auth_data: info.auth_data,
        ...(info.count !== undefined ? { count: info.count } : {}),
        ...(info.etag !== undefined ? { etag: info.etag } : {})
      }
    } catch (err) {
      logger.error(`[KeyBackup] 获取备份版本详情失败: ${version}, ${err}`)
      throw err
    }
  }

  async updateBackupVersion(
    version: string,
    _algorithm: string,
    authData: BackupVersionInfo['auth_data']
  ): Promise<void> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      await keyBackupManager.updateBackupVersion(version, authData)
      logger.info(`[KeyBackup] 更新备份版本成功: ${version}`)
    } catch (err) {
      logger.error(`[KeyBackup] 更新备份版本失败: ${version}, ${err}`)
      throw err
    }
  }

  /** 删除备份版本（`auth` 存在时透传 UIA 认证数据） */
  async deleteBackupVersion(version: string, auth?: MatrixAuthData): Promise<void> {
    await this.deleteKeyBackupVersion(version, auth)
    logger.info(`[KeyBackup] 删除备份版本成功: ${version}`)
  }

  async getAllBackupKeys(version: string): Promise<RoomKeyBackup> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.getAllRoomKeys(version)
      logger.info(`[KeyBackup] 获取所有备份密钥成功: ${version}`)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 获取所有备份密钥失败: ${version}, ${err}`)
      throw err
    }
  }

  async uploadKeys(version: string, keys: RoomKeyBackup): Promise<void> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      await keyBackupManager.putAllRoomKeys(version, keys)
      logger.info(`[KeyBackup] 上传密钥成功: ${version}`)
    } catch (err) {
      logger.error(`[KeyBackup] 上传密钥失败: ${version}, ${err}`)
      throw err
    }
  }

  async recoverKeys(version: string): Promise<void> {
    await this.restoreKeyBackup(version)
    logger.info(`[KeyBackup] 恢复密钥成功: ${version}`)
  }

  async getRecoveryProgress(version: string): Promise<RecoveryProgress> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.getRecoveryProgress(version)
      logger.info(`[KeyBackup] 获取恢复进度成功: ${version}`)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 获取恢复进度失败: ${version}, ${err}`)
      throw err
    }
  }

  async verifyBackup(version: string): Promise<VerifyResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.verifyBackup(version)
      logger.info(`[KeyBackup] 验证备份成功: ${version}`)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 验证备份失败: ${version}, ${err}`)
      throw err
    }
  }

  async exportKeys(version?: string): Promise<ExportResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.exportKeys(version)
      logger.info('[KeyBackup] 导出密钥成功')
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 导出密钥失败: ${err}`)
      throw err
    }
  }

  async importKeys(keys: ExportResult | ExportResult['room_keys'], version?: string): Promise<ImportResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.importKeys(extractRoomKeys(keys), version)
      logger.info('[KeyBackup] 导入密钥成功')
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 导入密钥失败: ${err}`)
      throw err
    }
  }

  async getBackupKeysByVersion(version: string): Promise<RoomKeyBackup> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.getAllRoomKeys(version)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 获取指定版本密钥失败: ${version}, ${err}`)
      throw err
    }
  }

  async uploadKeysToVersion(version: string, keys: RoomKeyBackup): Promise<void> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      await keyBackupManager.putAllRoomKeys(version, keys)
      logger.info(`[KeyBackup] 上传密钥到指定版本成功: ${version}`)
    } catch (err) {
      logger.error(`[KeyBackup] 上传密钥到指定版本失败: ${version}, ${err}`)
      throw err
    }
  }

  async getRoomBackupKeys(version: string, roomId: string): Promise<RoomSessions> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.getRoomKeys(version, roomId)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 获取房间备份密钥失败: ${roomId}, ${err}`)
      throw err
    }
  }

  async getSessionBackupKey(version: string, roomId: string, sessionId: string): Promise<SessionData['session_data']> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.getSessionKey(version, roomId, sessionId)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 获取会话备份密钥失败: ${roomId}/${sessionId}, ${err}`)
      throw err
    }
  }

  async batchRecover(version: string, options?: { rooms?: string[]; limit?: number }): Promise<BatchRecoverResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.batchRecover(version, options?.rooms ?? [], options?.limit)
      logger.info(`[KeyBackup] 批量恢复成功: ${version}`)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 批量恢复失败: ${err}`)
      throw err
    }
  }

  async recoverRoomKeys(version: string, roomId: string): Promise<RecoverRoomKeysResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.recoverRoomKeys(version, roomId)
      logger.info(`[KeyBackup] 房间级恢复成功: ${roomId}`)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 房间级恢复失败: ${roomId}, ${err}`)
      throw err
    }
  }

  async recoverSessionKey(version: string, roomId: string, sessionId: string): Promise<RecoverSessionKeyResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.recoverSessionKey(version, roomId, sessionId)
      logger.info(`[KeyBackup] 会话级恢复成功: ${roomId}/${sessionId}`)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 会话级恢复失败: ${roomId}/${sessionId}, ${err}`)
      throw err
    }
  }

  async exportKeysByVersion(version: string): Promise<ExportResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.exportKeys(version)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 按版本导出密钥失败: ${version}, ${err}`)
      throw err
    }
  }

  async importKeysToVersion(version: string, keys: ExportResult | ExportResult['room_keys']): Promise<ImportResult> {
    try {
      const keyBackupManager = this.getKeyBackupManager()
      if (!keyBackupManager) throw new Error('[KeyBackup] KeyBackupManager 不可用')
      const result = await keyBackupManager.importKeys(extractRoomKeys(keys), version)
      return result
    } catch (err) {
      logger.error(`[KeyBackup] 按版本导入密钥失败: ${version}, ${err}`)
      throw err
    }
  }
}

export const matrixKeyBackupService = new MatrixKeyBackupService()
