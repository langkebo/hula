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
/** 防止重复 start / 在未启动情况下 stop 的无意义调用。 */
let keepAliveStarted = false

/**
 * 启动 Android 消息同步保活前台服务，并在首次进入主界面时申请通知权限。
 *
 * 通知权限只申请一次：Android 13+ 全新安装默认未授权，不主动申请则后台通知永远发不出去；
 * 已授权用户走 `isSystemNotificationPermissionGranted` 短路，不会看到任何弹窗。
 * 保活前台服务让退后台后的 WebView 仍能持续 Sliding Sync，从而触发前端系统通知。
 */
export const startMessageKeepAlive = async (): Promise<void> => {
  if (!isAndroid() || !hasTauriRuntime()) return

  if (!notificationPermissionPrompted) {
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

  if (keepAliveStarted) return
  keepAliveStarted = true
  const result = await invokeSilently(TauriCommand.START_MESSAGE_KEEP_ALIVE)
  if (result === null) {
    // 调用失败时复位，下次进入主界面可重试（如前台服务被系统回收后重建）
    keepAliveStarted = false
    logger.warn('启动消息同步保活前台服务失败')
  }
}

/** 停止 Android 消息同步保活前台服务（退出登录/离开主界面时调用）。 */
export const stopMessageKeepAlive = async (): Promise<void> => {
  if (!isAndroid() || !hasTauriRuntime()) return
  if (!keepAliveStarted) return
  keepAliveStarted = false
  await invokeSilently(TauriCommand.STOP_MESSAGE_KEEP_ALIVE)
}
