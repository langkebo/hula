import type { MatrixClient } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../../MatrixClientService'
import { cryptoSDKAdapter } from '../CryptoSDKAdapter'
import { matrixCryptoService } from '../MatrixCryptoService'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

describe('MatrixCryptoService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient')
    cryptoSDKAdapter.invalidateCryptoCache()
  })

  const createClient = (overrides: Record<string, unknown> = {}) =>
    ({
      http: {
        authedRequest: vi.fn()
      },
      ...overrides
    }) as unknown as MatrixClient

  const mockDeviceKeysManager = (methodOverrides: Record<string, unknown> = {}) => ({
    sendToDevice: vi.fn(() => Promise.resolve()),
    getUserDevices: vi.fn(() => Promise.resolve({ DEV1: {}, DEV2: {} })),
    ...methodOverrides
  })

  describe('initializeCrypto', () => {
    it('should initialize when crypto is enabled', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        isCryptoEnabled: vi.fn(() => true),
        getCrypto: vi.fn(() => ({ isCrossSigningReady: vi.fn() }))
      } as unknown as MatrixClient)
      await expect(matrixCryptoService.initializeCrypto()).resolves.toBeUndefined()
    })

    it('should warn when crypto is not enabled', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        isCryptoEnabled: vi.fn(() => false),
        getCrypto: vi.fn(() => null)
      } as unknown as MatrixClient)
      await expect(matrixCryptoService.initializeCrypto()).resolves.toBeUndefined()
    })
  })

  describe('getCryptoStatus', () => {
    it('should return null when no crypto', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => null)
      } as unknown as MatrixClient)
      const result = await matrixCryptoService.getCryptoStatus()
      expect(result).toBeNull()
    })

    it('should return crypto status with defaults when methods missing', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({}))
      } as unknown as MatrixClient)
      const result = await matrixCryptoService.getCryptoStatus()
      expect(result).toEqual({ crossSigningReady: false, keyBackupEnabled: false })
    })

    it('should return crypto status', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getCrypto: vi.fn(() => ({
            isCrossSigningReady: vi.fn(() => Promise.resolve(true))
          })),
          getKeyBackupManager: vi.fn(() => ({
            checkKeyBackup: vi.fn(() => Promise.resolve({ version: '1' }))
          }))
        })
      )
      const result = await matrixCryptoService.getCryptoStatus()
      expect(result?.crossSigningReady).toBe(true)
      expect(result?.keyBackupEnabled).toBe(true)
    })
  })

  describe('getDevices', () => {
    it('无 DeviceKeysManager 时显式失败，而不是谎称「没有设备」', async () => {
      // 历史缺陷：曾退化为不存在的 client.getStoredDevicesForUser 并返回 []，
      // 使「能力缺失」看起来像「该用户没有设备」。契约详情见
      // CryptoDeviceAdapter.test.ts 与 CryptoSDKAdapter.test.ts。
      vi.mocked(matrixClientService.getClient).mockReturnValue({} as unknown as MatrixClient)

      await expect(matrixCryptoService.getDevices('@user:server')).rejects.toThrow(/DeviceKeysManager/)
    })
  })

  describe('isRoomEncrypted', () => {
    it('should return false when room not found', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: vi.fn(() => null)
      } as unknown as MatrixClient)
      const result = await matrixCryptoService.isRoomEncrypted('!room:server')
      expect(result).toBe(false)
    })

    it('should return encrypted status', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getCrypto: vi.fn(() => ({})),
          getRoom: vi.fn(() => ({
            hasEncryptionStateEvent: () => true
          }))
        })
      )
      const result = await matrixCryptoService.isRoomEncrypted('!room:server')
      expect(result).toBe(true)
    })
  })

  describe('enableEncryption', () => {
    it('should send encryption state event', async () => {
      const sendStateEvent = vi.fn().mockResolvedValue({})
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        sendStateEvent
      } as unknown as MatrixClient)
      await matrixCryptoService.enableEncryption('!room:server')
      expect(sendStateEvent).toHaveBeenCalledWith('!room:server', 'm.room.encryption', {
        algorithm: 'm.megolm.v1.aes-sha2'
      })
    })
  })

  describe('exportKeys', () => {
    it('should return empty string when no crypto', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => null)
      } as unknown as MatrixClient)
      const result = await matrixCryptoService.exportKeys('pass')
      expect(result).toBe('')
    })

    it('should return empty string when crypto has no exportRoomKeys method', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({}))
      } as unknown as MatrixClient)
      const result = await matrixCryptoService.exportKeys('pass')
      expect(result).toBe('')
    })

    it('should export keys as JSON', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({
          exportRoomKeys: vi.fn(() => Promise.resolve([{ algorithm: 'm.megolm.v1.aes-sha2' }]))
        }))
      } as unknown as MatrixClient)
      const result = await matrixCryptoService.exportKeys('pass')
      const parsed = JSON.parse(result)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].algorithm).toBe('m.megolm.v1.aes-sha2')
    })
  })

  describe('createRoomKeyRequest', () => {
    /**
     * P0-① 回归：必须是标准 `m.room_key_request`（to-device 广播），而不是自建的
     * `POST /room_keys/request`。只有标准消息才会被其它设备的 rust-crypto 响应。
     */
    it('发送标准 m.room_key_request（to-device，按显式设备 ID 投递给本账号其它设备）', async () => {
      const manager = mockDeviceKeysManager({
        getUserDevices: vi.fn(() => Promise.resolve({ DEV1: {}, DEV2: {}, DEV3: {} }))
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getDeviceKeysManager: vi.fn(() => manager)
        })
      )

      await expect(
        matrixCryptoService.createRoomKeyRequest('!room:server', 'session1', 'm.megolm.v1.aes-sha2', 'SENDERKEY')
      ).resolves.toBeUndefined()

      expect(manager.sendToDevice).toHaveBeenCalledTimes(1)
      const call = manager.sendToDevice.mock.calls[0] as unknown as [string, string, unknown]
      expect(call[0]).toBe('m.room_key_request')
      // 按显式设备 ID 投递，排除本机（请求方自身无法兑现）；同一 session 复用同一 request_id 以便去重
      expect(call[2]).toEqual({
        '@me:server': {
          DEV2: {
            action: 'request',
            requesting_device_id: 'DEV1',
            request_id: 'mkr_session1',
            body: {
              algorithm: 'm.megolm.v1.aes-sha2',
              room_id: '!room:server',
              session_id: 'session1',
              sender_key: 'SENDERKEY'
            }
          },
          DEV3: {
            action: 'request',
            requesting_device_id: 'DEV1',
            request_id: 'mkr_session1',
            body: {
              algorithm: 'm.megolm.v1.aes-sha2',
              room_id: '!room:server',
              session_id: 'session1',
              sender_key: 'SENDERKEY'
            }
          }
        }
      })
    })

    it('除本机外没有其它设备时不发送（无人可兑现，且通配符会被服务端静默丢弃）', async () => {
      const manager = mockDeviceKeysManager({
        getUserDevices: vi.fn(() => Promise.resolve({ DEV1: {} }))
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getDeviceKeysManager: vi.fn(() => manager)
        })
      )
      await expect(
        matrixCryptoService.createRoomKeyRequest('!room:server', 's1', 'algo', 'SENDERKEY')
      ).resolves.toBeUndefined()
      expect(manager.sendToDevice).not.toHaveBeenCalled()
    })

    it('发送前先对同 session 的 UTD 事件重试解密，促使 rust-crypto 登记 outgoing request', async () => {
      const crypto = { kind: 'crypto' }
      const attemptDecryption = vi.fn(() => Promise.resolve())
      const targetEvent = {
        getWireContent: vi.fn(() => ({ session_id: 'session1' })),
        isEncrypted: vi.fn(() => true),
        isDecryptionFailure: vi.fn(() => true),
        attemptDecryption
      }
      const otherEvent = {
        getWireContent: vi.fn(() => ({ session_id: 'session2' })),
        isEncrypted: vi.fn(() => true),
        isDecryptionFailure: vi.fn(() => true),
        attemptDecryption: vi.fn(() => Promise.resolve())
      }
      const manager = mockDeviceKeysManager({
        getUserDevices: vi.fn(() => Promise.resolve({ DEV1: {}, DEV2: {} }))
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getCrypto: vi.fn(() => crypto),
          getRoom: vi.fn(() => ({
            getLiveTimeline: vi.fn(() => ({
              getEvents: vi.fn(() => [otherEvent, targetEvent])
            }))
          })),
          getDeviceKeysManager: vi.fn(() => manager)
        })
      )

      await expect(
        matrixCryptoService.createRoomKeyRequest('!room:server', 'session1', 'm.megolm.v1.aes-sha2', 'SENDERKEY')
      ).resolves.toBeUndefined()

      expect(attemptDecryption).toHaveBeenCalledTimes(1)
      expect(attemptDecryption).toHaveBeenCalledWith(crypto, { isRetry: true })
      expect(otherEvent.attemptDecryption).not.toHaveBeenCalled()
      expect(manager.sendToDevice).toHaveBeenCalledTimes(1)
    })

    it('UTD 事件位于线程时间线时也会登记 outgoing request', async () => {
      const crypto = { kind: 'crypto' }
      const attemptDecryption = vi.fn(() => Promise.resolve())
      const threadEvent = {
        getWireContent: vi.fn(() => ({ session_id: 'thread-session' })),
        isEncrypted: vi.fn(() => true),
        isDecryptionFailure: vi.fn(() => true),
        attemptDecryption
      }
      const manager = mockDeviceKeysManager({
        getUserDevices: vi.fn(() => Promise.resolve({ DEV1: {}, DEV2: {} }))
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getCrypto: vi.fn(() => crypto),
          getRoom: vi.fn(() => ({
            timeline: [],
            getUnfilteredTimelineSet: vi.fn(() => ({
              getTimelines: vi.fn(() => [{ getEvents: vi.fn(() => []) }]),
              getLiveTimeline: vi.fn(() => ({ getEvents: vi.fn(() => []) }))
            })),
            getThreads: vi.fn(() => [
              {
                timelineSet: {
                  getTimelines: vi.fn(() => [{ getEvents: vi.fn(() => [threadEvent]) }])
                }
              }
            ])
          })),
          getDeviceKeysManager: vi.fn(() => manager)
        })
      )

      await expect(
        matrixCryptoService.createRoomKeyRequest('!room:server', 'thread-session', 'm.megolm.v1.aes-sha2', 'SENDERKEY')
      ).resolves.toBeUndefined()

      expect(attemptDecryption).toHaveBeenCalledTimes(1)
      expect(attemptDecryption).toHaveBeenCalledWith(crypto, { isRetry: true })
      expect(manager.sendToDevice).toHaveBeenCalledTimes(1)
    })

    it('本地重试解密失败不阻断标准密钥请求发送', async () => {
      const manager = mockDeviceKeysManager({
        getUserDevices: vi.fn(() => Promise.resolve({ DEV1: {}, DEV2: {} }))
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getCrypto: vi.fn(() => ({ kind: 'crypto' })),
          getRoom: vi.fn(() => ({
            getLiveTimeline: vi.fn(() => ({
              getEvents: vi.fn(() => [
                {
                  getWireContent: vi.fn(() => ({ session_id: 'session1' })),
                  isEncrypted: vi.fn(() => true),
                  isDecryptionFailure: vi.fn(() => true),
                  attemptDecryption: vi.fn(() => Promise.reject(new Error('decrypt boom')))
                }
              ])
            }))
          })),
          getDeviceKeysManager: vi.fn(() => manager)
        })
      )

      await expect(
        matrixCryptoService.createRoomKeyRequest('!room:server', 'session1', 'm.megolm.v1.aes-sha2', 'SENDERKEY')
      ).resolves.toBeUndefined()
      expect(manager.sendToDevice).toHaveBeenCalledTimes(1)
    })

    it('should throw on error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getDeviceKeysManager: vi.fn(() =>
            mockDeviceKeysManager({
              sendToDevice: vi.fn(() => Promise.reject(new Error('fail')))
            })
          )
        })
      )
      await expect(matrixCryptoService.createRoomKeyRequest('!room:server', 's1', 'algo', 'SENDERKEY')).rejects.toThrow(
        'fail'
      )
    })

    it('缺少 sender_key 时拒绝发送（否则对端 rust-crypto 会忽略请求）', async () => {
      const manager = mockDeviceKeysManager()
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createClient({
          getUserId: vi.fn(() => '@me:server'),
          getDeviceId: vi.fn(() => 'DEV1'),
          getDeviceKeysManager: vi.fn(() => manager)
        })
      )
      await expect(matrixCryptoService.createRoomKeyRequest('!room:server', 's1', 'algo', '')).rejects.toThrow(
        'sender_key'
      )
      expect(manager.sendToDevice).not.toHaveBeenCalled()
    })
  })

  describe('refreshTrackedDeviceKeys', () => {
    it('应调用 SDK 标记设备密钥为脏并返回 true', async () => {
      const markAllTrackedUsersAsDirty = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({ markAllTrackedUsersAsDirty }))
      } as unknown as MatrixClient)

      await expect(matrixCryptoService.refreshTrackedDeviceKeys()).resolves.toBe(true)
      expect(markAllTrackedUsersAsDirty).toHaveBeenCalledTimes(1)
    })

    it('加密未启用时返回 false', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => null)
      } as unknown as MatrixClient)

      await expect(matrixCryptoService.refreshTrackedDeviceKeys()).resolves.toBe(false)
    })

    it('SDK 调用失败时向上抛出异常', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({
          markAllTrackedUsersAsDirty: vi.fn().mockRejectedValue(new Error('refresh failed'))
        }))
      } as unknown as MatrixClient)

      await expect(matrixCryptoService.refreshTrackedDeviceKeys()).rejects.toThrow('refresh failed')
    })
  })

  describe('getUserVerificationStatus', () => {
    it('委托 SDK 返回归一化后的用户验证状态', async () => {
      const getUserVerificationStatus = vi.fn().mockResolvedValue({
        isVerified: () => true,
        isCrossSigningVerified: () => true,
        wasCrossSigningVerified: () => true,
        needsUserApproval: false
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({ getUserVerificationStatus }))
      } as unknown as MatrixClient)

      await expect(matrixCryptoService.getUserVerificationStatus('@alice:server')).resolves.toEqual({
        verified: true,
        wasCrossSigningVerified: true,
        needsUserApproval: false
      })
      expect(getUserVerificationStatus).toHaveBeenCalledWith('@alice:server')
    })

    it('加密未启用时降级返回 null，不阻塞 UI', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => null)
      } as unknown as MatrixClient)

      await expect(matrixCryptoService.getUserVerificationStatus('@alice:server')).resolves.toBeNull()
    })

    it('SDK 查询失败时降级返回 null', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: vi.fn(() => ({
          getUserVerificationStatus: vi.fn().mockRejectedValue(new Error('crypto store unavailable'))
        }))
      } as unknown as MatrixClient)

      await expect(matrixCryptoService.getUserVerificationStatus('@alice:server')).resolves.toBeNull()
    })
  })
})
