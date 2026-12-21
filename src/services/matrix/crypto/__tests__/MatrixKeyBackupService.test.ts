import type { MatrixClient } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackupInfo, KeyBackupManager } from '@/types/matrix-extensions'
import { matrixClientService } from '../../MatrixClientService'
import { matrixKeyBackupService } from '../MatrixKeyBackupService'

describe('MatrixKeyBackupService', () => {
  let mockClient: Partial<MatrixClient>
  let mockKeyBackupManager: Partial<KeyBackupManager>

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient')
    mockKeyBackupManager = {
      checkKeyBackup: vi.fn(),
      getLatestBackupVersion: vi.fn(),
      getBackupVersion: vi.fn(),
      createBackupVersion: vi.fn(),
      updateBackupVersion: vi.fn(),
      deleteBackupVersion: vi.fn(),
      ensureBackupVersion: vi.fn(),
      getAllRoomKeys: vi.fn(),
      putAllRoomKeys: vi.fn(),
      getRoomKeys: vi.fn(),
      putRoomKeys: vi.fn(),
      deleteAllRoomKeys: vi.fn(),
      deleteRoomKeys: vi.fn(),
      getSessionKey: vi.fn(),
      putSessionKey: vi.fn(),
      deleteSessionKey: vi.fn(),
      recoverKeys: vi.fn(),
      getRecoveryProgress: vi.fn(),
      verifyBackup: vi.fn(),
      batchRecover: vi.fn(),
      recoverRoomKeys: vi.fn(),
      recoverSessionKey: vi.fn(),
      exportKeys: vi.fn(),
      importKeys: vi.fn()
    }

    mockClient = {
      getKeyBackupManager: vi.fn(() => mockKeyBackupManager as KeyBackupManager)
    } as unknown as Partial<MatrixClient>

    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as MatrixClient)
    matrixKeyBackupService.initialize(mockClient as MatrixClient)
  })

  describe('checkKeyBackup', () => {
    it('应该通过 KeyBackupManager.getLatestBackupVersion 检查备份', async () => {
      const mockBackupInfo: BackupInfo = {
        version: 'v1',
        algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2',
        auth_data: { public_key: 'test_key' }
      }

      mockKeyBackupManager.getLatestBackupVersion = vi.fn().mockResolvedValue(mockBackupInfo)

      const result = await matrixKeyBackupService.checkKeyBackup()

      expect(result).toEqual(mockBackupInfo)
      expect(mockKeyBackupManager.getLatestBackupVersion).toHaveBeenCalled()
    })

    it('应该在没有备份时返回 null', async () => {
      const error = Object.assign(new Error('Not found'), { httpStatus: 404 })
      mockKeyBackupManager.getLatestBackupVersion = vi.fn().mockRejectedValue(error)

      const result = await matrixKeyBackupService.checkKeyBackup()

      expect(result).toBeNull()
    })

    it('应该在 KeyBackupManager 不可用时抛出错误', async () => {
      mockClient.getKeyBackupManager = vi.fn(() => null) as never

      await expect(matrixKeyBackupService.checkKeyBackup()).rejects.toThrow('[KeyBackup] KeyBackupManager 不可用')
    })
  })

  describe('getActiveSessionBackupVersion', () => {
    it('返回 SDK 当前会话生效的备份版本', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        getActiveSessionBackupVersion: vi.fn().mockResolvedValue('v3')
      })) as never

      await expect(matrixKeyBackupService.getActiveSessionBackupVersion()).resolves.toBe('v3')
    })

    it('SDK 返回 null 时返回 null', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        getActiveSessionBackupVersion: vi.fn().mockResolvedValue(null)
      })) as never

      await expect(matrixKeyBackupService.getActiveSessionBackupVersion()).resolves.toBeNull()
    })

    it('crypto 不可用或抛错时返回 null', async () => {
      mockClient.getCrypto = vi.fn(() => null) as never

      await expect(matrixKeyBackupService.getActiveSessionBackupVersion()).resolves.toBeNull()

      mockClient.getCrypto = vi.fn(() => ({
        getActiveSessionBackupVersion: vi.fn().mockRejectedValue(new Error('crypto not ready'))
      })) as never

      await expect(matrixKeyBackupService.getActiveSessionBackupVersion()).resolves.toBeNull()
    })
  })

  describe('getBackupTrustStatus', () => {
    const backupInfo = { version: 'v1', algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2', auth_data: {} }

    it('trusted 且解密密钥匹配时返回 trusted', async () => {
      const isKeyBackupTrusted = vi.fn().mockResolvedValue({ trusted: true, matchesDecryptionKey: true })
      mockClient.getCrypto = vi.fn(() => ({
        getKeyBackupInfo: vi.fn().mockResolvedValue(backupInfo),
        isKeyBackupTrusted
      })) as never

      await expect(matrixKeyBackupService.getBackupTrustStatus()).resolves.toEqual({
        level: 'trusted',
        trusted: true,
        matchesDecryptionKey: true,
        version: 'v1'
      })
      expect(isKeyBackupTrusted).toHaveBeenCalledWith(backupInfo)
    })

    it('备份未受信任时返回 degraded', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        getKeyBackupInfo: vi.fn().mockResolvedValue(backupInfo),
        isKeyBackupTrusted: vi.fn().mockResolvedValue({ trusted: false, matchesDecryptionKey: true })
      })) as never

      const result = await matrixKeyBackupService.getBackupTrustStatus()
      expect(result).toEqual({
        level: 'degraded',
        trusted: false,
        matchesDecryptionKey: true,
        version: 'v1'
      })
    })

    it('解密密钥不匹配时返回 degraded', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        getKeyBackupInfo: vi.fn().mockResolvedValue({ ...backupInfo, version: 'v3' }),
        isKeyBackupTrusted: vi.fn().mockResolvedValue({ trusted: true, matchesDecryptionKey: false })
      })) as never

      const result = await matrixKeyBackupService.getBackupTrustStatus()
      expect(result).toEqual({
        level: 'degraded',
        trusted: true,
        matchesDecryptionKey: false,
        version: 'v3'
      })
    })

    it('服务端无备份时返回 not_configured', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        getKeyBackupInfo: vi.fn().mockResolvedValue(null),
        isKeyBackupTrusted: vi.fn()
      })) as never

      await expect(matrixKeyBackupService.getBackupTrustStatus()).resolves.toEqual({
        level: 'not_configured',
        trusted: false,
        matchesDecryptionKey: false,
        version: null
      })
    })

    it('crypto 不可用或缺少 API 时返回 unavailable', async () => {
      mockClient.getCrypto = vi.fn(() => null) as never
      await expect(matrixKeyBackupService.getBackupTrustStatus()).resolves.toMatchObject({ level: 'unavailable' })

      mockClient.getCrypto = vi.fn(() => ({})) as never
      await expect(matrixKeyBackupService.getBackupTrustStatus()).resolves.toMatchObject({ level: 'unavailable' })
    })

    it('isKeyBackupTrusted 抛错时返回 unavailable', async () => {
      mockClient.getCrypto = vi.fn(() => ({
        getKeyBackupInfo: vi.fn().mockResolvedValue(backupInfo),
        isKeyBackupTrusted: vi.fn().mockRejectedValue(new Error('trust boom'))
      })) as never

      await expect(matrixKeyBackupService.getBackupTrustStatus()).resolves.toMatchObject({ level: 'unavailable' })
    })
  })

  describe('createKeyBackupVersion', () => {
    it('应该创建密钥备份版本', async () => {
      const mockVersion = { version: 'v1' }
      mockKeyBackupManager.createBackupVersion = vi.fn().mockResolvedValue(mockVersion)

      const result = await matrixKeyBackupService.createKeyBackupVersion({
        algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2',
        auth_data: { public_key: 'test_key' }
      })

      expect(result).toEqual(mockVersion)
      expect(mockKeyBackupManager.createBackupVersion).toHaveBeenCalledWith('m.megolm_backup.v1.curve25519-aes-sha2', {
        public_key: 'test_key'
      })
    })

    it('应该处理创建失败', async () => {
      mockKeyBackupManager.createBackupVersion = vi.fn().mockRejectedValue(new Error('Failed to create'))

      await expect(
        matrixKeyBackupService.createKeyBackupVersion({
          algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2',
          auth_data: { public_key: 'test_key' }
        })
      ).rejects.toThrow('Failed to create')
    })
  })

  describe('deleteKeyBackupVersion', () => {
    it('应该删除密钥备份版本', async () => {
      mockKeyBackupManager.deleteBackupVersion = vi.fn().mockResolvedValue({ deleted: true, version: 'v1' })

      await matrixKeyBackupService.deleteKeyBackupVersion('v1')

      expect(mockKeyBackupManager.deleteBackupVersion).toHaveBeenCalledWith('v1')
    })

    it('应该将 UIA auth 透传给 SDK deleteBackupVersion', async () => {
      mockKeyBackupManager.deleteBackupVersion = vi.fn().mockResolvedValue({ deleted: true, version: 'v1' })
      const auth = { type: 'm.login.password', session: 'sess-1', password: 'secret' }

      await matrixKeyBackupService.deleteKeyBackupVersion('v1', auth)

      expect(mockKeyBackupManager.deleteBackupVersion).toHaveBeenCalledWith('v1', auth)
    })
  })

  describe('deleteBackupVersion', () => {
    it('应该将 UIA auth 透传到 deleteKeyBackupVersion', async () => {
      mockKeyBackupManager.deleteBackupVersion = vi.fn().mockResolvedValue({ deleted: true, version: 'v2' })
      const auth = { type: 'm.login.password', session: 'sess-2', password: 'secret' }

      await matrixKeyBackupService.deleteBackupVersion('v2', auth)

      expect(mockKeyBackupManager.deleteBackupVersion).toHaveBeenCalledWith('v2', auth)
    })
  })

  describe('restoreKeyBackup', () => {
    it('应该恢复备份', async () => {
      const mockResult = { total_keys: 10, recovered_keys: 10, rooms: {} }
      mockKeyBackupManager.recoverKeys = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.restoreKeyBackup('v1')

      expect(result).toEqual({ total: 10, imported: 10 })
      expect(mockKeyBackupManager.recoverKeys).toHaveBeenCalledWith('v1', undefined)
    })

    it('应该恢复指定房间的备份', async () => {
      const mockResult = { total_keys: 5, recovered_keys: 5, rooms: {} }
      mockKeyBackupManager.recoverKeys = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.restoreKeyBackup('v1', ['!room:example.com'])

      expect(result).toEqual({ total: 5, imported: 5 })
      expect(mockKeyBackupManager.recoverKeys).toHaveBeenCalledWith('v1', ['!room:example.com'])
    })
  })

  // scheduleKeyBackup 已删除：它只为守卫一个 SDK 中不存在的 scheduleKeyBackupSend-REMOVED 而存在，
  // 且无生产调用方（备份调度由 SDK backup engine 自动完成）。

  describe('getBackupKeysByVersion', () => {
    it('应该获取指定版本的备份密钥', async () => {
      const mockKeys = { rooms: {}, etag: 'etag1' }
      mockKeyBackupManager.getAllRoomKeys = vi.fn().mockResolvedValue(mockKeys)

      const result = await matrixKeyBackupService.getBackupKeysByVersion('v1')

      expect(result).toEqual(mockKeys)
      expect(mockKeyBackupManager.getAllRoomKeys).toHaveBeenCalledWith('v1')
    })

    it('应该处理获取失败', async () => {
      mockKeyBackupManager.getAllRoomKeys = vi.fn().mockRejectedValue(new Error('Not found'))

      await expect(matrixKeyBackupService.getBackupKeysByVersion('v99')).rejects.toThrow('Not found')
    })
  })

  describe('uploadKeysToVersion', () => {
    it('应该上传密钥到指定版本', async () => {
      const keys = { rooms: { '!room:example.com': { sessions: {} } } }
      mockKeyBackupManager.putAllRoomKeys = vi.fn().mockResolvedValue({ count: 1, etag: 'etag1' })

      await matrixKeyBackupService.uploadKeysToVersion('v1', keys)

      expect(mockKeyBackupManager.putAllRoomKeys).toHaveBeenCalledWith('v1', keys)
    })
  })

  describe('getRoomBackupKeys', () => {
    it('应该获取房间备份密钥', async () => {
      const mockRoomKeys = { sessions: {} }
      mockKeyBackupManager.getRoomKeys = vi.fn().mockResolvedValue(mockRoomKeys)

      const result = await matrixKeyBackupService.getRoomBackupKeys('v1', '!room:example.com')

      expect(result).toEqual(mockRoomKeys)
      expect(mockKeyBackupManager.getRoomKeys).toHaveBeenCalledWith('v1', '!room:example.com')
    })
  })

  describe('getSessionBackupKey', () => {
    it('应该获取会话备份密钥', async () => {
      const mockSessionKey = { session_data: {} }
      mockKeyBackupManager.getSessionKey = vi.fn().mockResolvedValue(mockSessionKey)

      const result = await matrixKeyBackupService.getSessionBackupKey('v1', '!room:example.com', 'session-1')

      expect(result).toEqual(mockSessionKey)
      expect(mockKeyBackupManager.getSessionKey).toHaveBeenCalledWith('v1', '!room:example.com', 'session-1')
    })
  })

  describe('batchRecover', () => {
    it('应该批量恢复密钥', async () => {
      const mockResult = { rooms: {}, total_sessions: 10, has_more: false }
      mockKeyBackupManager.batchRecover = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.batchRecover('v1', { rooms: ['!room:example.com'], limit: 50 })

      expect(result).toEqual(mockResult)
      expect(mockKeyBackupManager.batchRecover).toHaveBeenCalledWith('v1', ['!room:example.com'], 50)
    })

    it('应该不带选项批量恢复', async () => {
      const mockResult = { rooms: {}, total_sessions: 0, has_more: false }
      mockKeyBackupManager.batchRecover = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.batchRecover('v1')

      expect(result).toEqual(mockResult)
      expect(mockKeyBackupManager.batchRecover).toHaveBeenCalledWith('v1', [], undefined)
    })
  })

  describe('recoverRoomKeys', () => {
    it('应该恢复房间级密钥', async () => {
      const mockResult = { recovered: 5 }
      mockKeyBackupManager.recoverRoomKeys = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.recoverRoomKeys('v1', '!room:example.com')

      expect(result).toEqual(mockResult)
      expect(mockKeyBackupManager.recoverRoomKeys).toHaveBeenCalledWith('v1', '!room:example.com')
    })
  })

  describe('recoverSessionKey', () => {
    it('应该恢复会话级密钥', async () => {
      const mockResult = { session_data: {} }
      mockKeyBackupManager.recoverSessionKey = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.recoverSessionKey('v1', '!room:example.com', 'session-1')

      expect(result).toEqual(mockResult)
      expect(mockKeyBackupManager.recoverSessionKey).toHaveBeenCalledWith('v1', '!room:example.com', 'session-1')
    })
  })

  describe('exportKeysByVersion', () => {
    it('应该按版本导出密钥', async () => {
      const mockExport = { room_keys: [], version: 'v1' }
      mockKeyBackupManager.exportKeys = vi.fn().mockResolvedValue(mockExport)

      const result = await matrixKeyBackupService.exportKeysByVersion('v1')

      expect(result).toEqual(mockExport)
      expect(mockKeyBackupManager.exportKeys).toHaveBeenCalledWith('v1')
    })
  })

  describe('importKeysToVersion', () => {
    it('应该按版本导入密钥', async () => {
      const keys = { room_keys: [], version: 'v1' }
      const mockResult = { count: 10, failed: 0, total: 10 }
      mockKeyBackupManager.importKeys = vi.fn().mockResolvedValue(mockResult)

      const result = await matrixKeyBackupService.importKeysToVersion('v1', keys)

      expect(result).toEqual(mockResult)
      expect(mockKeyBackupManager.importKeys).toHaveBeenCalledWith([], 'v1')
    })
  })
})
