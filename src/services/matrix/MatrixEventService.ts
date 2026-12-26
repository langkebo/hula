import { isMessageEventType, MatrixBurnDuration, MatrixEventType, MatrixFormat } from '@/common/matrixConstants'
import { MessageStatusEnum, MsgEnum } from '@/enums'
import type { IContent, MatrixClient, MatrixEvent, Room } from '@/services/matrix/sdk'
import { offlineQueueService } from '@/services/offline/OfflineQueueService'
import type { MessageType } from '@/types/message'
import { getBurnEntry } from '@/utils/burnLedger'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from './BaseMatrixService'
import matrixMessageAdapter from './messaging/MatrixMessageAdapter'
import { matrixRoomQueryService } from './room/QueryService'
import { isRoomEncrypted } from './roomEncryption'

const logger = createLogger('MatrixEvent')

interface UploadResponse {
  content_uri?: string
  contentUri?: string
}

interface MediaInfo {
  size?: number
  mimetype?: string
  width?: number
  height?: number
  duration?: number
}

interface ThumbnailInfo {
  width?: number
  height?: number
  size?: number
  mimetype?: string
}

type EventContent = IContent
type MessageSendSource = File | string

// scrollback / 反向分页的超时保护：避免 SlidingSync 下 scrollback 挂起导致 UI 永久卡在骨架屏。
const SCROLLBACK_TIMEOUT_MS = 15_000
const PAGINATE_TIMEOUT_MS = 15_000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

class MatrixEventService extends BaseMatrixService {
  private extractEventId(response: unknown): string {
    if (
      typeof response === 'object' &&
      response !== null &&
      'event_id' in response &&
      typeof response.event_id === 'string'
    ) {
      return response.event_id
    }
    throw new Error(this.t('matrix_error.messaging.event_id_missing'))
  }

  private extractContentUri(response: unknown): string {
    if (typeof response === 'string') {
      return response
    }
    const uploadResponse = response as UploadResponse | null
    if (uploadResponse?.content_uri) {
      return uploadResponse.content_uri
    }
    if (uploadResponse?.contentUri) {
      return uploadResponse.contentUri
    }
    throw new Error(this.t('matrix_error.messaging.media_uri_missing'))
  }

  private async resolveContentUri(source: MessageSendSource, mimetype?: string): Promise<string> {
    if (typeof source === 'string') {
      return source
    }
    const client = this.getClient()
    const uploadType = source.type || mimetype
    const uploadOptions = uploadType ? { type: uploadType } : undefined
    const response = await client.uploadContent(source, uploadOptions)
    return this.extractContentUri(response)
  }

  /** 发送任意类型房间事件并返回事件 ID。离线时入离线队列并返回 `local-<queueId>` 临时 ID；加密房间但 crypto 未初始化时提前抛错；在线时调用 SDK `sendEvent`（可带事务 ID）并提取响应中的 `event_id`。 */
  async sendEvent(roomId: string, eventType: string, content: EventContent, txId?: string): Promise<string> {
    if (!navigator.onLine) {
      const id = offlineQueueService.enqueue('message', roomId, {
        roomId,
        eventType,
        content,
        ...(txId ? { txId } : {})
      })
      logger.info(`离线状态，已将事件发送操作入队: ${roomId}/${eventType} (queueId: ${id})`)
      // 返回一个带有前缀的临时 ID，以便前端识别
      return `local-${id}`
    }
    const client = this.getClient()
    // 预检查：加密房间但 crypto 未初始化时提前失败，避免触发 SDK 发送队列阻塞
    // （SDK 内部队列被失败事件阻塞后，后续所有发送都会报 "Event blocked by other events not yet sent"）
    if (isRoomEncrypted(client, roomId)) {
      const cryptoClient = client as MatrixClient & { getCrypto?: () => unknown }
      if (typeof cryptoClient.getCrypto !== 'function' || !cryptoClient.getCrypto()) {
        logger.error(`发送事件失败（加密房间但 crypto 未初始化）: ${roomId}/${eventType}`)
        throw new Error('This room is configured to use encryption, but your client does not support encryption.')
      }
    }

    try {
      const sendStartedAt = Date.now()
      const response = txId
        ? await client.sendEvent(roomId, eventType, content, txId)
        : await client.sendEvent(roomId, eventType, content)
      const eventId = this.extractEventId(response)
      const elapsedMs = Date.now() - sendStartedAt
      if (elapsedMs >= 3000) {
        logger.warn(`[PERF][R-08] sendEvent 耗时 ${elapsedMs}ms: ${roomId}/${eventType}/${eventId}`)
      } else {
        logger.debug(`发送事件成功: ${roomId}/${eventType}/${eventId} (${elapsedMs}ms)`)
      }
      return eventId
    } catch (err) {
      logger.error(`发送事件失败: ${err}`)
      throw err
    }
  }

  /** 发送文本消息（提供 html 时附加 HTML 格式），返回事件 ID（离线时为本地临时 ID）。 */
  async sendTextMessage(roomId: string, body: string, html?: string): Promise<string> {
    try {
      const content: EventContent = {
        msgtype: 'm.text',
        body
      }

      if (html) {
        content.format = MatrixFormat.HTML
        content.formatted_body = html
      }

      return this.sendEvent(roomId, MatrixEventType.ROOM_MESSAGE, content)
    } catch (err) {
      logger.error(`发送文本消息失败: ${roomId} ${err}`)
      throw err
    }
  }

  async sendImageMessage(
    roomId: string,
    source: MessageSendSource,
    infoContent?: MediaInfo,
    filename?: string
  ): Promise<string> {
    try {
      const contentUri = await this.resolveContentUri(source, infoContent?.mimetype)
      const content: EventContent = {
        msgtype: 'm.image',
        body: filename ?? (typeof source === 'string' ? 'image' : source.name),
        info: {
          size: typeof source === 'string' ? infoContent?.size : source.size,
          mimetype: infoContent?.mimetype ?? (typeof source === 'string' ? undefined : source.type),
          w: infoContent?.width,
          h: infoContent?.height
        },
        url: contentUri
      }

      return this.sendEvent(roomId, MatrixEventType.ROOM_MESSAGE, content)
    } catch (err) {
      logger.error(`发送图片消息失败: ${roomId} ${err}`)
      throw err
    }
  }

  async sendFileMessage(
    roomId: string,
    source: MessageSendSource,
    infoContent?: MediaInfo,
    filename?: string
  ): Promise<string> {
    try {
      const contentUri = await this.resolveContentUri(source, infoContent?.mimetype)
      const content: EventContent = {
        msgtype: 'm.file',
        body: filename ?? (typeof source === 'string' ? 'file' : source.name),
        info: {
          size: typeof source === 'string' ? infoContent?.size : source.size,
          mimetype: infoContent?.mimetype ?? (typeof source === 'string' ? undefined : source.type)
        },
        url: contentUri
      }

      return this.sendEvent(roomId, MatrixEventType.ROOM_MESSAGE, content)
    } catch (err) {
      logger.error(`发送文件消息失败: ${roomId} ${err}`)
      throw err
    }
  }

  async sendVideoMessage(
    roomId: string,
    source: MessageSendSource,
    infoContent?: MediaInfo,
    filename?: string,
    thumbnailUrl?: string,
    thumbnailInfo?: ThumbnailInfo
  ): Promise<string> {
    try {
      const contentUri = await this.resolveContentUri(source, infoContent?.mimetype)
      const content: EventContent = {
        msgtype: 'm.video',
        body: filename ?? (typeof source === 'string' ? 'video' : source.name),
        info: {
          size: typeof source === 'string' ? infoContent?.size : source.size,
          mimetype: infoContent?.mimetype ?? (typeof source === 'string' ? undefined : source.type),
          duration: infoContent?.duration,
          w: infoContent?.width,
          h: infoContent?.height,
          thumbnail_url: thumbnailUrl,
          thumbnail_info: thumbnailInfo
            ? {
                w: thumbnailInfo.width,
                h: thumbnailInfo.height,
                size: thumbnailInfo.size,
                mimetype: thumbnailInfo.mimetype
              }
            : undefined
        },
        url: contentUri
      }

      return this.sendEvent(roomId, MatrixEventType.ROOM_MESSAGE, content)
    } catch (err) {
      logger.error(`发送视频消息失败: ${roomId} ${err}`)
      throw err
    }
  }

  async sendAudioMessage(
    roomId: string,
    source: MessageSendSource,
    infoContent?: MediaInfo,
    filename?: string
  ): Promise<string> {
    try {
      const contentUri = await this.resolveContentUri(source, infoContent?.mimetype)
      const content: EventContent = {
        msgtype: 'm.audio',
        body: filename ?? (typeof source === 'string' ? 'audio' : source.name),
        info: {
          size: typeof source === 'string' ? infoContent?.size : source.size,
          mimetype: infoContent?.mimetype ?? (typeof source === 'string' ? undefined : source.type),
          duration: infoContent?.duration
        },
        url: contentUri
      }

      return this.sendEvent(roomId, MatrixEventType.ROOM_MESSAGE, content)
    } catch (err) {
      logger.error(`发送音频消息失败: ${roomId} ${err}`)
      throw err
    }
  }

  /** 撤回房间内指定事件，可选附带撤回原因；失败时记录日志并抛出异常。 */
  async redactEvent(roomId: string, eventId: string, reason?: string): Promise<void> {
    const client = this.getClient()

    try {
      await client.redactEvent(roomId, eventId, undefined, reason ? { reason } : undefined)
      logger.info(`撤回事件成功: ${roomId}/${eventId}`)
    } catch (err) {
      logger.error(`撤回事件失败: ${err}`)
      throw err
    }
  }

  /** 将事件粗略转换为 TEXT 类型的客户端消息结构（不解析媒体/加密等细节）。内容为 `m.bad.encrypted` 或 SDK 标记解密失败时正文替换为「无法解密的消息」并标记 `isBadEncrypted`。 */
  convertEventToMessageType(event: MatrixEvent): MessageType {
    const content = event.getContent()
    // 解密失败的判定不能只看 content.msgtype：SDK 可能只置 decryptionFailureReason，
    // 内容仍是原始 m.room.encrypted 密文，仅看 msgtype 会产出空正文气泡。
    const isBadEncrypted =
      content?.msgtype === 'm.bad.encrypted' ||
      (typeof event.isDecryptionFailure === 'function' && event.isDecryptionFailure() === true)
    return {
      clientKey: event.getId() ?? '',
      fromUser: {
        uid: event.getSender() ?? '',
        username: event.getSender() ?? '',
        avatar: ''
      },
      message: {
        id: event.getId() ?? '',
        roomId: event.getRoomId() ?? '',
        type: MsgEnum.TEXT,
        body: { content: isBadEncrypted ? '[无法解密的消息]' : (content.body as string) },
        sendTime: event.getTs(),
        messageMarks: {},
        status: MessageStatusEnum.SUCCESS,
        ...(isBadEncrypted ? { isBadEncrypted: true } : {})
      },
      sendTime: event.getTs()
    }
  }

  /** 将 Matrix 事件完整转换为客户端消息结构：解析消息类型、编辑事件归并、撤回态、加密/解密失败标记、阅后即焚元数据，并还原线程根与引用回复信息。 */
  convertEventToMessage(event: MatrixEvent, room: Room): MessageType | null {
    const rawContent = event.getContent()
    // 编辑事件（m.relates_to.rel_type = m.replace）不是独立消息，而是「指向原消息的替换事件」。
    // 若照常转换，界面会同时出现原消息与编辑版两条气泡。这里把它归并回原消息 id，
    // 正文改取 m.new_content，交给上层按 id 原地更新（历史加载时也按同一 id 去重）。
    const rawRelatesTo = rawContent?.['m.relates_to'] as { rel_type?: string; event_id?: string } | undefined
    const editTargetId =
      rawRelatesTo?.rel_type === 'm.replace' && typeof rawRelatesTo.event_id === 'string' ? rawRelatesTo.event_id : ''
    const editTargetEvent = editTargetId ? (room.findEventById?.(editTargetId) ?? undefined) : undefined
    const content =
      (editTargetId ? (rawContent?.['m.new_content'] as typeof rawContent | undefined) : undefined) ?? rawContent
    const sender = editTargetEvent?.getSender?.() ?? event.getSender()
    const member = room.getMember(sender || '')
    // 已被撤回的事件：服务端会清空 content，若按原类型转换会渲染出空正文气泡。
    // 这里直接产出撤回态（body 留空，由 RecallMessage 组件回退到 i18n 撤回文案）。
    const isRedacted = editTargetId ? editTargetEvent?.isRedacted?.() === true : event.isRedacted()
    const resolvedMsgType = isRedacted
      ? MsgEnum.RECALL
      : matrixMessageAdapter.getMsgTypeFromEventLike((editTargetEvent ?? event).getType(), content)
    const msgType = resolvedMsgType === MsgEnum.UNKNOWN ? MsgEnum.TEXT : resolvedMsgType
    // SDK 解密失败时会把 clearEvent 置为 `{ msgtype: 'm.bad.encrypted' }` 占位，
    // 渲染层据此展示「无法解密 + 重试」卡片（不依赖正文内容）。
    // 兼容仅置 decryptionFailureReason、content 仍为密文的实现路径。
    const isBadEncrypted =
      content?.msgtype === 'm.bad.encrypted' ||
      (typeof event.isDecryptionFailure === 'function' && event.isDecryptionFailure() === true)
    // 加密传输判定：已解密事件的 getType() 已变成明文类型，必须再看 isEncrypted()/getWireType()。
    const isEncryptedEvent =
      event.getType() === 'm.room.encrypted' ||
      (typeof event.isEncrypted === 'function' && event.isEncrypted() === true) ||
      (typeof event.getWireType === 'function' && event.getWireType() === 'm.room.encrypted')

    const burnAfterReadMeta = content?.['m.burn_after_read'] as { expires_in?: number } | undefined
    const burnAfterRead = !isRedacted && !!burnAfterReadMeta
    const burnExpiresIn = burnAfterReadMeta?.expires_in || MatrixBurnDuration.DEFAULT_MS
    const burnRemainingSeconds = burnAfterRead ? Math.round(burnExpiresIn / 1000) : undefined

    // 所有消息类型统一经 MatrixMessageAdapter.convertMatrixContent 映射为客户端 body 结构：
    // TEXT→{content}、IMAGE/VIDEO/VOICE/FILE→媒体结构、LOCATION/BEACON→位置/信标结构、
    // LINK_PREVIEW→{url,title,description,imageUrl,siteName}（由 msc2788 扩展字段映射）。
    // 历史根因（2026-08-25）：此前非 LOCATION/BEACON 类型直接透传 Matrix 原始 content（{msgtype,body}），
    // 而 Text.vue 读取 body.content，导致 TEXT 消息渲染为空气泡。
    let body: MessageType['message']['body']
    if (isRedacted) {
      body = {}
    } else if (isBadEncrypted) {
      // 统一本地化占位文案：SDK 的 m.bad.encrypted 只带英文错误串，且原始密文事件
      // 没有 body，走适配器会得到空字符串造成空气泡。
      body = { content: '[无法解密的消息]' }
    } else {
      body = matrixMessageAdapter.convertMatrixContent(content, msgType) as MessageType['message']['body']
    }

    // 线程内消息：m.relates_to.rel_type === 'm.thread'，event_id 指向线程根。
    // body 是新建对象（LINK_PREVIEW 例外但同样可安全附加），这里直接补字段。
    // 编辑事件的 new_content 通常不带原 relation，线程/引用信息回落到被编辑事件。
    const relationSource = editTargetId ? (editTargetEvent?.getContent?.() ?? content) : content
    const relatesTo = relationSource?.['m.relates_to'] as
      | { rel_type?: string; event_id?: string; 'm.in_reply_to'?: { event_id?: string } }
      | undefined
    // 编辑过的线程回复 getContent() 只返回 m.new_content（relation 已丢失），
    // 因此线程根优先取 SDK 的 event.threadRootId，再退回 content 关系。
    const threadId =
      (typeof (editTargetEvent ?? event).threadRootId === 'string'
        ? (editTargetEvent ?? event).threadRootId
        : undefined) ?? (relatesTo?.rel_type === 'm.thread' ? relatesTo.event_id : undefined)
    if (threadId) {
      body.threadId = threadId
    }

    // 接收侧还原引用回复：发送侧写入 body.reply（见 strategy/strategies/text.ts），
    // 而线上只保留 m.relates_to.m.in_reply_to.event_id，必须在这里补回同一结构。
    const replyToEventId = relatesTo?.['m.in_reply_to']?.event_id
    if (replyToEventId) {
      const replyTarget = room.findEventById?.(replyToEventId) ?? undefined
      const replySender = replyTarget?.getSender?.() ?? undefined
      const replyMember = replySender ? room.getMember(replySender) : null
      const replyTargetBody = replyTarget?.isRedacted?.() === true ? undefined : replyTarget?.getContent?.()?.body
      // 目标事件不存在或已撤回时只保留 id/roomId，避免渲染层拿到未定义字段报错。
      body.reply = {
        id: replyToEventId,
        roomId: room.roomId,
        ...(typeof replyTargetBody === 'string' ? { body: replyTargetBody } : {}),
        ...(replySender ? { uid: replySender } : {}),
        ...(replyMember?.name ? { username: replyMember.name } : {})
      }
    }

    const avatarUrl = member?.getMxcAvatarUrl?.() ?? undefined
    // `body.hasEncryption` 是消息信任判定（useMessageTrust）的唯一依据：
    // 加密房间里已解密的消息若不落这个标记，会被误判为「明文降级」→ 红锁 risk。
    // 撤回态没有正文，不参与信任判定，保持 body 为空对象（避免污染既有断言）。
    const finalBody = isEncryptedEvent && !isRedacted ? { ...body, hasEncryption: true } : body

    // 编辑事件归并后沿用原消息的 id / 时间，避免旧消息被顶到列表末尾
    const messageId = editTargetId || event.getId() || ''
    const sendTime = editTargetEvent?.getTs?.() || event.getTs?.() || Date.now()

    return {
      clientKey: messageId,
      message: {
        id: messageId,
        roomId: room.roomId,
        sendTime,
        type: msgType,
        body: finalBody,
        status: MessageStatusEnum.SUCCESS,
        burnAfterRead,
        isBurning: false,
        isBurned: false,
        ...(isBadEncrypted ? { isBadEncrypted: true } : {}),
        ...(burnRemainingSeconds !== undefined ? { burnRemainingSeconds } : {})
      },
      fromUser: {
        uid: sender || '',
        username: member?.name || sender || '',
        ...(avatarUrl !== undefined ? { avatar: avatarUrl } : {})
      }
    }
  }

  async getPagedRoomMessages(
    roomId: string,
    pageSize: number,
    cursor: string = ''
  ): Promise<{
    messages: MessageType[]
    isLast: boolean
    cursor: string
  }> {
    const room = await matrixRoomQueryService.getRoom(roomId, false)
    if (!room) {
      return { messages: [], isLast: true, cursor: '' }
    }

    const timeline = room.getLiveTimeline()
    const client = this.getClient()
    let events = timeline.getEvents()

    // 本客户端使用 SlidingSync，live timeline 仅含 1~10 条窗口（timelineLimit 按网络 1/3/5/10）；
    // 历史消息不能依赖该窗口，必须用 /messages 反向分页拉取：
    //   - 初始加载（cursor 为空）：live 窗口为空或不足一页时，scrollback 从服务端补齐最近历史；
    //   - 上拉加载更早（cursor 非空）：client.paginateEventTimeline 反向翻页（/messages），
    //     仅返回本次新加载的更早事件，游标前移至新的最旧一条。
    let pageEvents: MatrixEvent[]
    let isLast = false

    if (cursor) {
      // 上拉加载更早历史：用 /messages 反向分页，兼容 SlidingSync，不依赖 live timeline 窗口。
      try {
        // 用 eventId 差集判断新增，而不是数组长度差：live timeline 在窗口满时会裁剪尾部，
        // 长度可能保持不变（新增 N 条 + 裁剪 N 条），长度差会被误判为 0 => 提前 isLast。
        const beforeIds = new Set(events.map((event) => event.getId() ?? ''))
        const hasMore = await withTimeout(
          client.paginateEventTimeline(timeline, { backwards: true, limit: pageSize }),
          PAGINATE_TIMEOUT_MS
        )
        events = room.getLiveTimeline().getEvents()
        // 新加载的更早事件被 prepend 到时间线起点，向前统计不属于旧集合的前缀长度。
        let added = 0
        while (added < events.length && !beforeIds.has(events[added].getId() ?? '')) {
          added += 1
        }
        // 仅返回本次新加载的更早事件（已 prepend 到时间线起点）。
        pageEvents = added > 0 ? events.slice(0, added) : []
        // 反向分页无新增 或 已无更早历史 => 终止上拉，避免死循环。
        isLast = !hasMore || added === 0
      } catch (err) {
        // 抛出而非伪造「到底了」：旧实现返回 isLast:true+cursor:'' ⇒ 无错误提示、游标被抹掉、无法重试
        logger.error(`加载更早消息失败: ${roomId}`, err)
        throw err
      }
    } else {
      // D14：开启 threadSupport 后 thread 回复不再进入房间主 timeline，
      // 历史讨论串需要显式建 Thread（内部走 /threads 或 thread filter 的 /messages，
      // 并把 relations store 中该 root 的子事件合并进 Thread）。
      // fire-and-forget：服务端不支持 thread 列表时只记日志，不影响主时间线加载。
      if (client.supportsThreads()) {
        void room.fetchRoomThreads().catch((err) => {
          logger.warn(`历史讨论串加载失败: ${roomId}`, err)
        })
      }
      // 初始加载：SlidingSync 下 live timeline 窗口仅含 1~10 条，
      // scrollback 极易超时（10s）且 SlidingSync 适配不完整，
      // 导致”只显示最后一条”。改用 paginateEventTimeline（走 /messages 端点）
      // 拉取最近 pageSize 条历史，该接口走标准 REST 分页，不依赖 timeline 窗口。
      if (events.length < pageSize) {
        try {
          const backwards = true
          const timeline = room.getLiveTimeline()
          const result = await withTimeout(
            client.paginateEventTimeline(timeline, { backwards, limit: pageSize }),
            SCROLLBACK_TIMEOUT_MS
          )
          if (result) {
            events = timeline.getEvents()
          }
        } catch (err) {
          logger.error(`初始历史补齐失败（paginateEventTimeline）: ${roomId}`, err)
          // 无任何事件可渲染才算首屏失败（抛出→错误态+重试）；live 窗口已有消息就先显示
          if (events.length === 0) throw err
        }
      }
      // 返回当前时间线中的全部消息（已含补齐的最近历史）。
      pageEvents = events
      // 不足一页 => 已无更多历史（全部拉取完毕）。
      isLast = events.length < pageSize
    }

    const messages: MessageType[] = []
    const selfId = client.getUserId?.() ?? ''
    for (const event of pageEvents) {
      if (isMessageEventType(event.getType())) {
        const eventId = event.getId() ?? ''
        // D-38：焚毁消息的 redaction 在冷重启重拉历史时仍会被 SDK 视为已撤回事件，
        // 若本地 burnLedger 有记录应直接过滤，避免重新渲染成「撤回了一条消息」占位；
        // 普通撤回没有 ledger 记录，保持原有撤回占位行为。
        if (event.isRedacted() && selfId && eventId && getBurnEntry(selfId, eventId)) {
          continue
        }
        const msg = this.convertEventToMessage(event, room)
        if (msg) {
          messages.push(msg)
        }
      }
    }

    // 游标锚定本页最旧消息 id，供后续 loadMore 继续向前翻页。
    const anchor = pageEvents[0]?.getId() || ''
    return {
      messages,
      isLast,
      cursor: anchor
    }
  }
}

export const matrixEventService = new MatrixEventService()
