import { beforeEach, describe, expect, it, vi } from 'vitest'

const { clearStaleCryptoStoresMock, readKeySourceMock, getOrCreateCryptoStorageKeyMock } = vi.hoisted(() => ({
  clearStaleCryptoStoresMock: vi.fn(),
  readKeySourceMock: vi.fn(),
  getOrCreateCryptoStorageKeyMock: vi.fn()
}))

vi.mock('@/services/matrix/crypto/cryptoStoreCleanup', () => ({
  clearStaleCryptoStores: clearStaleCryptoStoresMock
}))

vi.mock('@/services/secure/cryptoKeySource', () => ({
  readKeySource: readKeySourceMock
}))

vi.mock('@/services/secure/cryptoStorageKey', () => ({
  getOrCreateCryptoStorageKey: getOrCreateCryptoStorageKeyMock,
  logCryptoStorageKeyBackend: vi.fn()
}))

vi.mock('@/services/matrix/crypto/cryptoLocalState', () => ({
  readLastCryptoEncrypted: vi.fn(() => null),
  readLastCryptoUser: vi.fn(() => null),
  writeLastCryptoEncrypted: vi.fn(),
  writeLastCryptoUser: vi.fn()
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

import { initRustCryptoWithCleanupRetry, type RustCryptoInitClient } from '../rustCryptoInit'

function makeClient(initRustCrypto: (args: unknown) => Promise<void>): RustCryptoInitClient {
  return { initRustCrypto } as unknown as RustCryptoInitClient
}

describe('initRustCryptoWithCleanupRetry · DeviceKeyMismatchError fail-fast（K-54）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    readKeySourceMock.mockReturnValue('local')
    getOrCreateCryptoStorageKeyMock.mockResolvedValue(new Uint8Array(32))
    clearStaleCryptoStoresMock.mockResolvedValue({ failed: 0, blocked: 0 })
  })

  it.each([
    ['name', { name: 'DeviceKeyMismatchError', message: 'olm identity key mismatch' }],
    ['errorCode', { errorCode: 'M_DEVICE_KEY_MISMATCH', message: 'mismatch' }],
    ['errcode', { errcode: 'M_DEVICE_KEY_MISMATCH', message: 'mismatch' }]
  ])('按 %s 识别设备密钥不一致：不清理、不重试，直接返回失败', async (_field, errorShape) => {
    const initRustCrypto = vi.fn().mockRejectedValue(errorShape)
    const client = makeClient(initRustCrypto)

    const outcome = await initRustCryptoWithCleanupRetry(client, {
      userId: '@u:matrix.test',
      useIndexedDB: true,
      storageKey: new Uint8Array(32)
    })

    expect(outcome.ok).toBe(false)
    expect(outcome.retried).toBe(false)
    expect(initRustCrypto).toHaveBeenCalledTimes(1)
    expect(clearStaleCryptoStoresMock).not.toHaveBeenCalled()
  })

  it('普通初始化失败仍清理旧 store 后重试一次', async () => {
    vi.useFakeTimers()
    const initRustCrypto = vi
      .fn()
      .mockRejectedValueOnce(new Error('An object failed to be decrypted while unpickling'))
      .mockResolvedValueOnce(undefined)
    const client = makeClient(initRustCrypto)

    const promise = initRustCryptoWithCleanupRetry(client, {
      userId: '@u:matrix.test',
      useIndexedDB: true,
      storageKey: new Uint8Array(32)
    })
    await vi.advanceTimersByTimeAsync(150)
    const outcome = await promise

    expect(outcome).toEqual({ ok: true, retried: true })
    expect(clearStaleCryptoStoresMock).toHaveBeenCalledWith('@u:matrix.test')
    expect(initRustCrypto).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})
