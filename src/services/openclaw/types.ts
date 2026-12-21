export const OPENCLAW_DEFAULT_GATEWAY_URL = 'ws://127.0.0.1:18789/ws'
export const OPENCLAW_DEFAULT_SESSION_KEY = 'main'
export const OPENCLAW_PROTOCOL_VERSION = 4
export const OPENCLAW_CONFIG_STORAGE_KEY = 'tjg-chat-openclaw-config'
export const OPENCLAW_TOKEN_SECRET_KEY = 'tjg.openclaw.gateway-token'

/** 非敏感配置，持久化到 localStorage */
export interface OpenClawConfig {
  gatewayUrl: string
  sessionKey: string
}

export interface OpenClawRequestFrame {
  type: 'req'
  id: string
  method: string
  params?: Record<string, unknown> | undefined
}

export interface OpenClawResponseFrame {
  type: 'res'
  id: string
  ok: boolean
  payload?: unknown
  error?: {
    code?: string
    message?: string
  }
}

export interface OpenClawEventFrame {
  type: 'event'
  event: string
  payload?: unknown
  seq?: number
}

export type OpenClawChatState = 'status' | 'delta' | 'final' | 'aborted' | 'error'

export interface OpenClawChatEventPayload {
  runId: string
  sessionKey: string
  seq: number
  state: OpenClawChatState
  deltaText?: string
  replace?: boolean
  errorMessage?: string
  stopReason?: string
}

export interface OpenClawHello {
  protocol?: number
  server?: {
    version?: string
    connId?: string
  }
  features?: {
    methods?: string[]
    events?: string[]
  }
  [key: string]: unknown
}

export interface OpenClawConnectionOptions {
  gatewayUrl: string
  token: string
  locale?: string
}

export interface OpenClawSendOptions {
  content: string
  sessionKey?: string
  onDelta?: (accumulatedText: string) => void
  onFinal?: (accumulatedText: string) => void
  onAborted?: (accumulatedText: string) => void
  onError?: (message: string) => void
}

export interface OpenClawSendHandle {
  runId: string | null
  abort: () => Promise<void>
}
