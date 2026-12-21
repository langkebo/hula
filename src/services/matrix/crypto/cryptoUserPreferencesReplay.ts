import { createLogger } from '@/utils/Logger'

const logger = createLogger('CryptoUserPreferencesReplay')

/**
 * 加密用户偏好的读取来源（由 main.ts 注册，避免 service → store 的循环依赖）。
 */
export interface CryptoUserPreferencesProvider {
  /** 同步确保偏好已从持久化存储加载 */
  ensureLoaded: () => void
  /** 是否自动信任交叉签名的设备 */
  isTrustCrossSignedDevicesEnabled: () => boolean
  /** 是否启用脱水设备自动维护 */
  isDehydratedDeviceAutoMaintenanceEnabled: () => boolean
}

let provider: CryptoUserPreferencesProvider | null = null

/** 注册加密用户偏好的读取来源 */
export function registerCryptoUserPreferences(next: CryptoUserPreferencesProvider): void {
  provider = next
}

/** 获取已注册的加密用户偏好读取来源 */
export function getCryptoUserPreferences(): CryptoUserPreferencesProvider | null {
  return provider
}

/** 重置加密用户偏好读取来源（仅测试使用） */
export function resetCryptoUserPreferencesForTest(): void {
  provider = null
}

/**
 * crypto 初始化完成后重放持久化的加密用户偏好。
 *
 * 动态 import 实际执行模块，避免 crypto 初始化链路静态依赖 SDK 适配器。
 * 失败仅记录日志，不阻断 crypto 初始化。
 */
export async function replayPersistedCryptoUserPreferences(): Promise<void> {
  if (!provider) {
    logger.debug('未注册加密用户偏好来源，跳过重放')
    return
  }
  try {
    provider.ensureLoaded()
    const { reapplyPersistedCryptoPreferences } = await import('./cryptoUserPreferences')
    await reapplyPersistedCryptoPreferences()
  } catch (error) {
    logger.warn('重放加密用户偏好失败:', error)
  }
}
