import { createLogger } from '@/utils/Logger'
import {
  OPENCLAW_PROTOCOL_VERSION,
  type OpenClawConnectionOptions,
  type OpenClawEventFrame,
  type OpenClawHello,
  type OpenClawRequestFrame,
  type OpenClawResponseFrame
} from './types'

const logger = createLogger('OpenClawGateway')

const HANDSHAKE_TIMEOUT_MS = 15_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

export interface OpenClawSocketLike {
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: { code?: number; reason?: string }) => void) | null
}

type OpenClawSocketFactory = (url: string) => OpenClawSocketLike

const defaultSocketFactory: OpenClawSocketFactory = (url) => {
  const ws = new WebSocket(url)
  const socket: OpenClawSocketLike = {
    send: (data) => ws.send(data),
    close: (code, reason) => {
      ws.close(code, reason)
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null
  }
  ws.onopen = (event) => socket.onopen?.(event)
  ws.onmessage = (event) => socket.onmessage?.({ data: event.data })
  ws.onerror = (event) => socket.onerror?.(event)
  ws.onclose = (event) => socket.onclose?.(event)
  return socket
}

interface PendingRequest {
  resolve: (payload: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const isWebSocketUrl = (value: string) => /^wss?:\/\/\S+$/i.test(value)

const detectPlatform = () => {
  if (typeof navigator !== 'undefined' && navigator.platform) return navigator.platform
  return 'unknown'
}

/**
 * OpenClaw 原生网关协议客户端（WebSocket + JSON）。
 *
 * 帧约定：
 * - 请求：{ type: 'req', id, method, params }
 * - 响应：{ type: 'res', id, ok, payload | error }
 * - 事件：{ type: 'event', event, payload, seq? }
 * - 握手：连接后发送 connect 请求，等待 hello-ok；期间忽略 connect.challenge 事件
 */
export class OpenClawGatewayClient {
  private socket: OpenClawSocketLike | null = null
  private hello: OpenClawHello | null = null
  private connectPromise: Promise<OpenClawHello> | null = null
  private pending = new Map<string, PendingRequest>()
  private listeners = new Set<(frame: OpenClawEventFrame) => void>()
  private requestSeq = 0

  constructor(private readonly socketFactory: OpenClawSocketFactory = defaultSocketFactory) {}

  get isConnected(): boolean {
    return this.socket !== null && this.hello !== null
  }

  /** 建立 WebSocket 连接并完成 connect 握手 */
  async connect(options: OpenClawConnectionOptions): Promise<OpenClawHello> {
    if (this.isConnected && this.hello) return this.hello
    if (this.connectPromise) return this.connectPromise
    if (!isWebSocketUrl(options.gatewayUrl)) {
      throw new Error('OpenClaw 网关地址必须以 ws:// 或 wss:// 开头')
    }

    const promise = new Promise<OpenClawHello>((resolve, reject) => {
      let settled = false
      let handshakeTimer: ReturnType<typeof setTimeout> | null = null

      const fail = (error: Error) => {
        if (settled) return
        settled = true
        if (handshakeTimer) clearTimeout(handshakeTimer)
        this.rejectAllPending(error)
        this.teardownSocket()
        reject(error)
      }

      handshakeTimer = setTimeout(() => {
        fail(new Error('连接 OpenClaw 网关超时'))
      }, HANDSHAKE_TIMEOUT_MS)

      let socket: OpenClawSocketLike
      try {
        socket = this.socketFactory(options.gatewayUrl)
      } catch (error) {
        fail(error instanceof Error ? error : new Error('无法连接 OpenClaw 网关'))
        return
      }
      this.socket = socket

      socket.onopen = () => {
        const id = this.nextId('connect')
        this.pending.set(id, {
          resolve: (payload) => {
            if (settled) return
            settled = true
            this.hello = (payload ?? {}) as OpenClawHello
            resolve(this.hello)
          },
          reject: fail,
          timer: handshakeTimer as ReturnType<typeof setTimeout>
        })
        const frame: OpenClawRequestFrame = {
          type: 'req',
          id,
          method: 'connect',
          params: this.buildConnectParams(options)
        }
        this.dispatch(frame)
      }

      socket.onmessage = (event) => {
        this.handleMessage(event?.data)
      }

      socket.onerror = () => {
        if (!settled) {
          fail(new Error('无法连接 OpenClaw 网关'))
          return
        }
        logger.warn('OpenClaw 网关连接出错')
      }

      socket.onclose = (event) => {
        this.hello = null
        this.socket = null
        const reason = event?.reason ? `：${event.reason}` : ''
        const error = new Error(`OpenClaw 网关连接已关闭${reason}`)
        if (!settled) {
          fail(error)
          return
        }
        this.rejectAllPending(error)
      }
    })

    this.connectPromise = promise
    try {
      return await promise
    } finally {
      this.connectPromise = null
    }
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS
  ): Promise<T> {
    if (!this.socket) {
      throw new Error('OpenClaw 网关未连接')
    }
    const id = this.nextId(method)
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`OpenClaw 请求超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (payload) => resolve(payload as T),
        reject,
        timer
      })
      try {
        this.dispatch({ type: 'req', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error('发送 OpenClaw 请求失败'))
      }
    })
  }

  onEvent(listener: (frame: OpenClawEventFrame) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 关闭连接并拒绝所有未完成请求 */
  disconnect(): void {
    this.rejectAllPending(new Error('OpenClaw 网关连接已断开'))
    this.teardownSocket()
  }

  private buildConnectParams(options: OpenClawConnectionOptions): Record<string, unknown> {
    return {
      minProtocol: OPENCLAW_PROTOCOL_VERSION,
      maxProtocol: OPENCLAW_PROTOCOL_VERSION,
      client: {
        id: 'openclaw-control-ui',
        displayName: 'TJG',
        version: '1.0.0',
        platform: detectPlatform(),
        mode: 'ui',
        deviceFamily: 'desktop'
      },
      role: 'operator',
      scopes: ['operator.read', 'operator.write'],
      caps: [],
      commands: [],
      permissions: {},
      auth: options.token ? { token: options.token } : {},
      locale: options.locale || 'zh-CN',
      userAgent: 'TJG-OpenClaw-Connector'
    }
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') return
    let frame: OpenClawRequestFrame | OpenClawResponseFrame | OpenClawEventFrame
    try {
      frame = JSON.parse(raw) as OpenClawRequestFrame | OpenClawResponseFrame | OpenClawEventFrame
    } catch {
      logger.warn('忽略无法解析的 OpenClaw 网关消息')
      return
    }
    if (!frame || typeof frame !== 'object') return

    if (frame.type === 'res') {
      const response = frame as OpenClawResponseFrame
      const pending = this.pending.get(response.id)
      if (!pending) return
      this.pending.delete(response.id)
      clearTimeout(pending.timer)
      if (response.ok) {
        pending.resolve(response.payload)
      } else {
        const code = response.error?.code ? ` (${response.error.code})` : ''
        pending.reject(
          new Error(response.error?.message ? `${response.error.message}${code}` : `OpenClaw 请求失败${code}`)
        )
      }
      return
    }

    if (frame.type === 'event') {
      const eventFrame = frame as OpenClawEventFrame
      if (eventFrame.event === 'connect.challenge') return
      for (const listener of this.listeners) {
        try {
          listener(eventFrame)
        } catch (error) {
          logger.warn('OpenClaw 事件监听器抛错:', error)
        }
      }
    }
  }

  private dispatch(frame: OpenClawRequestFrame): void {
    if (!this.socket) throw new Error('OpenClaw 网关未连接')
    this.socket.send(JSON.stringify(frame))
  }

  private nextId(prefix: string): string {
    this.requestSeq += 1
    return `${prefix}-${this.requestSeq}`
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(error)
    }
  }

  private teardownSocket(): void {
    const socket = this.socket
    this.socket = null
    this.hello = null
    if (!socket) return
    try {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      socket.close()
    } catch {
      // 关闭异常无需上抛
    }
  }
}
