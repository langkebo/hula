import type { MatrixClient } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../../MatrixClientService'
import { cryptoSDKAdapter } from '../CryptoSDKAdapter'

// 使用 vi.hoisted 创建 logSpy，确保在 vi.mock 工厂执行前就已存在
const { logSpy } = vi.hoisted(() => ({
  logSpy: vi.fn()
}))

// Mock Logger，使 error 方法指向 logSpy 以便断言 catch 块是否记录日志
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: logSpy,
    log: vi.fn(),
    child: vi.fn(),
    setLevel: vi.fn(),
    getLevel: vi.fn(),
    time: vi.fn(),
    timeEnd: vi.fn(),
    group: vi.fn(),
    groupEnd: vi.fn(),
    table: vi.fn()
  })
}))

type MockFn = ReturnType<typeof vi.fn>

interface MockExtendedClient {
  getUserId: MockFn
  getDeviceId: MockFn
  getRoom: MockFn
  sendStateEvent: MockFn
  getCrypto: MockFn
  getSecureBackupManager: MockFn
  getKeyBackupManager: MockFn
  getDeviceKeysManager: MockFn
  getSDKKeyBackupManager: MockFn
  setDeviceBlocked: MockFn
  setDeviceVerified: MockFn
  checkDeviceTrust: MockFn
  getStoredDevicesForUser: MockFn
  getStoredDevice: MockFn
  setAccountDataRaw: MockFn
  getAccountDataFromServer: MockFn
}

function createMockExtendedClient(): MockExtendedClient {
  return {
    getUserId: vi.fn(() => '@user:example.com'),
    getDeviceId: vi.fn(() => 'DEVICE_1'),
    getRoom: vi.fn(),
    sendStateEvent: vi.fn(),
    getCrypto: vi.fn(() => null),
    getSecureBackupManager: vi.fn(() => null),
    getKeyBackupManager: vi.fn(() => null),
    getDeviceKeysManager: vi.fn(() => null),
    getSDKKeyBackupManager: vi.fn(() => null),
    setDeviceBlocked: vi.fn(),
    setDeviceVerified: vi.fn(),
    checkDeviceTrust: vi.fn(),
    getStoredDevicesForUser: vi.fn(),
    getStoredDevice: vi.fn(),
    setAccountDataRaw: vi.fn().mockResolvedValue({}),
    getAccountDataFromServer: vi.fn().mockResolvedValue({ encrypted: {} })
  }
}

describe('CryptoSDKAdapter', () => {
  let mockClient: MockExtendedClient

  beforeEach(() => {
    mockClient = createMockExtendedClient()
    vi.spyOn(matrixClientService, 'getClient').mockReset()
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)
    cryptoSDKAdapter.invalidateCryptoCache()
  })

  describe('getCrypto', () => {
    it('should return null when no crypto available', () => {
      mockClient.getCrypto = vi.fn(() => null)
      expect(cryptoSDKAdapter.getCrypto()).toBeNull()
    })

    it('should return crypto instance and cache it', () => {
      const mockCrypto = { isEncryptionAvailable: true }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const result = cryptoSDKAdapter.getCrypto()
      expect(result).toBe(mockCrypto)
      const cached = cryptoSDKAdapter.getCrypto()
      expect(cached).toBe(mockCrypto)
    })
  })

  describe('invalidateCryptoCache', () => {
    it('should clear cached crypto', () => {
      const mockCrypto = { isEncryptionAvailable: true }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      cryptoSDKAdapter.getCrypto()
      cryptoSDKAdapter.invalidateCryptoCache()
      mockClient.getCrypto = vi.fn(() => null)
      expect(cryptoSDKAdapter.getCrypto()).toBeNull()
    })
  })

  describe('isEncryptionAvailable', () => {
    it('should return true when crypto is available', async () => {
      mockClient.getCrypto = vi.fn(() => ({ isEncryptionAvailable: true }))
      const result = await cryptoSDKAdapter.isEncryptionAvailable()
      expect(result).toBe(true)
    })

    it('should return false when no crypto', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      const result = await cryptoSDKAdapter.isEncryptionAvailable()
      expect(result).toBe(false)
    })
  })

  // 屏蔽/取消屏蔽：SDK 无写入 API，必须显式失败而不是降级为「取消验证」。
  // 契约细节由 CryptoDeviceAdapter.block.test.ts 覆盖。
  describe('blockDevice / unblockDevice 显式失败', () => {
    it('blockDevice 抛错且不调用 setDeviceVerified', async () => {
      const setDeviceVerified = vi.fn()
      mockClient.getCrypto = vi.fn(() => ({ setDeviceVerified }) as never)
      await expect(cryptoSDKAdapter.blockDevice('@user:server', 'DEVICE1')).rejects.toThrow(/不支持屏蔽/)
      expect(setDeviceVerified).not.toHaveBeenCalled()
    })

    it('unblockDevice 抛错', async () => {
      mockClient.getCrypto = vi.fn(() => ({ setDeviceVerified: vi.fn() }) as never)
      await expect(cryptoSDKAdapter.unblockDevice('@user:server', 'DEVICE1')).rejects.toThrow(/不支持/)
    })
  })

  describe('getDevices', () => {
    it('should source devices from keys/query and isVerified from CryptoApi', async () => {
      const mockDeviceKeysManager = {
        getUserDevices: vi.fn().mockResolvedValue({
          D1: { device_id: 'D1', unsigned: { device_display_name: 'Phone' } }
        })
      }
      mockClient.getDeviceKeysManager = vi.fn(() => mockDeviceKeysManager)
      mockClient.getCrypto = vi.fn(() => ({
        getDeviceVerificationStatus: vi.fn().mockResolvedValue({
          isVerified: () => true,
          crossSigningVerified: false
        })
      }))

      const result = await cryptoSDKAdapter.getDevices('@user:server')

      // 回归守卫：设备必须来自 keys/query（唯一能查他人设备的端点），
      // 验证状态来自本机 crypto store（后端 GET /device_trust 已随模块删除）。
      expect(mockDeviceKeysManager.getUserDevices).toHaveBeenCalledWith('@user:server')
      expect(result).toEqual([
        {
          deviceId: 'D1',
          userId: '@user:server',
          displayName: 'Phone',
          isVerified: true,
          crossSigningVerified: false
        }
      ])
    })

    it('should map an unverified device to isVerified=false', async () => {
      mockClient.getDeviceKeysManager = vi.fn(() => ({
        getUserDevices: vi.fn().mockResolvedValue({ D2: { device_id: 'D2' } })
      }))
      mockClient.getCrypto = vi.fn(() => ({
        getDeviceVerificationStatus: vi.fn().mockResolvedValue({
          isVerified: () => false,
          crossSigningVerified: false
        })
      }))

      const result = await cryptoSDKAdapter.getDevices('@user:server')

      expect(result[0].isVerified).toBe(false)
    })

    it('should fail loudly when keys/query is unavailable', async () => {
      mockClient.getDeviceKeysManager = vi.fn(() => null)

      // 没有 keys/query 能力时显式失败，绝不退化成「该用户没有设备」
      await expect(cryptoSDKAdapter.getDevices('@user:server')).rejects.toThrow(/DeviceKeysManager/)
    })

    it('should fail loudly instead of falling back to the phantom getStoredDevicesForUser', async () => {
      mockClient.getDeviceKeysManager = vi.fn(() => null)
      const phantom = vi.fn().mockResolvedValue([{ deviceId: 'D1' }])
      ;(mockClient as unknown as Record<string, unknown>).getStoredDevicesForUser = phantom

      await expect(cryptoSDKAdapter.getDevices('@user:server')).rejects.toThrow(/DeviceKeysManager/)
      expect(phantom).not.toHaveBeenCalled()
    })
  })

  describe('verifyDevice', () => {
    it('should mark the device verified through CryptoApi', async () => {
      const mockCrypto = { setDeviceVerified: vi.fn().mockResolvedValue(undefined) }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      await cryptoSDKAdapter.verifyDevice('@user:server', 'DEVICE1')
      expect(mockCrypto.setDeviceVerified).toHaveBeenCalledWith('@user:server', 'DEVICE1')
    })

    it('should fail loudly when CryptoApi is unavailable', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      await expect(cryptoSDKAdapter.verifyDevice('@user:server', 'DEVICE1')).rejects.toThrow(/CryptoApi/)
    })
  })

  describe('unverifyDevice', () => {
    it('should use CryptoApi.setDeviceVerified(false) when available', async () => {
      const mockCrypto = { setDeviceVerified: vi.fn().mockResolvedValue(undefined) }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      await cryptoSDKAdapter.unverifyDevice('@user:server', 'DEVICE1')
      expect(mockCrypto.setDeviceVerified).toHaveBeenCalledWith('@user:server', 'DEVICE1', false)
    })

    it('should fail loudly when CryptoApi is unavailable', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      await expect(cryptoSDKAdapter.unverifyDevice('@user:server', 'DEVICE1')).rejects.toThrow(/CryptoApi/)
    })
  })

  describe('getDeviceVerificationStatus', () => {
    it('should use CryptoApi when available', async () => {
      const mockCrypto = {
        getDeviceVerificationStatus: vi.fn().mockResolvedValue({
          isVerified: vi.fn(() => true),
          crossSigningVerified: true
        })
      }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const result = await cryptoSDKAdapter.getDeviceVerificationStatus('@user:server', 'DEVICE1')
      expect(result).toEqual({
        verified: true,
        crossSigningVerified: true,
        tofu: false
      })
    })

    it('should handle null return from getDeviceVerificationStatus', async () => {
      const mockCrypto = {
        getDeviceVerificationStatus: vi.fn().mockResolvedValue(null)
      }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const result = await cryptoSDKAdapter.getDeviceVerificationStatus('@user:server', 'DEVICE1')
      expect(result).toEqual({
        verified: false,
        crossSigningVerified: false,
        tofu: false
      })
    })

    it('should fail loudly instead of falling back to the phantom checkDeviceTrust', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      const phantom = vi.fn().mockResolvedValue({ isVerified: () => false })
      ;(mockClient as unknown as Record<string, unknown>).checkDeviceTrust = phantom

      await expect(cryptoSDKAdapter.getDeviceVerificationStatus('@user:server', 'DEVICE1')).rejects.toThrow(/CryptoApi/)
      expect(phantom).not.toHaveBeenCalled()
    })
  })

  describe('isRoomEncrypted', () => {
    it('should return false when room not found', async () => {
      mockClient.getRoom = vi.fn(() => null)
      const result = await cryptoSDKAdapter.isRoomEncrypted('!room:server')
      expect(result).toBe(false)
    })

    it('should return true when encryption state event exists', async () => {
      const mockRoom = {
        currentState: {
          getStateEvents: vi.fn(() => ({
            getContent: () => ({ algorithm: 'm.megolm.v1.aes-sha2' })
          }))
        }
      }
      mockClient.getRoom = vi.fn(() => mockRoom)
      mockClient.getCrypto = vi.fn(() => null)
      const result = await cryptoSDKAdapter.isRoomEncrypted('!room:server')
      expect(result).toBe(true)
    })

    it('should return false when no encryption event', async () => {
      const mockRoom = {
        currentState: {
          getStateEvents: vi.fn(() => null)
        }
      }
      mockClient.getRoom = vi.fn(() => mockRoom)
      mockClient.getCrypto = vi.fn(() => null)
      const result = await cryptoSDKAdapter.isRoomEncrypted('!room:server')
      expect(result).toBe(false)
    })
  })

  describe('enableEncryption', () => {
    it('should send encryption state event', async () => {
      mockClient.sendStateEvent = vi.fn().mockResolvedValue({})
      await cryptoSDKAdapter.enableEncryption('!room:server')
      expect(mockClient.sendStateEvent).toHaveBeenCalledWith('!room:server', 'm.room.encryption', {
        algorithm: 'm.megolm.v1.aes-sha2'
      })
    })

    it('should use custom algorithm when provided', async () => {
      mockClient.sendStateEvent = vi.fn().mockResolvedValue({})
      await cryptoSDKAdapter.enableEncryption('!room:server', 'custom.algo')
      expect(mockClient.sendStateEvent).toHaveBeenCalledWith('!room:server', 'm.room.encryption', {
        algorithm: 'custom.algo'
      })
    })
  })

  describe('exportKeys', () => {
    it('should export keys via CryptoApi', async () => {
      const mockKeys = [{ algorithm: 'm.megolm.v1.aes-sha2' }]
      const mockCrypto = { exportRoomKeys: vi.fn().mockResolvedValue(mockKeys) }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const result = await cryptoSDKAdapter.exportKeys()
      expect(result.count).toBe(1)
      expect(result.data).toBe(JSON.stringify(mockKeys))
    })

    it('should return empty when no crypto', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      const result = await cryptoSDKAdapter.exportKeys()
      expect(result).toEqual({ data: '', count: 0 })
    })
  })

  describe('importKeys', () => {
    it('should import keys via CryptoApi and return count from input array', async () => {
      const mockCrypto = {
        importRoomKeys: vi.fn().mockResolvedValue(undefined)
      }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const inputKeys = [{ algorithm: 'test' }, { algorithm: 'test2' }]
      const result = await cryptoSDKAdapter.importKeys(JSON.stringify(inputKeys))
      expect(mockCrypto.importRoomKeys).toHaveBeenCalledWith(inputKeys)
      expect(result).toEqual({ imported: 2, total: 2 })
    })

    it('should return empty when no crypto', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      const result = await cryptoSDKAdapter.importKeys(JSON.stringify([]))
      expect(result).toEqual({ imported: 0, total: 0 })
    })
  })

  describe('requireSDKDeviceKeysManager', () => {
    it('should throw when manager not available', () => {
      mockClient.getDeviceKeysManager = vi.fn(() => null)
      expect(() => cryptoSDKAdapter.requireSDKDeviceKeysManager()).toThrow('DeviceKeysManager not available')
    })

    it('should return manager when available', () => {
      const mockManager = { uploadKeys: vi.fn() }
      mockClient.getDeviceKeysManager = vi.fn(() => mockManager)
      expect(cryptoSDKAdapter.requireSDKDeviceKeysManager()).toBe(mockManager)
    })
  })

  describe('getManagerAccessors', () => {
    it('should return accessor functions', () => {
      const accessors = cryptoSDKAdapter.getManagerAccessors()
      expect(typeof accessors.secureBackup).toBe('function')
      expect(typeof accessors.keyBackup).toBe('function')
      expect(typeof accessors.sdkDeviceKeys).toBe('function')
      expect(typeof accessors.sdkKeyBackup).toBe('function')
    })
  })

  describe('getCrossSigningStatus', () => {
    it('should return default when no crypto', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      const result = await cryptoSDKAdapter.getCrossSigningStatus()
      // R-2：新增三个独立事实（公钥在本机 / 私钥已入 4S / 私钥在本机可用）
      expect(result).toEqual({
        privateKeysCached: false,
        crossSigningVerified: false,
        isSetup: false,
        publicKeysOnDevice: false,
        privateKeysInSecretStorage: false,
        privateKeysCachedLocally: false
      })
    })

    it('should return status from CryptoApi', async () => {
      const mockCrypto = {
        getCrossSigningStatus: vi.fn().mockResolvedValue({ privateKeysInSecretStorage: true }),
        isCrossSigningReady: vi.fn().mockResolvedValue(true)
      }
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const result = await cryptoSDKAdapter.getCrossSigningStatus()
      expect(result.privateKeysCached).toBe(true)
      expect(result.crossSigningVerified).toBe(true)
      expect(result.isSetup).toBe(true)
    })
  })

  describe('isCrossSigningReady', () => {
    beforeEach(() => {
      logSpy.mockClear()
    })

    it('应在 CryptoApi.isCrossSigningReady 抛错时记录 error 日志并返回 false (R-11)', async () => {
      // 模拟 isCrossSigningReady 方法抛错（真实成员位于 CryptoApi，而非 MatrixClient）
      mockClient.getCrypto = vi.fn(() => ({
        isCrossSigningReady: () => {
          throw new Error('cross-signing check failed')
        }
      }))

      const result = await cryptoSDKAdapter.isCrossSigningReady()

      // 返回值仍为 false（不变）
      expect(result).toBe(false)
      // catch 块必须记录 error 日志，不能静默吞没
      expect(logSpy).toHaveBeenCalledTimes(1)
    })

    it('CryptoApi 缺失时返回 false', async () => {
      mockClient.getCrypto = vi.fn(() => null)
      await expect(cryptoSDKAdapter.isCrossSigningReady()).resolves.toBe(false)
    })
  })

  describe('isCrossSigningReadyLocally', () => {
    beforeEach(() => {
      logSpy.mockClear()
    })

    it('委托 CryptoApi.isCrossSigningReadyLocally 并返回结果', async () => {
      const isCrossSigningReadyLocally = vi.fn().mockResolvedValue(true)
      mockClient.getCrypto = vi.fn(() => ({ isCrossSigningReadyLocally }))

      await expect(cryptoSDKAdapter.isCrossSigningReadyLocally()).resolves.toBe(true)
      expect(isCrossSigningReadyLocally).toHaveBeenCalledTimes(1)
    })

    it('CryptoApi 抛错时记录 error 日志并返回 false', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        isCrossSigningReadyLocally: () => {
          throw new Error('local ready failed')
        }
      }))

      await expect(cryptoSDKAdapter.isCrossSigningReadyLocally()).resolves.toBe(false)
      expect(logSpy).toHaveBeenCalledTimes(1)
    })
  })

  // ==================== setupKeyBackupWithOptions ====================
  // 修复验证：安全密钥生成 + bootstrapSecretStorage 上传
  describe('setupKeyBackupWithOptions', () => {
    const mockEncodedKey = 'ES9X ABC4 DEFG HIJK LMNO PQRS TUVW XYZ1 2345'

    function createMockCrypto() {
      return {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue({
          privateKey: new Uint8Array([1, 2, 3, 4]),
          encodedPrivateKey: mockEncodedKey
        }),
        bootstrapSecretStorage: vi.fn().mockResolvedValue(undefined),
        restoreKeyBackup: vi.fn().mockResolvedValue(undefined),
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      }
    }

    beforeEach(() => {
      logSpy.mockClear()
    })

    it('should generate random key + bootstrapSecretStorage when no input (generate mode)', async () => {
      const mockCrypto = createMockCrypto()
      mockClient.getCrypto = vi.fn(() => mockCrypto)

      const result = await cryptoSDKAdapter.setupKeyBackupWithOptions()

      // 验证：生成随机密钥（无密码）
      expect(mockCrypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledTimes(1)
      expect(mockCrypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith(undefined)

      // 验证：返回 encodedPrivateKey
      expect(result).toBe(mockEncodedKey)

      // 验证：后台 bootstrapSecretStorage 被调用（fire-and-forget，需等待微任务完成）
      await vi.waitFor(() => {
        expect(mockCrypto.bootstrapSecretStorage).toHaveBeenCalledTimes(1)
      })
      expect(mockCrypto.bootstrapSecretStorage).toHaveBeenCalledWith({
        setupNewSecretStorage: false,
        setupNewKeyBackup: false,
        waitForAccountDataEcho: false
      })

      // 验证：后台 resetKeyBackup 被调用（fire-and-forget，需等待微任务完成）
      await vi.waitFor(() => {
        expect(mockCrypto.resetKeyBackup).toHaveBeenCalledTimes(1)
      })
    })

    it('should generate key from password + bootstrapSecretStorage (passphrase mode)', async () => {
      const mockCrypto = createMockCrypto()
      mockClient.getCrypto = vi.fn(() => mockCrypto)

      const password = 'MySecurePassphrase123!'
      const result = await cryptoSDKAdapter.setupKeyBackupWithOptions({ password })

      // 验证：使用密码创建密钥（修复的关键：密码现在被传递）
      expect(mockCrypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledTimes(1)
      expect(mockCrypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledWith(password)

      // 验证：返回 encodedPrivateKey
      expect(result).toBe(mockEncodedKey)

      // 验证：后台 bootstrapSecretStorage 被调用（fire-and-forget，需等待微任务完成）
      await vi.waitFor(() => {
        expect(mockCrypto.bootstrapSecretStorage).toHaveBeenCalledTimes(1)
      })
    })

    it('should restore key backup when recoveryKey is provided', async () => {
      const mockCrypto = createMockCrypto()
      mockClient.getCrypto = vi.fn(() => mockCrypto)

      const existingKey = 'ES9X OLD-KEY-RESTORE-12345'
      const result = await cryptoSDKAdapter.setupKeyBackupWithOptions(existingKey)

      // 验证：调用 restoreKeyBackup（不生成新密钥，不 bootstrap）
      expect(mockCrypto.restoreKeyBackup).toHaveBeenCalledTimes(1)
      expect(mockCrypto.createRecoveryKeyFromPassphrase).not.toHaveBeenCalled()
      expect(mockCrypto.bootstrapSecretStorage).not.toHaveBeenCalled()

      // 验证：返回原密钥
      expect(result).toBe(existingKey)
    })

    it('should throw when crypto is not available', async () => {
      mockClient.getCrypto = vi.fn(() => null)

      await expect(cryptoSDKAdapter.setupKeyBackupWithOptions()).rejects.toThrow('CryptoApi 不可用')
    })

    /**
     * P0-②：SSSS 注册失败时不得「优雅降级」返回密钥。
     * 若连 `default_key` 都没确认落到服务端，这把恢复密钥就是废钥匙 —— 必须抛错。
     */
    it('throws when bootstrapSecretStorage fails and the key is not on the server', async () => {
      const mockCrypto = createMockCrypto()
      mockCrypto.bootstrapSecretStorage = vi.fn().mockRejectedValue(new Error('Server error'))
      mockClient.getCrypto = vi.fn(() => mockCrypto)

      await expect(cryptoSDKAdapter.setupKeyBackupWithOptions()).rejects.toThrow(/未能确认落到服务端/)
      // 密钥没就绪就不该建备份版本，更不能把密钥交给用户
      expect(mockCrypto.resetKeyBackup).not.toHaveBeenCalled()
    })

    it('continues when bootstrapSecretStorage fails but the key is already on the server', async () => {
      const mockCrypto = createMockCrypto()
      // sliding sync 下 sync echo 超时很常见：REST 已上传时仍应继续
      mockCrypto.bootstrapSecretStorage = vi.fn().mockRejectedValue(new Error('sync echo timeout'))
      mockClient.getCrypto = vi.fn(() => mockCrypto)
      const uploaded: { defaultKey: { key?: string } | null } = { defaultKey: null }
      mockClient.setAccountDataRaw = vi.fn(async (type: string, content: unknown) => {
        if (type === 'm.secret_storage.default_key') uploaded.defaultKey = content as { key?: string }
        return {}
      })
      mockClient.getAccountDataFromServer = vi.fn(async (type: string) =>
        type === 'm.secret_storage.default_key' ? uploaded.defaultKey : { encrypted: {} }
      )

      const result = await cryptoSDKAdapter.setupKeyBackupWithOptions()
      expect(result).toBe(mockEncodedKey)
      expect(uploaded.defaultKey?.key).toMatch(/^[0-9a-f]{32}$/)
      expect(mockCrypto.resetKeyBackup).toHaveBeenCalled()
    })

    it('should fallback to resetKeyBackup when bootstrapSecretStorage is not available', async () => {
      const mockCrypto = {
        createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue({
          privateKey: new Uint8Array([1, 2, 3, 4]),
          encodedPrivateKey: mockEncodedKey
        }),
        // bootstrapSecretStorage 不存在（旧 SDK 兼容）
        resetKeyBackup: vi.fn().mockResolvedValue(undefined)
      }
      mockClient.getCrypto = vi.fn(() => mockCrypto)

      const result = await cryptoSDKAdapter.setupKeyBackupWithOptions()

      // 验证：生成了密钥
      expect(mockCrypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledTimes(1)
      // 验证：回退到 resetKeyBackup
      expect(mockCrypto.resetKeyBackup).toHaveBeenCalledTimes(1)
      // 验证：返回密钥
      expect(result).toBe(mockEncodedKey)
    })
  })

  describe('refreshTrackedDeviceKeys', () => {
    it('应调用 SDK CryptoApi.markAllTrackedUsersAsDirty 并返回 true', async () => {
      const markAllTrackedUsersAsDirty = vi.fn().mockResolvedValue(undefined)
      mockClient.getCrypto = vi.fn(() => ({ markAllTrackedUsersAsDirty }))

      await expect(cryptoSDKAdapter.refreshTrackedDeviceKeys()).resolves.toBe(true)
      expect(markAllTrackedUsersAsDirty).toHaveBeenCalledTimes(1)
    })

    it('加密未启用时返回 false', async () => {
      mockClient.getCrypto = vi.fn(() => null)

      await expect(cryptoSDKAdapter.refreshTrackedDeviceKeys()).resolves.toBe(false)
    })

    it('SDK 不提供 markAllTrackedUsersAsDirty 时返回 false', async () => {
      mockClient.getCrypto = vi.fn(() => ({}))

      await expect(cryptoSDKAdapter.refreshTrackedDeviceKeys()).resolves.toBe(false)
    })

    it('SDK 调用失败时向上抛出异常', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        markAllTrackedUsersAsDirty: vi.fn().mockRejectedValue(new Error('mark dirty failed'))
      }))

      await expect(cryptoSDKAdapter.refreshTrackedDeviceKeys()).rejects.toThrow('mark dirty failed')
    })
  })
})
