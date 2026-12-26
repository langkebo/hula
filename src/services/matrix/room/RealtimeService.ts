import { RoomTypeEnum } from '@/enums/room'
import type { MatrixClient, MatrixEvent, Room, RoomMember, RoomState } from '@/services/matrix/sdk'
import type { RoomInfo } from '@/services/types'
import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'
import { matrixEventService as matrixEventServiceLocal } from '../MatrixEventService'
import { matrixReadStateService } from '../messaging/MatrixReadStateService'
import { ClientEvent, RoomEvent, RoomStateEvent } from '../sdkRuntimeConstants'
import matrixSlidingSyncService from '../sync/MatrixSlidingSyncService'
import { matrixRoomCreationService } from './CreationService'
import { reconcileRoomMetadataState } from './reconcileRoomMetadataState'
import { findDmCounterpart, isDirectMessageRoomFromRoom } from './roomTypeUtils'

const logger = createLogger('MatrixRoomRealtimeService')

/**
 * 实时位置共享（beacon）中可渲染为独立 BEACON 气泡的事件类型，含 MSC3672 不稳定前缀。
 * 实时时间线需将这些事件 dispatch 到 convertEventToMessage，
 * 否则会被当作普通事件丢弃（message 为 null）而无法渲染。
 * m.beacon（位置更新）不在此列：它通过 m.relates_to 关联到 beacon_info，
 * 不单独成气泡（Blocker 3）。
 */
const BEACON_EVENT_TYPES = new Set<string>(['m.beacon_info', 'org.matrix.msc3672.beacon_info'])

/**
 * 判断房间是否已不再是当前用户的有效会话。
 * Sliding Sync 处理房间数据后会无条件把 MyMembership 置为 join，
 * 因此同时参考当前用户 member 的 state membership（leave/ban）。
 */
function isDepartedRoom(room: Room, selfId: string | null): boolean {
  const membership = room.getMyMembership?.()
  if (membership === 'leave' || membership === 'ban') return true
  if (!selfId) return false
  const ownMembership = room.getMember?.(selfId)?.membership
  return ownMembership === 'leave' || ownMembership === 'ban'
}

interface RoomSession {
  roomId: string
  name: string
  avatar: string
  type: RoomTypeEnum
  unreadCount: number
  activeTime: number
  /** DM 对方用户 MXID（单聊时填充，供下游按 counterpart 去重；历史重复 DM 房间靠它合并） */
  detailId?: string
  account?: string
  /** 当前用户在该房间的成员状态；invite 时列表展示「接受/拒绝邀请」 */
  membership?: 'join' | 'leave' | 'invite' | 'ban' | 'knock' | undefined
}

interface VisibleRoomSession extends RoomSession {
  isFavorite: boolean
}

/**
 * `RoomEvent.Timeline` 的第 5 个参数：`timeline` 表示事件落在哪条时间线，
 * 讨论串时间线的 `getTimelineSet().thread` 非空，用于区分主时间线（D14）。
 */
interface TimelineEventData {
  timeline?: {
    getTimelineSet?: () => { thread?: unknown } | undefined
  }
}

/**
 * 在某个 client 实例上挂监听器，返回卸载函数。
 *
 * client 会在 forceReconnect / token 刷新 / 冷启动恢复时被重建，旧实例上的监听器
 * 随之失效；若不在新实例上重放，实时消息永远进不了 store（表现为「收不到别人发的消息」）。
 */
type ClientListenerBinder = (client: MatrixClient) => () => void

/**
 * Realtime / view-layer domain service.
 *
 * Groups two concerns that share live-client reads:
 * - SDK event subscription wrappers (`onTimelineEvent` / `onRoomNameChange` / `onRoomAvatarChange` / `onRoomMemberChange`)
 * - Room → view-model projections for list UIs (`convertRoomToSession` / `getVisibleRoomSessions` / `getAllRoomInfos` / `getRoomName` / `getRoomAvatarUrl`)
 *
 * Extracted from `MatrixRoomService` as part of the P1-1 split.
 */
export class MatrixRoomRealtimeService {
  /** key → 监听器绑定器；同一 key 重复注册会覆盖，避免 setupEventListeners 重入时重复渲染 */
  private readonly clientBinders = new Map<string, ClientListenerBinder>()
  /** 当前已挂载监听器的 client 实例，用于识别 client 重建 */
  private boundClient: MatrixClient | null = null
  private boundUnsubscribers: Array<() => void> = []
  private boundBinderKeys = new Set<string>()
  private connectionStateHandler: ((...args: unknown[]) => void) | null = null
  private readonly threadTimelineCallbacks = new Set<(data: { roomId: string; event: MatrixEvent }) => void>()

  /**
   * 登记一个 client 事件监听器，并按当前 client 幂等挂载。
   *
   * client 重建后由 `connectionState`(CONNECTED) 触发整组重放，无需调用方重新注册。
   */
  private bindClientListener(key: string, binder: ClientListenerBinder): void {
    this.clientBinders.set(key, binder)
    this.syncClientListeners()
  }

  /** 把已登记的监听器挂到当前 client；client 实例变化时先卸载旧实例上的监听器再重放。 */
  private syncClientListeners(): void {
    this.watchConnectionState()
    const client = matrixClientService.getClient()
    if (!client) return

    if (client !== this.boundClient) {
      for (const unsubscribe of this.boundUnsubscribers) {
        unsubscribe()
      }
      this.boundUnsubscribers = []
      this.boundBinderKeys.clear()
      this.boundClient = client
    }
    // K-73：client 已绑定后再登记的 binder（如 onRoomNameChange 晚于 timeline 注册）也必须挂载，
    // 否则会话列表永远收不到初始 RoomState 校正后的最新群名，只能显示陈旧摘要。
    for (const [key, binder] of this.clientBinders) {
      if (this.boundBinderKeys.has(key)) continue
      this.boundBinderKeys.add(key)
      this.boundUnsubscribers.push(binder(client))
    }
  }

  /** 监听连接状态：client 重建后重新 CONNECTED 时补挂监听器。 */
  private watchConnectionState(): void {
    if (this.connectionStateHandler) return
    this.connectionStateHandler = (...args: unknown[]) => {
      const data = args[0] as { state?: string } | undefined
      if (data?.state === 'CONNECTED') {
        this.syncClientListeners()
      }
    }
    matrixClientService.on('connectionState', this.connectionStateHandler)
  }

  /** 将 Room 对象转换为会话数据结构 */
  convertRoomToSession(room: Room): RoomSession {
    const name = room.name || 'Unknown Room'
    const avatar = room.getMxcAvatarUrl() || ''
    // 判断是否为单聊：只认 DM 标记（m.direct / is_direct），不得按 2 人成员数推断，
    // 否则 2 人私密房/小群会被按 counterpart 去重而从会话列表消失
    const client = matrixClientService.getClient()
    const isDm = isDirectMessageRoomFromRoom(client, room)
    const type = isDm ? RoomTypeEnum.SINGLE : RoomTypeEnum.GROUP
    const unreadCount = matrixReadStateService.getUnreadCount(room.roomId)
    const lastEvent = room.getLiveTimeline().getEvents().slice(-1)[0]
    const activeTime = lastEvent?.getTs?.() || 0

    // 单聊补 counterpart：从房间成员中解析「除自己外的另一名成员」作为 detailId/account。
    // 与 MatrixSessionService.buildSessionFromRoom 一致——缺失该字段时，下游按 detailId
    // 的会话去重会退回空值，导致同一联系人的多个历史 DM 房间在会话列表重复出现。
    // 用 findDmCounterpart：优先 join 成员，回退 invite/任意成员，且不会误取自己。
    let detailId: string | undefined
    if (type === RoomTypeEnum.SINGLE && client) {
      try {
        const selfId = client.getUserId?.()
        // selfId 未知时无法可靠区分自己/对方，宁可留空（下游按 roomId 兜底），
        // 也不能误把「自己」当 counterpart，否则所有 DM 会被合并成一条。
        if (selfId) {
          detailId = findDmCounterpart(room, selfId)
        }
      } catch {
        detailId = undefined
      }
    }

    return {
      roomId: room.roomId,
      name,
      avatar,
      type,
      unreadCount,
      activeTime,
      membership:
        typeof room.getMyMembership === 'function' ? (room.getMyMembership() as RoomSession['membership']) : undefined,
      ...(detailId ? { detailId, account: detailId } : {})
    }
  }

  /**
   * 订阅实时帧。
   *
   * `onError` 用于把「单帧处理失败」交给上层做局部失败信号：转换 / 投影 / 回调任一步抛错
   * 都在此兜住，绝不能让异常穿透 SDK 的事件发射器（会中断同事件上的其它监听器）。
   */
  /**
   * 订阅讨论串时间线事件（D14 thread timeline）。
   *
   * 主 timeline 回调会过滤 thread 时间线以免重复渲染，但线程指示器仍需要感知
   * 新回复以实时更新文案；这里单独暴露给轻量订阅者，不改变主 timeline 行为。
   */
  onThreadTimelineEvent(callback: (data: { roomId: string; event: MatrixEvent }) => void): () => void {
    this.threadTimelineCallbacks.add(callback)
    this.bindClientListener('thread-timeline', (client) => {
      const handler = (
        event: MatrixEvent,
        room: Room | undefined,
        _toStart?: boolean,
        _removed?: boolean,
        data?: TimelineEventData
      ): void => {
        if (!room || !data?.timeline?.getTimelineSet?.()?.thread) return
        for (const listener of this.threadTimelineCallbacks) {
          try {
            listener({ roomId: room.roomId, event })
          } catch (error) {
            logger.error(`处理线程时间线事件失败 roomId=${room.roomId}:`, error)
          }
        }
      }
      client.on(RoomEvent.Timeline, handler)
      return () => client.off(RoomEvent.Timeline, handler)
    })
    return () => {
      this.threadTimelineCallbacks.delete(callback)
    }
  }

  onTimelineEvent(
    callback: (data: {
      roomId: string
      eventType: string
      event: MatrixEvent
      roomInfo: RoomInfo
      message: import('@/stores/domains/chat/chat/types').MessageType | null
    }) => void,
    onError?: (payload: { roomId: string; error: unknown }) => void
  ): void {
    this.bindClientListener('timeline', (client) => {
      const reportError = (roomId: string, error: unknown): void => {
        logger.error(`处理实时帧失败 roomId=${roomId}:`, error)
        onError?.({ roomId, error })
      }

      const emitTimelineEvent = (event: MatrixEvent, room: Room): void => {
        try {
          const eventType = event.getType()
          const roomInfo = matrixRoomCreationService.convertRoomToRoomInfo(room)
          let message: import('@/stores/domains/chat/chat/types').MessageType | null = null

          if (eventType === 'm.room.message') {
            message = matrixEventServiceLocal.convertEventToMessage(event, room)
          } else if (eventType === 'm.room.encrypted') {
            message = matrixEventServiceLocal.convertEventToMessageType(event)
          } else if (BEACON_EVENT_TYPES.has(eventType)) {
            message = matrixEventServiceLocal.convertEventToMessage(event, room)
          }
          // m.room.redaction 不在此列：目标事件由 SDK 的 tryApplyRedaction 置为已撤回，
          // 撤回提示由 RoomEvent.Redaction → MatrixWsBridge → MSG_RECALL 驱动。

          callback({ roomId: room.roomId, eventType, event, roomInfo, message })
        } catch (error) {
          reportError(room.roomId, error)
        }
      }

      const handler = (
        event: MatrixEvent,
        room: Room | undefined,
        _toStartOfTimeline?: boolean,
        _removed?: boolean,
        data?: TimelineEventData
      ): void => {
        if (!room) return

        // D14：开启 threadSupport 后，讨论串回复只存在于 thread 时间线，
        // SDK 会经 room.reEmitter 把 thread 的 RoomEvent.Timeline 再转发到本回调
        // （第二个参数仍是同一个 Room，只能靠 data.timeline 区分）。
        // 不过滤会在主会话里重复渲染 thread 回复，thread root 更会与主时间线版本重复。
        if (data?.timeline?.getTimelineSet?.()?.thread) return

        // K-73：Sliding Sync 可能返回过期的房间摘要 name，SDK 会用它覆盖 required_state 里的
        // m.room.name；这里用时间线里更新鲜的元数据状态事件回写当前状态，触发 Room.name 重算。
        reconcileRoomMetadataState(room, event)

        emitTimelineEvent(event, room)

        if (event.getType() === 'm.room.encrypted') {
          for (const delay of [250, 1000, 3000]) {
            setTimeout(() => {
              try {
                if (event.getType() === 'm.room.message' || BEACON_EVENT_TYPES.has(event.getType())) {
                  emitTimelineEvent(event, room)
                }
              } catch (error) {
                reportError(room.roomId, error)
              }
            }, delay)
          }
        }
      }

      client.on(RoomEvent.Timeline, handler)
      return () => client.off(RoomEvent.Timeline, handler)
    })
  }

  onRoomNameChange(callback: (roomId: string, name: string) => void): void {
    this.bindClientListener('name', (client) => {
      // `Room.name` 在 Room 实例上 emit；逐房间绑定，并为后续新建的房间补挂。
      // 初始 state 到达时 Room 也会 emit Name，故绑定后补发一次当前值。
      const unsubscribers: Array<() => void> = []
      const bindRoom = (room: Room): void => {
        const handler = (): void => callback(room.roomId, room.name)
        room.on(RoomEvent.Name, handler)
        unsubscribers.push(() => room.off(RoomEvent.Name, handler))
        // 绑定前 state 可能已到达（监听器晚于 sync 挂载），补一次当前值，避免错过首次 Name。
        if (room.name) handler()
      }
      for (const room of client.getRooms()) bindRoom(room)
      const handleNewRoom = (...args: unknown[]): void => {
        const room = args[0] as Room | undefined
        if (room) bindRoom(room)
      }
      client.on(ClientEvent.Room, handleNewRoom)
      return () => {
        client.off(ClientEvent.Room, handleNewRoom)
        for (const unsubscribe of unsubscribers) unsubscribe()
      }
    })
  }

  onRoomAvatarChange(callback: (roomId: string, avatarUrl: string | null) => void): void {
    this.bindClientListener('avatar', (client) => {
      // SDK 无 `Room.avatar` 事件；头像变更以 `m.room.avatar` 状态事件经 RoomState.events 上抛。
      const handler = (event: MatrixEvent, state: RoomState): void => {
        if (event.getType() !== 'm.room.avatar') return
        const room = client.getRoom(state.roomId)
        callback(state.roomId, room?.getMxcAvatarUrl?.() ?? null)
      }
      client.on(RoomStateEvent.Events, handler)
      return () => client.off(RoomStateEvent.Events, handler)
    })
  }

  onRoomTopicChange(callback: (roomId: string, topic: string | null) => void): void {
    this.bindClientListener('topic', (client) => {
      // SDK 无 `Room.topic` 事件；主题变更以 `m.room.topic` 状态事件经 RoomState.events 上抛。
      const handler = (event: MatrixEvent, state: RoomState): void => {
        if (event.getType() !== 'm.room.topic') return
        const content = event.getContent() as { topic?: unknown } | undefined
        callback(state.roomId, typeof content?.topic === 'string' ? content.topic : null)
      }
      client.on(RoomStateEvent.Events, handler)
      return () => client.off(RoomStateEvent.Events, handler)
    })
  }

  onRoomMemberChange(callback: (roomId: string, roomInfo: RoomInfo) => void): void {
    this.bindClientListener('member', (client) => {
      // SDK 无 `Room.member` 事件；成员变更经 RoomState.members 上抛（三参签名）。
      const handler = (_event: MatrixEvent, _state: RoomState, member: RoomMember): void => {
        const roomId = member.roomId
        const room = client.getRoom(roomId)
        if (room) {
          const roomInfo = matrixRoomCreationService.convertRoomToRoomInfo(room)
          callback(roomId, roomInfo)
        }
      }
      client.on(RoomStateEvent.Members, handler)
      return () => client.off(RoomStateEvent.Members, handler)
    })
  }

  /** 获取房间名称 */
  getRoomName(roomId: string): string | null {
    const client = matrixClientService.getClient()
    if (!client) return null
    const room = client.getRoom(roomId)
    return room?.name ?? null
  }

  /** 获取房间头像地址 */
  getRoomAvatarUrl(roomId: string): string | null {
    const client = matrixClientService.getClient()
    if (!client) return null
    const room = client.getRoom(roomId)
    return room?.getMxcAvatarUrl?.() ?? null
  }

  /** 获取可见房间会话并标记特别关注 */
  getVisibleRoomSessions(specialFriends: string[]): VisibleRoomSession[] {
    const client = matrixClientService.getClient()
    if (!client) return []

    const currentUserId = client.getUserId()
    const rooms = client.getVisibleRooms()

    return rooms.map((room) => {
      const session = this.convertRoomToSession(room)
      const otherMember = room.getJoinedMembers().find((m) => m.userId !== currentUserId)
      const isFavorite = !!(otherMember && specialFriends.includes(otherMember.userId))

      return {
        ...session,
        isFavorite
      }
    })
  }

  /** 获取全部房间信息并应用未读计数（过滤当前用户已退出/被封禁的房间） */
  getAllRoomInfos(): RoomInfo[] {
    const client = matrixClientService.getClient()
    if (!client) return []

    const selfId = client.getUserId?.() ?? null
    const roomInfos = client
      .getRooms()
      .filter((room) => !isDepartedRoom(room, selfId))
      .map((room) => matrixRoomCreationService.convertRoomToRoomInfo(room))
    matrixSlidingSyncService.applySlidingSyncUnreadCounts(roomInfos)
    return roomInfos
  }
}

export const matrixRoomRealtimeService = new MatrixRoomRealtimeService()
