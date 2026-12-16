import { createLogger } from '@/utils/Logger'
import { matrixCryptoService } from '../crypto/MatrixCryptoService'
import type { MatrixClient } from '../sdk'
import { getRoomMessage, retryDecryptMessage } from './messageQueryHelpers'

const logger = createLogger('MatrixMessageService')

const DEFAULT_MEGOLM_ALGORITHM = 'm.megolm.v1.aes-sha2'

/**
 * 重试解密 UTD 事件；若仍失败，立即通过标准 `m.room_key_request` 向同账号其它设备请求密钥。
 *
 * 仅调用本地 `attemptDecryption` 不会通知持有密钥的设备，必须显式发起请求。
 * 请求参数取自加密事件 wire content；缺少 `session_id`/`sender_key` 时无法构造合规请求，跳过并告警。
 * 返回值为重试后是否已成功解密；密钥请求为异步副作用，失败仅记录日志不抛出。
 */
export async function retryDecryptAndRequestKey(
  client: MatrixClient,
  roomId: string,
  eventId: string
): Promise<boolean> {
  const decrypted = await retryDecryptMessage(client, roomId, eventId)
  if (decrypted) return true

  try {
    const event = await getRoomMessage(client, roomId, eventId)
    if (!event?.isEncrypted() || !event.isDecryptionFailure()) return false

    const wireContent = event.getWireContent()
    const sessionId = typeof wireContent.session_id === 'string' ? wireContent.session_id : ''
    const senderKey = typeof wireContent.sender_key === 'string' ? wireContent.sender_key : ''
    const algorithm =
      typeof wireContent.algorithm === 'string' && wireContent.algorithm
        ? wireContent.algorithm
        : DEFAULT_MEGOLM_ALGORITHM
    if (!sessionId || !senderKey) {
      logger.warn(`[MatrixMessage] 无法发起房间密钥请求：wire content 缺少 session_id/sender_key: ${roomId}/${eventId}`)
      return false
    }
    await matrixCryptoService.createRoomKeyRequest(roomId, sessionId, algorithm, senderKey)
  } catch (err) {
    logger.warn(`[MatrixMessage] 为 UTD 事件发起密钥请求失败: ${roomId}/${eventId}: ${err}`)
  }
  return false
}
