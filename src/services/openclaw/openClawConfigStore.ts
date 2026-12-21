import { deleteSecureSecret, getSecureSecret, setSecureSecret } from '@/services/secure/secureStorage'
import { createLogger } from '@/utils/Logger'
import {
  OPENCLAW_CONFIG_STORAGE_KEY,
  OPENCLAW_DEFAULT_GATEWAY_URL,
  OPENCLAW_DEFAULT_SESSION_KEY,
  OPENCLAW_TOKEN_SECRET_KEY,
  type OpenClawConfig
} from './types'

const logger = createLogger('OpenClawConfigStore')

/** 安全存储不可用时的会话内兜底（绝不写入 localStorage） */
let sessionToken = ''

export const resetOpenClawSessionTokenForTest = () => {
  sessionToken = ''
}

export const normalizeOpenClawConfig = (input?: Partial<OpenClawConfig> | null): OpenClawConfig => {
  const gatewayUrl = typeof input?.gatewayUrl === 'string' ? input.gatewayUrl.trim() : ''
  const sessionKey = typeof input?.sessionKey === 'string' ? input.sessionKey.trim() : ''
  return {
    gatewayUrl: gatewayUrl || OPENCLAW_DEFAULT_GATEWAY_URL,
    sessionKey: sessionKey || OPENCLAW_DEFAULT_SESSION_KEY
  }
}

/** 读取非敏感配置；localStorage 不可用或损坏时退回默认值 */
export const loadOpenClawConfig = (): OpenClawConfig => {
  try {
    const raw = localStorage.getItem(OPENCLAW_CONFIG_STORAGE_KEY)
    if (!raw) return normalizeOpenClawConfig()
    const parsed = JSON.parse(raw) as Partial<OpenClawConfig>
    return normalizeOpenClawConfig(parsed)
  } catch (error) {
    logger.warn('读取 OpenClaw 配置失败，使用默认配置:', error)
    return normalizeOpenClawConfig()
  }
}

/** 仅持久化非敏感字段，令牌不落 localStorage */
export const saveOpenClawConfig = (config: Partial<OpenClawConfig>): OpenClawConfig => {
  const normalized = normalizeOpenClawConfig(config)
  try {
    localStorage.setItem(
      OPENCLAW_CONFIG_STORAGE_KEY,
      JSON.stringify({ gatewayUrl: normalized.gatewayUrl, sessionKey: normalized.sessionKey })
    )
  } catch (error) {
    logger.warn('保存 OpenClaw 配置失败:', error)
  }
  return normalized
}

/** 读取网关令牌：优先安全存储，其次当前会话内存兜底 */
export const loadOpenClawToken = async (): Promise<string> => {
  try {
    const secret = await getSecureSecret(OPENCLAW_TOKEN_SECRET_KEY)
    if (typeof secret === 'string' && secret.length > 0) {
      sessionToken = secret
      return secret
    }
  } catch (error) {
    logger.warn('读取 OpenClaw 网关令牌失败:', error)
  }
  return sessionToken
}

/** 保存网关令牌到安全存储；写入失败时仅保留在内存并返回 false */
export const saveOpenClawToken = async (token: string): Promise<boolean> => {
  const trimmed = token.trim()
  if (!trimmed) {
    sessionToken = ''
    try {
      await deleteSecureSecret(OPENCLAW_TOKEN_SECRET_KEY)
    } catch (error) {
      logger.warn('清除 OpenClaw 网关令牌失败:', error)
    }
    return true
  }

  sessionToken = trimmed
  try {
    const saved = await setSecureSecret(OPENCLAW_TOKEN_SECRET_KEY, trimmed)
    if (!saved) {
      logger.warn('安全存储不可用，OpenClaw 网关令牌仅保存在当前会话内存中')
    }
    return saved
  } catch (error) {
    logger.warn('保存 OpenClaw 网关令牌失败:', error)
    return false
  }
}
