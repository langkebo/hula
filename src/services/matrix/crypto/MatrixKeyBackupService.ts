import type {
  MatrixClient,
  RecoverRoomKeysResult,
  RecoverSessionKeyResult,
  RoomSessions,
  SessionData
} from '@/services/matrix/sdk'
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
  /** 初始化密钥备份服务，设置兜底客户端并记录日志。 */
  initialize(client: MatrixClient): void {
    this.setFallbackClient(client)
    logger.info('[KeyBackup] 服务已初始化')
  }

  private getKeyBackupManager(): KeyBackupManager | null {
    const client: MatrixClientExtended = this.getClient() as MatrixClient & MatrixClientExtended
    return client.getKeyBackupManager?.() ?? null
  }

  /** 获取服务端最新备份版本信息；尚无备份（404）时返回 null，其他错误抛出。 */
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

  /** 获取当前会话实际生效的密钥备份版本；未导入备份密钥或未信任备份时返回 null，UI 不应展示“已备份”。 */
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

  /** 创建新的密钥备份版本并返回版本号。 */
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

  /** 删除指定备份版本；服务端要求 UIA 时调用方需通过 `auth` 传入认证数据后重试。 */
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

  /** 从指定备份版本恢复密钥（可限定房间），返回密钥总数与已恢复数。 */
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

  /** 获取备份版本列表（仅包含当前最新备份版本；无备份时返回空数组）。 */
  async getBackupVersions(): Promise<BackupVersionInfo[]> {
    const backupInfo = await this.checkKeyBackup()
    return backupInfo ? [backupInfo] : []
  }

  /** 创建备份版本并组装完整的版本信息返回。 */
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

  /** 获取指定备份版本的详细信息。 */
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

  /** 获取指定备份版本下的全部房间密钥备份。 */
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

  /** 将全部房间密钥上传到指定备份版本。 */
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

  /** 从指定备份版本恢复密钥并记录日志。 */
  async recoverKeys(version: string): Promise<void> {
    await this.restoreKeyBackup(version)
    logger.info(`[KeyBackup] 恢复密钥成功: ${version}`)
  }

  /** 查询指定备份版本的密钥恢复进度。 */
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

  /** 验证指定备份版本的完整性并返回校验结果。 */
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

  /** 导出密钥备份，可选指定版本。 */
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

  /** 导入导出的密钥数据（完整导出结果或其 room_keys 部分），可选指定目标版本。 */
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

  /** 获取指定备份版本的全部房间密钥（代理 getAllBackupKeys）。 */
  async getBackupKeysByVersion(version: string): Promise<RoomKeyBackup> {
    return this.getAllBackupKeys(version)
  }

  /** 将全部房间密钥上传到指定备份版本（代理 uploadKeys）。 */
  async uploadKeysToVersion(version: string, keys: RoomKeyBackup): Promise<void> {
    await this.uploadKeys(version, keys)
  }

  /** 获取指定房间在备份版本中的会话密钥集合。 */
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

  /** 获取指定会话的备份密钥数据。 */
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

  /** 按版本批量恢复密钥，可限定房间列表与数量上限。 */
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

  /** 按房间粒度恢复指定备份版本中的密钥。 */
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

  /** 按会话粒度恢复指定备份版本中的密钥。 */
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

  /** 按指定版本导出密钥备份。 */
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

  /** 将密钥导入到指定备份版本。 */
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
