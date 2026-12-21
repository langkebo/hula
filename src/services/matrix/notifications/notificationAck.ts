import { createLogger } from '@/utils/Logger'

const logger = createLogger('NotificationAck')

/**
 * ack 与降级回执只需要「通知确认 + 强制已读回执」两个能力，因此不引用完整 `MatrixClient`：
 * 结构化的最小接口既避免了 SDK 边界扩散，也让测试可以直接传桩对象。
 */
interface NotificationAckCapableClient {
  getNotificationsManager(): {
    ackNotification(notificationId: string): Promise<unknown>
  }
  getReadReceiptsManager(): {
    sendReceiptForce(roomId: string, receiptType: string, eventId: string): Promise<unknown>
  }
}

let ackEndpointAvailableCache: boolean | null = null
let ackCheckTimestamp = 0
const ACK_CHECK_TTL = 5 * 60 * 1000

/** 清空 ack 端点可用性缓存（登出 / 切账号时回收，避免把上一个账号的探测结果带过去）。 */
export function clearAckEndpointCache(): void {
  ackEndpointAvailableCache = null
  ackCheckTimestamp = 0
}

/** 通过 SDK `NotificationsManager.ackNotification` 确认通知；客户端未就绪或请求失败时返回 `false`。 */
export async function ackNotification(
  getClient: () => NotificationAckCapableClient,
  notificationId: string
): Promise<boolean> {
  try {
    await getClient().getNotificationsManager().ackNotification(notificationId)
    logger.info(`[MatrixNotification] 通知确认成功: ${notificationId}`)
    return true
  } catch (err) {
    logger.error(`[MatrixNotification] 通知确认失败: ${err}`)
    return false
  }
}

/** 用强制已读回执兜底：ack 端点不可用时把通知当已读处理。 */
async function sendReadReceipt(
  client: NotificationAckCapableClient,
  roomId: string,
  eventId: string
): Promise<boolean> {
  try {
    await client.getReadReceiptsManager().sendReceiptForce(roomId, 'm.read', eventId)
    logger.info(`[MatrixNotification] 已读回执发送成功: ${roomId}/${eventId}`)
    return true
  } catch (err) {
    logger.error(`[MatrixNotification] 已读回执发送失败: ${err}`)
    return false
  }
}

/**
 * 确认通知并带 ack → 已读回执的自动降级。
 *
 * 端点可用性探测结果按 `ACK_CHECK_TTL` 缓存：服务端不支持 ack 时不必每条通知都白试一次，
 * 但缓存过期后会重新探测，避免服务端升级后被永久钉死在回执路径。
 *
 * 客户端**惰性解析**：只有真正要发请求的分支才调用 `getClient()`；
 * ack 走 SDK `NotificationsManager`，客户端未就绪时 `ackNotification` 返回 `false` 并转入回执兜底。
 *
 * @param getClient 客户端提供者（可抛错表示未初始化）
 * @param notificationId 通知 ID
 * @param roomId 兜底回执要标记的房间
 * @param eventId 兜底回执要标记的事件
 */
export async function ackNotificationWithFallback(
  getClient: () => NotificationAckCapableClient,
  notificationId: string,
  roomId: string,
  eventId: string
): Promise<{ success: boolean; method: 'ack' | 'receipt' }> {
  const now = Date.now()
  if (ackEndpointAvailableCache !== null && now - ackCheckTimestamp < ACK_CHECK_TTL) {
    if (ackEndpointAvailableCache) {
      const ok = await ackNotification(getClient, notificationId)
      return { success: ok, method: 'ack' }
    }
    const ok = await sendReadReceipt(getClient(), roomId, eventId)
    return { success: ok, method: 'receipt' }
  }

  const ok = await ackNotification(getClient, notificationId)
  if (ok) {
    ackEndpointAvailableCache = true
    ackCheckTimestamp = now
    return { success: true, method: 'ack' }
  }

  logger.info(`[MatrixNotification] ack 端点不可用，回退到已读回执: ${notificationId}`)
  ackEndpointAvailableCache = false
  ackCheckTimestamp = now
  const receiptOk = await sendReadReceipt(getClient(), roomId, eventId)
  return { success: receiptOk, method: 'receipt' }
}
