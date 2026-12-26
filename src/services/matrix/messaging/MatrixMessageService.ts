import { MatrixEventType, MatrixFormat, MatrixMsgType } from '@/common/matrixConstants'
import type { MsgEnum } from '@/enums'
import type { ISendEventResponse, MatrixEvent } from '@/services/matrix/sdk'
import { offlineQueueService } from '@/services/offline/OfflineQueueService'
import { upsertBurnEntry } from '@/utils/burnLedger'
import { collectMediaUrls } from '@/utils/burnMedia'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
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
import { sendWithRetry } from './messageSendRetry'
import { retryDecryptAndRequestKey } from './utdKeyRequest'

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

const logger = createLogger('MatrixMessageService')

/** Matrix 消息服务 — 发送、撤回、编辑、查询与已读回执；纯函数部分见 messageContentBuilder 与 messageQueryHelpers。 */
class MatrixMessageService extends BaseMatrixService {
  private localToRemoteEventIdMap: Map<string, string> = new Map()

  // ===== 事件 ID 管理 =====
  /** 判断事件 ID 是否为离线/待发送阶段生成的本地临时 ID（以 `local-` 为前缀）。 */
  isLocalEventId(eventId: string): boolean {
    return eventId.startsWith('local-')
  }

  /** 按本地临时事件 ID 查询已登记的服务端远程事件 ID，未登记时返回 undefined。 */
  getRemoteEventId(localEventId: string): string | undefined {
    return this.localToRemoteEventIdMap.get(localEventId)
  }

  /** 将事件 ID 统一解析为远程 ID：本地临时 ID 若已登记映射则替换为远程 ID，否则原样返回。 */
  resolveEventId(eventId: string): string {
    if (this.isLocalEventId(eventId)) {
      return this.getRemoteEventId(eventId) ?? eventId
    }
    return eventId
  }

  /** 登记本地临时事件 ID 到服务端远程事件 ID 的映射；非本地 ID 会被忽略。 */
  registerSentMessage(localEventId: string, remoteEventId: string): void {
    if (this.isLocalEventId(localEventId)) {
      this.localToRemoteEventIdMap.set(localEventId, remoteEventId)
      logger.info(`[MatrixMessage] 已注册本地→远程事件 ID 映射: ${localEventId} -> ${remoteEventId}`)
    }
  }

  /**
   * 取消仍在 SDK 发送队列中的本地失败消息。
   * SDK 对失败事件会保留 pending 队列并阻塞后续发送，本地删除时需同步取消，
   * 按事务 ID（`tx-<msgId>`）或本地回显事件 ID 匹配。
   */
  cancelPendingLocalEvent(roomId: string, msgId: string): boolean {
    const room = this.getClient().getRoom(roomId)
    if (!room || typeof room.getPendingEvents !== 'function') return false

    let pending: MatrixEvent[] = []
    try {
      pending = room.getPendingEvents()
    } catch (err) {
      logger.warn(`[MatrixMessage] 读取待发事件失败: ${roomId} ${String(err)}`)
      return false
    }

    const txnId = `tx-${msgId}`
    const matched = pending.filter((event) => {
      if (event.getTxnId?.() === txnId) return true
      const eventId = event.getId()
      return eventId === `~${roomId}:${txnId}` || eventId?.endsWith(`:${msgId}`) === true
    })

    for (const event of matched) {
      try {
        this.getClient().cancelPendingEvent(event)
      } catch (err) {
        logger.warn(`[MatrixMessage] 取消待发事件失败: ${event.getId() ?? ''} ${String(err)}`)
      }
    }
    if (matched.length > 0) {
      logger.info(`[MatrixMessage] 已取消 ${matched.length} 条待发本地消息: ${msgId}`)
    }
    return matched.length > 0
  }

  // ===== 消息发送 =====
  /** 发送流式（增量）消息，当前直接委托给 `sendTextMessage` 并返回发送响应。 */
  async sendMessageStream(roomId: string, content: string, txId?: string): Promise<ISendEventResponse> {
    return this.sendTextMessage(roomId, content, txId)
  }

  /** 发送结构化消息：将业务 payload 转换为 Matrix content 后发送。离线时入离线队列并返回 `local-<queueId>` 临时 ID（阅后即焚消息拒绝离线入队）；在线时带重试发送，成功后登记本地→远程事件 ID 映射并记录阅后即焚账本。 */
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

    return sendWithRetry(async () => {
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

  /** 发送纯文本消息；离线时入离线队列并返回本地临时 ID，在线时带重试通过 SDK 发送。 */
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

    return sendWithRetry(async () => {
      const client = this.getClient()
      const txnId = txId || `m${Date.now()}`
      const response = await client.sendTextMessage(roomId, content, txnId)
      logger.info(`[MatrixMessage] Text message sent to ${roomId}: ${txnId}`)
      return response
    }, 'sendTextMessage')
  }

  /** 发送带 HTML 格式的文本消息（body 为纯文本回退，html 为 formatted_body）；离线时入离线队列。 */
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

    return sendWithRetry(async () => {
      const client = this.getClient()
      const txnId = txId || `m${Date.now()}`
      const response = await client.sendHtmlMessage(roomId, txnId, body, html)
      logger.info(`[MatrixMessage] HTML message sent to ${roomId}: ${txnId}`)
      return response
    }, 'sendHtmlMessage')
  }

  /** 发送 `/me` 动作（m.emote）消息；离线时入离线队列并返回本地临时 ID。 */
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

    return sendWithRetry(async () => {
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
  /** 撤回消息（redact）：本地未发出的事件 ID 会抛错；离线时入离线队列稍后重放；在线时调用 SDK 的 `redactEvent` 并记录日志。 */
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

  /** 编辑消息（m.replace 替换事件），返回以新事件 ID 构造的发送响应。事件 ID 为尚未发出或解析失败（仍为本地 ID）时抛错。 */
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
  /** 为指定消息添加表情回应（m.reaction），失败时记录日志并抛出异常。 */
  async addReaction(roomId: string, eventId: string, reaction: string): Promise<void> {
    try {
      await matrixReactionService.addReaction(roomId, eventId, reaction)
      logger.info(`[MatrixMessage] Reaction added to ${eventId} in ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to add reaction: ${err}`)
      throw err
    }
  }

  /** 按表情事件 ID 撤回表情回应；`_reaction` 仅保留签名兼容，不参与实际撤回。 */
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
  /** 查询房间内的消息事件（支持按搜索选项过滤），实现委托给 messageQueryHelpers。 */
  async getMessageEvents(roomId: string, options?: MessageSearchOptions): Promise<MatrixEvent[]> {
    return getMessageEvents(this.getClient(), roomId, options)
  }

  /** 按事件 ID 获取房间内的单条消息事件，不存在时返回 null。 */
  async getRoomMessage(roomId: string, eventId: string): Promise<MatrixEvent | null> {
    return getRoomMessage(this.getClient(), roomId, eventId)
  }
  /** 重试解密 UTD 事件（SDK `attemptDecryption({ isRetry: true })`，实现见 messageQueryHelpers）；失败返回 false。 */
  async retryDecryptMessage(roomId: string, eventId: string): Promise<boolean> {
    return retryDecryptMessage(this.getClient(), roomId, eventId)
  }

  /** 重试解密 UTD 事件，仍失败则经标准 `m.room_key_request` 请求密钥（实现见 utdKeyRequest）。 */
  async retryDecryptAndRequestKey(roomId: string, eventId: string): Promise<boolean> {
    return retryDecryptAndRequestKey(this.getClient(), roomId, eventId)
  }

  /** 读取事件的线格式原始 JSON，供「查看原始事件」使用；事件不存在时返回 null。 */
  async getRawMessageJson(roomId: string, eventId: string): Promise<string | null> {
    return getRawMessageJson(this.getClient(), roomId, eventId)
  }

  /** 获取房间内的未读消息事件列表，实现委托给 messageQueryHelpers。 */
  async getUnreadMessages(roomId: string): Promise<MatrixEvent[]> {
    return getUnreadMessages(this.getClient(), roomId)
  }

  /** 获取消息列表 */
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
  /** 查询当前用户是否已读指定事件：房间/事件不存在或未获取到当前用户时返回 `{ hasRead: false }`，否则依据 SDK `room.hasUserReadEvent` 判定。 */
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

  /** 以指定事件为已读位置发送已读回执（经由 matrixReceiptService），失败时抛出异常。 */
  async markMessagesRead(roomId: string, eventId: string): Promise<void> {
    try {
      await matrixReceiptService.sendReadReceiptByEventId(roomId, eventId)
      logger.info(`[MatrixMessage] Messages marked as read in ${roomId} up to ${eventId}`)
    } catch (err) {
      logger.error(`[MatrixMessage] Failed to mark messages read: ${err}`)
      throw err
    }
  }

  /** 将整个房间标记为已读：取时间线最新事件作为已读位置；无可用事件时静默返回。 */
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

  /** 标记单条消息状态 */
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

  /** 批量标记消息状态 */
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
