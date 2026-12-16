/**
 * 严格模式偏好注入点（轻量模块，不依赖 SDK / CryptoSDKAdapter）。
 *
 * 应用入口只需要注册偏好读取器，不应因此静态带入 SDK 加密栈。
 * `strictDevicePolicyBootstrap.ts` 会从此模块读取偏好并在 crypto 就绪后重放。
 */

export interface StrictDevicePolicyPreferences {
  /** 确保偏好设置已从存储加载（幂等） */
  ensureLoaded: () => void
  /** 全局「阻止未验证设备」开关 */
  isBlockUnverifiedDevicesEnabled: () => boolean
  /** 已登记的单房间严格模式覆盖（roomId 列表） */
  listRoomOverrides: () => readonly string[]
}

let preferences: StrictDevicePolicyPreferences | null = null

/** 注入严格模式偏好的读取器（应用入口在 pinia 激活后调用一次）。 */
export function registerStrictDevicePolicyPreferences(provider: StrictDevicePolicyPreferences): void {
  preferences = provider
}

/** 读取已注入的严格模式偏好；未注入时返回 null（启动早期或非登录态）。 */
export function getStrictDevicePolicyPreferences(): StrictDevicePolicyPreferences | null {
  return preferences
}
