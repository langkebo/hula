import { type ShallowRef, triggerRef } from 'vue'
import { useMitt } from '@/composables/common/useMitt'
import { MessageStatusEnum, MittEnum, MsgEnum } from '@/enums'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixEventService } from '@/services/matrix/MatrixEventService'
import matrixMessageAdapter from '@/services/matrix/messaging/MatrixMessageAdapter'
import { matrixRoomCreationService } from '@/services/matrix/room/CreationService'
import { matrixRoomRealtimeService } from '@/services/matrix/room/RealtimeService'
import matrixSlidingSyncService, { type SlidingSyncUnreadUpdate } from '@/services/matrix/sync/MatrixSlidingSyncService'
import type { RoomInfo } from '@/services/types'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useSessionStore } from '@/stores/domains/chat/chat/session'
import type { MessageType } from '@/stores/domains/chat/chat/types'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { getBurnEntry } from '@/utils/burnLedger'
import { createLogger } from '@/utils/Logger'
import { applyTimelinePreview, BEACON_INFO_EVENT_TYPES, type TimelineEvent } from './roomSyncBeacon'

const logger = createLogger('RoomStore.Sync')

/**
 * 判断消息正文是否包含可渲染文本（content 或 body 为字符串）。
 * 加密占位消息（body 为空串）返回 false，解密回填后为 true。
 */
function hasRenderableMessageBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') {
    return typeof body === 'string' && body.length > 0
  }

  const typedBody = body as { content?: unknown; body?: unknown }
  return typeof typedBody.content === 'string' || typeof typedBody.body === 'string'
}

type RoomSyncContext = {
  rooms: ShallowRef<Map<string, RoomInfo>>
  updateRoom: (roomId: string, updates: Partial<RoomInfo>) => void
  loadRooms: () => Promise<boolean>
  scheduleTagsRefresh: (roomId: string) => void
  batchRefreshTags: () => Promise<void>
}

/**
 * 房间实时同步模块
 *
 * 监听 RealtimeService 时间线/解密/成员/名称/头像事件与 SlidingSync 回调，
 * 将增量数据写入 rooms 与 chatStore/message。含 listenersInitialized 幂等闸门、
 * onRoomListRefresh 300ms 防抖、标签刷新调度。
 */
export function createRoomSync(ctx: RoomSyncContext) {
  const { rooms, updateRoom, loadRooms, scheduleTagsRefresh, batchRefreshTags } = ctx

  let listenersInitialized = false
  let loadRoomsDebounce: ReturnType<typeof setTimeout> | null = null

  async function handleIncrementalUpdate(
    roomId: string,
    roomData: {
      timeline?: TimelineEvent[]
      notification_count?: number
      highlight_count?: number
      summary?: Record<string, unknown>
    }
  ): Promise<void> {
    const existingRoom = rooms.value.get(roomId)
    if (!existingRoom) return

    if (roomData.notification_count !== undefined) {
      existingRoom.unreadCount = roomData.notification_count
      existingRoom.highlightCount = roomData.highlight_count ?? 0
      existingRoom.notificationCount = roomData.notification_count
    }

    if (roomData.summary) {
      if (roomData.summary.name) {
        existingRoom.name = roomData.summary.name as string
      }
      if (roomData.summary.avatar_url) {
        existingRoom.avatarUrl = roomData.summary.avatar_url as string
      }
      if (existingRoom.detail) {
        if (roomData.summary.joined_member_count !== undefined) {
          existingRoom.detail.joinedCount = roomData.summary.joined_member_count as number
        }
      }
    }

    if (roomData.timeline && roomData.timeline.length > 0) {
      const latestEvent = roomData.timeline[roomData.timeline.length - 1]
      if (latestEvent) {
        applyTimelinePreview(existingRoom, latestEvent)
      }

      const chatStore = useChatStore()
      // 可显示的消息事件类型白名单，非消息事件（如 m.thread、m.reaction）不渲染为消息气泡。
      // m.room.redaction 不在此列：撤回提示由 RoomEvent.Redaction 驱动，目标事件被清空后
      // 已渲染为唯一一条撤回态，redaction 事件本身再入列会产生重复气泡。
      const DISPLAYABLE_EVENT_TYPES = new Set([
        'm.room.message',
        'm.room.encrypted',
        'm.room.member',
        ...BEACON_INFO_EVENT_TYPES
      ])
      for (const event of roomData.timeline) {
        if (!DISPLAYABLE_EVENT_TYPES.has(event.type ?? '')) continue
        const msgtype = event.content?.msgtype as string | undefined
        const isBadEncrypted = msgtype === 'm.bad.encrypted'
        let msgEnum = MsgEnum.TEXT
        if (isBadEncrypted) msgEnum = MsgEnum.TEXT
        else if (msgtype === 'm.image') msgEnum = MsgEnum.IMAGE
        else if (msgtype === 'm.video') msgEnum = MsgEnum.VIDEO
        else if (msgtype === 'm.audio' || msgtype === 'm.voice') msgEnum = MsgEnum.VOICE
        else if (msgtype === 'm.file') msgEnum = MsgEnum.FILE
        else if (msgtype === 'm.location') msgEnum = MsgEnum.LOCATION
        else if (event.type === 'm.room.member') msgEnum = MsgEnum.SYSTEM
        else if (BEACON_INFO_EVENT_TYPES.has(event.type ?? '')) msgEnum = MsgEnum.BEACON

        const content = (event.content ?? {}) as Record<string, unknown>
        const rawBody: MessageType['message']['body'] =
          msgEnum === MsgEnum.LOCATION || msgEnum === MsgEnum.BEACON
            ? (matrixMessageAdapter.convertMatrixContent(content, msgEnum) as MessageType['message']['body'])
            : isBadEncrypted
              ? { content: '[无法解密的消息]' }
              : ((event.content?.body as Record<string, unknown>) ?? '')
        // 加密传输标记：渲染层（useMessageTrust）据此区分「已加密」与「明文降级」，
        // 缺失时加密房间内的消息会被误判为 risk（红锁）。
        const isEncryptedEvent = event.type === 'm.room.encrypted' || isBadEncrypted
        const body: MessageType['message']['body'] =
          isEncryptedEvent && rawBody && typeof rawBody === 'object' ? { ...rawBody, hasEncryption: true } : rawBody

        const msg: MessageType = {
          clientKey: event.event_id ?? '',
          fromUser: {
            uid: event.sender ?? '',
            username: event.sender ?? '',
            avatar: ''
          },
          message: {
            id: event.event_id ?? '',
            roomId: roomId,
            type: msgEnum,
            body,
            sendTime: (event.origin_server_ts as number | null) ?? 0,
            messageMarks: {},
            status: MessageStatusEnum.SUCCESS,
            ...(isBadEncrypted ? { isBadEncrypted: true } : {})
          },
          sendTime: (event.origin_server_ts as number | null) ?? 0
        }
        chatStore.pushMsg(msg)
      }
    }

    rooms.value.set(roomId, existingRoom)
    triggerRef(rooms)
    logger.info(`[RoomStore] 处理增量更新: ${roomId}`)
  }

  /**
   * 当前用户被踢/被封禁/主动退出后清理本地态：
   * 修正 SDK 被 Sliding Sync 强制写回的 MyMembership、移除 SDK 房间对象与本地会话，
   * 若清理的是当前会话则切换会话并广播 DELETE_SESSION（移动端据此退出聊天路由）。
   */
  function handleSelfMembershipRemoved(
    roomId: string,
    membership: 'leave' | 'ban',
    room: { updateMyMembership?: (membership: string) => void } | null | undefined
  ): void {
    room?.updateMyMembership?.(membership)
    matrixClientService.getClient()?.store?.removeRoom?.(roomId)
    rooms.value.delete(roomId)
    triggerRef(rooms)

    const chatStore = useChatStore()
    chatStore.clearRoomMessages?.(roomId)
    const sessionStore = useSessionStore()
    const globalStore = useGlobalStore()
    const wasCurrent = globalStore.currentSessionRoomId === roomId
    sessionStore.removeSession(roomId)
    if (wasCurrent) {
      const nextSession = sessionStore.sessionList?.[0]
      globalStore.updateCurrentSessionRoomId(nextSession?.roomId ?? '')
      useMitt.emit(MittEnum.DELETE_SESSION, roomId)
    }
    logger.info(`[RoomStore] 当前用户已离开房间 (${membership}): ${roomId}`)
  }

  async function setupEventListeners(): Promise<void> {
    if (listenersInitialized) {
      return
    }

    const chatStore = useChatStore()
    const normalizeMessageBody = (body: unknown): Record<string, unknown> => {
      if (body && typeof body === 'object') {
        return body as Record<string, unknown>
      }

      return {
        body: String(body ?? ''),
        content: String(body ?? '')
      }
    }

    matrixRoomRealtimeService.onTimelineEvent(
      ({ roomId, eventType, event, roomInfo, message }) => {
        // 反应事件/反应撤回不产出消息气泡，但要通知对应消息刷新反应芯片。
        if (eventType === 'm.reaction' || eventType === 'm.room.redaction') {
          const content = event.getContent() as {
            'm.relates_to'?: { event_id?: string }
            redacts?: string
          }
          let targetEventId = content['m.relates_to']?.event_id ?? content.redacts ?? ''
          // 反应撤回的 redacts 指向反应事件本身，芯片按消息 id 过滤会漏刷新；
          // 这里回溯到该反应所附着的那条消息。
          const redactedId = content.redacts
          if (eventType === 'm.room.redaction' && redactedId) {
            const redactedEvent = matrixClientService.getClient()?.getRoom(roomId)?.findEventById(redactedId)
            const attachedTo = (
              redactedEvent?.getContent() as { 'm.relates_to'?: { event_id?: string } } | undefined
            )?.['m.relates_to']?.event_id
            if (attachedTo) targetEventId = attachedTo
          }
          useMitt.emit(MittEnum.MSG_REACTIONS_CHANGED, {
            roomId,
            eventId: targetEventId
          })
        }
        // 撤回提示不在这里处理：由 SDK 的 RoomEvent.Redaction → MatrixWsBridge → MSG_RECALL 驱动。
        // 时间线里的 m.room.redaction 不产出消息，避免与目标事件的撤回态重复渲染。
        if ((eventType === 'm.room.message' || eventType === 'm.room.encrypted') && message) {
          if (chatStore.checkMsgExist(roomId, message.message.id)) {
            if (eventType === 'm.room.message' && hasRenderableMessageBody(message.message.body)) {
              chatStore.updateMsg({
                msgId: message.message.id,
                roomId,
                status: MessageStatusEnum.SUCCESS,
                body: normalizeMessageBody(message.message.body),
                burnAfterRead: message.message.burnAfterRead,
                burnRemainingSeconds: message.message.burnRemainingSeconds,
                // 占位消息先由 m.room.encrypted 路径落地时可能没有 UTD 标记，
                // 解密失败后事件改以 m.room.message(m.bad.encrypted) 重发，这里必须同步回填，
                // 否则会话预览会直接展示 SDK 英文错误串而非本地化提示（K-52）。
                // 无论成功或失败都显式写回，避免旧 UTD 标记在重试解密成功后残留。
                isBadEncrypted: message.message.isBadEncrypted === true
              })
            }
          } else {
            chatStore.pushMsg(message)
          }
        }

        rooms.value.set(roomId, roomInfo)
        triggerRef(rooms)
        // 这一帧已完整落地，清掉之前的实时失败标记
        chatStore.clearLiveFailure(roomId)
      },
      ({ roomId, error }) => {
        // 单帧处理失败不能伪装成「没有新消息」：只标记当前房间的实时失败，
        // 保留已渲染内容，由列表上方的局部失败横幅提供重试。
        logger.error(`[RoomStore] 实时帧处理失败 roomId=${roomId}:`, error)
        chatStore.markLiveFailure(roomId, error)
      }
    )

    matrixClientService.on('eventDecrypted', (payload: unknown) => {
      const { event, err, room } = payload as {
        event?: Parameters<typeof matrixEventService.convertEventToMessage>[0]
        err?: Error
        room?: Parameters<typeof matrixEventService.convertEventToMessage>[1]
      }
      if (!event || !room) {
        return
      }

      try {
        const message = matrixEventService.convertEventToMessage(event, room)
        if (!message?.message?.id) {
          return
        }

        // 解密失败也走同一条落地路径：Event.decrypted 带 err 触发时，SDK 已把事件
        // 置为 m.bad.encrypted（或仅置 decryptionFailureReason）。此前这里对 err 直接
        // return，导致 m.room.encrypted 阶段插入的空正文占位永远停留在空白气泡。
        const decryptionFailed =
          Boolean(err) ||
          message.message.isBadEncrypted === true ||
          (typeof event.isDecryptionFailure === 'function' && event.isDecryptionFailure() === true)
        if (decryptionFailed) {
          message.message.isBadEncrypted = true
          const failedBody = normalizeMessageBody(message.message.body)
          if (failedBody.content !== '[无法解密的消息]') {
            message.message.body = { ...failedBody, content: '[无法解密的消息]' }
          }
        }

        const roomId = message.message.roomId

        // 撤回先于解密到达时，SDK 已清空 content；这里不要用空正文覆盖撤回文案，
        // 只补齐撤回态，避免加密房里撤回后只剩一个空气泡。
        if (event.isRedacted()) {
          const existingMessage =
            chatStore.getMessage?.(message.message.id) ?? chatStore.messageMap?.[roomId]?.[message.message.id]
          const selfId = matrixClientService.getClient()?.getUserId?.()
          const burnEntry = selfId ? getBurnEntry(selfId, message.message.id) : undefined
          if (existingMessage?.message.burnAfterRead === true || burnEntry) {
            // 阅后即焚到期由服务端 redaction 驱动，语义是焚毁而非普通撤回：
            // 保留原消息类型并切到焚毁遮罩，避免覆盖成「撤回了一条消息」占位。
            if (existingMessage) {
              chatStore.updateMsg?.({
                msgId: message.message.id,
                roomId,
                isBurning: false,
                isBurned: true,
                burnRemainingSeconds: 0
              })
            }
          } else {
            void chatStore.updateRecallMsg({ msgId: message.message.id, roomId, recallUid: event.getSender() ?? '' })
          }
          rooms.value.set(roomId, matrixRoomCreationService.convertRoomToRoomInfo(room))
          triggerRef(rooms)
          chatStore.clearLiveFailure(roomId)
          return
        }

        const body = normalizeMessageBody(message.message.body)

        if (chatStore.checkMsgExist(roomId, message.message.id)) {
          // 解密前占位消息正文为空（或解密失败标记），据此判断本次回填是否需要补发通知；
          // 已有可渲染正文的重复解密事件不重复打扰。
          const existingBeforeUpdate = chatStore.messageMap?.[roomId]?.[message.message.id]
          const wasPlaceholder =
            Boolean(existingBeforeUpdate) &&
            (existingBeforeUpdate?.message.isBadEncrypted === true ||
              !hasRenderableMessageBody(existingBeforeUpdate?.message.body))
          // 解密结果：以同一事件 ID 原地替换正文，同时同步类型与失败标记，
          // 避免重建消息破坏排序与已读回执。
          chatStore.updateMsg({
            msgId: message.message.id,
            roomId,
            status: MessageStatusEnum.SUCCESS,
            body,
            type: message.message.type,
            isBadEncrypted: decryptionFailed,
            burnAfterRead: message.message.burnAfterRead,
            burnRemainingSeconds: message.message.burnRemainingSeconds
          })
          // 解密失败不是新消息到达，不补发通知；只有成功回填的占位才通知。
          if (wasPlaceholder && !decryptionFailed) {
            chatStore.notifyMessage?.(message.message.id, roomId)
          }
        } else {
          chatStore.pushMsg(message)
        }

        rooms.value.set(roomId, matrixRoomCreationService.convertRoomToRoomInfo(room))
        triggerRef(rooms)
        chatStore.clearLiveFailure(roomId)
      } catch (error) {
        // 解密后补发同样属于「单帧处理」：不能冒泡到 SDK 事件总线，
        // 也不能静默丢帧；失败按房间记到 liveFailed，交给局部失败横幅重试。
        logger.error(`[RoomStore] 解密后推送消息失败 roomId=${room.roomId}:`, error)
        chatStore.markLiveFailure(room.roomId, error)
      }
    })

    matrixRoomRealtimeService.onRoomNameChange((roomId, name) => {
      updateRoom(roomId, { name })
      // 冷启动时会话列表先于房间 state 建好，名称会退化成 roomId（会话标题显示原始房间 ID）。
      // state 到达后同步回会话，列表与聊天页标题才能解析成房间名。
      if (name) {
        useSessionStore().updateSession(roomId, { name })
        useGroupStore().updateGroupDetail(roomId, { name, groupName: name })
      }
    })

    matrixRoomRealtimeService.onRoomAvatarChange((roomId, avatarUrl) => {
      updateRoom(roomId, { avatarUrl })
      useGroupStore().updateGroupDetail(roomId, { avatar: avatarUrl ?? '', avatarUrl: avatarUrl ?? null })
    })

    matrixRoomRealtimeService.onRoomTopicChange((roomId, topic) => {
      useGroupStore().updateGroupDetail(roomId, { topic })
    })

    matrixRoomRealtimeService.onRoomMemberChange((roomId, roomInfo) => {
      const client = matrixClientService.getClient()
      const selfId = client?.getUserId?.()
      const room = client?.getRoom?.(roomId)
      const selfMembership = selfId && room ? room.getMember?.(selfId)?.membership : undefined
      if (selfMembership === 'leave' || selfMembership === 'ban') {
        handleSelfMembershipRemoved(roomId, selfMembership, room)
        return
      }
      rooms.value.set(roomId, roomInfo)
      triggerRef(rooms)
    })

    matrixSlidingSyncService.registerCallbacks({
      onUnreadCountsUpdate: (updates: SlidingSyncUnreadUpdate[]) => {
        const sessionStore = useSessionStore()
        for (const update of updates) {
          const roomInfo = rooms.value.get(update.roomId)
          if (roomInfo) {
            roomInfo.unreadCount = update.unreadCount
            roomInfo.highlightCount = update.highlightCount
            roomInfo.notificationCount = update.notificationCount
            rooms.value.set(update.roomId, roomInfo)
          }
          // 服务端 notification_count 在本后端恒为 0，直接写回会抹掉刚 +1 的本机未读。
          // 统一走账本对账，仅在服务端计数更大时向上覆盖；详情角标（桌面端优先读
          // unreadDetail.total）必须用对账后的值，否则桌面列表仍是 0。
          const reconciled = sessionStore.applyServerUnreadCount(update.roomId, update.unreadCount)
          sessionStore.writeUnreadDetail(update.roomId, {
            total: reconciled,
            highlight: update.highlightCount ?? 0,
            silent: sessionStore.getUnreadDetail(update.roomId)?.silent ?? false
          })
        }
      },
      onRoomUpdate: (roomId: string) => {
        updateRoom(roomId, {})
        const roomInfo = rooms.value.get(roomId)
        if (roomInfo) {
          const sessionStore = useSessionStore()
          // rooms 里的 RoomInfo 是冷启动时转换的，那一刻房间 state 可能还没到，name 会退化成
          // roomId 并被缓存下来。直接回写会话会把监听 Name 事件拿到的真实房间名覆盖成原始 ID。
          const resolvedName = roomInfo.name && roomInfo.name !== roomId ? roomInfo.name : undefined
          sessionStore.updateSession(roomId, {
            ...(resolvedName ? { name: resolvedName } : {}),
            avatar: roomInfo.avatarUrl ?? undefined
          })
          // 房间刷新带回的未读多半来自读态（本后端为 0），同样不能直接覆盖本机账本。
          sessionStore.applyServerUnreadCount(roomId, roomInfo.unreadCount)
        }
        scheduleTagsRefresh(roomId)
      },
      onRoomListRefresh: () => {
        // 防抖：300ms 内只执行一次 loadRooms 和 (如果房间列表有变化则) batchRefreshTags，避免 SlidingSync 高频触发
        if (loadRoomsDebounce) {
          clearTimeout(loadRoomsDebounce)
        }
        loadRoomsDebounce = setTimeout(async () => {
          // 添加 async
          loadRoomsDebounce = null
          const roomsChanged = await loadRooms() // 等待 loadRooms 返回结果
          if (roomsChanged) {
            // 只有房间列表发生变化才刷新标签
            batchRefreshTags().catch(() => {
              // 标签批量刷新失败不输出日志，避免刷屏
            })
          }
        }, 300)
      }
    })

    listenersInitialized = true

    try {
      await matrixSlidingSyncService.initialize()
    } catch (err) {
      logger.error(`[RoomStore] Sliding Sync 服务初始化失败: ${err}`)
    }
  }

  return {
    handleIncrementalUpdate,
    setupEventListeners
  }
}
