import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { StoresEnum } from '@/enums'
import { cryptoSDKAdapter } from '@/services/matrix/crypto/CryptoSDKAdapter'
import {
  type CrossSigningState,
  classifyCrossSigningState,
  isCrossSigningKeysLost
} from '@/services/matrix/crypto/crossSigningState'
import type { StoreCrossSigningKeysResult } from '@/services/matrix/crypto/cryptoAdapterTypes'
import type { KeyBackupTrustStatus } from '@/services/matrix/crypto/keyBackupTypes'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'
import { matrixEncryptionContextService } from '@/services/matrix/crypto/MatrixEncryptionContextService'
import { matrixEncryptionService } from '@/services/matrix/crypto/MatrixEncryptionService'
import { matrixKeyBackupService } from '@/services/matrix/crypto/MatrixKeyBackupService'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import {
  deriveLocalStoreEncryptionLevel,
  type LocalStoreEncryptionLevel
} from '@/services/secure/localStoreEncryptionStatus'
import { getSecureStorageBackendInfo, type SecureStorageBackendInfo } from '@/services/secure/secureStorage'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('EncryptionStore')

export const useEncryptionStore = defineStore(StoresEnum.ENCRYPTION, () => {
  // === State ===
  const encryptionEnabled = ref(false)
  const securityKeyConfigured = ref(false)
  const crossSigningSetup = ref(false)
  /** 交叉签名**私钥**已存入服务端密钥存储（4S）—— 决定换设备/清缓存后能否恢复 */
  const crossSigningKeysInSecretStorage = ref(false)
  /**
   * 私钥**只在本机**（本机有私钥但未入 4S）⇒ 真实的可恢复性缺口。
   *
   * 与 `crossSigningSetup` 的区别：后者=「私钥已入 4S」，本值=「已建立交叉签名但没存进 4S」。
   * 用 `publicKeysOnDevice` 之外的信息判定：只要本机能取到私钥且 4S 里没有，就该提示用户。
   * 查询失败一律置 false（宁可漏提示，也不要在查不到时报警吓人）。
   */
  const crossSigningKeysLocalOnly = ref(false)
  /**
   * 交叉签名健康状态（O-6）：区分「从未建立」「私钥仅本机」「可从 4S 恢复」
   * 与「服务端有公钥但私钥丢失」；后者必须引导输入账号密码重置交叉签名。
   */
  const crossSigningState = ref<CrossSigningState>('unknown')
  const backupEnabled = ref(false)
  const backupVersion = ref('')
  /** 服务端是否存在密钥备份版本（与当前会话是否已接入独立，供新设备展示恢复入口） */
  const serverBackupExists = ref(false)
  /** 服务端最新备份版本号（当前会话未接入时用于展示与关闭备份） */
  const serverBackupVersion = ref('')
  const backupKeyCount = ref(0)
  /** 备份信任健康态（isKeyBackupTrusted）：trusted / degraded，供设置页展示与修复提示 */
  const backupTrust = ref<KeyBackupTrustStatus>({
    level: 'unavailable',
    trusted: false,
    matchesDecryptionKey: false,
    version: null
  })
  const deviceVerified = ref(false)
  const needsRotation = ref(false)
  const loading = ref(false)
  const loaded = ref(false)
  // Rust Crypto 初始化失败状态（登录后检查）
  const cryptoInitFailed = ref(false)
  const cryptoInitError = ref<string | null>(null)
  /**
   * F-4：本地密钥库加密状态（三级，见 localStoreEncryptionStatus.ts）。
   *
   * 之所以要显式暴露：SDK 只拒绝「未加密的**内存** store」，未加密的 IndexedDB store
   * 是被静默允许的 —— 不接出来，密钥库降级在生产环境没有任何可观测信号。
   */
  const localStoreEncryption = ref<LocalStoreEncryptionLevel>('unknown')
  /** 安全存储后端事实（未检测为 null，不猜） */
  const secureStorageBackend = ref<SecureStorageBackendInfo | null>(null)
  /**
   * crypto 生命周期失配（Batch 4.1）：解绑被拒 / 已停止的 crypto 被复用。
   *
   * 与 `cryptoInitFailed` 分开：后者是「本次初始化没成功」，本字段是「时序被破坏」——
   * 前者会让用户发不出加密消息（需横幅提示），后者的 crypto 可能仍是好的，
   * 但**同一 client 复用时**会静默失效，故只作为诊断/客服可见信号，不参与用户横幅判定。
   */
  const cryptoLifecycleWarning = ref<string | null>(null)

  // === Getters ===
  const e2eeFullySetup = computed(
    () => encryptionEnabled.value && securityKeyConfigured.value && crossSigningSetup.value && backupEnabled.value
  )

  const setupProgress = computed(() => {
    let completed = 0
    const total = 4
    if (encryptionEnabled.value) completed++
    if (securityKeyConfigured.value) completed++
    if (crossSigningSetup.value) completed++
    if (backupEnabled.value) completed++
    return { completed, total, percentage: Math.round((completed / total) * 100) }
  })

  /**
   * 安全密钥是否「已建立」：本机就绪或私钥已入 4S 均视为已设置。
   * 统一加密页与安全与隐私页的展示口径，避免同一账号跨页出现相反状态（D-17）。
   */
  const securityKeyEstablished = computed(() => securityKeyConfigured.value || crossSigningSetup.value)
  /** 服务端保留旧交叉签名公钥但本机/4S 无私钥（O-6），需密码重置交叉签名 */
  const crossSigningKeysLost = computed(() => isCrossSigningKeysLost(crossSigningState.value))

  let cryptoStateSubscribed = false

  /**
   * 订阅 Rust Crypto 状态变化：启动期（尤其 reload 后）crypto 可能仍在初始化，
   * 首帧读到的是 attempted=true / initialized=false 的中间态。初始化完成后自动重读，
   * 避免设置页长期停在 cryptoInitFailed=true。
   */
  function ensureCryptoStateSubscription(): void {
    if (cryptoStateSubscribed) return
    if (typeof matrixClientService.onRustCryptoStateChange !== 'function') return
    cryptoStateSubscribed = true
    matrixClientService.onRustCryptoStateChange(() => {
      const wasFailed = cryptoInitFailed.value
      loadCryptoInitStatus()
      if (wasFailed && !cryptoInitFailed.value) {
        void loadEncryptionStatus()
      }
    })
  }

  // === Actions ===
  async function loadEncryptionStatus() {
    // CAP-08：只读降级只看「尝试初始化且失败」（cryptoInitFailed）。
    // 设置窗口会独立于聊天窗口挂载，这里先同步刷新一次诊断，避免用到过期值。
    loadCryptoInitStatus()
    if (loading.value) return
    loading.value = true

    try {
      const { isCryptoEnabled } = matrixEncryptionContextService.getCurrentSessionContext()
      encryptionEnabled.value = isCryptoEnabled

      if (!isCryptoEnabled) {
        loaded.value = true
        return
      }

      const results = await Promise.allSettled([
        loadSecurityKeyStatus(),
        loadCrossSigningStatus(),
        loadBackupStatus(),
        loadRotationStatus()
      ])

      for (const result of results) {
        if (result.status === 'rejected') {
          logger.warn('Partial encryption status load failed:', result.reason)
        }
      }

      loaded.value = true
    } catch (error) {
      logger.error('Failed to load encryption status', error)
    } finally {
      loading.value = false
    }
  }

  async function loadSecurityKeyStatus() {
    try {
      const cryptoStatus = await matrixCryptoService.getCryptoStatus()
      securityKeyConfigured.value = cryptoStatus?.crossSigningReady ?? false
    } catch {
      securityKeyConfigured.value = false
    }
  }

  async function loadCrossSigningStatus() {
    try {
      const crossSigningInfo = await cryptoSDKAdapter.getCrossSigningStatus()
      crossSigningSetup.value = crossSigningInfo.isSetup
      crossSigningKeysInSecretStorage.value = crossSigningInfo.privateKeysInSecretStorage
      crossSigningKeysLocalOnly.value =
        crossSigningInfo.privateKeysCachedLocally && !crossSigningInfo.privateKeysInSecretStorage
      crossSigningState.value = classifyCrossSigningState(crossSigningInfo)
    } catch {
      crossSigningSetup.value = false
      crossSigningKeysInSecretStorage.value = false
      crossSigningKeysLocalOnly.value = false
      crossSigningState.value = 'unknown'
    }
  }

  /**
   * 把已知的交叉签名私钥补存进既有 4S（幂等）。
   *
   * 返回 `'needs-setup'` 表示 4S 本身还不存在 —— 此时**不能**走这条路（SDK 会新建一个
   * 用户从未见过的 4S 密钥），调用方应引导用户去「安全密钥/安全备份」设置流程。
   */
  async function storeCrossSigningKeysInSecretStorage(): Promise<StoreCrossSigningKeysResult> {
    const result = await cryptoSDKAdapter.storeCrossSigningKeysInSecretStorage()
    if (result === 'stored' || result === 'already-stored') {
      await loadCrossSigningStatus()
    }
    return result
  }

  async function loadBackupStatus() {
    try {
      const [backupInfo, activeVersion, trustStatus] = await Promise.all([
        matrixKeyBackupService.checkKeyBackup(),
        matrixKeyBackupService.getActiveSessionBackupVersion(),
        matrixKeyBackupService.getBackupTrustStatus()
      ])
      backupTrust.value = trustStatus
      backupKeyCount.value = backupInfo?.count ?? 0
      // 服务端备份存在性与「当前会话是否已接入」分开记录：
      // 新设备登录时服务器已有备份，但当前会话尚未恢复密钥，仍应展示版本与恢复入口
      serverBackupExists.value = Boolean(backupInfo)
      serverBackupVersion.value = backupInfo?.version ?? ''
      // 仅当服务端存在备份版本且当前会话已实际接入（已信任/导入密钥）时才视为已备份
      if (backupInfo && activeVersion) {
        backupEnabled.value = true
        backupVersion.value = activeVersion
      } else {
        backupEnabled.value = false
        backupVersion.value = ''
      }
    } catch {
      backupEnabled.value = false
      backupVersion.value = ''
      serverBackupExists.value = false
      serverBackupVersion.value = ''
      backupTrust.value = {
        level: 'unavailable',
        trusted: false,
        matchesDecryptionKey: false,
        version: null
      }
    }
  }

  async function loadRotationStatus() {
    try {
      const rotationStatus = await matrixEncryptionService.getKeyRotationStatus()
      needsRotation.value = rotationStatus.needsRotation
    } catch {
      needsRotation.value = false
    }
  }

  async function loadDeviceVerification() {
    try {
      const { userId, deviceId } = matrixEncryptionContextService.getCurrentSessionContext()
      if (userId && deviceId) {
        const { matrixVerificationService } = await import('@/services/matrix/crypto/MatrixVerificationService')
        deviceVerified.value = await matrixVerificationService.isDeviceVerified(userId, deviceId)
      }
    } catch {
      deviceVerified.value = false
    }
  }

  function markSecurityKeyConfigured() {
    securityKeyConfigured.value = true
  }

  function markCrossSigningSetup() {
    crossSigningSetup.value = true
  }

  function markBackupEnabled(version?: string, count?: number) {
    backupEnabled.value = true
    serverBackupExists.value = true
    if (version) {
      backupVersion.value = version
      serverBackupVersion.value = version
    }
    if (count !== undefined) backupKeyCount.value = count
  }

  function markDeviceVerified() {
    deviceVerified.value = true
  }

  /**
   * 检查 Rust Crypto 初始化状态（登录后调用）。
   * 若 crypto 未成功初始化，则 cryptoInitFailed=true，加密房间将无法发送消息。
   */
  function loadCryptoInitStatus() {
    ensureCryptoStateSubscription()
    try {
      const state = matrixClientService.getRustCryptoDebugState()
      // 仅当尝试过初始化（attempted=true）但未成功（initialized=false）时判定为失败，
      // 排除"未登录"（skippedReason='missing-client-or-access-token'）等正常跳过情况
      const failed = state.attempted && !state.initialized
      cryptoInitFailed.value = failed
      cryptoInitError.value = failed ? (state.error ?? state.skippedReason ?? 'unknown') : null
      // Batch 4.1：把生命周期失配也接到这个刷新点上（此前只在日志里可见）。
      const lifecycle = matrixClientService.getCryptoLifecycleDiagnostics()
      cryptoLifecycleWarning.value = lifecycle.staleCryptoReuseWarning ?? lifecycle.lastBindingReleaseRejection
      if (failed) {
        logger.warn(`[EncryptionStore] Crypto 初始化失败，加密房间将无法发送消息: ${cryptoInitError.value}`)
      }
    } catch (err) {
      logger.error('[EncryptionStore] 加载 Crypto 初始化状态失败:', err)
      cryptoInitFailed.value = false
      cryptoInitError.value = null
      cryptoLifecycleWarning.value = null
    }
  }

  /**
   * F-4：加载本地密钥库加密状态。
   *
   * 与 `loadCryptoInitStatus` 分开是因为安全存储后端信息需要一次异步 IPC；
   * 判定逻辑放在纯函数里（可单测），这里只做取值与兜底。
   */
  async function loadLocalStoreEncryptionStatus(): Promise<void> {
    let storeEncrypted: boolean | null = null
    try {
      storeEncrypted = matrixClientService.getRustCryptoDebugState().storeEncrypted
    } catch (err) {
      logger.warn('[EncryptionStore] 读取 crypto store 加密状态失败:', err)
    }

    let info: SecureStorageBackendInfo | null = null
    try {
      info = await getSecureStorageBackendInfo()
    } catch (err) {
      logger.warn('[EncryptionStore] 读取安全存储后端信息失败:', err)
    }

    secureStorageBackend.value = info
    localStoreEncryption.value = deriveLocalStoreEncryptionLevel(storeEncrypted, info)
    if (localStoreEncryption.value === 'plaintext') {
      logger.error('[EncryptionStore] 本地密钥库未加密：私钥与房间密钥将以明文落盘')
    }
  }

  return {
    // State
    encryptionEnabled,
    securityKeyConfigured,
    crossSigningSetup,
    crossSigningKeysInSecretStorage,
    crossSigningKeysLocalOnly,
    crossSigningState,
    backupEnabled,
    backupVersion,
    serverBackupExists,
    serverBackupVersion,
    backupKeyCount,
    backupTrust,
    deviceVerified,
    needsRotation,
    loading,
    loaded,
    cryptoInitFailed,
    cryptoLifecycleWarning,
    cryptoInitError,
    localStoreEncryption,
    secureStorageBackend,
    loadLocalStoreEncryptionStatus,
    // Getters
    e2eeFullySetup,
    setupProgress,
    securityKeyEstablished,
    crossSigningKeysLost,
    // Actions
    loadEncryptionStatus,
    loadSecurityKeyStatus,
    loadCrossSigningStatus,
    loadBackupStatus,
    loadRotationStatus,
    loadDeviceVerification,
    loadCryptoInitStatus,
    markSecurityKeyConfigured,
    markCrossSigningSetup,
    storeCrossSigningKeysInSecretStorage,
    markBackupEnabled,
    markDeviceVerified
  }
})
