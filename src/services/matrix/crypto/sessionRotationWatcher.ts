import type { MatrixClient, MatrixEvent } from '@/services/matrix/sdk'
import { ClientEvent, RoomMemberEvent, RoomStateEvent } from '@/services/matrix/sdk'
import { matrixClientService } from '../MatrixClientService'
import { forceDiscardRoomSession } from './forceDiscardRoomSession'

/**
 * 成员被移除（leave/ban）时轮换 outbound Megolm 会话的监听器。
 *
 * 从 `MatrixE2EEBootstrapService` 原样提取：通过 SDK `forceDiscardSession(roomId)`
 * 让被踢成员无法继续解密后续消息（K-39，SDK 优先：复用 rust-crypto 既有能力）。
 */
export class SessionRotationWatcher {
  /** 当前监听所在的 client 句柄 */
  private client: MatrixClient | null = null
  /** 已注册的成员事件处理器（注销时复用同一引用） */
  private handler: ((event: MatrixEvent) => void) | null = null
  /** 原始事件通道处理器：仅转发成员事件，兜底状态事件未上抛到 client 的场景 */
  private rawHandler: ((event: MatrixEvent) => void) | null = null
  /** 按房间记录已处理的成员移除事件 ID，避免同一事件经多个事件通道重复轮换（K-43） */
  private lastEventByRoom = new Map<string, string>()

  /**
   * 在指定 client 上注册成员 leave/ban 监听；同一 client 重复调用幂等。
   *
   * @param client Matrix 客户端
   */
  attach(client: MatrixClient): void {
    if (this.client === client) return
    this.detach()
    const selfId = client.getUserId()
    const handler = (event: MatrixEvent): void => {
      const content = event.getContent?.() as { membership?: string } | undefined
      const target = event.getStateKey?.()
      const roomId = event.getRoomId?.()
      if (!roomId || !target || target === selfId) return
      if (content?.membership !== 'leave' && content?.membership !== 'ban') return
      const eventId = event.getId?.()
      if (eventId) {
        if (this.lastEventByRoom.get(roomId) === eventId) return
        this.lastEventByRoom.set(roomId, eventId)
      }
      void this.rotateOutboundSession(roomId)
    }
    this.handler = handler
    this.rawHandler = (event: MatrixEvent): void => {
      if (event.getType?.() !== 'm.room.member') return
      handler(event)
    }
    this.client = client
    // SlidingSync 下成员 leave/ban 状态经 currentState.setStateEvents 更新，SDK 通过
    // RoomStateEvent.Members 上抛；保留 RoomMemberEvent.Membership 以兼容其他路径（K-43）。
    // ClientEvent.Event 兜底：状态事件未上抛到 client 时，直接消费同步管线原始事件。
    client.on(RoomMemberEvent.Membership, handler)
    client.on(RoomStateEvent.Members, handler)
    client.on(ClientEvent.Event, this.rawHandler)
  }

  /** 注销监听、清空去重表（登出 / 换账号 / 重置时调用） */
  detach(): void {
    if (this.client && this.handler) {
      this.client.off(RoomMemberEvent.Membership, this.handler)
      this.client.off(RoomStateEvent.Members, this.handler)
      if (this.rawHandler) {
        this.client.off(ClientEvent.Event, this.rawHandler)
      }
    }
    this.client = null
    this.handler = null
    this.rawHandler = null
    this.lastEventByRoom.clear()
  }

  /** 调用 SDK `forceDiscardSession` 轮换房间 outbound 会话；crypto 不可用时跳过 */
  private async rotateOutboundSession(roomId: string): Promise<void> {
    await forceDiscardRoomSession(matrixClientService.getClient(), roomId)
  }
}
