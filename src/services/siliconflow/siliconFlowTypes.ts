/**
 * SiliconFlow 服务类型与模型常量
 */

/** 对话消息 */
export interface SiliconFlowMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

/** SiliconFlow 客户端配置 */
export interface SiliconFlowConfig {
  apiKey: string
  baseUrl: string
  model: string
  temperature?: number
  maxTokens?: number
}

/** 流式响应分片 */
export interface StreamChunk {
  choices?: { delta: { content: string } }[]
  done?: boolean
  content: string
}

/** 连接状态 */
export interface ConnectionState {
  connected: boolean
  connecting: boolean
  error: string | null
  lastConnectedAt: number | null
}

/** 模型信息 */
export interface ModelInfo {
  id: string
  name: string
  provider?: string
}

/** 默认 API 基址 */
export const DEFAULT_BASE_URL = 'https://api.siliconflow.cn'

/** 默认模型 */
export const DEFAULT_MODEL = 'deepseek-ai/DeepSeek-V3'

// SiliconFlow 支持的模型列表
/** 可用模型列表 */
export const AVAILABLE_MODELS: ModelInfo[] = [
  { id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3', provider: 'DeepSeek' },
  { id: 'deepseek-ai/DeepSeek-R1', name: 'DeepSeek R1', provider: 'DeepSeek' },
  { id: 'Qwen/Qwen2.5-7B-Instruct', name: 'Qwen 2.5 7B', provider: 'Qwen' },
  { id: 'Qwen/Qwen2.5-14B-Instruct', name: 'Qwen 2.5 14B', provider: 'Qwen' },
  { id: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen 2.5 72B', provider: 'Qwen' },
  { id: 'Anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', provider: 'Anthropic' },
  { id: 'Anthropic/claude-3-opus', name: 'Claude 3 Opus', provider: 'Anthropic' },
  { id: 'OpenAI/gpt-4o', name: 'GPT-4o', provider: 'OpenAI' },
  { id: 'OpenAI/gpt-4o-mini', name: 'GPT-4o Mini', provider: 'OpenAI' },
  { id: 'Google/gemini-pro', name: 'Gemini Pro', provider: 'Google' },
  { id: 'Google/gemini-flash', name: 'Gemini Flash', provider: 'Google' },
  { id: 'mistral/mistral-7B-instruct', name: 'Mistral 7B', provider: 'Mistral' },
  { id: 'mistral/mixtral-8x7B-instruct', name: 'Mixtral 8x7B', provider: 'Mistral' },
  { id: 'meta-llama/Llama-3.1-8B-Instruct', name: 'Llama 3.1 8B', provider: 'Meta' },
  { id: 'meta-llama/Llama-3.1-70B-Instruct', name: 'Llama 3.1 70B', provider: 'Meta' }
]
