import { computed } from 'vue'
import {
  applyDehydratedDeviceAutoMaintenance,
  applyTrustCrossSignedDevices
} from '@/services/matrix/crypto/cryptoUserPreferences'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('CryptoUserPreferences')

/**
 * 加密用户偏好的双端共享实现：
 * - 交叉签名信任策略（默认不自动信任）
 * - 脱水设备自动维护（默认关闭，用户显式开启）
 *
 * 偏好写入 setting store；crypto 未就绪时仅持久化，由 crypto 初始化后的
 * `replayPersistedCryptoUserPreferences()` 重放。
 */
export function useCryptoUserPreferences() {
  const settingStore = useSettingStore()

  const trustCrossSignedDevices = computed(() => settingStore.trustCrossSignedDevicesEnabled)
  const dehydratedDeviceAutoMaintenance = computed(() => settingStore.dehydratedDeviceAutoMaintenanceEnabled)

  function setTrustCrossSignedDevices(value: boolean) {
    settingStore.setTrustCrossSignedDevices(value)
    if (!applyTrustCrossSignedDevices(value)) {
      logger.warn('crypto not ready; trust preference saved and will take effect after crypto init')
    }
  }

  async function setDehydratedDeviceAutoMaintenance(value: boolean): Promise<boolean> {
    settingStore.setDehydratedDeviceAutoMaintenance(value)
    const applied = await applyDehydratedDeviceAutoMaintenance(value)
    if (!applied && value) {
      logger.warn('dehydrated device auto maintenance could not be enabled; preference saved')
    }
    return applied
  }

  return {
    trustCrossSignedDevices,
    dehydratedDeviceAutoMaintenance,
    setTrustCrossSignedDevices,
    setDehydratedDeviceAutoMaintenance
  }
}
