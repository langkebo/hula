/**
 * MatrixQrLoginSdkService.reciprocateLogin 路径契约测试（FT-091）
 *
 * reciprocateLogin 不再手写 POST /v1/login/qr_token，而是委托 SDK
 * `MSC4108SignInWithQR.generateQrLoginToken()` 生成登录令牌。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MatrixQrLoginSdkService } from '../MatrixQrLoginSdkService'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  generateQrLoginToken: vi.fn(),
  ctorArgs: [] as unknown[][]
}))

function makeMockClient() {
  return {
    getDomain: vi.fn(() => 'example.com'),
    getHomeserverUrl: vi.fn(() => 'https://matrix.example.com'),
    getUserId: vi.fn(() => '@user:example.com'),
    getDeviceId: vi.fn(() => 'EXISTING_DEVICE_001')
  }
}

function makeMockChannel() {
  let receiveCall = 0
  const receives = [
    { type: 'm.login.protocol', protocol: 'm.login.token', device_id: 'NEW_DEVICE_XYZ' },
    { type: 'm.login.success', user_id: '@user:example.com', device_id: 'NEW_DEVICE_XYZ' }
  ]
  return {
    connect: vi.fn(async () => {}),
    secureSend: vi.fn(async () => {}),
    secureReceive: vi.fn(async () => receives[receiveCall++]),
    close: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    cancelled: false,
    getCheckCode: vi.fn(() => undefined),
    generateCode: vi.fn(async () => new Uint8Array()),
    generateCodeAsync: vi.fn(async () => new Uint8Array())
  }
}

describe('MatrixQrLoginSdkService.reciprocateLogin qr_token (FT-091)', () => {
  let service: MatrixQrLoginSdkService

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mocks.ctorArgs.length = 0
    mocks.generateQrLoginToken.mockResolvedValue({
      login_token: 'token-abc-123',
      expires_in_ms: 60000
    })
    mocks.getClient.mockReturnValue(makeMockClient())

    vi.doMock('../../MatrixClientService', () => ({
      matrixClientService: {
        getClient: mocks.getClient
      }
    }))

    vi.doMock('matrix-js-sdk/rendezvous', () => {
      class QrSignIn {
        generateQrLoginToken = mocks.generateQrLoginToken

        constructor(...args: unknown[]) {
          mocks.ctorArgs.push(args)
        }
      }
      return {
        MSC4108SignInWithQR: QrSignIn,
        MSC4108RendezvousSession: class {},
        MSC4108SecureChannel: class {}
      }
    })
  })

  it('MATRIX_PATHS 不再暴露 AUTH/QR_GENERATE_TOKEN 路径常量', async () => {
    const { MATRIX_PATHS } = await import('../../paths')
    expect(MATRIX_PATHS).not.toHaveProperty('AUTH')
  })

  it('reciprocateLogin 通过 SDK MSC4108SignInWithQR 生成登录令牌', async () => {
    const mod = await import('../MatrixQrLoginSdkService')
    const mockChannel = makeMockChannel()
    const mockSession = { url: 'https://rz.example.com/s1', ready: true, cancelled: false }

    ;(mod.matrixQrLoginSdkService as unknown as { channel: unknown }).channel = mockChannel
    ;(mod.matrixQrLoginSdkService as unknown as { sdkChannel: unknown }).sdkChannel = mockChannel
    ;(mod.matrixQrLoginSdkService as unknown as { session: unknown }).session = mockSession
    service = mod.matrixQrLoginSdkService

    await service.reciprocateLogin()

    expect(mocks.generateQrLoginToken).toHaveBeenCalledTimes(1)
    expect(mocks.ctorArgs).toHaveLength(1)
    expect(mocks.ctorArgs[0][0]).toBe(mockChannel)
    expect(mocks.ctorArgs[0][1]).toBe(false)
    expect(mocks.ctorArgs[0][2]).toBe(mocks.getClient.mock.results[0].value)
    expect(mockChannel.secureSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'm.login.secrets',
        login_token: 'token-abc-123'
      })
    )
  })

  it('源码中 reciprocateLogin 委托 SDK 而非手写 qr_token 请求（FT-091）', () => {
    const sourcePath = resolve(process.cwd(), 'src/services/matrix/auth/MatrixQrLoginSdkService.ts')
    const sourceContent = readFileSync(sourcePath, 'utf8')

    const reciprocateMatch = sourceContent.match(/async reciprocateLogin[\s\S]*?\n {2}\}/)
    expect(reciprocateMatch).toBeDefined()
    const reciprocateBody = reciprocateMatch![0]

    expect(reciprocateBody).toContain('MSC4108SignInWithQR')
    expect(reciprocateBody).toContain('generateQrLoginToken')
    expect(reciprocateBody).not.toContain('MATRIX_PATHS.AUTH.QR_GENERATE_TOKEN')
    expect(reciprocateBody).not.toContain('authedRequestWithPath')
    expect(reciprocateBody).not.toContain("'/login/qr_token'")
  })
})
