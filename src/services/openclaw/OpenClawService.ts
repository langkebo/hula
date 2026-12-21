import { createLogger } from '@/utils/Logger'
import { loadOpenClawConfig, loadOpenClawToken } from './openClawConfigStore'
import { OpenClawGatewayClient } from './openClawGatewayClient'
import type { OpenClawChatEventPayload, OpenClawConfig, OpenClawSendHandle, OpenClawSendOptions } from './types'

const logger = createLogger('OpenClawService')

const createIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `openclaw-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export class OpenClawService {
  constructor(private readonly client: OpenClawGatewayClient = new OpenClawGatewayClient()) {}

  /** 读取配置与令牌并确保网关已连接 */
  async connect(): Promise<OpenClawConfig> {
    const config = loadOpenClawConfig()
    const token = await loadOpenClawToken()
    if (!this.client.isConnected) {
      await this.client.connect({ gatewayUrl: config.gatewayUrl, token })
    }
    return config
  }

  /** 断开与 OpenClaw 网关的连接 */
  disconnect(): void {
    this.client.disconnect()
  }

  /**
   * 发送一条对话消息并订阅 chat 事件流。
   * 返回句柄包含 runId 与 abort，用于停止生成。
   */
  async sendChatMessage(options: OpenClawSendOptions): Promise<OpenClawSendHandle> {
    const config = await this.connect()
    const sessionKey = options.sessionKey?.trim() || config.sessionKey

    let accumulated = ''
    let runId: string | null = null
    let finished = false
    let offEvent: (() => void) | null = null

    const finish = () => {
      if (finished) return
      finished = true
      offEvent?.()
      offEvent = null
    }

    offEvent = this.client.onEvent((frame) => {
      if (frame.event !== 'chat') return
      const payload = (frame.payload ?? {}) as OpenClawChatEventPayload
      if (!payload || typeof payload !== 'object') return
      if (payload.sessionKey && payload.sessionKey !== sessionKey) return
      if (runId && payload.runId && payload.runId !== runId) return
      if (!runId && payload.runId) runId = payload.runId

      if (payload.state === 'delta') {
        const delta = payload.deltaText ?? ''
        accumulated = payload.replace ? delta : `${accumulated}${delta}`
        options.onDelta?.(accumulated)
        return
      }
      if (payload.state === 'final') {
        finish()
        options.onFinal?.(accumulated)
        return
      }
      if (payload.state === 'aborted') {
        finish()
        options.onAborted?.(accumulated)
        return
      }
      if (payload.state === 'error') {
        finish()
        options.onError?.(payload.errorMessage || 'OpenClaw 返回错误')
      }
    })

    try {
      const response = await this.client.request<{ runId?: string; status?: string }>('chat.send', {
        sessionKey,
        message: options.content,
        idempotencyKey: createIdempotencyKey(),
        deliver: false
      })
      if (response?.runId && !runId) {
        runId = response.runId
      }
    } catch (error) {
      finish()
      throw error
    }

    return {
      runId,
      abort: async () => {
        if (finished) return
        finish()
        try {
          await this.client.request('chat.abort', {
            sessionKey,
            ...(runId ? { runId } : {})
          })
        } catch (error) {
          logger.warn('中止 OpenClaw 对话失败:', error)
        }
      }
    }
  }
}

export const openClawService = new OpenClawService()
