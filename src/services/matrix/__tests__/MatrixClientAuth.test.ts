import { describe, expect, it, vi } from 'vitest'
import { senderDeviceCache } from '@/services/matrix/crypto/messageTrustCache'
import { MatrixClientAuth, resolveStableDeviceId } from '@/services/matrix/MatrixClientAuth'
import { loginByHttpFallback, tokenLoginByHttpFallback } from '@/services/matrix/MatrixClientAuthHttp'
import { persistRefreshedToken } from '@/services/matrix/matrixClientPlatform'
import { clearSecretStorageKeys } from '@/services/matrix/secretStorageKeyVault'
import { clearCryptoStorageKeyCache, deleteCryptoStorageKey } from '@/services/secure/cryptoStorageKey'
import { AvatarUtils } from '@/utils/AvatarUtils'

// ---- 依赖 mock（白盒：不依赖真实 SDK / 网络）-----------------------------------

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() })
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

vi.mock('@/services/matrix/MatrixClientAuthHttp', () => ({
  loginByHttpFallback: vi.fn(),
  tokenLoginByHttpFallback: vi.fn()
}))

vi.mock('@/services/matrix/matrixClientPlatform', () => ({
  persistRefreshedToken: vi.fn(),
  setupSystemResumeListener: vi.fn()
}))

vi.mock('@/services/secure/cryptoStorageKey', () => ({
  clearCryptoStorageKeyCache: vi.fn(),
  deleteCryptoStorageKey: vi.fn()
}))

// SSSS 私钥保险箱：登出必须清空（历史缺陷：sessionStorage 缓存从不清理）
vi.mock('@/services/matrix/secretStorageKeyVault', () => ({
  clearSecretStorageKeys: vi.fn()
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: { setMxcResolver: vi.fn() }
}))

// ---- 测试工具 ----------------------------------------------------------------

function makeClient() {
  const login = vi.fn()
  return {
    loginRequest: vi.fn(),
    login,
    loginFlows: vi.fn(),
    getSsoLoginUrl: vi.fn(() => 'http://sso.url'),
    refreshToken: vi.fn(),
    setAccessToken: vi.fn(),
    getUserId: vi.fn(() => '@alice:hs'),
    getDeviceId: vi.fn(() => 'DEV1'),
    logout: vi.fn(async () => undefined),
    // SDK 真实归属：登录走 client.getAccountManager().login(type, params)
    getAccountManager: vi.fn(() => ({ login }))
  }
}

function makeConnectionManager() {
  return {
    client: null as ReturnType<typeof makeClient> | null,
    config: null as Record<string, unknown> | null,
    getClient: vi.fn(),
    getConfig: vi.fn(),
    updateConnectionState: vi.fn(),
    setClient: vi.fn(),
    resetState: vi.fn(),
    shouldReuse: vi.fn(() => false)
  }
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  const connectionManager = makeConnectionManager()
  const deps = {
    connectionManager,
    eventRouter: { setSyncStateHandler: vi.fn() },
    syncManager: { stop: vi.fn() },
    cryptoTracker: { clearCryptoStoreForLogout: vi.fn(() => Promise.resolve()), resetState: vi.fn() },
    tokenManager: { schedule: vi.fn(), clear: vi.fn() },
    lifecycle: {
      initialize: vi.fn(async () => undefined),
      stopClient: vi.fn(async () => undefined),
      resolveDeviceIdByWhoami: vi.fn<() => Promise<string | undefined>>(async () => undefined)
    },
    startClientGuard: { reset: vi.fn() },
    ...overrides
  }
  return deps
}

function makeAuth() {
  const deps = makeDeps()
  const auth = new MatrixClientAuth(deps as never)
  const client = makeClient()
  return { auth, deps, client }
}

// 构造一个带默认成功响应的 loginResponse
function makeLoginResponse(overrides: Record<string, unknown> = {}) {
  return {
    access_token: 'token-1',
    user_id: '@alice:hs',
    device_id: 'DEV1',
    refresh_token: undefined,
    expires_in_ms: undefined,
    ...overrides
  }
}

describe('resolveStableDeviceId', () => {
  it('优先使用 config.deviceId', () => {
    expect(resolveStableDeviceId({ deviceId: 'CONF-DEV' } as never, 'GEN-DEV')).toBe('CONF-DEV')
  })

  it('config 无 deviceId 时回退到 clientGeneratedId', () => {
    expect(resolveStableDeviceId({} as never, 'GEN-DEV')).toBe('GEN-DEV')
  })

  it('两者皆无时返回 undefined', () => {
    expect(resolveStableDeviceId({} as never, undefined)).toBeUndefined()
  })
})

describe('MatrixClientAuth.login', () => {
  beforeEach(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('tjg.persistedDeviceId:')) localStorage.removeItem(key)
    }
  })

  it('无 client 时返回客户端未初始化', async () => {
    const { auth, deps } = makeAuth()
    const result = await auth.login('alice', 'pw')
    expect(result).toEqual({ success: false, error: '客户端未初始化' })
    expect(deps.lifecycle.initialize).not.toHaveBeenCalled()
  })

  it('登录成功并调度 refresh token 续期', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs', deviceId: 'DEV1' })
    client.loginRequest.mockResolvedValue(makeLoginResponse({ refresh_token: 'rt', expires_in_ms: 3600000 }))

    const result = await auth.login('alice', 'pw', 'MyDevice')

    expect(client.loginRequest).toHaveBeenCalledWith({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: 'alice' },
      password: 'pw',
      initial_device_display_name: 'MyDevice',
      device_id: 'DEV1'
    })
    expect(deps.connectionManager.updateConnectionState).toHaveBeenCalledWith('CONNECTED')
    expect(deps.lifecycle.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'token-1', userId: '@alice:hs', deviceId: 'DEV1' })
    )
    expect(deps.tokenManager.schedule).toHaveBeenCalledWith(client, 'rt', 3600000)
    expect(result).toEqual({
      success: true,
      userId: '@alice:hs',
      deviceId: 'DEV1',
      accessToken: 'token-1',
      refreshToken: 'rt'
    })
  })

  it('服务端只返回 expires_in（秒）时仍调度续期（回归：曾因只读 expires_in_ms 而永不续期）', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs', deviceId: 'DEV1' })
    // 实测 synapse-rust 的 /login 与 /refresh 只返回 expires_in: 86400，没有 expires_in_ms
    client.loginRequest.mockResolvedValue(
      makeLoginResponse({ refresh_token: 'rt', expires_in_ms: undefined, expires_in: 86400 })
    )

    await auth.login('alice', 'pw')

    expect(deps.tokenManager.schedule).toHaveBeenCalledWith(client, 'rt', 86400_000)
  })

  it('SDK 登录失败时回退到 HTTP 登录', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    client.loginRequest.mockRejectedValue(new Error('fetch failed'))
    ;(loginByHttpFallback as ReturnType<typeof vi.fn>).mockResolvedValue(makeLoginResponse({ device_id: 'FB-DEV' }))

    const result = await auth.login('alice', 'pw')

    expect(loginByHttpFallback).toHaveBeenCalledWith('https://hs', 'alice', 'pw', undefined, undefined)
    expect(result.success).toBe(true)
    expect(result.deviceId).toBe('FB-DEV')
  })

  it('SDK 登录失败且无 homeserverUrl 时返回配置缺失错误', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({})
    client.loginRequest.mockRejectedValue(new Error('fetch failed'))

    const result = await auth.login('alice', 'pw')

    expect(result.success).toBe(false)
    expect(result.error).toBe('matrix_error.auth.client_config_missing')
    expect(deps.connectionManager.updateConnectionState).toHaveBeenCalledWith('ERROR')
  })

  it('HTTP 回退也失败时返回错误并置 ERROR 状态', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    client.loginRequest.mockRejectedValue(new Error('fetch failed'))
    ;(loginByHttpFallback as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('http fallback failed'))

    const result = await auth.login('alice', 'pw')

    expect(result).toEqual({ success: false, error: 'http fallback failed' })
    expect(deps.connectionManager.updateConnectionState).toHaveBeenCalledWith('ERROR')
  })

  it('复用持久化 deviceId 作为 device_id 登录，避免累积新设备', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    localStorage.setItem('tjg.persistedDeviceId:alice', 'PERSISTED-DEV')
    client.loginRequest.mockResolvedValue(makeLoginResponse({ device_id: 'PERSISTED-DEV' }))

    await auth.login('alice', 'pw', 'MyDevice')

    expect(client.loginRequest).toHaveBeenCalledWith(expect.objectContaining({ device_id: 'PERSISTED-DEV' }))
  })

  it('登录成功后持久化 deviceId，供下次登录复用', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    client.loginRequest.mockResolvedValue(makeLoginResponse({ device_id: 'NEW-DEV' }))

    await auth.login('alice', 'pw')

    expect(localStorage.getItem('tjg.persistedDeviceId:alice')).toBe('NEW-DEV')
  })
})

describe('MatrixClientAuth.getSSOLoginUrl', () => {
  it('无 client 时抛出未初始化错误', async () => {
    const { auth } = makeAuth()
    await expect(auth.getSSOLoginUrl()).rejects.toThrow('matrix_error.common.client_not_initialized')
  })

  it('返回 SSO 登录 URL（不再传第二参/IdP —— 第二参是 loginType 且会拼进路径段，W-06）', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    client.loginFlows.mockResolvedValue({ flows: [{ type: 'm.login.sso' }] })

    const url = await auth.getSSOLoginUrl()

    // 旧调用是 `(href, 'Tjg Client', identityProviderId)` ⇒ 拼出
    // `/_matrix/client/v3/login/Tjg%20Client/redirect/…` ⇒ 404
    expect(client.getSsoLoginUrl).toHaveBeenCalledWith(window.location.href)
    expect(url).toBe('http://sso.url')
  })

  it('无 sso flow 时抛出不支持错误', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    client.loginFlows.mockResolvedValue({ flows: [{ type: 'm.login.password' }] })

    await expect(auth.getSSOLoginUrl()).rejects.toThrow('matrix_error.auth.sso_not_supported')
  })

  it('loginFlows 抛错时向上抛出', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    client.loginFlows.mockRejectedValue(new Error('network down'))

    await expect(auth.getSSOLoginUrl()).rejects.toThrow('network down')
  })
})

describe('MatrixClientAuth.completeSSOLogin', () => {
  beforeEach(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('tjg.persistedDeviceId:')) localStorage.removeItem(key)
    }
  })

  it('无 client 时返回客户端未初始化', async () => {
    const { auth } = makeAuth()
    const result = await auth.completeSSOLogin('sso-token')
    expect(result).toEqual({ success: false, error: '客户端未初始化' })
  })

  it('SSO 登录成功', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    client.login.mockResolvedValue(makeLoginResponse())

    const result = await auth.completeSSOLogin('sso-token')

    expect(client.login).toHaveBeenCalledWith('m.login.token', { token: 'sso-token' })
    expect(result.success).toBe(true)
    expect(deps.lifecycle.initialize).toHaveBeenCalled()
  })

  it('SDK 登录失败时经 tokenLoginByHttpFallback 回退', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    client.login.mockRejectedValue(new Error('fetch failed'))
    ;(tokenLoginByHttpFallback as ReturnType<typeof vi.fn>).mockResolvedValue(makeLoginResponse())

    const result = await auth.completeSSOLogin('sso-token')

    expect(tokenLoginByHttpFallback).toHaveBeenCalledWith('https://hs', 'sso-token')
    expect(result.success).toBe(true)
  })

  it('SSO 登录成功后持久化 deviceId，供下次登录复用', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    client.login.mockResolvedValue(makeLoginResponse({ user_id: '@alice:hs', device_id: 'SSO-DEV' }))

    await auth.completeSSOLogin('sso-token')

    expect(localStorage.getItem('tjg.persistedDeviceId:@alice:hs')).toBe('SSO-DEV')
  })
})

describe('MatrixClientAuth.loginWithToken', () => {
  beforeEach(() => {
    // 清理其他用例写入的持久化设备，避免干扰「配置无 deviceId + whoami」路径
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('tjg.persistedDeviceId:')) localStorage.removeItem(key)
    }
  })

  it('无配置时返回配置未初始化', async () => {
    const { auth } = makeAuth()
    const result = await auth.loginWithToken('tok', '@alice:hs')
    expect(result).toEqual({ success: false, error: '配置未初始化' })
  })

  it('配置含 deviceId 时短路 whoami 并成功登录', async () => {
    const { auth, deps } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs', deviceId: 'CONF-DEV' })
    deps.connectionManager.getClient.mockReturnValue(null)

    const result = await auth.loginWithToken('tok', '@alice:hs')

    expect(deps.lifecycle.resolveDeviceIdByWhoami).not.toHaveBeenCalled()
    expect(deps.lifecycle.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'tok', userId: '@alice:hs', deviceId: 'CONF-DEV' })
    )
    expect(result.success).toBe(true)
    expect(result.deviceId).toBe('CONF-DEV')
  })

  it('配置无 deviceId 时通过 whoami 预解析', async () => {
    const { auth, deps } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    deps.connectionManager.getClient.mockReturnValue(null)
    deps.lifecycle.resolveDeviceIdByWhoami.mockResolvedValue('WHOAMI-DEV')

    const result = await auth.loginWithToken('tok', '@alice:hs')

    expect(deps.lifecycle.resolveDeviceIdByWhoami).toHaveBeenCalledWith('tok', 'https://hs')
    expect(result.success).toBe(true)
    expect(result.deviceId).toBe('WHOAMI-DEV')
  })

  it('whoami 也未返回 deviceId 时兜底生成稳定 deviceId（E2EE 不因缺 deviceId 跳过）', async () => {
    const { auth, deps } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    deps.connectionManager.getClient.mockReturnValue(null)
    deps.lifecycle.resolveDeviceIdByWhoami.mockResolvedValue(undefined)

    const result = await auth.loginWithToken('tok', '@alice:hs')

    expect(result.success).toBe(true)
    // 兜底生成：16 位大写十六进制，非空
    expect(result.deviceId).toMatch(/^[0-9A-F]{16}$/)
    // 兜底的 deviceId 必须被传入 initialize，确保 createClient 时 getDeviceId() 有值
    expect(deps.lifecycle.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'tok', userId: '@alice:hs', deviceId: result.deviceId })
    )
  })

  it('配置无 deviceId 但本地已持久化时复用持久化 deviceId 且不调 whoami', async () => {
    localStorage.setItem('tjg.persistedDeviceId:alice', 'PERSISTED-DEV')
    const { auth, deps } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    deps.connectionManager.getClient.mockReturnValue(null)

    const result = await auth.loginWithToken('tok', '@alice:hs')

    expect(deps.lifecycle.resolveDeviceIdByWhoami).not.toHaveBeenCalled()
    expect(deps.lifecycle.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'tok', userId: '@alice:hs', deviceId: 'PERSISTED-DEV' })
    )
    expect(result.success).toBe(true)
    expect(result.deviceId).toBe('PERSISTED-DEV')
  })

  it('whoami 鉴权被拒时返回失败且不生成随机 deviceId', async () => {
    const { auth, deps } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs' })
    deps.connectionManager.getClient.mockReturnValue(null)
    deps.lifecycle.resolveDeviceIdByWhoami.mockRejectedValue(new Error('whoami 401'))

    const result = await auth.loginWithToken('tok', '@alice:hs')

    expect(result).toEqual({ success: false, error: 'whoami 401' })
    expect(deps.lifecycle.initialize).not.toHaveBeenCalled()
    expect(localStorage.getItem('tjg.persistedDeviceId:@alice:hs')).toBeNull()
  })

  it('提供 refreshToken 时刷新并持久化新 token', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs', deviceId: 'DEV1' })
    deps.connectionManager.getClient.mockReturnValue(client)
    client.refreshToken.mockResolvedValue({
      access_token: 'new-token',
      refresh_token: 'new-rt',
      expires_in_ms: 7200000
    })

    const result = await auth.loginWithToken('tok', '@alice:hs', 'rt')

    expect(client.refreshToken).toHaveBeenCalledWith('rt')
    expect(client.setAccessToken).toHaveBeenCalledWith('new-token')
    expect(persistRefreshedToken).toHaveBeenCalledWith('@alice:hs', 'new-token', 'new-rt')
    expect(deps.tokenManager.schedule).toHaveBeenCalledWith(client, 'new-rt', 7200000)
    expect(result.success).toBe(true)
    expect(result.accessToken).toBe('new-token')
  })

  it('refreshToken 不支持时静默降级仍返回成功', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs', deviceId: 'DEV1' })
    deps.connectionManager.getClient.mockReturnValue(client)
    client.refreshToken.mockRejectedValue(new Error('unsupported'))

    const result = await auth.loginWithToken('tok', '@alice:hs', 'rt')

    expect(result.success).toBe(true)
    expect(result.accessToken).toBe('tok')
  })

  it('initialize 抛错时返回错误并置 ERROR 状态', async () => {
    const { auth, deps } = makeAuth()
    deps.connectionManager.getConfig.mockReturnValue({ homeserverUrl: 'https://hs', deviceId: 'DEV1' })
    deps.connectionManager.getClient.mockReturnValue(null)
    deps.lifecycle.initialize.mockRejectedValue(new Error('init failed'))

    const result = await auth.loginWithToken('tok', '@alice:hs')

    expect(result).toEqual({ success: false, error: 'init failed' })
    expect(deps.connectionManager.updateConnectionState).toHaveBeenCalledWith('ERROR')
  })
})

describe('MatrixClientAuth.logout', () => {
  it('无 client 时不执行任何清理', async () => {
    const { auth, deps } = makeAuth()
    await auth.logout()
    expect(deps.tokenManager.clear).not.toHaveBeenCalled()
    expect(deps.syncManager.stop).not.toHaveBeenCalled()
  })

  it('登出成功并清理全部状态', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    senderDeviceCache.set('@alice:hs:@bob:hs', 'verified')

    await auth.logout()

    expect(deps.tokenManager.clear).toHaveBeenCalled()
    expect(client.logout).toHaveBeenCalled()
    expect(deps.lifecycle.stopClient).toHaveBeenCalled()
    expect(deps.syncManager.stop).toHaveBeenCalled()
    expect(AvatarUtils.setMxcResolver).toHaveBeenCalledWith(null)
    // D9：登出必须同时清掉 client 与 config，resetState() 负责两者
    expect(deps.connectionManager.resetState).toHaveBeenCalled()
    expect(deps.connectionManager.updateConnectionState).toHaveBeenCalledWith('DISCONNECTED')
    expect(deps.startClientGuard.reset).toHaveBeenCalled()
    expect(deleteCryptoStorageKey).toHaveBeenCalledWith('@alice:hs', 'DEV1')
    expect(clearCryptoStorageKeyCache).toHaveBeenCalled()
    // SSSS 私钥内存保险箱必须随登出清空，否则重登后仍能解旧会话密钥
    expect(clearSecretStorageKeys).toHaveBeenCalled()
    // 信任缓存（绿锁判定）必须清空：key 含账号维度，登出后不得沿用旧判定
    expect(senderDeviceCache.size).toBe(0)
    expect(deps.cryptoTracker.clearCryptoStoreForLogout).toHaveBeenCalledWith('@alice:hs')
  })

  it('登出后同 sender 的旧绿锁不会被新账号命中', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    senderDeviceCache.set('@alice:hs:@bob:hs', 'verified')

    await auth.logout()

    expect(senderDeviceCache.get('@alice:hs:@bob:hs')).toBeUndefined()
    expect(senderDeviceCache.get('@carol:hs:@bob:hs')).toBeUndefined()
  })

  it('client.logout 抛错时仍执行 finally 清理', async () => {
    const { auth, deps, client } = makeAuth()
    deps.connectionManager.getClient.mockReturnValue(client)
    client.logout.mockRejectedValue(new Error('logout failed'))

    await auth.logout()

    // finally 块仍执行清理
    expect(deps.connectionManager.updateConnectionState).toHaveBeenCalledWith('DISCONNECTED')
    expect(deps.startClientGuard.reset).toHaveBeenCalled()
    expect(clearCryptoStorageKeyCache).toHaveBeenCalled()
    // 服务端登出失败也不能把旧会话密钥留在内存里
    expect(clearSecretStorageKeys).toHaveBeenCalled()
    // D9：/logout 失败也必须停掉 client 与 crypto 后端，否则旧 OlmMachine 占着
    // IndexedDB，清理会被 blocked，新会话 initRustCrypto 依旧拿不到句柄。
    expect(deps.lifecycle.stopClient).toHaveBeenCalled()
    expect(deps.connectionManager.resetState).toHaveBeenCalled()
    expect(deps.cryptoTracker.resetState).toHaveBeenCalled()
  })
})
