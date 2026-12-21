/**
 * CryptoSDKAdapter — main crypto adapter (delegation pattern).
 *
 * Owns client/cache state and accessors. Heavy operations are delegated to:
 *  - CryptoDeviceAdapter: device trust and verification
 *  - CryptoKeyBackupAdapter: key backup, restore, import/export
 *  - CryptoSecurityAdapter: security summary, cross-signing status and setup
 *
 * Room encryption helpers (isRoomEncrypted/enableEncryption/getCryptoStatus)
 * are kept here because they are thin and directly use client/crypto access.
 */

import type { DeviceKeysManager, MatrixClient, SDKKeyBackupManager } from '@/services/matrix/sdk'
import type {
  CryptoApi,
  GeneratedSecretStorageKey,
  KeyBackupManager,
  MatrixAuthData,
  MatrixClientExtended,
  SecureBackupManager,
  VerificationRequest
} from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'
import { CryptoDeviceAdapter } from './CryptoDeviceAdapter'
import { CryptoKeyBackupAdapter } from './CryptoKeyBackupAdapter'
import { CryptoSecurityAdapter } from './CryptoSecurityAdapter'
import type {
  CrossSigningAutoSetupStatus,
  CrossSigningStatusResult,
  CryptoAdapterAccessors,
  DeviceInfo,
  DeviceVerificationResult,
  KeyBackupRestoreResult,
  KeyBackupSetupResult,
  KeyExportResult,
  KeyImportResult,
  RoomEncryptionState,
  StoreCrossSigningKeysResult,
  UserVerificationResult
} from './cryptoAdapterTypes'
import { resolveRoomEncryptionState } from './roomEncryptionState'

// Re-export types for backward compatibility with existing consumers
export type {
  CrossSigningStatusResult,
  DeviceVerificationResult,
  KeyBackupRestoreResult,
  KeyBackupSetupResult,
  KeyExportResult,
  KeyImportResult
}

const logger = createLogger('CryptoSDKAdapter')

class CryptoSDKAdapter implements CryptoAdapterAccessors {
  private cryptoCache: CryptoApi | null = null
  private readonly deviceAdapter: CryptoDeviceAdapter
  private readonly keyBackupAdapter: CryptoKeyBackupAdapter
  private readonly securityAdapter: CryptoSecurityAdapter

  constructor() {
    this.deviceAdapter = new CryptoDeviceAdapter(this)
    this.keyBackupAdapter = new CryptoKeyBackupAdapter(this)
    this.securityAdapter = new CryptoSecurityAdapter(this)
  }

  // ==================== Accessors ====================

  /** 获取扩展加密客户端实例 */
  getExtendedClient(): MatrixClientExtended {
    return matrixClientService.getClient() as MatrixClient & MatrixClientExtended
  }

  /** 获取 Matrix 客户端实例 */
  getClient(): MatrixClient {
    const client = matrixClientService.getClient()
    if (!client) throw new Error('Matrix client not initialized')
    return client
  }

  /** 获取 CryptoApi 实例（带模块级缓存），客户端未启用加密时返回 null。 */
  getCrypto(): CryptoApi | null {
    if (this.cryptoCache) return this.cryptoCache
    const client = this.getExtendedClient()
    this.cryptoCache = client.getCrypto()
    return this.cryptoCache
  }

  /** 清除缓存的 CryptoApi 实例，下次获取时重新从客户端读取。 */
  invalidateCryptoCache(): void {
    this.cryptoCache = null
  }

  /** 获取安全备份管理器 */
  getSecureBackupManager(): SecureBackupManager | null {
    return this.getExtendedClient().getSecureBackupManager?.() ?? null
  }

  /** 获取密钥备份管理器 */
  getKeyBackupManager(): KeyBackupManager | null {
    return this.getExtendedClient().getKeyBackupManager?.() ?? null
  }

  /** 获取 SDK 设备密钥管理器 */
  getSDKDeviceKeysManager(): DeviceKeysManager | null {
    return this.getExtendedClient().getDeviceKeysManager?.() ?? null
  }

  /** 获取 SDK 密钥备份管理器 */
  getSDKKeyBackupManager(): SDKKeyBackupManager | null {
    return this.getExtendedClient().getSDKKeyBackupManager?.() ?? null
  }

  /** 返回安全备份、密钥备份、设备密钥、SDK 密钥备份四个管理器的惰性访问器。 */
  getManagerAccessors() {
    return {
      secureBackup: () => this.getSecureBackupManager(),
      keyBackup: () => this.getKeyBackupManager(),
      sdkDeviceKeys: () => this.getSDKDeviceKeysManager(),
      sdkKeyBackup: () => this.getSDKKeyBackupManager()
    }
  }

  // ==================== Device Trust (delegated) ====================

  /** 获取指定用户的全部设备列表（委托 CryptoDeviceAdapter）。 */
  getDevices(userId: string): Promise<DeviceInfo[]> {
    return this.deviceAdapter.getDevices(userId)
  }

  /** 调用 `CryptoApi.markAllTrackedUsersAsDirty()` 强制 SDK 重新拉取设备密钥；加密未启用或 SDK 不支持时返回 false。 */
  async refreshTrackedDeviceKeys(): Promise<boolean> {
    const crypto = this.getCrypto()
    if (!crypto) {
      logger.warn('刷新设备密钥失败：加密模块未启用')
      return false
    }
    if (typeof crypto.markAllTrackedUsersAsDirty !== 'function') {
      logger.warn('刷新设备密钥失败：当前 CryptoApi 不支持 markAllTrackedUsersAsDirty')
      return false
    }
    await crypto.markAllTrackedUsersAsDirty()
    return true
  }

  /** 获取指定设备信息 */
  getDevice(userId: string, deviceId: string): Promise<DeviceInfo | null> {
    return this.deviceAdapter.getDevice(userId, deviceId)
  }

  /** 将指定设备标记为已验证（委托 CryptoDeviceAdapter）。 */
  verifyDevice(userId: string, deviceId: string): Promise<void> {
    return this.deviceAdapter.verifyDevice(userId, deviceId)
  }

  /** 取消指定设备的已验证标记（委托 CryptoDeviceAdapter）。 */
  unverifyDevice(userId: string, deviceId: string): Promise<void> {
    return this.deviceAdapter.unverifyDevice(userId, deviceId)
  }

  /** 查询指定设备的验证状态结果（委托 CryptoDeviceAdapter）。 */
  getDeviceVerificationStatus(userId: string, deviceId: string): Promise<DeviceVerificationResult> {
    return this.deviceAdapter.getDeviceVerificationStatus(userId, deviceId)
  }

  /** 查询用户级验证状态（委托 CryptoDeviceAdapter）。 */
  getUserVerificationStatus(userId: string): Promise<UserVerificationResult> {
    return this.deviceAdapter.getUserVerificationStatus(userId)
  }

  /** 列出某房间内尚未验证的设备（委托 CryptoDeviceAdapter，无法判定时抛出而不是返回空）。 */
  getUnverifiedDevicesInRoom(roomId: string): Promise<DeviceInfo[]> {
    return this.deviceAdapter.getUnverifiedDevicesInRoom(roomId)
  }

  /** 向指定设备发起验证请求，返回验证请求对象（委托 CryptoDeviceAdapter）。 */
  requestDeviceVerification(userId: string, deviceId: string): Promise<VerificationRequest | null> {
    return this.deviceAdapter.requestDeviceVerification(userId, deviceId)
  }

  /** 拉黑指定设备，拒绝其解密消息（委托 CryptoDeviceAdapter）。 */
  blockDevice(userId: string, deviceId: string): Promise<void> {
    return this.deviceAdapter.blockDevice(userId, deviceId)
  }

  /** 取消拉黑指定设备（委托 CryptoDeviceAdapter）。 */
  unblockDevice(userId: string, deviceId: string): Promise<void> {
    return this.deviceAdapter.unblockDevice(userId, deviceId)
  }

  // ==================== Security Summary & Cross-Signing (delegated) ====================

  /** 获取交叉签名状态摘要（委托 CryptoSecurityAdapter）。 */
  getCrossSigningStatus(): Promise<CrossSigningStatusResult> {
    return this.securityAdapter.getCrossSigningStatus()
  }

  /** 自动交叉签名专用状态读取：失败抛错，避免误判为「无密钥」 */
  readCrossSigningStatusForAutoSetup(): Promise<CrossSigningAutoSetupStatus> {
    return this.securityAdapter.readCrossSigningStatusForAutoSetup()
  }

  /** 判断交叉签名是否已就绪（委托 CryptoSecurityAdapter）。 */
  isCrossSigningReady(): Promise<boolean> {
    return this.securityAdapter.isCrossSigningReady()
  }

  /** 本地就绪判定：身份已验证且三把交叉签名私钥均已缓存本地（用于签名/验证前置检查） */
  isCrossSigningReadyLocally(): Promise<boolean> {
    return this.securityAdapter.isCrossSigningReadyLocally()
  }

  /** 4S（服务端密钥存储）是否已就绪；不存在时不得调用 `bootstrapSecretStorage` 以免新建用户未见过的密钥。 */
  isSecretStorageReady(): Promise<boolean> {
    return this.securityAdapter.isSecretStorageReady()
  }

  /** 把已知的交叉签名私钥补存进既有 4S（幂等）；返回 stored / already-stored / needs-setup / failed，不在此新建 4S。 */
  storeCrossSigningKeysInSecretStorage(): Promise<StoreCrossSigningKeysResult> {
    return this.securityAdapter.storeCrossSigningKeysInSecretStorage()
  }

  /** 从 4S 导入交叉签名私钥并签名当前设备（仅在 4S 有私钥时调用 SDK 恢复） */
  restoreCrossSigningFromSecretStorage() {
    return this.securityAdapter.restoreCrossSigningFromSecretStorage()
  }

  setupCrossSigning(authParams?: {
    password?: string
    authData?: MatrixAuthData
    setupNewCrossSigning?: boolean
  }): Promise<void> {
    return this.securityAdapter.setupCrossSigning(authParams)
  }

  /** 重置端到端加密（删除备份/4S、重建交叉签名并新建备份），必须提供 UIA 认证参数。 */
  resetEncryption(authParams?: { password?: string; authData?: MatrixAuthData }): Promise<void> {
    return this.securityAdapter.resetEncryption(authParams)
  }

  // ==================== Key Backup (delegated) ====================

  /** 将当前设备的会话密钥备份到服务端（委托 CryptoKeyBackupAdapter）。 */
  backupKeys(): Promise<void> {
    return this.keyBackupAdapter.backupKeys()
  }

  /** 使用恢复口令初始化密钥备份（委托 CryptoKeyBackupAdapter）。 */
  setupKeyBackup(passphrase: string): Promise<KeyBackupSetupResult> {
    return this.keyBackupAdapter.setupKeyBackup(passphrase)
  }

  setupKeyBackupWithOptions(
    input?:
      | string
      | {
          recoveryKey?: string
          password?: string
          authData?: MatrixAuthData
          generatedKey?: GeneratedSecretStorageKey | null
        }
  ): Promise<string> {
    return this.keyBackupAdapter.setupKeyBackupWithOptions(input)
  }

  /** 使用指定备份密钥恢复密钥（委托 CryptoKeyBackupAdapter）。 */
  restoreKeys(backupKey: string): Promise<KeyBackupRestoreResult> {
    return this.keyBackupAdapter.restoreKeys(backupKey)
  }

  /** 使用恢复密钥从备份恢复密钥（委托 CryptoKeyBackupAdapter）。 */
  restoreFromBackup(recoveryKey: string): Promise<KeyBackupRestoreResult> {
    return this.keyBackupAdapter.restoreFromBackup(recoveryKey)
  }

  /** 使用恢复口令从备份恢复密钥（委托 CryptoKeyBackupAdapter）。 */
  restoreFromBackupWithPassphrase(passphrase: string): Promise<KeyBackupRestoreResult> {
    return this.keyBackupAdapter.restoreFromBackupWithPassphrase(passphrase)
  }

  /** 导出加密密钥，可选传入口令加密（委托 CryptoKeyBackupAdapter）。 */
  exportKeys(passphrase?: string): Promise<KeyExportResult> {
    return this.keyBackupAdapter.exportKeys(passphrase)
  }

  /** 导入导出的加密密钥数据（委托 CryptoKeyBackupAdapter）。 */
  importKeys(data: string): Promise<KeyImportResult> {
    return this.keyBackupAdapter.importKeys(data)
  }

  /** 由口令生成恢复密钥（委托 CryptoKeyBackupAdapter）。 */
  createRecoveryKeyFromPassphrase(password?: string): Promise<GeneratedSecretStorageKey | null> {
    return this.keyBackupAdapter.createRecoveryKeyFromPassphrase(password)
  }

  // ==================== Room Encryption ====================

  /** 查询房间加密状态（encrypted / plaintext / unknown），判定细节见 roomEncryptionState.ts。 */
  async getRoomEncryptionState(roomId: string): Promise<RoomEncryptionState> {
    return resolveRoomEncryptionState(this.getClient(), roomId)
  }

  /** 布尔包装的三态查询，仅确认 encrypted 返回 true；unknown 折叠为 false，仅可用于非安全决策，安全路径改用 getRoomEncryptionState。 */
  async isRoomEncrypted(roomId: string): Promise<boolean> {
    return (await this.getRoomEncryptionState(roomId)) === 'encrypted'
  }

  /** 启用房间加密：发送 m.room.encryption 状态事件。 */
  async enableEncryption(roomId: string, algorithm: string = 'm.megolm.v1.aes-sha2'): Promise<void> {
    const client = this.getClient()
    await client.sendStateEvent(roomId, 'm.room.encryption', { algorithm })
  }

  // ==================== Crypto Status ====================

  /** 汇总加密状态（交叉签名是否就绪、是否已启用密钥备份）；加密未启用时返回 null。 */
  async getCryptoStatus(): Promise<{ crossSigningReady: boolean; keyBackupEnabled: boolean } | null> {
    const crypto = this.getCrypto()
    if (!crypto) return null

    let crossSigningReady = false
    let keyBackupEnabled = false

    try {
      crossSigningReady = await crypto.isCrossSigningReady()
    } catch (err) {
      logger.warn('Check cross-signing ready failed:', err)
    }

    try {
      const backupManager = this.getKeyBackupManager()
      if (backupManager) {
        const backupInfo = await backupManager.checkKeyBackup()
        keyBackupEnabled = backupInfo !== null
      }
    } catch (err) {
      logger.warn('Check key backup status failed:', err)
    }

    return { crossSigningReady, keyBackupEnabled }
  }

  /** 判断端到端加密模块是否可用。 */
  async isEncryptionAvailable(): Promise<boolean> {
    return !!this.getCrypto()
  }

  // ==================== SDK Manager Requirements ====================

  /** 获取 SDK 设备密钥管理器，不可用时抛出错误。 */
  requireSDKDeviceKeysManager(): DeviceKeysManager {
    const manager = this.getSDKDeviceKeysManager()
    if (!manager) throw new Error('DeviceKeysManager not available')
    return manager
  }

  /** 获取 SDK 密钥备份管理器，不可用时抛出错误。 */
  requireSDKKeyBackupManager(): SDKKeyBackupManager {
    const manager = this.getSDKKeyBackupManager()
    if (!manager) throw new Error('SDKKeyBackupManager not available')
    return manager
  }

  /** 安全敏感路径（媒体上传）专用：状态为 unknown 时抛错，避免查询失败静默降级为明文上传。 */
  async requireRoomEncryptionState(roomId: string): Promise<boolean> {
    const state = await this.getRoomEncryptionState(roomId)
    if (state === 'unknown') {
      throw new Error('无法确定房间加密状态，已阻止上传以避免明文外发。请重试或重新进入该房间。')
    }
    return state === 'encrypted'
  }
}

export const cryptoSDKAdapter = new CryptoSDKAdapter()
