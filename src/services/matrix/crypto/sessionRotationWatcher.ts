import { formatMatrixError } from '@/common/matrixErrorTranslator'
import type { MatrixClient, MatrixEvent } from '@/services/matrix/sdk'
import { RoomMemberEvent, RoomStateEvent } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'

const logger = createLogger('E2EEManager')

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
  /** 按房间记录已处理的成员移除事件 ID，避免同一事件经两个事件通道重复轮换（K-43） */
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
    this.client = client
    // SlidingSync 下成员 leave/ban 状态经 currentState.setStateEvents 更新，SDK 通过
    // RoomStateEvent.Members 上抛；保留 RoomMemberEvent.Membership 以兼容其他路径（K-43）。
    client.on(RoomMemberEvent.Membership, handler)
    client.on(RoomStateEvent.Members, handler)
  }

  /** 注销监听、清空去重表（登出 / 换账号 / 重置时调用） */
  detach(): void {
    if (this.client && this.handler) {
      this.client.off(RoomMemberEvent.Membership, this.handler)
      this.client.off(RoomStateEvent.Members, this.handler)
    }
    this.client = null
    this.handler = null
    this.lastEventByRoom.clear()
  }

  /** 调用 SDK `forceDiscardSession` 轮换房间 outbound 会话；crypto 不可用时跳过 */
  private async rotateOutboundSession(roomId: string): Promise<void> {
    const crypto = matrixClientService.getClient()?.getCrypto?.()
    if (typeof crypto?.forceDiscardSession !== 'function') return
    try {
      await crypto.forceDiscardSession(roomId)
    } catch (err) {
      logger.warn(`成员移除后轮换 outbound 会话失败: ${formatMatrixError(err)}`)
    }
  }
}
