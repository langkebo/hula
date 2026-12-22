import { invoke } from '@tauri-apps/api/core'
import { isPermissionGranted, requestPermission } from '@tauri-apps/plugin-notification'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { openExternalUrl } from '@/utils/ExternalUrl'
import { createLogger } from '@/utils/Logger'
import { isMac, isWindows } from '@/utils/PlatformConstants'

const logger = createLogger('SystemNotificationPermission')

/**
 * 申请权限的超时上限；超时后回查原生状态，避免 Android 已授权时 Promise 永久挂起（K-47）。
 * 必须远大于用户看清并点击系统权限弹窗的时间：超时提前返回会让调用方在用户授权前就
 * 启动保活前台服务，系统会把该通知判为无权限而丢弃，用户点「允许」后也不再补发。
 */
export const REQUEST_PERMISSION_TIMEOUT_MS = 120_000

/** 系统通知权限状态（插件只区分是否已授权，其余情况统一视为未授权）。 */
export type SystemNotificationPermissionStatus = 'granted' | 'denied' | 'unsupported'

/**
 * 直接向原生层查询通知权限（K-47）。
 *
 * 插件 JS 侧在启动时把 `is_permission_granted` 结果缓存到闭包与 `window.Notification.permission`
 * （`configurable: false`，外部无法重置），用户到系统设置授权后 `isPermissionGranted()` 仍返回旧值。
 * 这里绕过插件 JS 缓存直查原生命令；非 Tauri 环境或命令不可用时返回 null，由调用方回退插件实现。
 */
async function queryNativePermissionGranted(): Promise<boolean | null> {
  if (!hasTauriRuntime()) return null
  try {
    const granted = await invoke<boolean | null>('plugin:notification|is_permission_granted')
    return typeof granted === 'boolean' ? granted : null
  } catch (err) {
    logger.warn(`[MatrixNotification] 原生通知权限查询失败: ${err}`)
    return null
  }
}

/**
 * 带超时保护的权限申请（K-47）。
 *
 * Android 端原生 `requestPermissions` 在已授权时既不 resolve 也不回调，直接 await 会永久挂起；
 * 超时返回 null 后由调用方回查原生状态确认最终结果。
 */
async function requestPermissionWithTimeout(): Promise<NotificationPermission | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const requestPromise = requestPermission().catch((err) => {
    logger.warn(`[MatrixNotification] 系统通知权限申请调用失败: ${err}`)
    return null
  })
  try {
    return await Promise.race([
      requestPromise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), REQUEST_PERMISSION_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 发送系统通知前的权限门。
 *
 * `@tauri-apps/plugin-notification` 的 `sendNotification` 返回 `void`（实现是
 * `new window.Notification(...)`），没有 Promise 可以 await，插件内部的 invoke 失败也接不住，
 * 因此调用点唯一能做的失败隔离就是「发之前先判权限」。
 *
 * **这里只检查、不申请**：系统权限的申请入口是设置页（`NotificationSettings.vue`
 * 的 `requestSystemNotificationPermission()` 路径）。后台消息到达时弹权限框既打断用户，又容易在
 * 首条消息时被误拒，通知热路径不该承担这个交互。
 *
 * 非 Tauri 运行时 / 插件不可用时 `isPermissionGranted()` 会抛错：降级为「无权限」并记日志。
 */
export async function isSystemNotificationPermissionGranted(): Promise<boolean> {
  const native = await queryNativePermissionGranted()
  if (native !== null) return native
  try {
    return await isPermissionGranted()
  } catch (err) {
    logger.warn(`[MatrixNotification] 系统通知权限检查失败（视为无权限）: ${err}`)
    return false
  }
}

/**
 * 读取系统通知权限状态，供设置页展示真实状态（C-12）。
 *
 * 插件没有「未决定」概念：未授权即 `denied`，用户只能通过系统设置或再次触发申请改变。
 */
export async function getSystemNotificationPermissionStatus(): Promise<SystemNotificationPermissionStatus> {
  const native = await queryNativePermissionGranted()
  if (native !== null) return native ? 'granted' : 'denied'
  try {
    return (await isPermissionGranted()) ? 'granted' : 'denied'
  } catch (err) {
    logger.warn(`[MatrixNotification] 系统通知权限状态不可用: ${err}`)
    return 'unsupported'
  }
}

/**
 * 申请系统通知权限（C-12）。仅在用户主动打开通知开关时调用。
 */
export async function requestSystemNotificationPermission(): Promise<boolean> {
  try {
    // 先原生直查：Android 已授权时 requestPermissions 不 resolve 也不返回，
    // 必须绕开插件缓存并在调用申请前短路（K-47）。
    if ((await queryNativePermissionGranted()) === true) return true

    if ((await requestPermissionWithTimeout()) === 'granted') return true

    // 兜底复核原生状态：授权结果可能来自系统设置页或超时挂起后已生效
    return (await queryNativePermissionGranted()) === true
  } catch (err) {
    logger.warn(`[MatrixNotification] 申请系统通知权限失败: ${err}`)
    return false
  }
}

/** 当前平台是否支持跳转系统通知设置页。 */
export function canOpenSystemNotificationSettings(): boolean {
  return isMac() || isWindows()
}

const SYSTEM_NOTIFICATION_SETTINGS_URI = {
  macos: 'x-apple.systempreferences:com.apple.preference.notifications',
  windows: 'ms-settings:notifications'
} as const

/**
 * 跳转系统通知设置页（C-12）。
 *
 * Linux 没有统一 URI，返回 `false` 由调用方给出文案引导，不静默失败。
 */
export async function openSystemNotificationSettings(): Promise<boolean> {
  const uri = isMac()
    ? SYSTEM_NOTIFICATION_SETTINGS_URI.macos
    : isWindows()
      ? SYSTEM_NOTIFICATION_SETTINGS_URI.windows
      : null
  if (!uri) return false

  const opened = await openExternalUrl(uri)
  if (!opened) {
    logger.warn('[MatrixNotification] 打开系统通知设置失败')
  }
  return opened
}
