import { TauriCommand } from '@/enums'
import {
  isSystemNotificationPermissionGranted,
  requestSystemNotificationPermission
} from '@/services/matrix/notifications/systemNotificationPermission'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'
import { isAndroid } from '@/utils/PlatformConstants'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

const logger = createLogger('MobileMessageKeepAlive')

/** 单进程内只自动申请一次通知权限，避免每次进入主界面反复弹系统框。 */
let notificationPermissionPrompted = false
/** 前台服务是否已确认启动。 */
let keepAliveStarted = false
/** 是否处于「已进入主界面、应当保活」状态；离开主界面/退出登录置 false，供前台恢复重试判断。 */
let keepAliveRequested = false
/** system-resumed 重试监听是否已注册。 */
let resumeListenerRegistered = false

type KeepAliveStartResult = { started?: boolean; reason?: string } | boolean | null | undefined

/** 原生返回 `{ started: false }`、调用失败或为 null 时均视为未启动。 */
const isStartConfirmed = (result: KeepAliveStartResult): boolean => {
  if (result === null || result === undefined || result === false) return false
  if (typeof result === 'object') return result.started !== false
  return true
}

/** 启动保活前台服务；原生判定应用不在前台时会返回未启动，待 system-resumed 后重试。 */
const tryStartKeepAliveService = async (): Promise<void> => {
  if (keepAliveStarted) return
  const result = await invokeSilently<KeepAliveStartResult>(TauriCommand.START_MESSAGE_KEEP_ALIVE)
  if (!isStartConfirmed(result)) {
    keepAliveStarted = false
    logger.warn('启动消息同步保活前台服务失败，待应用回到前台后重试')
    return
  }
  keepAliveStarted = true
}

/** 注册一次前台恢复监听：应用回到前台且仍处于保活诉求下时补启动，避免后台期间启动失败后长期无保活。 */
const registerResumeRetry = (): void => {
  if (resumeListenerRegistered) return
  resumeListenerRegistered = true
  import('@tauri-apps/api/event')
    .then(({ listen }) => {
      void listen('system-resumed', () => {
        if (keepAliveRequested && !keepAliveStarted) {
          void tryStartKeepAliveService()
        }
      }).catch((err) => {
        logger.warn('监听 system-resumed 事件失败:', err)
      })
    })
    .catch((err) => {
      logger.warn('加载 Tauri 事件模块失败:', err)
    })
}

/** Android 13+ 首次进入主界面时申请一次通知权限；已授权直接短路。 */
const requestNotificationPermissionOnce = async (): Promise<void> => {
  if (notificationPermissionPrompted) return
  notificationPermissionPrompted = true
  try {
    const granted = await isSystemNotificationPermissionGranted()
    if (!granted) {
      await requestSystemNotificationPermission()
    }
  } catch (err) {
    logger.warn('申请 Android 通知权限失败:', err)
  }
}

/**
 * 启动 Android 消息同步保活前台服务，并在首次进入主界面时申请通知权限。
 *
 * D-01：顺序必须是「先启动前台服务、再申请通知权限」。通知权限弹窗会把应用切到后台，弹窗关闭
 * 瞬间应用尚未回到前台，此时调用 startForegroundService 会被 Android 12+ 判定为后台启动，
 * startForeground 抛 ForegroundServiceStartNotAllowedException，服务在进入前台前被销毁，
 * 系统再抛 ForegroundServiceDidNotStartInTimeException 导致进程崩溃。
 *
 * 未授权时先启动前台服务不会失败：Android 13+ 仅隐藏通知，服务仍可进入前台；用户允许后常驻通知即恢复展示。
 */
export const startMessageKeepAlive = async (): Promise<void> => {
  if (!isAndroid() || !hasTauriRuntime()) return

  keepAliveRequested = true
  registerResumeRetry()
  await tryStartKeepAliveService()
  await requestNotificationPermissionOnce()
}

/** 停止 Android 消息同步保活前台服务（退出登录/离开主界面时调用）。 */
export const stopMessageKeepAlive = async (): Promise<void> => {
  if (!isAndroid() || !hasTauriRuntime()) return
  keepAliveRequested = false
  if (!keepAliveStarted) return
  keepAliveStarted = false
  await invokeSilently(TauriCommand.STOP_MESSAGE_KEEP_ALIVE)
}
