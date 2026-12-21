import { describe, expect, it, vi } from 'vitest'
import type { CryptoApi } from '@/types/matrix-extensions'
import { restoreCrossSigningFromSecretStorage } from '../crossSigningRecovery'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

function mockCrypto(overrides: Partial<CryptoApi> = {}): CryptoApi {
  return {
    getCrossSigningStatus: vi.fn().mockResolvedValue({ privateKeysInSecretStorage: true }),
    bootstrapCrossSigning: vi.fn().mockResolvedValue(undefined),
    ...overrides
  } as unknown as CryptoApi
}

describe('restoreCrossSigningFromSecretStorage', () => {
  it('4S 有私钥时调用 SDK bootstrapCrossSigning({ setupNewCrossSigning: false }) 并返回 restored', async () => {
    const bootstrapCrossSigning = vi.fn().mockResolvedValue(undefined)
    const crypto = mockCrypto({ bootstrapCrossSigning })
    const logs: string[] = []

    const result = await restoreCrossSigningFromSecretStorage(crypto, (msg) => logs.push(msg))

    expect(result).toBe('restored')
    expect(bootstrapCrossSigning).toHaveBeenCalledTimes(1)
    const options = bootstrapCrossSigning.mock.calls[0][0] as {
      setupNewCrossSigning: boolean
      authUploadDeviceSigningKeys: () => Promise<unknown>
    }
    expect(options.setupNewCrossSigning).toBe(false)
    // 第二重保护：恢复流程绝不新建交叉签名身份
    await expect(options.authUploadDeviceSigningKeys()).rejects.toThrow()
    expect(logs.some((msg) => msg.includes('已从 4S 导入交叉签名私钥并签名当前设备'))).toBe(true)
  })

  it('4S 无私钥时跳过且不调用 SDK', async () => {
    const bootstrapCrossSigning = vi.fn()
    const crypto = mockCrypto({
      getCrossSigningStatus: vi.fn().mockResolvedValue({ privateKeysInSecretStorage: false }),
      bootstrapCrossSigning
    })

    const result = await restoreCrossSigningFromSecretStorage(crypto, () => {})

    expect(result).toBe('skipped')
    expect(bootstrapCrossSigning).not.toHaveBeenCalled()
  })

  it('SDK 抛错时返回 failed，不向外抛出', async () => {
    const crypto = mockCrypto({
      bootstrapCrossSigning: vi.fn().mockRejectedValue(new Error('import failed'))
    })
    const logs: string[] = []

    const result = await restoreCrossSigningFromSecretStorage(crypto, (msg) => logs.push(msg))

    expect(result).toBe('failed')
    expect(logs.some((msg) => msg.includes('import failed'))).toBe(true)
  })

  it('CryptoApi 不可用或缺少 SDK 能力时返回 failed', async () => {
    expect(await restoreCrossSigningFromSecretStorage(null, () => {})).toBe('failed')
    expect(await restoreCrossSigningFromSecretStorage({} as CryptoApi, () => {})).toBe('failed')
  })
})
