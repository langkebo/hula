import { onAction } from '@tauri-apps/plugin-notification'
import router from '@/router'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MobileNotificationAction')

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
 * 移动端通知点击跳转（K-41）：订阅官方插件 `onAction` 事件，
 * 从发送侧写入的 `extra.roomId` 定位来源房间并进入移动端会话页。
 * 路由按 roomId 进入 `mobileChatMain`，由该页在冷启动/会话未加载时补齐会话列表。
 */
export const startMobileNotificationAction = (): (() => void) => {
  if (!hasTauriRuntime()) return () => {}

  let disposed = false
  let unlisten: (() => void) | null = null

  void onAction((payload) => {
    if (disposed) return
    const roomId = extractNotificationRoomId(payload)
    if (!roomId) {
      logger.warn('通知点击载荷缺少 roomId，忽略跳转')
      return
    }
    logger.info(`通知点击跳转房间: ${roomId}`)
    void router
      .isReady()
      .then(() => router.push({ name: 'mobileChatMain', params: { roomId } }))
      .catch((err) => {
        logger.warn('通知点击跳转失败:', err)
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
