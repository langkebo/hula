import { formatMatrixError } from '@/common/matrixErrorTranslator'
import type { MatrixAuthData, VerificationRequest } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'
import type { CryptoHealthCallbacks, CryptoHealthStatus } from './CryptoHealthMonitor'
import { CryptoHealthMonitor } from './CryptoHealthMonitor'
import type {
  CrossSigningStatusResult,
  DeviceVerificationResult,
  KeyBackupRestoreResult,
  KeyBackupSetupResult,
  KeyExportResult,
  KeyImportResult
} from './CryptoSDKAdapter'
import { cryptoSDKAdapter } from './CryptoSDKAdapter'
import { clearCrossSigningLoginPassword, takeCrossSigningLoginPassword } from './crossSigningLoginCredential'
import type { CrossSigningAutoSetupStatus } from './cryptoAdapterTypes'
import type { EncryptionAlgorithm } from './MatrixCryptoService'
import { matrixCryptoService } from './MatrixCryptoService'
import { matrixVerificationService } from './MatrixVerificationService'
import { SessionRotationWatcher } from './sessionRotationWatcher'

const logger = createLogger('E2EEManager')

/** 登录后交叉签名自动初始化结果（K-22），用于状态记录与可观测性。 */
export type CrossSigningAutoBootstrapResult =
  | 'idle'
  | 'already-ready'
  | 'created'
  | 'existing-keys'
  | 'secret-storage-recovery'
  | 'local-keys-only'
  | 'no-credential'
  | 'failed'

interface E2EEStatus {
  isInitialized: boolean
  isCryptoEnabled: boolean
  isCrossSigningReady: boolean
  isKeyBackupEnabled: boolean
}

class MatrixE2EEManager {
  private isInitialized = false
  /** 本次会话是否已提示过"密钥备份未启用"（bootstrap 可能被重复触发） */
  private keyBackupNoticeReported = false
  private crossSigningAutoBootstrapResult: CrossSigningAutoBootstrapResult = 'idle'
  private healthMonitor: CryptoHealthMonitor = new CryptoHealthMonitor()
  /** 成员被移除时轮换 outbound 群会话（K-39）的监听器 */
  private readonly sessionRotation = new SessionRotationWatcher()

  /**
   * 初始化 E2EE：初始化 crypto → 校验环境 → 启动健康巡检。client 未就绪时跳过（不抛错）。
   */
  async bootstrapE2EE(): Promise<void> {
    const client = matrixClientService.getClient()
    if (!client) {
      logger.warn('客户端未初始化，跳过 E2EE 初始化')
      return
    }

    try {
      logger.info('开始初始化 E2EE 环境...')

      await matrixCryptoService.initializeCrypto()
      matrixVerificationService.initialize()
      this.sessionRotation.attach(client)

      await this.validateAndSetupE2EE()

      this.healthMonitor.start()

      this.isInitialized = true
      logger.info('E2EE 环境初始化完成')
    } catch (err) {
      // 引导失败时立即丢弃暂存的登录凭据，避免其在内存中滞留
      clearCrossSigningLoginPassword()
      logger.error(`E2EE 环境初始化失败: ${formatMatrixError(err)}`)
      throw err
    }
  }

  /**
   * 登录后交叉签名自动初始化（K-22，幂等、fail-soft）。
   *
   * - 4S 中已有交叉签名私钥：调用 SDK `bootstrapCrossSigning({ setupNewCrossSigning: false })`
   *   从 4S 导入私钥并为当前设备签名（先于公钥判断，避免新登录设备跳过恢复）。
   * - 账号已有公钥 / 本机私钥：跳过，避免覆盖账号级交叉签名密钥。
   * - 账号无任何交叉签名密钥且本次密码登录提供了 UIA 凭据：创建并上传。
   * 任何失败只记录状态与日志，不抛出、不阻塞登录。
   */
  private async autoBootstrapCrossSigning(prefetched?: CrossSigningAutoSetupStatus): Promise<void> {
    const password = takeCrossSigningLoginPassword()
    try {
      const status = prefetched ?? (await cryptoSDKAdapter.readCrossSigningStatusForAutoSetup())
      if (status.privateKeysInSecretStorage) {
        const restored = await cryptoSDKAdapter.restoreCrossSigningFromSecretStorage()
        if (restored !== 'skipped') {
          this.crossSigningAutoBootstrapResult = 'secret-storage-recovery'
          if (restored === 'failed') {
            logger.warn('从 4S 恢复交叉签名私钥失败（不阻塞登录），可稍后在设置中重新恢复')
          } else {
            logger.info('已从 4S 导入交叉签名私钥并签名当前设备')
          }
          return
        }
      }
      if (status.publicKeysOnDevice) {
        logger.info('账号已存在交叉签名公钥，跳过自动初始化以避免覆盖（请在已验证设备上验证本机）')
        this.crossSigningAutoBootstrapResult = 'existing-keys'
        return
      }
      if (status.privateKeysCachedLocally) {
        logger.warn('本机存在尚未上传的交叉签名私钥，跳过自动初始化以避免重复创建')
        this.crossSigningAutoBootstrapResult = 'local-keys-only'
        return
      }
      if (!password) {
        logger.info('无登录凭据，跳过交叉签名自动初始化（冷启动或 SSO 场景可在设置中手动初始化）')
        this.crossSigningAutoBootstrapResult = 'no-credential'
        return
      }
      await cryptoSDKAdapter.setupCrossSigning({ password, setupNewCrossSigning: true })
      this.crossSigningAutoBootstrapResult = 'created'
      logger.info('账号交叉签名已自动初始化')
    } catch (err) {
      this.crossSigningAutoBootstrapResult = 'failed'
      logger.warn(`交叉签名自动初始化失败（不阻塞登录）: ${formatMatrixError(err)}`)
    }
  }

  private async validateAndSetupE2EE(): Promise<void> {
    const client = matrixClientService.getClient()
    if (!client) return

    try {
      const isCryptoEnabled = await cryptoSDKAdapter.isEncryptionAvailable()
      if (!isCryptoEnabled) {
        logger.warn('加密模块未在客户端启用')
        return
      }

      const status = await matrixCryptoService.getCryptoStatus()
      logger.debug('当前 E2EE 状态:', status)

      // `getCryptoStatus()` 的 crossSigningReady 取全局 `isCrossSigningReady()`：
      // 在「身份已信任且 4S 有私钥」时即使本机缺私钥也返回 true（仅用于状态展示）。
      // SDK .10 的 `isCrossSigningReadyLocally()` 才表示本机私钥可立即使用，
      // 因此新登录设备仍按「4S 有私钥但本机未缓存」补一次 SDK 恢复。
      let autoStatus: CrossSigningAutoSetupStatus | null = null
      try {
        autoStatus = await cryptoSDKAdapter.readCrossSigningStatusForAutoSetup()
      } catch (err) {
        logger.warn(`读取交叉签名预检状态失败: ${formatMatrixError(err)}`)
      }
      const needsSecretStorageRestore = Boolean(
        autoStatus?.privateKeysInSecretStorage && !autoStatus?.privateKeysCachedLocally
      )

      if ((status && !status.crossSigningReady) || needsSecretStorageRestore) {
        logger.info('跨签名未就绪，尝试同步密钥...')
        await this.autoBootstrapCrossSigning(autoStatus ?? undefined)
      } else {
        clearCrossSigningLoginPassword()
        this.crossSigningAutoBootstrapResult = 'already-ready'
      }

      if (status && !status.keyBackupEnabled && !this.keyBackupNoticeReported) {
        // 未启用备份是**可引导的配置缺失**，不是故障：用 INFO，并按会话去重
        this.keyBackupNoticeReported = true
        logger.info('密钥备份未启用，建议用户设置密钥备份以防密钥丢失')
      }
    } catch (err) {
      logger.error(`校验 E2EE 环境失败: ${formatMatrixError(err)}`)
    }
  }

  /**
   * 汇总 E2EE 设置状态（是否初始化、加密是否启用、跨签名、密钥备份）。
   */
  async getE2EESettingsStatus(): Promise<E2EEStatus> {
    const client = matrixClientService.getClient()
    if (!client) {
      return {
        isInitialized: false,
        isCryptoEnabled: false,
        isCrossSigningReady: false,
        isKeyBackupEnabled: false
      }
    }

    const cryptoStatus = await matrixCryptoService.getCryptoStatus()
    const isCryptoEnabled = await cryptoSDKAdapter.isEncryptionAvailable()

    return {
      isInitialized: this.isInitialized,
      isCryptoEnabled,
      isCrossSigningReady: cryptoStatus?.crossSigningReady ?? false,
      isKeyBackupEnabled: cryptoStatus?.keyBackupEnabled ?? false
    }
  }

  /**
   * 惰性初始化：仅在尚未初始化时触发 bootstrapE2EE。
   */
  async ensureE2EEReady(): Promise<void> {
    if (!this.isInitialized) {
      await this.bootstrapE2EE()
    }
  }

  /**
   * 取跨签名与密钥备份的就绪状态；crypto 不可用时返回 null。
   */
  async getCryptoStatus(): Promise<{ crossSigningReady: boolean; keyBackupEnabled: boolean } | null> {
    return cryptoSDKAdapter.getCryptoStatus()
  }

  /**
   * 取跨签名私钥的就绪情况（三把私钥是否可用）。
   */
  async getCrossSigningStatus(): Promise<CrossSigningStatusResult> {
    return cryptoSDKAdapter.getCrossSigningStatus()
  }

  /**
   * crypto 是否已在该 client 上启用。
   */
  async isEncryptionAvailable(): Promise<boolean> {
    return cryptoSDKAdapter.isEncryptionAvailable()
  }

  /**
   * 列出指定用户的设备。这是查**他人**设备的唯一途径（`POST /keys/query`）。
   */
  async getDevices(userId: string) {
    return cryptoSDKAdapter.getDevices(userId)
  }

  /**
   * 取指定用户的单个设备信息。
   */
  async getDevice(userId: string, deviceId: string) {
    return cryptoSDKAdapter.getDevice(userId, deviceId)
  }

  /**
   * 把设备标记为已验证。
   * 写入的是**本地 crypto store**，不上报服务端；其他设备看不到这一判定。
   */
  async verifyDevice(userId: string, deviceId: string): Promise<void> {
    return cryptoSDKAdapter.verifyDevice(userId, deviceId)
  }

  /**
   * 取消设备的已验证标记（同样只作用于本地 crypto store）。
   */
  async unverifyDevice(userId: string, deviceId: string): Promise<void> {
    return cryptoSDKAdapter.unverifyDevice(userId, deviceId)
  }

  /**
   * 读设备的验证状态。
   * 唯一可信来源是本地 crypto store —— `/keys/query` 的响应里没有信任字段。
   */
  async getDeviceVerificationStatus(userId: string, deviceId: string): Promise<DeviceVerificationResult> {
    return cryptoSDKAdapter.getDeviceVerificationStatus(userId, deviceId)
  }

  /**
   * 发起设备验证请求。返回的只是请求对象：SAS 需**对端接受后**才产生，不能拿它当验证已完成。
   */
  async requestDeviceVerification(userId: string, deviceId: string): Promise<VerificationRequest | null> {
    return matrixCryptoService.requestDeviceVerification(userId, deviceId)
  }

  /**
   * 触发一次房间密钥备份上传到服务端备份版本。
   */
  async backupKeys(): Promise<void> {
    return cryptoSDKAdapter.backupKeys()
  }

  /**
   * 用口令初始化密钥备份（生成或恢复备份密钥）。
   */
  async setupKeyBackup(passphrase: string): Promise<KeyBackupSetupResult> {
    return cryptoSDKAdapter.setupKeyBackup(passphrase)
  }

  /**
   * 用备份密钥恢复房间密钥。
   */
  async restoreKeys(backupKey: string): Promise<KeyBackupRestoreResult> {
    return cryptoSDKAdapter.restoreKeys(backupKey)
  }

  /**
   * 导出房间密钥为可保存的字符串（可加口令保护）。
   */
  async exportKeys(passphrase?: string): Promise<KeyExportResult> {
    return cryptoSDKAdapter.exportKeys(passphrase)
  }

  /**
   * 导入此前导出的房间密钥。
   */
  async importKeys(data: string): Promise<KeyImportResult> {
    return cryptoSDKAdapter.importKeys(data)
  }

  /**
   * 初始化跨签名（可能需要密码或 UIA 认证参数）。
   */
  async setupCrossSigning(authParams?: {
    password?: string
    authData?: MatrixAuthData
    setupNewCrossSigning?: boolean
  }): Promise<void> {
    return cryptoSDKAdapter.setupCrossSigning(authParams)
  }

  /**
   * 判断房间是否启用加密。
   */
  async isRoomEncrypted(roomId: string): Promise<boolean> {
    return cryptoSDKAdapter.isRoomEncrypted(roomId)
  }

  /**
   * 为房间开启加密；默认算法 m.megolm.v1.aes-sha2。
   */
  async enableEncryption(roomId: string, algorithm?: EncryptionAlgorithm): Promise<void> {
    return matrixCryptoService.enableEncryption(roomId, algorithm)
  }

  /**
   * 启动 crypto 健康巡检。
   */
  startHealthMonitoring(): void {
    this.healthMonitor.start()
  }

  /**
   * 停止 crypto 健康巡检。
   */
  stopHealthMonitoring(): void {
    this.healthMonitor.stop()
  }

  /**
   * 读取最近一次健康巡检结果。
   */
  getHealthStatus(): CryptoHealthStatus {
    return this.healthMonitor.getStatus()
  }

  /**
   * 注册健康状态回调（异常与恢复时触发）。
   */
  registerHealthCallbacks(callbacks: CryptoHealthCallbacks): void {
    this.healthMonitor.registerCallbacks(callbacks)
  }

  /** 最近一次登录后交叉签名自动初始化结果（K-22）。 */
  getCrossSigningAutoBootstrapResult(): CrossSigningAutoBootstrapResult {
    return this.crossSigningAutoBootstrapResult
  }

  /**
   * 重置 E2EE 状态：停止巡检、清 crypto 缓存并复位初始化标记。登出/换账号时调用。
   */
  reset(): void {
    this.sessionRotation.detach()
    this.healthMonitor.stop()
    matrixVerificationService.reset()
    cryptoSDKAdapter.invalidateCryptoCache()
    this.isInitialized = false
    this.keyBackupNoticeReported = false
    this.crossSigningAutoBootstrapResult = 'idle'
    clearCrossSigningLoginPassword()
    logger.debug('E2EE 状态已重置')
  }
}

export const matrixE2EEBootstrapService = new MatrixE2EEManager()
