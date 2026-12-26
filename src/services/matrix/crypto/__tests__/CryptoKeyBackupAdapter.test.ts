import { describe, expect, it, vi } from 'vitest'
import type { DeviceKeysManager, MatrixClient, SDKKeyBackupManager } from '@/services/matrix/sdk'
import { AccountDataEchoTimeoutError, encodeRecoveryKey as encodeRecoveryKeyReal } from '@/services/matrix/sdk'
import type {
  CryptoApi,
  GeneratedSecretStorageKey,
  KeyBackupManager,
  MatrixClientExtended,
  SecureBackupManager
} from '@/types/matrix-extensions'
import { clearSecretStorageKeys, hasSecretStorageKey } from '../../secretStorageKeyVault'
import { CryptoKeyBackupAdapter } from '../CryptoKeyBackupAdapter'
import type { CryptoAdapterAccessors } from '../cryptoAdapterTypes'
import { uploadSsssKeyDirectly } from '../keyBackupSetupHelpers'
import { makeSdkKeyBackupInfo } from './fixtures/keyBackup'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    getSyncState: vi.fn().mockReturnValue('SYNCING'),
    startClient: vi.fn(),
    // 阶段 A 走 REST 直传：缺了它 uploadSsssKeyDirectly 会抛
    setAccountData: vi.fn().mockResolvedValue(undefined),
    // 阶段 B 超时后的二次验证
    getAccountDataFromServer: vi.fn().mockResolvedValue({ key: 'test-key-id' })
  }
}))

vi.mock('../../MatrixClientService', () => ({
  matrixClientService: {
    getClient: vi.fn().mockReturnValue(mockClient)
  }
}))

function createMockAccessors(opts: {
  crypto?: CryptoApi | null
  keyBackupManager?: KeyBackupManager | null
  secureBackupManager?: SecureBackupManager | null
  sdkKeyBackupManager?: SDKKeyBackupManager | null
}): CryptoAdapterAccessors {
  return {
    getCrypto: () => opts.crypto ?? null,
    getExtendedClient: () => ({}) as MatrixClientExtended,
    getClient: () => mockClient as unknown as MatrixClient,
    getDeviceTrustManager: () => null,
    getSecureBackupManager: () => opts.secureBackupManager ?? null,
    getKeyBackupManager: () => opts.keyBackupManager ?? null,
    getSDKDeviceKeysManager: () => null as unknown as DeviceKeysManager | null,
    getSDKKeyBackupManager: () => opts.sdkKeyBackupManager ?? null
  } as CryptoAdapterAccessors
}

const fakeGeneratedKey: GeneratedSecretStorageKey = {
  // SDK 的 keyInfo 只有 passphrase/name（algorithm/iv/mac 由本地按规范计算）
  keyInfo: { name: 'TJG Security Key' },
  encodedPrivateKey: 'EsTj LW6N 9WqD ...',
  privateKey: new Uint8Array([1, 2, 3])
}

/** 生成一个格式合法的恢复密钥（base58 + 校验字节），用于 restoreFromBackup 用例 */
function validRecoveryKey(): string {
  return encodeRecoveryKeyReal(crypto.getRandomValues(new Uint8Array(32))) as string
}

describe('CryptoKeyBackupAdapter', () => {
  // 参考：真实的 KeyBackupManager 没有 scheduleKeyBackupSend；
  // 备份调度由 SDK backup engine 自动完成，本适配层只需确保版本存在。
  describe('backupKeys', () => {
    it('通过 ensureBackupVersion 确保版本存在（不调用任何幻影方法）', async () => {
      const keyBackupManager = {
        ensureBackupVersion: vi.fn().mockResolvedValue('1')
      } as unknown as KeyBackupManager
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ keyBackupManager }))

      await adapter.backupKeys()

      expect(keyBackupManager.ensureBackupVersion).toHaveBeenCalled()
    })

    it('manager 缺少 ensureBackupVersion 时显式失败，而不是静默无事发生', async () => {
      const keyBackupManager = { checkKeyBackup: vi.fn() } as unknown as KeyBackupManager
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ keyBackupManager }))

      await expect(adapter.backupKeys()).rejects.toThrow(/ensureBackupVersion/)
    })

    it('falls back to CryptoApi when no KeyBackupManager', async () => {
      const crypto = {
        getKeyBackupInfo: vi.fn().mockResolvedValue(null),
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await adapter.backupKeys()

      expect(crypto.getKeyBackupInfo).toHaveBeenCalled()
      expect(crypto.resetKeyBackup).toHaveBeenCalled()
    })

    it('does nothing when CryptoApi has existing backup and no KeyBackupManager', async () => {
      const crypto = {
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' }),
        resetKeyBackup: vi.fn()
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await adapter.backupKeys()

      expect(crypto.resetKeyBackup).not.toHaveBeenCalled()
    })
  })

  describe('setupKeyBackup', () => {
    it('derives client-side via setupKeyBackupWithOptions and returns success', async () => {
      const crypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(fakeGeneratedKey),
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackup('my-passphrase')

      expect(crypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith('my-passphrase')
      expect(crypto.resetKeyBackup).toHaveBeenCalled()
      expect(result.success).toBe(true)
      expect(result.recoveryKey).toBe(fakeGeneratedKey.encodedPrivateKey)
    })

    it('returns failure when CryptoApi is unavailable', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto: null }))
      const result = await adapter.setupKeyBackup('pass')
      expect(result.success).toBe(false)
      // 失败必须带原因：否则 UI 无法区分「用户取消」与「备份没建起来」
      expect(result.error).toContain('CryptoApi')
    })

    /**
     * P0-② 回归：resetKeyBackup 是「备份版本真的存在」的唯一判据。
     * 它失败时绝不能返回成功——否则用户拿到一把没有备份可解密的恢复密钥。
     */
    it('resetKeyBackup 失败时必须报失败，不得返回恢复密钥', async () => {
      const crypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(fakeGeneratedKey),
        resetKeyBackup: vi.fn().mockRejectedValue(new Error('server rejected backup version'))
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackup('my-passphrase')

      expect(result.success).toBe(false)
      expect(result.recoveryKey).toBeUndefined()
      expect(result.error).toContain('server rejected backup version')
    })
  })

  describe('setupKeyBackupWithOptions', () => {
    it('throws when CryptoApi is unavailable', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto: null }))
      await expect(adapter.setupKeyBackupWithOptions()).rejects.toThrow('CryptoApi 不可用')
    })

    it('setup 失败时不留悬空拒绝（并发锁清理不得产生未处理拒绝）', async () => {
      const seen: unknown[] = []
      const onRejection = (reason: unknown) => seen.push(reason)
      process.on('unhandledRejection', onRejection)
      try {
        const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto: null }))

        // 调用方仍须拿到拒绝
        await expect(adapter.setupKeyBackupWithOptions()).rejects.toThrow('CryptoApi 不可用')
        // 锁释放后的再入路径同样不应产生悬空拒绝
        await adapter.setupKeyBackupWithOptions().catch(() => undefined)

        // Node 在微任务队列清空后的 tick 才派发 unhandledRejection
        await new Promise((resolve) => setTimeout(resolve, 0))
        await new Promise((resolve) => setTimeout(resolve, 0))
      } finally {
        process.off('unhandledRejection', onRejection)
      }

      expect(seen.map((reason) => (reason instanceof Error ? reason.message : String(reason)))).toEqual([])
    })

    it('branch 1: restores from existing recoveryKey when provided as string', async () => {
      const crypto = { restoreKeyBackup: vi.fn().mockResolvedValue({ imported: 5, total: 5 }) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackupWithOptions('existing-recovery-key')

      expect(crypto.restoreKeyBackup).toHaveBeenCalled()
      expect(result).toBe('existing-recovery-key')
    })

    it('branch 1: restores from existing recoveryKey when provided in object', async () => {
      const crypto = { restoreKeyBackup: vi.fn().mockResolvedValue({ imported: 0, total: 0 }) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackupWithOptions({ recoveryKey: 'my-key' })

      expect(crypto.restoreKeyBackup).toHaveBeenCalled()
      expect(result).toBe('my-key')
    })

    it('branch 2: generates new key from passphrase via createRecoveryKeyFromPassphrase', async () => {
      const crypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(fakeGeneratedKey),
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackupWithOptions({ password: 'my-pass' })

      expect(crypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith('my-pass')
      expect(crypto.resetKeyBackup).toHaveBeenCalled()
      expect(result).toBe(fakeGeneratedKey.encodedPrivateKey)
    })

    it('branch 2: generates key with random passphrase when password not provided', async () => {
      const crypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(fakeGeneratedKey),
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await adapter.setupKeyBackupWithOptions({})

      expect(crypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith(undefined)
    })

    it('branch 3: 三阶段全部完成后才返回密钥（不再 fire-and-forget）', async () => {
      const bootstrapSecretStorage = vi.fn().mockResolvedValue(undefined)
      const resetKeyBackup = vi.fn().mockResolvedValue(undefined)
      const crypto = { bootstrapSecretStorage, resetKeyBackup } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })

      // P0-②：返回时 SSSS 注册与备份版本创建必须**已经完成**；
      // 顺序也不能反（resetKeyBackup 依赖 4S 已就绪）。
      expect(bootstrapSecretStorage).toHaveBeenCalled()
      // O-1：阶段 B 只做 SDK 内部状态注册，不再让 bootstrap 新建 SSSS key 描述
      expect(bootstrapSecretStorage).toHaveBeenCalledWith({
        setupNewSecretStorage: false,
        setupNewKeyBackup: false,
        waitForAccountDataEcho: false
      })
      expect(resetKeyBackup).toHaveBeenCalled()
      expect(resetKeyBackup.mock.invocationCallOrder[0]).toBeGreaterThan(
        bootstrapSecretStorage.mock.invocationCallOrder[0]
      )
      expect(result).toBe(fakeGeneratedKey.encodedPrivateKey)
    })

    it('branch 3: stage D writes backup key into SSSS when m.megolm_backup.v1 missing', async () => {
      const bootstrapSecretStorage = vi.fn().mockResolvedValue(undefined)
      const resetKeyBackup = vi.fn().mockResolvedValue(undefined)
      const crypto = { bootstrapSecretStorage, resetKeyBackup } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))
      // First read (stage D pre-check) misses; bootstrap writes; second read confirms.
      mockClient.getAccountDataFromServer.mockResolvedValueOnce(null)

      try {
        const result = await adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })

        expect(result).toBe(fakeGeneratedKey.encodedPrivateKey)
        expect(bootstrapSecretStorage).toHaveBeenLastCalledWith(
          expect.objectContaining({
            setupNewSecretStorage: false,
            setupNewKeyBackup: false,
            waitForAccountDataEcho: false
          })
        )
      } finally {
        mockClient.getAccountDataFromServer.mockResolvedValue({ key: 'test-key-id' })
      }
    })

    it('branch 3: stage D 只触发一次 bootstrap，随后轮询服务端 m.megolm_backup.v1 落盘', async () => {
      let backupKeyChecks = 0
      const bootstrapSecretStorage = vi.fn().mockResolvedValue(undefined)
      const resetKeyBackup = vi.fn().mockResolvedValue(undefined)
      const crypto = { bootstrapSecretStorage, resetKeyBackup } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))
      mockClient.getAccountDataFromServer.mockImplementation(async (type: string) => {
        if (type !== 'm.megolm_backup.v1') return { key: 'test-key-id' }
        backupKeyChecks += 1
        // 预检未落盘，bootstrap 后第 2 次轮询确认落盘
        return backupKeyChecks >= 3 ? { encrypted: {} } : null
      })

      try {
        const result = await adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })

        expect(result).toBe(fakeGeneratedKey.encodedPrivateKey)
        expect(bootstrapSecretStorage).toHaveBeenCalledTimes(2)
        expect(backupKeyChecks).toBeGreaterThanOrEqual(3)
      } finally {
        mockClient.getAccountDataFromServer.mockReset()
        mockClient.getAccountDataFromServer.mockResolvedValue({ key: 'test-key-id' })
      }
    })

    it('O-1: 多次重试上传只保留默认 SSSS key 描述，不累积孤立描述', async () => {
      clearSecretStorageKeys()
      const accountData = new Map<string, unknown>()
      const fakeClient = {
        setAccountDataRaw: vi.fn(async (type: string, content: unknown) => {
          accountData.set(type, content)
          return {}
        }),
        getAccountDataManager: () => ({
          listAccountData: async () => ({ account_data: Object.fromEntries(accountData) })
        }),
        deleteAccountData: vi.fn(async (type: string) => {
          accountData.delete(type)
        }),
        store: { storeAccountDataEvents: vi.fn() }
      } as unknown as MatrixClient

      const keyA: GeneratedSecretStorageKey = {
        ...fakeGeneratedKey,
        privateKey: crypto.getRandomValues(new Uint8Array(32))
      }
      const keyB: GeneratedSecretStorageKey = {
        ...fakeGeneratedKey,
        privateKey: crypto.getRandomValues(new Uint8Array(32))
      }

      const firstUpload = await uploadSsssKeyDirectly(fakeClient, keyA)
      await uploadSsssKeyDirectly(fakeClient, keyB)

      const keyDescriptionTypes = [...accountData.keys()].filter((type) => type.startsWith('m.secret_storage.key.'))
      const defaultKey = accountData.get('m.secret_storage.default_key') as { key: string }
      expect(keyDescriptionTypes).toEqual([`m.secret_storage.key.${defaultKey.key}`])
      expect(defaultKey.key).not.toBe(firstUpload.keyId)
      expect(
        (fakeClient as unknown as { deleteAccountData: ReturnType<typeof vi.fn> }).deleteAccountData
      ).toHaveBeenCalledTimes(1)
      expect(
        (fakeClient as unknown as { store: { storeAccountDataEvents: ReturnType<typeof vi.fn> } }).store
          .storeAccountDataEvents
      ).toHaveBeenCalledTimes(2)
      expect(hasSecretStorageKey({ [defaultKey.key]: {} })).toBe(true)
      clearSecretStorageKeys()
    })

    /**
     * P0-② 回归（分支 3）：`resetKeyBackup` 是「备份版本真的存在」的唯一判据。
     * 旧实现把它放在 fire-and-forget 里，失败也会返回恢复密钥 —— 用户拿到的是一把
     * 没有备份可解密的废钥匙。这里必须拒绝并抛出。
     */
    it('branch 3: resetKeyBackup 失败时必须拒绝，不得返回恢复密钥', async () => {
      const crypto = {
        bootstrapSecretStorage: vi.fn().mockResolvedValue(undefined),
        resetKeyBackup: vi.fn().mockRejectedValue(new Error('backup version rejected'))
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })).rejects.toThrow(
        'backup version rejected'
      )
    })

    /**
     * P-00 回归：sliding sync 下 `resetKeyBackup` 可能等不到 sync 回声而永不 settle。
     * 该流程必须有上限；超时后若服务端已出现新的备份版本，应判定成功而不是报失败。
     */
    it('branch 3: resetKeyBackup 超时但服务端已建新版本时视为成功', async () => {
      const crypto = {
        bootstrapSecretStorage: vi.fn().mockResolvedValue(undefined),
        resetKeyBackup: vi.fn().mockRejectedValue(new Error('resetKeyBackup 超时 (20s)')),
        getKeyBackupInfo: vi
          .fn()
          .mockResolvedValueOnce(null) // 重置前：无备份版本
          .mockResolvedValueOnce(makeSdkKeyBackupInfo({ version: '2' })) // 超时后回查：新版本已建立
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })).resolves.toBe(
        fakeGeneratedKey.encodedPrivateKey
      )
    })

    /**
     * P-00 回归：超时且服务端仍无新版本时必须快速失败，且错误信息能说明原因，
     * 不能继续无限 loading（旧实现会静默 61s 后只给笼统失败）。
     */
    it('branch 3: resetKeyBackup 超时且服务端无新版本时给出可诊断错误', async () => {
      const crypto = {
        bootstrapSecretStorage: vi.fn().mockResolvedValue(undefined),
        resetKeyBackup: vi.fn().mockRejectedValue(new Error('resetKeyBackup 超时 (20s)')),
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' })
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })).rejects.toThrow(
        /密钥备份版本创建失败.*resetKeyBackup 超时/
      )
    })

    it('branch 4: falls back to resetKeyBackup when bootstrapSecretStorage not available', async () => {
      const crypto = {
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })

      expect(crypto.resetKeyBackup).toHaveBeenCalled()
      expect(result).toBe(fakeGeneratedKey.encodedPrivateKey)
    })

    it('branch 4: 传入有限回显超时，回显超时且服务端已建新版本时视为成功', async () => {
      const resetKeyBackup = vi.fn().mockRejectedValue(new AccountDataEchoTimeoutError('m.room_keys', 10_000))
      const crypto = {
        resetKeyBackup,
        getKeyBackupInfo: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(makeSdkKeyBackupInfo({ version: '3' }))
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })).resolves.toBe(
        fakeGeneratedKey.encodedPrivateKey
      )
      expect(resetKeyBackup).toHaveBeenCalledWith(undefined, { echoTimeoutMs: 10_000 })
    })

    it('branch 4: 回显超时且服务端无新版本时提示可重试错误', async () => {
      const crypto = {
        resetKeyBackup: vi.fn().mockRejectedValue(new AccountDataEchoTimeoutError('m.room_keys', 10_000)),
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' })
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.setupKeyBackupWithOptions({ generatedKey: fakeGeneratedKey })).rejects.toThrow(
        /未收到同步回显.*请重试/
      )
    })

    it('导出文件可直接被 importKeys 导入（导出-导入闭环）', async () => {
      const keys = [{ room_id: '!room:test', session_id: 'sess-1', session_key: 'key-1' }]
      const importRoomKeys = vi.fn().mockResolvedValue(undefined)
      const crypto = {
        exportRoomKeys: vi.fn().mockResolvedValue(keys),
        importRoomKeys
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const exported = await adapter.exportKeys()
      const result = await adapter.importKeys(exported.data)

      expect(exported.count).toBe(1)
      expect(result).toEqual({ imported: 1, total: 1 })
      expect(importRoomKeys).toHaveBeenCalledWith(keys)
    })

    it('branch 4: returns empty string when generatedKey has no encodedPrivateKey', async () => {
      const crypto = { resetKeyBackup: vi.fn().mockResolvedValue(undefined) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.setupKeyBackupWithOptions({
        generatedKey: { keyInfo: {} } as GeneratedSecretStorageKey
      })

      expect(crypto.resetKeyBackup).toHaveBeenCalled()
      expect(result).toBe('')
    })
  })

  describe('restoreKeys', () => {
    it('委派给 restoreFromBackup：经 SSSS 取密钥，不走幻影的 recoveryKey 直导', async () => {
      const loadFromSecretStorage = vi.fn().mockResolvedValue(undefined)
      const crypto = {
        getSecretStorageStatus: vi.fn().mockResolvedValue({ ready: true, defaultKeyId: 'key-1' }),
        loadSessionBackupPrivateKeyFromSecretStorage: loadFromSecretStorage,
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' }),
        restoreKeyBackup: vi.fn().mockResolvedValue({ imported: 3, total: 5 })
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.restoreKeys(validRecoveryKey())

      expect(loadFromSecretStorage).toHaveBeenCalledTimes(1)
      expect(result).toEqual({ imported: 3, total: 5 })
    })

    it('非法恢复密钥抛错（不再静默返回 0）', async () => {
      const crypto = {
        getSecretStorageStatus: vi.fn().mockResolvedValue({ ready: true, defaultKeyId: 'key-1' }),
        loadSessionBackupPrivateKeyFromSecretStorage: vi.fn(),
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' }),
        restoreKeyBackup: vi.fn()
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.restoreKeys('not-a-valid-key')).rejects.toThrow()
    })

    it('无备份时抛错（不再静默返回 0/0）', async () => {
      const crypto = {
        getSecretStorageStatus: vi.fn().mockResolvedValue({ ready: true, defaultKeyId: 'key-1' }),
        loadSessionBackupPrivateKeyFromSecretStorage: vi.fn(),
        getKeyBackupInfo: vi.fn().mockResolvedValue(null),
        restoreKeyBackup: vi.fn()
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.restoreKeys(validRecoveryKey())).rejects.toThrow(/无可用密钥备份/)
    })
  })

  describe('restoreFromBackup', () => {
    it('throws when CryptoApi unavailable', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto: null }))
      await expect(adapter.restoreFromBackup('key')).rejects.toThrow('CryptoApi 不可用')
    })

    it('throws when no backup exists', async () => {
      const crypto = {
        loadSessionBackupPrivateKeyFromSecretStorage: vi.fn(),
        getSecretStorageStatus: vi.fn().mockResolvedValue({ ready: true, defaultKeyId: 'key-1' }),
        getKeyBackupInfo: vi.fn().mockResolvedValue(null)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))
      await expect(adapter.restoreFromBackup(validRecoveryKey())).rejects.toThrow('无可用密钥备份')
    })

    it('restores via CryptoApi.restoreKeyBackup（恢复密钥经内存保险箱，不经 importKeys）', async () => {
      const loadFromSecretStorage = vi.fn().mockResolvedValue(undefined)
      const crypto = {
        loadSessionBackupPrivateKeyFromSecretStorage: loadFromSecretStorage,
        getSecretStorageStatus: vi.fn().mockResolvedValue({ ready: true, defaultKeyId: 'key-1' }),
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' }),
        restoreKeyBackup: vi.fn().mockResolvedValue({ imported: 4, total: 6 })
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.restoreFromBackup(validRecoveryKey())

      expect(loadFromSecretStorage).toHaveBeenCalledTimes(1)
      expect(crypto.restoreKeyBackup).toHaveBeenCalled()
      expect(result).toEqual({ imported: 4, total: 6 })
    })
  })

  describe('restoreFromBackupWithPassphrase', () => {
    it('throws when CryptoApi unavailable', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto: null }))
      await expect(adapter.restoreFromBackupWithPassphrase('pass')).rejects.toThrow('CryptoApi 不可用')
    })

    it('throws when no backup exists', async () => {
      const crypto = { getKeyBackupInfo: vi.fn().mockResolvedValue(null) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))
      await expect(adapter.restoreFromBackupWithPassphrase('pass')).rejects.toThrow('无可用密钥备份')
    })

    it('throws when restoreKeyBackupWithPassphrase not available', async () => {
      const crypto = {
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' })
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))
      await expect(adapter.restoreFromBackupWithPassphrase('pass')).rejects.toThrow(
        '当前客户端不支持通过安全短语恢复密钥备份'
      )
    })

    it('restores via CryptoApi.restoreKeyBackupWithPassphrase', async () => {
      const crypto = {
        getKeyBackupInfo: vi.fn().mockResolvedValue({ version: '1' }),
        restoreKeyBackupWithPassphrase: vi.fn().mockResolvedValue({ imported: 2, total: 3 })
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.restoreFromBackupWithPassphrase('my-pass')

      expect(crypto.restoreKeyBackupWithPassphrase).toHaveBeenCalledWith('my-pass')
      expect(result).toEqual({ imported: 2, total: 3 })
    })
  })

  describe('exportKeys', () => {
    it('exports room keys locally without server-side passphrase verification', async () => {
      const crypto = {
        exportRoomKeys: vi.fn().mockResolvedValue([{ id: 1 }])
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.exportKeys()

      expect(crypto.exportRoomKeys).toHaveBeenCalled()
      expect(result.count).toBe(1)
    })

    it('returns empty data when CryptoApi has no exportRoomKeys', async () => {
      const crypto = {} as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.exportKeys()

      expect(result).toEqual({ data: '', count: 0 })
    })

    it('returns empty data when no CryptoApi available', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({}))
      const result = await adapter.exportKeys()
      expect(result).toEqual({ data: '', count: 0 })
    })
  })

  describe('importKeys', () => {
    it('imports keys via CryptoApi.importRoomKeys', async () => {
      const keys = [{ session_id: 's1' }, { session_id: 's2' }]
      const crypto = { importRoomKeys: vi.fn().mockResolvedValue(undefined) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.importKeys(JSON.stringify(keys))

      expect(crypto.importRoomKeys).toHaveBeenCalledWith(keys)
      expect(result).toEqual({ imported: 2, total: 2 })
    })

    it('returns zeros when no CryptoApi available', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({}))
      const result = await adapter.importKeys(JSON.stringify([]))
      expect(result).toEqual({ imported: 0, total: 0 })
    })

    it('rejects non-array JSON instead of silently importing nothing', async () => {
      const crypto = { importRoomKeys: vi.fn().mockResolvedValue(undefined) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.importKeys(JSON.stringify({ not: 'array' }))).rejects.toThrow(/必须为数组/)
      expect(crypto.importRoomKeys).not.toHaveBeenCalled()
    })

    it('rejects malformed JSON with a readable error', async () => {
      const crypto = { importRoomKeys: vi.fn().mockResolvedValue(undefined) } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await expect(adapter.importKeys('{ not json')).rejects.toThrow(/不是合法 JSON/)
      expect(crypto.importRoomKeys).not.toHaveBeenCalled()
    })
  })

  describe('createRecoveryKeyFromPassphrase', () => {
    it('returns null when CryptoApi unavailable', async () => {
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto: null }))
      const result = await adapter.createRecoveryKeyFromPassphrase('pass')
      expect(result).toBeNull()
    })

    it('returns null when CryptoApi has no createRecoveryKeyFromPassphrase method', async () => {
      const crypto = {} as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))
      const result = await adapter.createRecoveryKeyFromPassphrase('pass')
      expect(result).toBeNull()
    })

    it('delegates to CryptoApi.createRecoveryKeyFromPassphrase', async () => {
      const crypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(fakeGeneratedKey)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      const result = await adapter.createRecoveryKeyFromPassphrase('my-pass')

      expect(crypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith('my-pass')
      expect(result).toBe(fakeGeneratedKey)
    })

    it('passes undefined when no password provided', async () => {
      const crypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(fakeGeneratedKey)
      } as unknown as CryptoApi
      const adapter = new CryptoKeyBackupAdapter(createMockAccessors({ crypto }))

      await adapter.createRecoveryKeyFromPassphrase()

      expect(crypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith(undefined)
    })
  })
})
