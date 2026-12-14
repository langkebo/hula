import type { ISendEventResponse, MatrixEvent } from 'matrix-js-sdk'
import { MatrixEventType, MatrixFormat, MatrixMsgType } from '@/common/matrixConstants'
import type { MsgEnum } from '@/enums'
import { offlineQueueService } from '@/services/offline/OfflineQueueService'
import { upsertBurnEntry } from '@/utils/burnLedger'
import { collectMediaUrls } from '@/utils/burnMedia'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixCryptoService } from '../crypto/MatrixCryptoService'
import { matrixEventService } from '../MatrixEventService'
import { registerBurnTrack } from './burnTrackRetry'
import { matrixMessageRelationService } from './MatrixMessageRelationService'
import { matrixReactionService } from './MatrixReactionService'
import { matrixReceiptService } from './MatrixReceiptService'
import { buildSendContent } from './messageContentBuilder'
import type { MessageListOptions, MessageListResult, MessageSearchOptions } from './messageQueryHelpers'
import {
  getMessageEvents,
  getMessageList,
  getMsgList,
  getMsgListByIds,
  getRawMessageJson,
  getRoomMessage,
  getUnreadMessages,
  retryDecryptMessage
} from './messageQueryHelpers'

const logger = createLogger('MatrixMessageService')

export type { MessageListOptions, MessageListResult, MessageSearchOptions } from './messageQueryHelpers'

export interface SendMessagePayload {
  id?: string
  roomId: string
  msgType: MsgEnum
  body: unknown
  /** 客户端事务 ID：由临时消息 ID 派生，重试/离线重放共用同一值以触发服务端去重 */
  txId?: string
  burnAfterRead?: boolean
  burnExpiresInMs?: number
}

const MESSAGE_SEND_MAX_RETRIES = 3
const MESSAGE_SEND_RETRY_DELAY_MS = 1000
const MESSAGE_SEND_RETRY_BACKOFF = 2
const DEFAULT_MEGOLM_ALGORITHM = 'm.megolm.v1.aes-sha2'

const NON_RETRYABLE_ERROR_PATTERNS = ['does not support encryption', 'Event blocked by other events not yet sent']

function isNonRetryableError(error: Error): boolean {
  return NON_RETRYABLE_ERROR_PATTERNS.some((pattern) => error.message.includes(pattern))
}

/**
 * Matrix 消息服务 — 发送、撤回、编辑、查询与已读回执。
 *
 * 实现已拆分为两个子模块：
 * - messageContentBuilder：纯函数，将业务 body 转换为 Matrix content
 * - messageQueryHelpers：纯函数，接收 client 参数的消息查询逻辑
 *
 * 本文件保留：事件 ID 管理、发送重试、离线入队、已读回执。
 */
class MatrixMessageService extends BaseMatrixService {
  private localToRemoteEventIdMap: Map<string, string> = new Map()

  // ===== 事件 ID 管理 =====

  isLocalEventId(eventId: string): boolean {
    return eventId.startsWith('local-')
  }

  getRemoteEventId(localEventId: string): string | undefined {
    return this.localToRemoteEventIdMap.get(localEventId)
  }

  resolveEventId(eventId: string): string {
    if (this.isLocalEventId(eventId)) {
      return this.getRemoteEventId(eventId) ?? eventId
    }
    return eventId
  }

  registerSentMessage(localEventId: string, remoteEventId: string): void {
    if (this.isLocalEventId(localEventId)) {
      this.localToRemoteEventIdMap.set(localEventId, remoteEventId)
      logger.info(`[MatrixMessage] 已注册本地→远程事件 ID 映射: ${localEventId} -> ${remoteEventId}`)
    }
  }

  // ===== 发送重试 =====

  private async sendWithRetry<T>(sendFn: () => Promise<T>, operationName: string): Promise<T> {
    let lastError: Error | null = null
    let delay = MESSAGE_SEND_RETRY_DELAY_MS

    for (let attempt = 1; attempt <= MESSAGE_SEND_MAX_RETRIES; attempt++) {
      try {
        return await sendFn()
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        if (isNonRetryableError(lastError)) {
          logger.error(`[MatrixMessage] ${operationName} failed (non-retryable): ${lastError.message}`)
          throw lastError
        }
        if (attempt < MESSAGE_SEND_MAX_RETRIES) {
          logger.error(
            `[MatrixMessage] ${operationName} failed (attempt ${attempt}/${MESSAGE_SEND_MAX_RETRIES}): ${lastError.message}, retrying in ${delay}ms...`
          )
          await new Promise((resolve) => setTimeout(resolve, delay))
          delay *= MESSAGE_SEND_RETRY_BACKOFF
        } else {
          logger.error(
            `[MatrixMessage] ${operationName} failed after ${MESSAGE_SEND_MAX_RETRIES} attempts: ${lastError.message}`
          )
        }
      }
    }
    throw lastError
  }

  // ===== 消息发送 =====

  async sendMessageStream(roomId: string, content: string, txId?: string): Promise<ISendEventResponse> {
    return this.sendTextMessage(roomId, content, txId)
  }

  async sendStructuredMessage(payload: SendMessagePayload): Promise<ISendEventResponse> {
    const content = buildSendContent(payload)
    const txId = payload.txId ?? (payload.id ? `tx-${payload.id}` : undefined)

    // H-9：与普通消息保持一致，离线时统一走离线队列，而不是直接抛网络错误。
    // 阅后即焚例外：TTL 登记必须发生在发送成功后，离线入队无法保证服务端按时 redact，
    // 会导致「承诺焚毁却永远不焚毁」，因此直接拒绝而不是静默降级。
    if (payload.burnAfterRead && !navigator.onLine) {
      throw new Error('阅后即焚消息需要在线发送')
    }

    if (!navigator.onLine) {
      const id = offlineQueueService.enqueue('message', payload.roomId, {
        roomId: payload.roomId,
        eventType: MatrixEventType.ROOM_MESSAGE,
        content,
        ...(txId ? { txId } : {})
      })
      logger.info(`[MatrixMessage] 离线状态，已将结构化消息入队: ${payload.roomId} (queueId: ${id})`)
      return { event_id: `local-${id}` } as ISendEventResponse
    }

    return this.sendWithRetry(async () => {
      const eventId = txId
        ? await matrixEventService.sendEvent(payload.roomId, MatrixEventType.ROOM_MESSAGE, content, txId)
        : await matrixEventService.sendEvent(payload.roomId, MatrixEventType.ROOM_MESSAGE, content)
      if (payload.id && this.isLocalEventId(payload.id)) {
        this.registerSentMessage(payload.id, eventId)
      }
      if (payload.burnAfterRead && payload.burnExpiresInMs && payload.burnExpiresInMs > 0) {
        const ttlMs = payload.burnExpiresInMs
        const userId = this.getClient().getUserId()
        const mediaUrls = collectMediaUrls(content)
        if (userId) {
          upsertBurnEntry(userId, {
            eventId,
            roomId: payload.roomId,
            senderId: userId,
            ttlMs,
            deleteAt: 0,
            state: 'pending',
            mediaUrls,
            updatedAt: Date.now(),
            trackState: 'pending',
            trackAttempts: 0
          })
          // 登记失败不降级为本地焚毁：保留 pending 由调度器补偿重试。
          void registerBurnTrack(userId, { roomId: payload.roomId, eventId, ttlMs, mediaUrls })
        }
      }
      logger.info(`[MatrixMessage] Structured message sent to ${payload.roomId}: ${eventId}`)
      return { event_id: eventId } as ISendEventResponse
    }, 'sendStructuredMessage')
  }

  async sendTextMessage(roomId: string, content: string, txId?: string): Promise<ISendEventResponse> {
    if (!navigator.onLine) {
      const id = offlineQueueService.enqueue('message', roomId, {
        roomId,
        eventType: MatrixEventType.ROOM_MESSAGE,
        content: { msgtype: MatrixMsgType.TEXT, body: content }
      })
      logger.info(`[MatrixMessage] 离线状态，已将文本消息入队: ${roomId} (queueId: ${id})`)
      return { event_id: `local-${id}` } as ISendEventResponse
    }

    return this.sendWithRetry(async () => {
      const client = this.getClient()
      const txnId = txId || `m${Date.now()}`
      const response = await client.sendTextMessage(roomId, content, txnId)
      logger.info(`[MatrixMessage] Text message sent to ${roomId}: ${txnId}`)
      return response
    }, 'sendTextMessage')
  }

  async sendHtmlMessage(roomId: string, body: string, html: string, txId?: string): Promise<ISendEventResponse> {
    if (!navigator.onLine) {
      const id = offlineQueueService.enqueue('message', roomId, {
        roomId,
        eventType: MatrixEventType.ROOM_MESSAGE,
        content: { msgtype: MatrixMsgType.TEXT, body, format: MatrixFormat.HTML, formatted_body: html }
      })
      logger.info(`[MatrixMessage] 离线状态，已将 HTML 消息入队: ${roomId} (queueId: ${id})`)
      return { event_id: `local-${id}` } as ISendEventResponse
    }

    return this.sendWithRetry(async () => {
      const client = this.getClient()
      const txnId = txId || `m${Date.now()}`
      const response = await client.sendHtmlMessage(roomId, txnId, body, html)
      logger.info(`[MatrixMessage] HTML message sent to ${roomId}: ${txnId}`)
      return response
    }, 'sendHtmlMessage')
  }

  async sendEmoteMessage(roomId: string, content: string, txId?: string): Promise<ISendEventResponse> {
    if (!navigator.onLine) {
      const id = offlineQueueService.enqueue('message', roomId, {
        roomId,
        eventType: MatrixEventType.ROOM_MESSAGE,
        content: { msgtype: 'm.emote', body: content }
      })
      logger.info(`[MatrixMessage] 离线状态，已将 Emote 消息入队: ${roomId} (queueId: ${id})`)
      return { event_id: `local-${id}` } as ISendEventResponse
    }

    return this.sendWithRetry(async () => {
      const client = this.getClient()
      const txnId = txId || `m${Date.now()}`
      // SDK 真实方法名是 `sendEmoteMessage(roomId, body, txnId?)` —— 注意实参顺序与本函数不同
      // （旧代码调用幻影方法 `client.sendEmote(roomId, txnId, content)`）。
      const response = await client.sendEmoteMessage(roomId, content, txnId)
      logger.info(`[MatrixMessage] Emote message sent to ${roomId}: ${txnId}`)
      return response
    }, 'sendEmoteMessage')
  }

  // ===== 消息撤回与编辑 =====

  async recallMessage(roomId: string, eventId: string, txId?: string): Promise<void> {
    const resolvedId = this.resolveEventId(eventId)
    if (this.isLocalEventId(resolvedId)) {
      throw new Error('Cannot recall a message that has not been sent yet (local ID)')
    }

    if (!navigator.onLine) {
      offlineQueueService.enqueue('redact', roomId, { roomId, eventId: resolvedId })
      logger.info(`[MatrixMessage] 离线状态，已将撤回消息操作入队: ${roomId}/${resolvedId}`)
      return
    }

    try {
      const client = this.getClient()
      const txnId = txId || `m${Date.now()}`
      await client.redactEvent(roomId, resolvedId, txnId)
      logger.info(`[MatrixMessage] Message redacted in ${roomId}: ${resolvedId}`)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to recall message: ${err}`)
      throw err
    }
  }

  async editMessage(roomId: string, eventId: string, newContent: string): Promise<ISendEventResponse> {
    const resolvedId = this.resolveEventId(eventId)
    if (this.isLocalEventId(resolvedId)) {
      throw new Error('Cannot edit a message that has not been sent yet (local ID)')
    }
    try {
      const newEventId = await matrixMessageRelationService.editMessage(roomId, resolvedId, { body: newContent })
      logger.info(`[MatrixMessage] Message edited in ${roomId}: ${resolvedId}`)
      return { event_id: newEventId } as ISendEventResponse
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to edit message: ${err}`)
      throw err
    }
  }

  // ===== 表情回应 =====

  async addReaction(roomId: string, eventId: string, reaction: string): Promise<void> {
    try {
      await matrixReactionService.addReaction(roomId, eventId, reaction)
      logger.info(`[MatrixMessage] Reaction added to ${eventId} in ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to add reaction: ${err}`)
      throw err
    }
  }

  async removeReaction(roomId: string, eventId: string, _reaction: string, reactionEventId: string): Promise<void> {
    try {
      await matrixReactionService.removeReaction(roomId, reactionEventId)
      logger.info(`[MatrixMessage] Reaction removed from ${eventId} in ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to remove reaction: ${err}`)
      throw err
    }
  }

  // ===== 消息查询（委托 messageQueryHelpers）=====

  async getMessageEvents(roomId: string, options?: MessageSearchOptions): Promise<MatrixEvent[]> {
    return getMessageEvents(this.getClient(), roomId, options)
  }

  async getRoomMessage(roomId: string, eventId: string): Promise<MatrixEvent | null> {
    return getRoomMessage(this.getClient(), roomId, eventId)
  }
  /** 重试解密 UTD 事件（SDK `attemptDecryption({ isRetry: true })`，实现见 messageQueryHelpers）；失败返回 false。 */
  async retryDecryptMessage(roomId: string, eventId: string): Promise<boolean> {
    return retryDecryptMessage(this.getClient(), roomId, eventId)
  }

  /**
   * 重试解密 UTD 事件；若仍失败，立即通过标准 `m.room_key_request` 向同账号其它设备请求密钥。
   *
   * 仅调用本地 `attemptDecryption` 不会通知持有密钥的设备，必须显式发起请求。
   * 请求参数取自加密事件 wire content；缺少 `session_id`/`sender_key` 时无法构造合规请求，跳过并告警。
   * 返回值为重试后是否已成功解密；密钥请求为异步副作用，失败仅记录日志不抛出。
   */
  async retryDecryptAndRequestKey(roomId: string, eventId: string): Promise<boolean> {
    const client = this.getClient()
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
        logger.warn(
          `[MatrixMessage] 无法发起房间密钥请求：wire content 缺少 session_id/sender_key: ${roomId}/${eventId}`
        )
        return false
      }
      await matrixCryptoService.createRoomKeyRequest(roomId, sessionId, algorithm, senderKey)
    } catch (err) {
      logger.warn(`[MatrixMessage] 为 UTD 事件发起密钥请求失败: ${roomId}/${eventId}: ${err}`)
    }
    return false
  }

  /** 读取事件的线格式原始 JSON，供「查看原始事件」使用；事件不存在时返回 null。 */
  async getRawMessageJson(roomId: string, eventId: string): Promise<string | null> {
    return getRawMessageJson(this.getClient(), roomId, eventId)
  }

  async getUnreadMessages(roomId: string): Promise<MatrixEvent[]> {
    return getUnreadMessages(this.getClient(), roomId)
  }

  /** 获取消息列表
   */
  async getMessageList(options: MessageListOptions): Promise<MessageListResult> {
    return getMessageList(options, this.getClient())
  }

  async getMsgList(
    roomId: string,
    limit: number = 20,
    options?: { type?: string; sender?: string }
  ): Promise<MatrixEvent[]> {
    return getMsgList(this.getClient(), roomId, limit, options)
  }

  async getMsgListByIds(
    params: { msgIds?: string[]; async?: boolean } | string,
    limit?: number
  ): Promise<MatrixEvent[]> {
    return getMsgListByIds(this.getClient(), params, limit)
  }

  // ===== 已读回执 =====

  async getReadReceipt(roomId: string, eventId: string): Promise<{ hasRead: boolean }> {
    try {
      const client = this.getClient()
      const room = client.getRoom(roomId)
      if (!room) return { hasRead: false }

      const event = room.findEventById(eventId)
      if (!event) return { hasRead: false }
      const myUserId = client.getUserId()
      if (!myUserId) return { hasRead: false }
      return { hasRead: room.hasUserReadEvent(myUserId, eventId) }
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to get read receipt: ${err}`)
      throw err
    }
  }

  async markMessagesRead(roomId: string, eventId: string): Promise<void> {
    try {
      await matrixReceiptService.sendReadReceiptByEventId(roomId, eventId)
      logger.info(`[MatrixMessage] Messages marked as read in ${roomId} up to ${eventId}`)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to mark messages read: ${err}`)
      throw err
    }
  }

  async markRoomAsRead(roomId: string): Promise<void> {
    try {
      const client = this.getClient()
      const room = client.getRoom(roomId)
      const lastEvent = room?.timeline?.[room.timeline.length - 1]
      const eventId = lastEvent?.getId()
      if (!eventId) return
      await this.markMessagesRead(roomId, eventId)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to mark room as read: ${err}`)
      throw err
    }
  }

  /** 标记单条消息状态
   */
  async markMsg(roomId: string, eventId: string): Promise<boolean> {
    try {
      await matrixReceiptService.sendReadReceiptByEventId(roomId, eventId)
      logger.info(`[MatrixMessage] Message marked as read: ${eventId} in ${roomId}`)
      return true
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to mark message as read: ${err}`)
      return false
    }
  }

  /** 批量标记消息状态
   */
  async markMsgs(roomId: string, eventIds: string[]): Promise<number> {
    try {
      const resolvedIds = eventIds.map((id) => this.resolveEventId(id)).filter((id) => !this.isLocalEventId(id))
      if (resolvedIds.length === 0) return 0

      const latestEventId = resolvedIds[resolvedIds.length - 1]
      try {
        await matrixReceiptService.sendReadReceiptByEventId(roomId, latestEventId)
        logger.info(
          `[MatrixMessage] Marked ${resolvedIds.length} messages as read in ${roomId} (latest: ${latestEventId})`
        )
        return resolvedIds.length
      } catch {
        logger.error(`[MatrixMessage] Failed to mark latest message ${latestEventId} as read`)
        return 0
      }
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to mark messages as read: ${err}`)
      throw err
    }
  }
}

export const matrixMessageService = new MatrixMessageService()
