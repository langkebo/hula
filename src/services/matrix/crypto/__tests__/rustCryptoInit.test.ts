import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  clearStaleCryptoStoresMock,
  readKeySourceMock,
  getOrCreateCryptoStorageKeyMock,
  readLastCryptoUserMock,
  readLastCryptoEncryptedMock
} = vi.hoisted(() => ({
  clearStaleCryptoStoresMock: vi.fn(),
  readKeySourceMock: vi.fn(),
  getOrCreateCryptoStorageKeyMock: vi.fn(),
  readLastCryptoUserMock: vi.fn((): string | null => null),
  readLastCryptoEncryptedMock: vi.fn((): string | null => null)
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
  readLastCryptoEncrypted: readLastCryptoEncryptedMock,
  readLastCryptoUser: readLastCryptoUserMock,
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

import { initRustCryptoWithCleanupRetry, prepareRustCryptoStore, type RustCryptoInitClient } from '../rustCryptoInit'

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

describe('crypto store 清理必须同步失效 persistedDeviceId', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    readKeySourceMock.mockReturnValue('secure')
    getOrCreateCryptoStorageKeyMock.mockResolvedValue(new Uint8Array(32))
    clearStaleCryptoStoresMock.mockResolvedValue({ failed: 0, blocked: 0 })
    readLastCryptoUserMock.mockReturnValue(null)
    readLastCryptoEncryptedMock.mockReturnValue(null)
  })

  it('DeviceKeyMismatch 停止重试时清除当前账号的 persistedDeviceId（含完整 MXID 与 localpart）', async () => {
    localStorage.setItem('tjg.persistedDeviceId:@u:matrix.test', 'DEVICEOLD')
    localStorage.setItem('tjg.persistedDeviceId:u', 'DEVICEOLD')
    const initRustCrypto = vi.fn().mockRejectedValue({ name: 'DeviceKeyMismatchError', message: 'mismatch' })

    const outcome = await initRustCryptoWithCleanupRetry(makeClient(initRustCrypto), {
      userId: '@u:matrix.test',
      useIndexedDB: true,
      storageKey: new Uint8Array(32)
    })

    expect(outcome.ok).toBe(false)
    expect(localStorage.getItem('tjg.persistedDeviceId:@u:matrix.test')).toBeNull()
    expect(localStorage.getItem('tjg.persistedDeviceId:u')).toBeNull()
  })

  it('普通失败清理旧 store 重试时同步清除 persistedDeviceId', async () => {
    vi.useFakeTimers()
    localStorage.setItem('tjg.persistedDeviceId:@u:matrix.test', 'DEVICEOLD')
    localStorage.setItem('tjg.persistedDeviceId:u', 'DEVICEOLD')
    const initRustCrypto = vi
      .fn()
      .mockRejectedValueOnce(new Error('An object failed to be decrypted while unpickling'))
      .mockResolvedValueOnce(undefined)

    const promise = initRustCryptoWithCleanupRetry(makeClient(initRustCrypto), {
      userId: '@u:matrix.test',
      useIndexedDB: true,
      storageKey: new Uint8Array(32)
    })
    await vi.advanceTimersByTimeAsync(150)
    const outcome = await promise

    expect(outcome).toEqual({ ok: true, retried: true })
    expect(localStorage.getItem('tjg.persistedDeviceId:@u:matrix.test')).toBeNull()
    expect(localStorage.getItem('tjg.persistedDeviceId:u')).toBeNull()
    vi.useRealTimers()
  })

  it('prepareRustCryptoStore 清理旧 store 时清除当前与旧账号的 persistedDeviceId', async () => {
    readLastCryptoUserMock.mockReturnValue('@old:matrix.test:DEVICEPREV')
    readLastCryptoEncryptedMock.mockReturnValue('k1')
    localStorage.setItem('tjg.persistedDeviceId:@old:matrix.test', 'DEVICEPREV')
    localStorage.setItem('tjg.persistedDeviceId:old', 'DEVICEPREV')
    localStorage.setItem('tjg.persistedDeviceId:@new:matrix.test', 'DEVICENEW')
    localStorage.setItem('tjg.persistedDeviceId:new', 'DEVICENEW')

    await prepareRustCryptoStore({
      userId: '@new:matrix.test',
      deviceId: 'DEVICECUR',
      useIndexedDB: true
    })

    expect(clearStaleCryptoStoresMock).toHaveBeenCalledWith('@new:matrix.test')
    expect(localStorage.getItem('tjg.persistedDeviceId:@old:matrix.test')).toBeNull()
    expect(localStorage.getItem('tjg.persistedDeviceId:old')).toBeNull()
    expect(localStorage.getItem('tjg.persistedDeviceId:@new:matrix.test')).toBeNull()
    expect(localStorage.getItem('tjg.persistedDeviceId:new')).toBeNull()
  })

  it('prepareRustCryptoStore 同身份同原语不清理 store，也不清除 persistedDeviceId', async () => {
    readLastCryptoUserMock.mockReturnValue('@u:matrix.test:DEVICECUR')
    readLastCryptoEncryptedMock.mockReturnValue('k1')
    localStorage.setItem('tjg.persistedDeviceId:@u:matrix.test', 'DEVICECUR')

    await prepareRustCryptoStore({
      userId: '@u:matrix.test',
      deviceId: 'DEVICECUR',
      useIndexedDB: true
    })

    expect(clearStaleCryptoStoresMock).not.toHaveBeenCalled()
    expect(localStorage.getItem('tjg.persistedDeviceId:@u:matrix.test')).toBe('DEVICECUR')
  })
})
