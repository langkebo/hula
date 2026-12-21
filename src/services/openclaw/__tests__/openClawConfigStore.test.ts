import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadOpenClawConfig,
  loadOpenClawToken,
  normalizeOpenClawConfig,
  resetOpenClawSessionTokenForTest,
  saveOpenClawConfig,
  saveOpenClawToken
} from '../openClawConfigStore'
import {
  OPENCLAW_CONFIG_STORAGE_KEY,
  OPENCLAW_DEFAULT_GATEWAY_URL,
  OPENCLAW_DEFAULT_SESSION_KEY,
  OPENCLAW_TOKEN_SECRET_KEY
} from '../types'

const { getSecureSecretMock, setSecureSecretMock, deleteSecureSecretMock } = vi.hoisted(() => ({
  getSecureSecretMock: vi.fn(),
  setSecureSecretMock: vi.fn(),
  deleteSecureSecretMock: vi.fn()
}))

vi.mock('@/services/secure/secureStorage', () => ({
  getSecureSecret: getSecureSecretMock,
  setSecureSecret: setSecureSecretMock,
  deleteSecureSecret: deleteSecureSecretMock
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

describe('openClawConfigStore', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    resetOpenClawSessionTokenForTest()
    getSecureSecretMock.mockResolvedValue(null)
    setSecureSecretMock.mockResolvedValue(true)
    deleteSecureSecretMock.mockResolvedValue(true)
  })

  it('默认配置使用本地网关地址与主会话', () => {
    expect(normalizeOpenClawConfig()).toEqual({
      gatewayUrl: OPENCLAW_DEFAULT_GATEWAY_URL,
      sessionKey: OPENCLAW_DEFAULT_SESSION_KEY
    })
    expect(loadOpenClawConfig()).toEqual({
      gatewayUrl: OPENCLAW_DEFAULT_GATEWAY_URL,
      sessionKey: OPENCLAW_DEFAULT_SESSION_KEY
    })
  })

  it('保存配置只落非敏感字段且不包含 token', () => {
    saveOpenClawConfig({ gatewayUrl: ' wss://gateway.example.com/ws ', sessionKey: ' room-1 ' })
    const raw = localStorage.getItem(OPENCLAW_CONFIG_STORAGE_KEY)
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw as string)).toEqual({
      gatewayUrl: 'wss://gateway.example.com/ws',
      sessionKey: 'room-1'
    })
    expect(loadOpenClawConfig()).toEqual({
      gatewayUrl: 'wss://gateway.example.com/ws',
      sessionKey: 'room-1'
    })
  })

  it('配置损坏时回退默认值', () => {
    localStorage.setItem(OPENCLAW_CONFIG_STORAGE_KEY, '{bad json')
    expect(loadOpenClawConfig().gatewayUrl).toBe(OPENCLAW_DEFAULT_GATEWAY_URL)
  })

  it('令牌优先通过安全存储读写', async () => {
    await saveOpenClawToken(' secret-token ')
    expect(setSecureSecretMock).toHaveBeenCalledWith(OPENCLAW_TOKEN_SECRET_KEY, 'secret-token')
    expect(localStorage.getItem(OPENCLAW_CONFIG_STORAGE_KEY)).toBeNull()

    getSecureSecretMock.mockResolvedValue('secret-token')
    await expect(loadOpenClawToken()).resolves.toBe('secret-token')
  })

  it('安全存储写入失败时令牌仅保留在内存兜底', async () => {
    setSecureSecretMock.mockResolvedValue(false)
    await expect(saveOpenClawToken('memory-token')).resolves.toBe(false)
    await expect(loadOpenClawToken()).resolves.toBe('memory-token')
  })

  it('空令牌清除安全存储与会话兜底', async () => {
    setSecureSecretMock.mockResolvedValue(false)
    await saveOpenClawToken('memory-token')
    await expect(saveOpenClawToken('')).resolves.toBe(true)
    expect(deleteSecureSecretMock).toHaveBeenCalledWith(OPENCLAW_TOKEN_SECRET_KEY)
    await expect(loadOpenClawToken()).resolves.toBe('')
  })
})
