import type { IContent, MatrixEvent } from '@/services/matrix/sdk'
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

/** 合并转发事件的 msgtype 与内容键（两端客户端约定） */
export const MERGE_FORWARD_MSGTYPE = 'com.hula.merge'
export const MERGE_FORWARD_KEY = 'com.hula.merge'

export interface MergeForwardSnapshotItem {
  event_id: string
  sender: string
  sender_name: string
  body: string
  timestamp: number
}

/** 生成合并转发快照条目：只取展示所需信息，不携带任何附件密钥/媒体地址 */
function buildMergeSnapshotItem(event: MatrixEvent): MergeForwardSnapshotItem {
  const content = event.getContent()
  const msgtype = typeof content.msgtype === 'string' ? content.msgtype : ''
  let summary = ''
  if (msgtype === 'm.image') summary = '[图片]'
  else if (msgtype === 'm.video') summary = '[视频]'
  else if (msgtype === 'm.audio' || msgtype === 'm.voice') summary = '[语音]'
  else if (msgtype === 'm.file') summary = '[文件]'
  else if (msgtype === 'm.location') summary = '[位置]'
  else if (msgtype === 'm.merge' || msgtype === MERGE_FORWARD_MSGTYPE || content[MERGE_FORWARD_KEY])
    summary = '[聊天记录]'
  else summary = typeof content.body === 'string' ? content.body : ''

  const sender = event.getSender() ?? ''
  return {
    event_id: event.getId() ?? '',
    sender,
    sender_name: event.sender?.name || sender.split(':')[0] || sender,
    body: summary,
    timestamp: event.getTs()
  }
}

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
          throw new Error('无法转发加密消息到未加密房间：这会泄露明文内容。请先为目标房间开启加密。')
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

  /**
   * 合并转发（D-18）：将多条源消息打包为一条合并聊天记录事件发往目标房间。
   * 内容带快照（发送者昵称 + 正文预览 + 时间），接收方即使没有源房间历史也能查看。
   */
  async forwardMergedMessages(
    sourceRoomId: string,
    eventIds: string[],
    targetRoomIds: string[]
  ): Promise<ForwardResult[]> {
    const events: MatrixEvent[] = []
    const snapshots: MergeForwardSnapshotItem[] = []

    for (const eventId of eventIds) {
      const event = await matrixMessageService.getRoomMessage(sourceRoomId, eventId)
      if (!event) {
        const message = `源消息不存在: ${eventId}`
        logger.error(`[MatrixForward] 合并转发失败: ${message}, source=${sourceRoomId}`)
        return targetRoomIds.map((roomId) => ({ roomId, success: false, error: message }))
      }
      events.push(event)
      snapshots.push(buildMergeSnapshotItem(event))
    }

    // 与逐条转发一致的安全门：源消息含加密正文/加密附件时，禁止落入未加密房间
    const carriesEncrypted = events.some((event) => {
      const content = event.getContent()
      const encryptedText = typeof event.isEncrypted === 'function' && event.isEncrypted()
      return encryptedText || hasEncryptedFile(content) || hasEncryptedThumbnail(content)
    })

    const mergeContent: EventContent = {
      msgtype: MERGE_FORWARD_MSGTYPE,
      body: `[聊天记录] ${snapshots.length} 条消息`,
      [MERGE_FORWARD_KEY]: {
        version: 1,
        title: '聊天记录',
        messages: snapshots
      }
    }

    const results = await Promise.all(
      targetRoomIds.map(async (roomId): Promise<ForwardResult> => {
        try {
          if (carriesEncrypted && !(await cryptoSDKAdapter.isRoomEncrypted(roomId))) {
            throw new Error('无法转发加密消息到未加密房间：这会泄露明文内容。请先为目标房间开启加密。')
          }
          const eventId = await matrixEventService.sendEvent(roomId, 'm.room.message', mergeContent)
          logger.info(`[MatrixForward] 合并转发成功: ${eventIds.length} 条 -> ${roomId}`)
          return { roomId, success: true, eventId }
        } catch (err) {
          const message = err instanceof Error ? err.message : '合并转发失败'
          logger.error(`[MatrixForward] 合并转发失败 -> ${roomId}, ${message}`)
          return { roomId, success: false, error: message }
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
