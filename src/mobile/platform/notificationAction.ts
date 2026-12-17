import { onAction } from '@tauri-apps/plugin-notification'
import { TauriCommand } from '@/enums'
import router from '@/router'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'
import { resolveNotificationRoomId } from '@/utils/notificationTapRegistry'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

const logger = createLogger('MobileNotificationAction')

/** 原生侧（hula 插件）captured 的通知点击事件载荷（K-46）。 */
interface NativeNotificationTap {
  notificationId?: number | null
  actionId?: string | null
}

/**
 * 兼容两种通知事件载荷：
 * - Android 插件点击回调：`{ actionId, notification: { extra: { roomId } } }`
 * - 其他平台 / 测试直接传入 Options：`{ extra: { roomId } }`
 */
export const extractNotificationRoomId = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const nested = (record.notification ?? payload) as Record<string, unknown>
  const extra = nested.extra as Record<string, unknown> | undefined
  const roomId = extra?.roomId
  return typeof roomId === 'string' && roomId.length > 0 ? roomId : null
}

/**
 * 读取原生侧捕获的通知点击事件并按通知 ID 反查会话（K-46）。
 *
 * Android 通知插件的点击载荷里 `notification` 恒为 null，`extra.roomId` 丢失；
 * hula 插件从 Activity Intent 读取 `NotificationId` / `NotificationUserAction` 并缓存，
 * 这里消费后结合发送侧登记的「通知 ID → 会话 ID」映射定位房间。
 * 每次调用都会清空原生 pending，同时覆盖运行中点击与冷启动丢失事件。
 */
const resolveNativeNotificationRoomId = async (): Promise<string | null> => {
  const tap = await invokeSilently<NativeNotificationTap | null>(TauriCommand.TAKE_NOTIFICATION_TAP, {})
  const notificationId = tap?.notificationId
  if (typeof notificationId !== 'number') return null
  return resolveNotificationRoomId(notificationId)
}

const navigateToRoom = (roomId: string): void => {
  logger.info(`通知点击跳转房间: ${roomId}`)
  void router
    .isReady()
    .then(() => router.push({ name: 'mobileChatMain', params: { roomId } }))
    .catch((err) => {
      logger.warn('通知点击跳转失败:', err)
    })
}

/**
 * 移动端通知点击跳转（K-41 / K-46）：订阅官方插件 `onAction` 事件，
 * 从发送侧写入的 `extra.roomId` 定位来源房间并进入移动端会话页；
 * 载荷缺 roomId 时回退到原生捕获的通知 ID 反查。
 * 路由按 roomId 进入 `mobileChatMain`，由该页在冷启动/会话未加载时补齐会话列表。
 */
export const startMobileNotificationAction = (): (() => void) => {
  if (!hasTauriRuntime()) return () => {}

  let disposed = false
  let unlisten: (() => void) | null = null

  // 冷启动补齐：通知插件在 JS 监听注册前就会派发一次 actionPerformed（事件丢失），
  // 原生侧仍保留 pending 点击，启动时主动消费一次。
  void resolveNativeNotificationRoomId()
    .then((roomId) => {
      if (disposed || !roomId) return
      navigateToRoom(roomId)
    })
    .catch((err) => {
      logger.warn('消费原生通知点击事件失败:', err)
    })

  void onAction((payload) => {
    if (disposed) return
    const roomId = extractNotificationRoomId(payload)
    if (roomId) {
      navigateToRoom(roomId)
      return
    }
    // K-46：Android 点击载荷 notification 为 null，回退读取原生 Intent 捕获的通知 ID
    void resolveNativeNotificationRoomId()
      .then((fallbackRoomId) => {
        if (disposed) return
        if (fallbackRoomId) {
          navigateToRoom(fallbackRoomId)
          return
        }
        logger.warn('通知点击载荷缺少 roomId，忽略跳转')
      })
      .catch((err) => {
        logger.warn('解析通知点击房间失败:', err)
      })
  })
    .then((listener) => {
      if (disposed) {
        void listener.unregister()
        return
      }
      unlisten = () => {
        void listener.unregister()
      }
    })
    .catch((err) => {
      logger.warn('注册通知点击监听失败:', err)
    })

  return () => {
    disposed = true
    unlisten?.()
    unlisten = null
  }
}
