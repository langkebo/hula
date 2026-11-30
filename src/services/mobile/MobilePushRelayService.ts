// src/services/mobile/MobilePushRelayService.ts
interface PushPayload {
  id: string
  title: string
  body: string
  timestamp?: number
  data?: Record<string, unknown>
}

type PushHandler = (payload: PushPayload) => void
type Unsubscribe = () => void

export class MobilePushRelayService {
  private active = false
  private handlers = new Set<PushHandler>()

  /** 标记推送中继为已激活 */
  startRelay(): void {
    this.active = true
  }

  /** 停用推送中继 */
  stopRelay(): void {
    this.active = false
  }

  /** 返回推送中继是否处于激活状态 */
  isActive(): boolean {
    return this.active
  }

  /** 注册推送接收回调并返回取消订阅函数 */
  onPushReceived(handler: PushHandler): Unsubscribe {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }

  /** 向所有已注册回调分发一条测试推送 */
  dispatchTestPush(payload: PushPayload): void {
    if (!this.active) return
    for (const handler of this.handlers) {
      handler(payload)
    }
  }
}
