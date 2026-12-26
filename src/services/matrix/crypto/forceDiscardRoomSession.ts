import { formatMatrixError } from '@/common/matrixErrorTranslator'
import type { MatrixClient } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('E2EEManager')

/**
 * 强制丢弃房间当前的 outbound Megolm 会话，使下一条消息使用新会话。
 *
 * 成员离开/被封禁（或被踢）后调用，避免被移除成员继续用旧会话密钥解密后续消息；
 * crypto 不可用或房间未启用加密时静默跳过。
 *
 * @param client Matrix 客户端
 * @param roomId 房间 ID
 */
export async function forceDiscardRoomSession(client: MatrixClient | null | undefined, roomId: string): Promise<void> {
  const crypto = client?.getCrypto?.()
  if (typeof crypto?.forceDiscardSession !== 'function') return
  try {
    await crypto.forceDiscardSession(roomId)
  } catch (err) {
    logger.warn(`成员移除后轮换 outbound 会话失败: ${formatMatrixError(err)}`)
  }
}
