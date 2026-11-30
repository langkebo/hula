import type { MatrixEvent } from 'matrix-js-sdk'
import type { IContent } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { cryptoSDKAdapter } from '../crypto/CryptoSDKAdapter'
import { matrixEventService } from '../MatrixEventService'
import { matrixMessageService } from './MatrixMessageService'

const logger = createLogger('MatrixForwardService')

interface ForwardResult {
  roomId: string
  success: boolean
  eventId?: string
  error?: string
}

type EventContent = IContent

/**
 * 判断内容是否携带**已解密**的加密附件描述符。
 *
 * SDK 的 `event.getContent()` 返回解密后的内容，因此加密房间里的附件会带着
 * `file.key.k`（AES 解密密钥）出现在这里。把它原样发进明文房间等于公开该密钥。
 *
 * @param content 事件内容
 */
function hasEncryptedFile(content: EventContent): boolean {
  const file = content.file
  if (typeof file !== 'object' || file === null) return false
  const key = (file as { key?: unknown }).key
  const url = (file as { url?: unknown }).url
  return typeof url === 'string' && typeof key === 'object' && key !== null
}

/** 判断内容是否携带加密缩略图描述符 */
function hasEncryptedThumbnail(content: EventContent): boolean {
  return hasEncryptedFile({ file: content.thumbnail_file })
}

class MatrixForwardService {
  /** 将事件以引用关系转发到目标房间并返回新事件 ID */
  async forwardEvent(event: MatrixEvent, roomId: string): Promise<string> {
    try {
      const eventType = event.getType()
      const content = event.getContent()
      const carriesEncryptedMedia = hasEncryptedFile(content) || hasEncryptedThumbnail(content)
      const carriesEncryptedText = typeof event.isEncrypted === 'function' && event.isEncrypted()

      // 安全门：加密消息（含加密附件）只能转发进加密房间。
      // 加密消息的 getContent() 已是解密后的明文，转发进明文房间会直接泄露正文；
      // 加密附件还会公开 file.key.k，导致附件失去端到端保护。
      if (carriesEncryptedMedia || carriesEncryptedText) {
        if (!(await cryptoSDKAdapter.isRoomEncrypted(roomId))) {
          if (carriesEncryptedMedia) {
            throw new Error('无法转发加密附件到未加密房间：这会泄露该附件的解密密钥。请先为目标房间开启加密。')
          }
          throw new Error(
            'Cannot forward an encrypted message to an unencrypted room: it would expose plaintext content.'
          )
        }
      }

      const eventId = event.getId()
      return await matrixEventService.sendEvent(roomId, eventType, {
        ...content,
        'm.relates_to': {
          rel_type: 'm.reference',
          ...(eventId !== undefined ? { event_id: eventId } : {})
        }
      })
    } catch (err) {
      logger.error(`[Forward] 转发事件失败: ${err}`)
      throw err
    }
  }

  /** 将事件并发转发到多个房间并返回逐房间结果 */
  async forwardEventToMultipleRooms(event: MatrixEvent, roomIds: string[]): Promise<ForwardResult[]> {
    const results = await Promise.all(
      roomIds.map(async (roomId): Promise<ForwardResult> => {
        try {
          const eventId = await this.forwardEvent(event, roomId)
          logger.info(`[MatrixForward] 转发成功: ${event.getId()} -> ${roomId}`)
          return {
            roomId,
            success: true,
            eventId
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : '转发失败'
          logger.error(`[MatrixForward] 转发失败: ${event.getId()} -> ${roomId}, ${message}`)
          return {
            roomId,
            success: false,
            error: message
          }
        }
      })
    )

    return results
  }

  async forwardRoomMessages(
    sourceRoomId: string,
    eventIds: string[],
    targetRoomIds: string[]
  ): Promise<ForwardResult[]> {
    const results: ForwardResult[] = []

    for (const eventId of eventIds) {
      const event = await matrixMessageService.getRoomMessage(sourceRoomId, eventId)
      if (!event) {
        const message = `源消息不存在: ${eventId}`
        logger.error(`[MatrixForward] ${message}, source=${sourceRoomId}`)
        results.push(
          ...targetRoomIds.map((roomId) => ({
            roomId,
            success: false,
            error: message
          }))
        )
        continue
      }

      const forwarded = await this.forwardEventToMultipleRooms(event, targetRoomIds)
      results.push(...forwarded)
    }

    return results
  }
}

export const matrixForwardService = new MatrixForwardService()
