import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CryptoApi, SecureBackupManager } from '@/types/matrix-extensions'
import { CryptoSecurityAdapter } from '../CryptoSecurityAdapter'
import type { CryptoAdapterAccessors } from '../cryptoAdapterTypes'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

function makeAccessors(crypto: Partial<CryptoApi> | null, userId = '@alice:example.org'): CryptoAdapterAccessors {
  return {
    getCrypto: () => crypto as CryptoApi | null,
    getExtendedClient: () => ({}) as never,
    getClient: () => ({ getUserId: () => userId }) as never,
    getSecureBackupManager: () => null as SecureBackupManager | null,
    getKeyBackupManager: () => null,
    getSDKDeviceKeysManager: () => null,
    getSDKKeyBackupManager: () => null
  } as CryptoAdapterAccessors
}

const statusShape = (overrides: {
  publicKeysOnDevice: boolean
  privateKeysInSecretStorage: boolean
  privateKeysCachedLocally: { masterKey: boolean; selfSigningKey: boolean; userSigningKey: boolean }
}) => overrides

describe('CryptoSecurityAdapter K-22 自动交叉签名支持', () => {
  beforeEach(() => vi.clearAllMocks())

  it('readCrossSigningStatusForAutoSetup 聚合三把私钥状态', async () => {
    const adapter = new CryptoSecurityAdapter(
      makeAccessors({
        getCrossSigningStatus: vi.fn(async () =>
          statusShape({
            publicKeysOnDevice: true,
            privateKeysInSecretStorage: false,
            privateKeysCachedLocally: { masterKey: false, selfSigningKey: true, userSigningKey: false }
          })
        )
      } as unknown as Partial<CryptoApi>)
    )

    await expect(adapter.readCrossSigningStatusForAutoSetup()).resolves.toEqual({
      publicKeysOnDevice: true,
      privateKeysInSecretStorage: false,
      privateKeysCachedLocally: true
    })
  })

  it('readCrossSigningStatusForAutoSetup 在 CryptoApi 不可用时抛错，不伪装成无密钥', async () => {
    const adapter = new CryptoSecurityAdapter(makeAccessors(null))

    await expect(adapter.readCrossSigningStatusForAutoSetup()).rejects.toThrow('CryptoApi 不可用')
  })

  it('readCrossSigningStatusForAutoSetup 透传 SDK 读取失败，不伪装成无密钥', async () => {
    const adapter = new CryptoSecurityAdapter(
      makeAccessors({
        getCrossSigningStatus: vi.fn(async () => {
          throw new Error('sdk status failed')
        })
      } as unknown as Partial<CryptoApi>)
    )

    await expect(adapter.readCrossSigningStatusForAutoSetup()).rejects.toThrow('sdk status failed')
  })

  it('setupCrossSigning 透传 setupNewCrossSigning: true 给 SDK', async () => {
    const bootstrapCrossSigning = vi.fn(async () => undefined)
    const adapter = new CryptoSecurityAdapter(makeAccessors({ bootstrapCrossSigning } as unknown as Partial<CryptoApi>))

    await adapter.setupCrossSigning({ password: 'secret', setupNewCrossSigning: true })

    expect(bootstrapCrossSigning).toHaveBeenCalledWith(expect.objectContaining({ setupNewCrossSigning: true }))
  })

  it('setupCrossSigning 默认不透传 setupNewCrossSigning（保持手动流程语义）', async () => {
    const bootstrapCrossSigning = vi.fn(async (opts: { setupNewCrossSigning?: boolean }) => {
      expect(opts).toBeDefined()
    })
    const adapter = new CryptoSecurityAdapter(makeAccessors({ bootstrapCrossSigning } as unknown as Partial<CryptoApi>))

    await adapter.setupCrossSigning({ password: 'secret' })

    const callArg = bootstrapCrossSigning.mock.calls[0][0]
    expect(callArg.setupNewCrossSigning).toBeUndefined()
  })
})
