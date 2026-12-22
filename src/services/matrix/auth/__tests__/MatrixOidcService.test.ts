import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMswServer } from '@/../tests/msw'
import { matrixHttpClient } from '@/services/matrix/MatrixHttpClient'
import { matrixClientService } from '../../MatrixClientService'
import { matrixOidcService } from '../MatrixOidcService'
import { __resetOidcDiscoveryCacheForTests } from '../oidcDiscoveryCache'

const TEST_BASE_URL = 'https://hs.example.com'

let discoveryRequestCount = 0

setupMswServer(
  http.get(`${TEST_BASE_URL}/.well-known/openid-configuration`, () => {
    discoveryRequestCount += 1
    return HttpResponse.json({
      issuer: 'https://issuer.example.com',
      authorization_endpoint: 'https://issuer.example.com/auth',
      token_endpoint: 'https://issuer.example.com/token',
      userinfo_endpoint: 'https://issuer.example.com/userinfo',
      jwks_uri: 'https://issuer.example.com/jwks',
      response_types_supported: ['code'],
      subject_types_supported: ['public']
    })
  })
)

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn()
}))

// Mock 传输层入口：OIDC discovery 与 token exchange 都经 matrixHttpClient.request 发出
vi.mock('@/services/matrix/MatrixHttpClient', async () => {
  const actual = await vi.importActual<typeof import('@/services/matrix/MatrixHttpClient')>(
    '@/services/matrix/MatrixHttpClient'
  )
  return { ...actual, matrixHttpClient: { request: vi.fn() } }
})

const resetOidcServiceState = () => {
  const service = matrixOidcService as unknown as {
    discovery: unknown | null
    homeserverUrl: string
  }
  service.discovery = null
  service.homeserverUrl = ''
}

describe('MatrixOidcService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    discoveryRequestCount = 0
    __resetOidcDiscoveryCacheForTests()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    sessionStorage.clear()
    resetOidcServiceState()
  })

  it('should return null authorization url before discovery', async () => {
    const url = await matrixOidcService.getAuthorizationUrl({
      redirectUri: 'http://localhost/oidc/callback'
    })

    expect(url).toBeNull()
  })

  it('should discover oidc and generate authorization url', async () => {
    const discovered = await matrixOidcService.discoverOidc(TEST_BASE_URL)
    const url = await matrixOidcService.getAuthorizationUrl({
      redirectUri: 'http://localhost/oidc/callback',
      state: 'fixed-state'
    })

    expect(discovered?.issuer).toBe('https://issuer.example.com')
    expect(discovered?.userinfo_endpoint).toBe('https://issuer.example.com/userinfo')
    expect(url).toContain('https://issuer.example.com/auth')
    expect(url).toContain('state=fixed-state')
    expect(discoveryRequestCount).toBe(1)
  })

  it('should reuse cached discovery on repeated login page discovery calls', async () => {
    const first = await matrixOidcService.discoverOidc(TEST_BASE_URL)
    const second = await matrixOidcService.discoverOidc(TEST_BASE_URL)

    expect(first?.issuer).toBe('https://issuer.example.com')
    expect(second?.issuer).toBe('https://issuer.example.com')
    expect(discoveryRequestCount).toBe(1)
  })

  it('should deduplicate concurrent discovery requests for the same homeserver', async () => {
    const [first, second] = await Promise.all([
      matrixOidcService.discoverOidc(TEST_BASE_URL),
      matrixOidcService.discoverOidc(TEST_BASE_URL)
    ])

    expect(first?.issuer).toBe('https://issuer.example.com')
    expect(second?.issuer).toBe('https://issuer.example.com')
    expect(discoveryRequestCount).toBe(1)
  })

  it('should return null when callback state invalid', async () => {
    sessionStorage.setItem('oidc_state', 'expected-state')
    sessionStorage.setItem('oidc_code_verifier', 'verifier')

    const result = await matrixOidcService.handleCallback('code-123', 'wrong-state')

    expect(result).toBeNull()
  })

  it('should return null when getClient returns null', async () => {
    sessionStorage.setItem('oidc_state', 'expected-state')
    sessionStorage.setItem('oidc_code_verifier', 'verifier')
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    // getClient already returns null from beforeEach
    const result = await matrixOidcService.handleCallback('code-123', 'expected-state')

    expect(result).toBeNull()
  })

  it('should return null user info when runtime client missing', async () => {
    await matrixOidcService.discoverOidc(TEST_BASE_URL)
    vi.mocked(matrixClientService.getClient).mockReturnValue(null)

    const userInfo = await matrixOidcService.getUserInfo()

    expect(userInfo).toBeNull()
  })
})

describe('MatrixOidcService — handleCallback migrated to SDK OidcManager.token()', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    resetOidcServiceState()
  })

  it('should call SDK OidcManager.token() with correct authorization_code params', async () => {
    sessionStorage.setItem('oidc_state', 'test-state')
    sessionStorage.setItem('oidc_code_verifier', 'test-verifier')
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const mockToken = vi.fn().mockResolvedValue({
      access_token: 'sdk-oidc-token',
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: 'sdk-refresh-token'
    })
    const mockClient = {
      getOidcManager: () => ({ token: mockToken })
    }
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as any)

    const result = await matrixOidcService.handleCallback('code-123', 'test-state')

    expect(mockToken).toHaveBeenCalledWith({
      grant_type: 'authorization_code',
      code: 'code-123',
      redirect_uri: expect.stringContaining('/oidc/callback'),
      code_verifier: 'test-verifier'
    })
    expect(result?.access_token).toBe('sdk-oidc-token')
    expect(result?.token_type).toBe('Bearer')
    expect(result?.expires_in).toBe(3600)
    expect(result?.refresh_token).toBe('sdk-refresh-token')
  })

  it('should clear session storage after successful token exchange', async () => {
    sessionStorage.setItem('oidc_state', 'test-state')
    sessionStorage.setItem('oidc_code_verifier', 'test-verifier')
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const mockToken = vi.fn().mockResolvedValue({
      access_token: 'sdk-oidc-token',
      token_type: 'Bearer',
      expires_in: 3600
    })
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getOidcManager: () => ({ token: mockToken })
    } as any)

    await matrixOidcService.handleCallback('code-123', 'test-state')

    expect(sessionStorage.getItem('oidc_state')).toBeNull()
    expect(sessionStorage.getItem('oidc_code_verifier')).toBeNull()
  })

  it('should return null when OidcManager.token() throws', async () => {
    sessionStorage.setItem('oidc_state', 'test-state')
    sessionStorage.setItem('oidc_code_verifier', 'test-verifier')
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const mockToken = vi.fn().mockRejectedValue(new Error('Token exchange failed'))
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getOidcManager: () => ({ token: mockToken })
    } as any)

    const result = await matrixOidcService.handleCallback('code-123', 'test-state')

    expect(result).toBeNull()
    expect(matrixOidcService.getLastCallbackFailureReason()).toBe('exchange-failed')
  })

  it('should mark failure as unsupported when SDK reports OidcNotEnabledError', async () => {
    sessionStorage.setItem('oidc_state', 'test-state')
    sessionStorage.setItem('oidc_code_verifier', 'test-verifier')
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const notEnabledError = Object.assign(new Error('OIDC not enabled'), { name: 'OidcNotEnabledError' })
    const mockToken = vi.fn().mockRejectedValue(notEnabledError)
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getOidcManager: () => ({ token: mockToken })
    } as any)

    const result = await matrixOidcService.handleCallback('code-123', 'test-state')

    expect(result).toBeNull()
    expect(matrixOidcService.getLastCallbackFailureReason()).toBe('unsupported')
  })
})

describe('MatrixOidcService — exchangeOidcForMatrixToken migrated to SDK OidcManager.token()', () => {
  const mockRequest = vi.mocked(matrixHttpClient.request)

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    resetOidcServiceState()
    mockRequest.mockReset()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
  })

  it('should call SDK OidcManager.token() with token-exchange params', async () => {
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const mockToken = vi.fn().mockResolvedValue({
      user_id: '@oidc:example.com',
      access_token: 'matrix-abc',
      device_id: 'DEVICE-XYZ',
      refresh_token: 'matrix-refresh-xyz'
    })
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getOidcManager: () => ({ token: mockToken })
    } as any)

    const result = await matrixOidcService.exchangeOidcForMatrixToken(
      'oidc-access-token-value',
      'oidc-refresh-token-value'
    )

    expect(mockToken).toHaveBeenCalledWith({
      grant_type: 'urn:matrix:oidc:grant-type:token-exchange',
      oidc_access_token: 'oidc-access-token-value',
      oidc_refresh_token: 'oidc-refresh-token-value'
    })
    expect(mockRequest).not.toHaveBeenCalled()
    expect(result?.user_id).toBe('@oidc:example.com')
    expect(result?.access_token).toBe('matrix-abc')
    expect(result?.device_id).toBe('DEVICE-XYZ')
    expect(result?.refresh_token).toBe('matrix-refresh-xyz')
  })

  it('should handle token exchange error gracefully', async () => {
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const mockToken = vi.fn().mockRejectedValue(new Error('Network error'))
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getOidcManager: () => ({ token: mockToken })
    } as any)

    const result = await matrixOidcService.exchangeOidcForMatrixToken('oidc-access-token-value')

    expect(result).toBeNull()
    expect(matrixOidcService.getLastCallbackFailureReason()).toBe('exchange-failed')
  })

  it('should mark failure as unsupported when SDK reports OidcNotEnabledError', async () => {
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const notEnabledError = Object.assign(new Error('OIDC not enabled'), { name: 'OidcNotEnabledError' })
    const mockToken = vi.fn().mockRejectedValue(notEnabledError)
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getOidcManager: () => ({ token: mockToken })
    } as any)

    const result = await matrixOidcService.exchangeOidcForMatrixToken('oidc-access-token-value')

    expect(result).toBeNull()
    expect(matrixOidcService.getLastCallbackFailureReason()).toBe('unsupported')
  })

  it('should return null when client is missing', async () => {
    sessionStorage.setItem('oidc_homeserver_url', TEST_BASE_URL)

    const result = await matrixOidcService.exchangeOidcForMatrixToken('oidc-access-token-value')

    expect(result).toBeNull()
    expect(matrixOidcService.getLastCallbackFailureReason()).toBe('exchange-failed')
  })
})
