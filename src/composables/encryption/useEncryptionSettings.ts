import { computed, ref, watch } from 'vue'
import { createLogger } from '@/utils/Logger'
import { useDeviceSessions } from './useDeviceSessions'
import { useEncryption, type VerificationTransaction } from './useEncryption'
import { useEncryptionOverview } from './useEncryptionOverview'
import { useGlobalStrictMode } from './useGlobalStrictMode'

const logger = createLogger('useEncryptionSettings')

const HAD_VERIFIED_DEVICE_STORAGE_PREFIX = 'tjg.encryption.hadVerifiedDevice.'

function readHadVerifiedDeviceFlag(userId: string): boolean {
  if (!userId) return false
  try {
    return window.localStorage.getItem(`${HAD_VERIFIED_DEVICE_STORAGE_PREFIX}${userId}`) === '1'
  } catch {
    return false
  }
}

function persistHadVerifiedDeviceFlag(userId: string): void {
  if (!userId) return
  try {
    window.localStorage.setItem(`${HAD_VERIFIED_DEVICE_STORAGE_PREFIX}${userId}`, '1')
  } catch {
    // 本地存储不可用时不影响加密设置页展示
  }
}

interface RefreshEncryptionSettingsOptions {
  /** 是否加载桌面端专属的设备详情（本机指纹 + 待处理验证请求）；移动端无对应视图，默认关闭 */
  includeDeviceDetails?: boolean
}

interface RefreshEncryptionSettingsResult {
  encryptionEnabled: boolean
  devicesLoaded: boolean
}

/**
 * 加密设置页的双端共享实现（桌面 Naive UI / 移动 Vant 共用）。
 *
 * 承载加密总览、设备会话、严格模式、设备统计、设备指纹与待处理验证请求，
 * 并统一「总览 → 设备详情 → 设备列表」的刷新顺序；两端页面只保留视图与交互壳。
 */
export function useEncryptionSettings() {
  const overview = useEncryptionOverview()
  const sessions = useDeviceSessions()
  const strictMode = useGlobalStrictMode()
  const { getDeviceFingerprint, getPendingVerifications, cancelVerification, getHealthStatus } = useEncryption()

  const deviceFingerprint = ref('')
  const pendingVerifications = ref<VerificationTransaction[]>([])
  /** D-07：本机加密存储是否残留服务端已删除的旧设备密钥 */
  const localCryptoStoreStale = ref(false)

  // 「已验证设备」只认交叉签名验证：isVerified 还包含「本机手动标记」，不能计入已验证
  const verifiedDevicesCount = computed(
    () => sessions.devices.value.filter((device) => device.crossSigningVerified).length
  )
  const unverifiedDevicesCount = computed(
    () => sessions.devices.value.filter((device) => !device.crossSigningVerified).length
  )
  /**
   * 是否曾在本账号观察到已验证设备（按账号持久化）。
   *
   * 仅凭「当前没有任何已验证设备」会把「新设备首次登录且从未验证过设备」误判为
   * 删除/撤销了全部可信设备。只有曾经存在过已验证设备、之后归零才算信任降级；
   * 标记按账号隔离，避免同一浏览器切换账号互相影响。
   */
  const hadVerifiedDevice = ref(false)

  watch(
    verifiedDevicesCount,
    (count) => {
      const userId = sessions.userId?.value ?? ''
      if (!userId) {
        hadVerifiedDevice.value = false
        return
      }
      if (count > 0) {
        hadVerifiedDevice.value = true
        persistHadVerifiedDeviceFlag(userId)
        return
      }
      hadVerifiedDevice.value = readHadVerifiedDeviceFlag(userId)
    },
    { immediate: true }
  )

  watch(
    () => sessions.userId?.value ?? '',
    (userId) => {
      if (!userId) {
        hadVerifiedDevice.value = false
        return
      }
      if (verifiedDevicesCount.value === 0) {
        hadVerifiedDevice.value = readHadVerifiedDeviceFlag(userId)
      }
    },
    { immediate: true }
  )

  // 信任降级：交叉签名已建立，曾存在已验证设备，但已删除 / 撤销全部已验证设备，只剩未验证设备（K-53）
  const trustDegraded = computed(
    () =>
      overview.crossSigningSetup.value &&
      hadVerifiedDevice.value &&
      verifiedDevicesCount.value === 0 &&
      unverifiedDevicesCount.value > 0
  )

  /**
   * 账号级端到端加密是否已配置：4S 已存交叉签名私钥，或服务端已有密钥备份。
   * 已配置账号在新设备上不再展示「加密设置尚未完成 / 快速设置」，
   * 避免引导重复 bootstrap 覆盖已有安全密钥与备份。
   */
  const e2eeAccountConfigured = computed(() => overview.crossSigningSetup.value || overview.serverBackupExists.value)

  /** 账号级已配置但当前设备尚未完全就绪（待验证设备 / 待恢复密钥备份） */
  const e2eeDevicePending = computed(
    () => overview.encryptionEnabled.value && e2eeAccountConfigured.value && !overview.e2eeFullySetup.value
  )

  function formatFingerprint(key: string): string {
    return key.match(/.{1,4}/g)?.join(' ') || key
  }

  async function loadDeviceDetails() {
    try {
      const fingerprint = await getDeviceFingerprint()
      deviceFingerprint.value = fingerprint ? formatFingerprint(fingerprint) : ''
      pendingVerifications.value = await getPendingVerifications()
    } catch (error) {
      logger.error('Failed to load encryption device details', error)
    }
  }

  /** 读取加密健康检查结果中的旧 store 残留标记（D-07）；异常时保持上一次结果 */
  async function refreshLocalCryptoStoreStale(): Promise<void> {
    if (typeof getHealthStatus !== 'function') return
    try {
      const status = await getHealthStatus()
      localCryptoStoreStale.value = status?.localCryptoStoreStale === true
    } catch (error) {
      logger.error('Failed to check local crypto store staleness', error)
    }
  }

  /**
   * 双端统一刷新入口：先刷新加密总览，再按需加载设备详情，最后刷新设备会话列表。
   */
  async function refreshEncryptionSettings(
    options: RefreshEncryptionSettingsOptions = {}
  ): Promise<RefreshEncryptionSettingsResult> {
    const encryptionEnabled = await overview.loadOverview()
    if (encryptionEnabled && options.includeDeviceDetails) {
      await loadDeviceDetails()
    }
    if (encryptionEnabled) {
      await refreshLocalCryptoStoreStale()
    } else {
      localCryptoStoreStale.value = false
    }
    const devicesLoaded = await sessions.loadDevices()
    return { encryptionEnabled, devicesLoaded }
  }

  async function cancelPendingVerification(transactionId: string): Promise<void> {
    await cancelVerification(transactionId, 'User cancelled verification')
    pendingVerifications.value = pendingVerifications.value.filter((item) => item.transactionId !== transactionId)
  }

  return {
    ...overview,
    devices: sessions.devices,
    devicesLoading: sessions.loading,
    currentDeviceId: sessions.currentDeviceId,
    userId: sessions.userId,
    loadDevices: sessions.loadDevices,
    deleteDevice: sessions.deleteDevice,
    startDeviceVerification: sessions.startVerification,
    strictModeEnabled: strictMode.enabled,
    setStrictMode: strictMode.setEnabled,
    deviceFingerprint,
    pendingVerifications,
    verifiedDevicesCount,
    unverifiedDevicesCount,
    trustDegraded,
    localCryptoStoreStale,
    e2eeAccountConfigured,
    e2eeDevicePending,
    refreshEncryptionSettings,
    cancelPendingVerification
  }
}
