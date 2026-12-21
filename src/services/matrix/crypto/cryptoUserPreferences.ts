import { createLogger } from '@/utils/Logger'
import { cryptoSDKAdapter } from './CryptoSDKAdapter'
import { getCryptoUserPreferences } from './cryptoUserPreferencesReplay'

const logger = createLogger('CryptoUserPreferences')

function safeGetCrypto() {
  try {
    return cryptoSDKAdapter.getCrypto()
  } catch (error) {
    logger.debug('crypto 尚未就绪，跳过用户偏好施加:', error)
    return null
  }
}

/**
 * 把“是否自动信任交叉签名设备”施加到 SDK。
 *
 * 默认策略为不自动信任（false），初始化时显式下发以避免 SDK 默认值（true）泄漏。
 */
export function applyTrustCrossSignedDevices(enabled: boolean): boolean {
  const crypto = safeGetCrypto()
  if (!crypto || typeof crypto.setTrustCrossSignedDevices !== 'function') {
    logger.warn('crypto 不可用，无法应用交叉签名信任偏好')
    return false
  }
  try {
    crypto.setTrustCrossSignedDevices(enabled)
    return true
  } catch (error) {
    logger.warn('应用交叉签名信任偏好失败:', error)
    return false
  }
}

/**
 * 把“是否启用脱水设备自动维护”施加到 SDK。
 *
 * - 关闭：仅停止周期维护定时器，不删除既有脱水设备，也绝不调用
 *   `resetEncryption` / `resetKey` 兜底清理。
 * - 开启：由用户显式触发，在 SDK 支持时启动脱水（`createNewKey: false`，
 *   不强制轮换密钥），由 SDK 负责周期性维护。
 */
export async function applyDehydratedDeviceAutoMaintenance(enabled: boolean): Promise<boolean> {
  if (!enabled) {
    stopDehydratedDeviceMaintenance()
    return true
  }

  const crypto = safeGetCrypto()
  if (!crypto || typeof crypto.isDehydrationSupported !== 'function' || typeof crypto.startDehydration !== 'function') {
    logger.warn('crypto 不可用，无法启用脱水设备自动维护')
    return false
  }
  try {
    const supported = await crypto.isDehydrationSupported()
    if (!supported) {
      logger.warn('当前环境不支持脱水设备，跳过自动维护')
      return false
    }
    await crypto.startDehydration({ createNewKey: false })
    logger.info('已启用脱水设备自动维护')
    return true
  } catch (error) {
    logger.warn('启用脱水设备自动维护失败:', error)
    return false
  }
}

/** 仅取消 SDK 的周期维护定时器；不触碰既有脱水设备与密钥 */
function stopDehydratedDeviceMaintenance(): void {
  try {
    const manager = cryptoSDKAdapter.getExtendedClient().getDehydratedDeviceManager?.()
    const stop = (manager as { stop?: unknown } | undefined)?.stop
    if (typeof stop === 'function') {
      ;(stop as () => void).call(manager)
    }
  } catch (error) {
    logger.debug('crypto 尚未就绪或管理器不可用，跳过停止脱水维护定时器:', error)
  }
}

/** crypto 初始化后按持久化偏好重新施加 */
export async function reapplyPersistedCryptoPreferences(): Promise<void> {
  const preferences = getCryptoUserPreferences()
  if (!preferences) return
  applyTrustCrossSignedDevices(preferences.isTrustCrossSignedDevicesEnabled())
  await applyDehydratedDeviceAutoMaintenance(preferences.isDehydratedDeviceAutoMaintenanceEnabled())
}
