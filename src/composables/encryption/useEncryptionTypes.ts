import type { Ref } from 'vue'
import type {
  CrossSigningInfo,
  VerificationRequest as CryptoVerificationRequest,
  EncryptionSettings,
  KeyBackupInfo,
  KeyRotationRecord,
  KeyRotationStatus,
  KeyValidityResult,
  SetupKeyBackupOptions
} from '@/services/matrix/crypto/MatrixEncryptionService'
import type { VerificationTransaction } from '@/services/matrix/crypto/MatrixVerificationService'
import type { MatrixAuthData } from '@/types/matrix-extensions'

/**
 * useEncryption 组合式函数返回的能力集合
 */
export interface UseEncryptionResult {
  isEncryptionEnabled: Ref<boolean>
  isCrossSigningReady: Ref<boolean>

  isEncryptionAvailable: () => Promise<boolean>
  isRoomEncrypted: (roomId: string) => Promise<boolean>
  enableRoomEncryption: (roomId: string, settings?: Partial<EncryptionSettings>) => Promise<void>
  getEncryptionSettings: (roomId: string) => Promise<EncryptionSettings | null>

  getCrossSigningInfo: () => Promise<CrossSigningInfo>
  getCrossSigningStatus: () => Promise<import('@/services/matrix/crypto/cryptoAdapterTypes').CrossSigningStatusResult>
  setupCrossSigning: (authParams?: { password?: string; authData?: MatrixAuthData }) => Promise<void>
  resetCrossSigning: (authParams?: { password?: string; authData?: MatrixAuthData }) => Promise<void>
  checkCrossSigningReady: () => Promise<boolean>

  setupKeyBackup: (input?: string | SetupKeyBackupOptions) => Promise<string>
  getKeyBackupInfo: () => Promise<KeyBackupInfo | null>
  restoreFromBackup: (recoveryKey: string) => Promise<{ imported: number; total: number }>
  restoreFromBackupWithPassphrase: (passphrase: string) => Promise<{ imported: number; total: number }>
  deleteKeyBackup: () => Promise<void>
  /** 确保密钥备份版本存在（内部走 SDK resetKeyBackup）；返回 false 表示加密未启用 */
  ensureKeyBackupVersion: () => Promise<boolean>

  getKeyRotationStatus: () => Promise<KeyRotationStatus>
  rotateKeys: () => Promise<{ success: boolean; keyId: string; rotatedAt: number }>
  getCurrentDeviceId: () => string | null
  getRotationHistory: (deviceId: string) => Promise<KeyRotationRecord[]>
  configureKeyRotation: (enabled: boolean, intervalDays?: number) => Promise<void>
  checkNeedsRotation: () => Promise<boolean>
  /** 校验单个密钥有效性；返回 null 表示无法判定，调用方不得当作「有效」 */
  checkKeyValidity: (keyId: string) => Promise<KeyValidityResult | null>
  revokeOldKeys: (deviceId: string, keyIds: string[]) => Promise<number>

  trustDevice: (userId: string, deviceId: string) => Promise<void>
  untrustDevice: (userId: string, deviceId: string) => Promise<void>
  blockDevice: (userId: string, deviceId: string) => Promise<void>
  unblockDevice: (userId: string, deviceId: string) => Promise<void>
  getDeviceTrustLevel: (
    userId: string,
    deviceId: string
  ) => Promise<{
    isVerified: boolean
    isCrossSigningVerified: boolean
    isTofu: boolean
  }>
  requestDeviceVerification: (
    userId: string,
    deviceId: string,
    methods?: string[]
  ) => Promise<CryptoVerificationRequest | null>
  requestUserVerification: (userId: string, methods?: string[]) => Promise<string>

  startSasVerification: (userId: string, deviceId: string) => Promise<string>
  /** 验证本账号的其它设备（发起对当前会话的 SAS 验证） */
  startSasVerificationWithCurrentUser: (deviceId: string) => Promise<string>
  acceptVerification: (transactionId: string) => Promise<void>
  confirmSas: (transactionId: string) => Promise<void>
  cancelVerification: (transactionId: string, reason: string) => Promise<void>
  getPendingVerifications: () => Promise<VerificationTransaction[]>
  /** 读取当前事务的 SAS（emoji / decimal）；事务未进入 Started 阶段时抛错。 */
  getSasView: (
    transactionId: string
  ) => Promise<import('@/services/matrix/crypto/MatrixVerificationService').SasVerificationView>
  /**
   * 等待 SAS 就绪（对端接受后才产生）。**不要用 getSasView 代替**：
   * 发完请求立刻读只会拿到错误，UI 会退化成「没有可比对内容也让用户确认」。
   */
  waitForSasView: (
    transactionId: string,
    options?: { shouldAbort?: () => boolean }
  ) => Promise<import('@/services/matrix/crypto/MatrixVerificationService').SasVerificationView>
  /**
   * 等待设备真正进入已验证状态（crypto store 的 `isVerified()`）。
   *
   * `confirmSas` 只发送本端 MAC，**不代表**设备已可信：对端可能点「不匹配」或压根
   * 没确认。因此「验证成功」必须以本方法返回 `true` 为准。
   */
  waitForDeviceVerified: (
    userId: string,
    deviceId: string,
    options?: { timeoutMs?: number; intervalMs?: number; shouldAbort?: () => boolean }
  ) => Promise<boolean>

  exportRoomKeys: () => Promise<string>
  importRoomKeys: (keysJson: string) => Promise<{ imported: number; total: number }>
  getUnverifiedDevicesInRoom: (roomId: string) => Promise<string[]>
  /** 未验证设备完整明细（含 userId / deviceId，供「本机 / 历史设备 / 对端」分类） */
  getUnverifiedDeviceDetailsInRoom: (
    roomId: string
  ) => Promise<import('@/services/matrix/crypto/cryptoAdapterTypes').DeviceInfo[]>

  getCurrentSessionContext: () => { userId: string | null; deviceId: string | null; isCryptoEnabled: boolean }
  getDeviceFingerprint: (userId?: string | null, deviceId?: string | null) => Promise<string | null>

  getHealthStatus: () => Promise<import('@/services/matrix/crypto/CryptoHealthMonitor').CryptoHealthStatus>
  registerHealthCallbacks: (
    callbacks: import('@/services/matrix/crypto/CryptoHealthMonitor').CryptoHealthCallbacks
  ) => void
  startHealthMonitor: () => void
  stopHealthMonitor: () => void
}
