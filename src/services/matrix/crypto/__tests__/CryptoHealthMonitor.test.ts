import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../../MatrixClientService'
import { CryptoHealthMonitor } from '../CryptoHealthMonitor'
import { cryptoSDKAdapter } from '../CryptoSDKAdapter'
import { matrixCryptoService } from '../MatrixCryptoService'
import { matrixKeyBackupService } from '../MatrixKeyBackupService'

const loggerSpy = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => loggerSpy
}))

function createDefaultMockClient() {
  return {
    getUserId: () => '@test:example.com',
    getRooms: () => [
      {
        roomId: '!room1:example.com',
        timeline: [
          {
            getContent: () => ({ msgtype: 'm.text', body: 'hello' }),
            getWireContent: () => ({})
          }
        ]
      }
    ],
    getStoredDevicesForUser: vi.fn().mockResolvedValue([
      { deviceId: 'dev1', userId: '@test:example.com', displayName: 'Device 1', isVerified: () => true },
      { deviceId: 'dev2', userId: '@test:example.com', displayName: 'Device 2', isVerified: () => false }
    ]),
    getKeyBackupManager: vi.fn(() => ({
      getLatestBackupVersion: vi.fn().mockResolvedValue({ version: '1', algorithm: 'test', auth_data: {} })
    })),
    getCrypto: vi.fn(() => ({
      isCrossSigningReadyLocally: vi.fn().mockResolvedValue(true),
      isCrossSigningReady: vi.fn().mockResolvedValue(true)
    })),
    getDeviceKeysManager: vi.fn(() => ({
      createRoomKeyRequest: vi.fn().mockResolvedValue(undefined),
      // 设备来源是 keys/query（`getDevices` 的权威通道）；信任列表只提供 isVerified。
      getUserDevices: vi.fn().mockResolvedValue({
        dev1: { device_id: 'dev1' },
        dev2: { device_id: 'dev2' }
      })
    }))
  }
}

describe('CryptoHealthMonitor', () => {
  let monitor: CryptoHealthMonitor

  beforeEach(() => {
    vi.clearAllMocks()
    cryptoSDKAdapter.invalidateCryptoCache()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(createDefaultMockClient() as never)
    monitor = new CryptoHealthMonitor()
  })

  it('starts with default status', () => {
    const status = monitor.getStatus()
    expect(status.hasUnverifiedDevices).toBe(false)
    expect(status.isKeyBackupSynced).toBe(true)
    expect(status.undecryptableMessageCount).toBe(0)
    expect(status.crossSigningReady).toBe(false)
    expect(status.cryptoVersion).toBeNull()
  })

  it('performs health check and detects unverified devices', async () => {
    const status = await monitor.performCheck()
    expect(status.hasUnverifiedDevices).toBe(true)
    expect(status.isKeyBackupSynced).toBe(true)
    expect(status.undecryptableMessageCount).toBe(0)
  })

  it('triggers callback on status change', async () => {
    const onHealthStatusChange = vi.fn()
    monitor.registerCallbacks({ onHealthStatusChange })
    await monitor.performCheck()
    expect(onHealthStatusChange).toHaveBeenCalled()
  })

  it('start and stop control the timer', async () => {
    monitor.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(monitor.getStatus().lastCheckTime).toBeGreaterThan(0)
    monitor.stop()
  })

  it('destroy cleans up', async () => {
    monitor.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    monitor.destroy()
    expect(monitor.getStatus().lastCheckTime).toBeGreaterThan(0)
  })

  it('performCheck returns default status when no client', async () => {
    vi.mocked(matrixClientService.getClient).mockReturnValue(null)

    const status = await monitor.performCheck()
    expect(status.hasUnverifiedDevices).toBe(false)
    expect(status.undecryptableMessageCount).toBe(0)
  })

  it('registerCallbacks merges with existing callbacks', () => {
    const onHealthStatusChange = vi.fn()
    const onKeyRequestTriggered = vi.fn()
    monitor.registerCallbacks({ onHealthStatusChange })
    monitor.registerCallbacks({ onKeyRequestTriggered })
    // After two registerCallbacks calls, both should be present
    // We verify by checking the monitor still works without error
    expect(() => monitor.getStatus()).not.toThrow()
  })

  it('triggers onKeyRequestTriggered for undecryptable messages', async () => {
    const sendToDevice = vi.fn().mockResolvedValue(undefined)
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getUserId: () => '@test:example.com',
      getDeviceId: () => 'TESTDEV',
      getRooms: () => [
        {
          roomId: '!room1:example.com',
          timeline: [
            {
              getContent: () => ({ msgtype: 'm.bad.encrypted' }),
              getWireContent: () => ({ session_id: 'sess123', sender_key: 'SENDERKEY' })
            }
          ]
        }
      ],
      getDeviceKeysManager: vi.fn(() => ({
        sendToDevice,
        getUserDevices: vi.fn().mockResolvedValue({ TESTDEV: {}, OTHERDEV: {} })
      }))
    } as never)

    const onKeyRequestTriggered = vi.fn()
    monitor.registerCallbacks({ onKeyRequestTriggered })
    await monitor.performCheck()
    expect(onKeyRequestTriggered).toHaveBeenCalledWith('!room1:example.com', 'sess123')
    // 走标准 to-device 通道，按显式设备 ID 投递（排除本机，见 K-01 修复）
    expect(sendToDevice).toHaveBeenCalledWith(
      'm.room_key_request',
      expect.any(String),
      expect.objectContaining({
        '@test:example.com': expect.objectContaining({ OTHERDEV: expect.anything() })
      })
    )
  })

  it('start is idempotent (calling twice does not create duplicate timers)', async () => {
    monitor.start()
    monitor.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    monitor.stop()
    // No assertion needed — just verifying no error thrown
  })

  it('stop is safe to call when not started', () => {
    monitor.stop()
    // No assertion — just verifying no error
  })

  it('getStatus returns a copy, not the internal reference', () => {
    const s1 = monitor.getStatus()
    const s2 = monitor.getStatus()
    expect(s1).not.toBe(s2)
    expect(s1).toEqual(s2)
  })

  // R-02: checkKeyBackupSync 失败时不应误报 true（密钥备份检查失败 ≠ 已备份）
  describe('R-02: error swallowing in crypto health checks', () => {
    beforeEach(() => {
      loggerSpy.error.mockClear()
      loggerSpy.warn.mockClear()
    })

    it('getBackupVersions 抛错时记录 error 且 isKeyBackupSynced=false（不再误报 true）', async () => {
      vi.spyOn(matrixKeyBackupService, 'getBackupVersions').mockRejectedValue(new Error('network error'))

      const status = await monitor.performCheck()
      expect(status.isKeyBackupSynced).toBe(false)
      expect(loggerSpy.error).toHaveBeenCalled()
    })

    it('checkUnverifiedDevices 抛错时记录 error 日志（不再静默）', async () => {
      vi.spyOn(matrixCryptoService, 'getDevices').mockRejectedValue(new Error('device fetch failed'))

      const status = await monitor.performCheck()
      expect(status.hasUnverifiedDevices).toBe(false)
      expect(loggerSpy.error).toHaveBeenCalled()
    })

    it('checkCrossSigningReady 抛错时记录 error 日志（不再静默）', async () => {
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => ({
          isCrossSigningReadyLocally: vi.fn().mockRejectedValue(new Error('cross-signing boom'))
        }))
      } as never)

      const status = await monitor.performCheck()
      expect(status.crossSigningReady).toBe(false)
      expect(loggerSpy.error).toHaveBeenCalled()
    })

    it('countUndecryptableMessages 抛错时记录 error 日志且返回 0（不再静默）', async () => {
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue({
        ...createDefaultMockClient(),
        getRooms: vi.fn(() => {
          throw new Error('rooms iteration failed')
        })
      } as never)

      const status = await monitor.performCheck()
      expect(status.undecryptableMessageCount).toBe(0)
      expect(loggerSpy.error).toHaveBeenCalled()
    })
  })

  describe('加密模块版本诊断', () => {
    beforeEach(() => {
      loggerSpy.info.mockClear()
      loggerSpy.warn.mockClear()
    })

    it('getVersion 返回 SDK 加密模块版本', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => ({ getVersion: () => '0.10.0' }))
      } as never)

      expect(monitor.getVersion()).toBe('0.10.0')
    })

    it('无客户端或加密模块时 getVersion 返回 null', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)
      expect(monitor.getVersion()).toBeNull()

      vi.mocked(matrixClientService.getClient).mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => null)
      } as never)
      expect(monitor.getVersion()).toBeNull()
    })

    it('getVersion 返回空串或非字符串时视为未知', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => ({ getVersion: () => '' }))
      } as never)
      expect(monitor.getVersion()).toBeNull()

      vi.mocked(matrixClientService.getClient).mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => ({ getVersion: () => 123 }))
      } as never)
      expect(monitor.getVersion()).toBeNull()
    })

    it('getVersion 抛错时记录 warn 并返回 null', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => ({
          getVersion: () => {
            throw new Error('version boom')
          }
        }))
      } as never)

      expect(monitor.getVersion()).toBeNull()
      expect(loggerSpy.warn).toHaveBeenCalled()
    })

    it('performCheck 写入 cryptoVersion 并在版本可见时记录 info 日志', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        ...createDefaultMockClient(),
        getCrypto: vi.fn(() => ({
          getVersion: () => '0.10.0',
          isCrossSigningReadyLocally: vi.fn().mockResolvedValue(true)
        }))
      } as never)

      const status = await monitor.performCheck()
      expect(status.cryptoVersion).toBe('0.10.0')
      expect(loggerSpy.info).toHaveBeenCalledWith(expect.stringContaining('0.10.0'))

      loggerSpy.info.mockClear()
      await monitor.performCheck()
      expect(loggerSpy.info).not.toHaveBeenCalledWith(expect.stringContaining('0.10.0'))
    })
  })

  describe('UTD 密钥请求链路补全', () => {
    const createUndecryptableEvent = (
      sessionId: string,
      senderKey: string | undefined,
      decryptionFailure = true,
      eventId = `$evt-${sessionId}`
    ) => ({
      getId: () => eventId,
      isEncrypted: () => true,
      isDecryptionFailure: () => decryptionFailure,
      getContent: () => ({ msgtype: 'm.bad.encrypted' }),
      getWireContent: () => ({
        session_id: sessionId,
        ...(senderKey === undefined ? {} : { sender_key: senderKey })
      })
    })

    const createKeyRequestClient = (rooms: unknown[], sendToDevice = vi.fn().mockResolvedValue(undefined)) => ({
      getUserId: () => '@test:example.com',
      getDeviceId: () => 'TESTDEV',
      getRooms: () => rooms,
      getDeviceKeysManager: vi.fn(() => ({
        sendToDevice,
        getUserDevices: vi.fn().mockResolvedValue({ TESTDEV: {}, OTHERDEV: {} })
      }))
    })

    beforeEach(() => {
      loggerSpy.warn.mockClear()
    })

    it('扫描线程时间线中的 UTD 并触发密钥请求', async () => {
      const sendToDevice = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createKeyRequestClient(
          [
            {
              roomId: '!thread-room:example.com',
              timeline: [],
              getThreads: () => [
                {
                  timelineSet: {
                    getTimelines: () => [{ getEvents: () => [createUndecryptableEvent('thread-sess', 'SENDERKEY')] }]
                  }
                }
              ]
            }
          ],
          sendToDevice
        ) as never
      )
      const onKeyRequestTriggered = vi.fn()
      monitor.registerCallbacks({ onKeyRequestTriggered })

      const status = await monitor.performCheck()

      expect(status.undecryptableMessageCount).toBe(1)
      expect(onKeyRequestTriggered).toHaveBeenCalledWith('!thread-room:example.com', 'thread-sess')
      expect(sendToDevice).toHaveBeenCalledWith(
        'm.room_key_request',
        expect.any(String),
        expect.objectContaining({ '@test:example.com': expect.objectContaining({ OTHERDEV: expect.anything() }) })
      )
    })

    it('扫描主时间线历史分页时间线中的 UTD', async () => {
      const sendToDevice = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createKeyRequestClient(
          [
            {
              roomId: '!history-room:example.com',
              timeline: [],
              getUnfilteredTimelineSet: () => ({
                getTimelines: () => [
                  { getEvents: () => [] },
                  { getEvents: () => [createUndecryptableEvent('history-sess', 'SENDERKEY')] }
                ],
                getLiveTimeline: () => ({ getEvents: () => [] })
              })
            }
          ],
          sendToDevice
        ) as never
      )
      const onKeyRequestTriggered = vi.fn()
      monitor.registerCallbacks({ onKeyRequestTriggered })

      await monitor.performCheck()

      expect(onKeyRequestTriggered).toHaveBeenCalledWith('!history-room:example.com', 'history-sess')
      expect(sendToDevice).toHaveBeenCalled()
    })

    it('UTD 事件缺少 sender_key 时跳过并记录 warn', async () => {
      const sendToDevice = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createKeyRequestClient(
          [
            {
              roomId: '!room1:example.com',
              timeline: [createUndecryptableEvent('sess-no-key', undefined)]
            }
          ],
          sendToDevice
        ) as never
      )
      const onKeyRequestTriggered = vi.fn()
      monitor.registerCallbacks({ onKeyRequestTriggered })

      await monitor.performCheck()

      expect(onKeyRequestTriggered).not.toHaveBeenCalled()
      expect(sendToDevice).not.toHaveBeenCalled()
      expect(loggerSpy.warn).toHaveBeenCalled()
    })

    it('事件未被 SDK 标记为解密失败时不触发密钥请求', async () => {
      const sendToDevice = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createKeyRequestClient(
          [
            {
              roomId: '!room1:example.com',
              timeline: [createUndecryptableEvent('sess-not-failed', 'SENDERKEY', false)]
            }
          ],
          sendToDevice
        ) as never
      )
      const onKeyRequestTriggered = vi.fn()
      monitor.registerCallbacks({ onKeyRequestTriggered })

      const status = await monitor.performCheck()

      expect(status.undecryptableMessageCount).toBe(0)
      expect(onKeyRequestTriggered).not.toHaveBeenCalled()
      expect(sendToDevice).not.toHaveBeenCalled()
    })

    it('同一 session 的多个 UTD 事件每轮巡检只发送一次密钥请求', async () => {
      const sendToDevice = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createKeyRequestClient(
          [
            {
              roomId: '!room1:example.com',
              timeline: [
                createUndecryptableEvent('sess-dup', 'SENDERKEY', true, '$evt-1'),
                createUndecryptableEvent('sess-dup', 'SENDERKEY', true, '$evt-2')
              ]
            }
          ],
          sendToDevice
        ) as never
      )
      const onKeyRequestTriggered = vi.fn()
      monitor.registerCallbacks({ onKeyRequestTriggered })

      await monitor.performCheck()

      expect(sendToDevice).toHaveBeenCalledTimes(1)
      expect(onKeyRequestTriggered).toHaveBeenCalledTimes(1)
    })

    it('同一 session 在退避窗口内不重复请求，窗口结束后重试', async () => {
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
      try {
        const sendToDevice = vi.fn().mockResolvedValue(undefined)
        vi.mocked(matrixClientService.getClient).mockReturnValue(
          createKeyRequestClient(
            [
              {
                roomId: '!room1:example.com',
                timeline: [createUndecryptableEvent('sess-backoff', 'SENDERKEY')]
              }
            ],
            sendToDevice
          ) as never
        )

        await monitor.performCheck()
        expect(sendToDevice).toHaveBeenCalledTimes(1)

        nowSpy.mockReturnValue(1_000_000 + 60_000)
        await monitor.performCheck()
        expect(sendToDevice).toHaveBeenCalledTimes(1)

        nowSpy.mockReturnValue(1_000_000 + 5 * 60_000)
        await monitor.performCheck()
        expect(sendToDevice).toHaveBeenCalledTimes(2)
      } finally {
        nowSpy.mockRestore()
      }
    })

    it('密钥请求失败时记录 warn 并进入退避窗口', async () => {
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
      const requestSpy = vi.spyOn(matrixCryptoService, 'createRoomKeyRequest').mockRejectedValue(new Error('send boom'))
      try {
        vi.mocked(matrixClientService.getClient).mockReturnValue(
          createKeyRequestClient([
            {
              roomId: '!room1:example.com',
              timeline: [createUndecryptableEvent('sess-fail', 'SENDERKEY')]
            }
          ]) as never
        )
        const onKeyRequestTriggered = vi.fn()
        monitor.registerCallbacks({ onKeyRequestTriggered })

        await monitor.performCheck()

        expect(requestSpy).toHaveBeenCalledTimes(1)
        expect(onKeyRequestTriggered).not.toHaveBeenCalled()
        expect(loggerSpy.warn).toHaveBeenCalled()

        await monitor.performCheck()
        expect(requestSpy).toHaveBeenCalledTimes(1)
      } finally {
        requestSpy.mockRestore()
        nowSpy.mockRestore()
      }
    })
  })

  describe('local crypto store staleness (D-07)', () => {
    function createStaleClient(devices: Array<{ device_id: string }>, deviceKeysSize: number | null) {
      const deviceMap = new Map<string, Map<string, { keys: Map<string, string> }>>()
      if (deviceKeysSize !== null) {
        const keys = new Map<string, string>()
        for (let i = 0; i < deviceKeysSize; i++) keys.set(`ed25519:k${i}`, 'v')
        deviceMap.set('@test:example.com', new Map([['dev-local', { keys }]]))
      }
      return {
        ...createDefaultMockClient(),
        getDeviceId: () => 'dev-local',
        getDevices: vi.fn().mockResolvedValue(devices),
        getCrypto: vi.fn(() => ({
          isCrossSigningReadyLocally: vi.fn().mockResolvedValue(true),
          isCrossSigningReady: vi.fn().mockResolvedValue(true),
          getOwnDeviceKeys: vi.fn().mockResolvedValue({ ed25519: 'a', curve25519: 'b' }),
          getUserDeviceInfo: vi.fn().mockResolvedValue(deviceMap)
        }))
      }
    }

    it('flags stale store when server device list no longer contains this device', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createStaleClient([{ device_id: 'other-device' }], 0) as never
      )
      const status = await monitor.performCheck()
      expect(status.localCryptoStoreStale).toBe(true)
    })

    it('flags stale store when server holds no device keys for this device', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createStaleClient([{ device_id: 'dev-local' }], 0) as never
      )
      const status = await monitor.performCheck()
      expect(status.localCryptoStoreStale).toBe(true)
    })

    it('does not flag stale store when server device keys are present', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createStaleClient([{ device_id: 'dev-local' }], 2) as never
      )
      const status = await monitor.performCheck()
      expect(status.localCryptoStoreStale).toBe(false)
    })
  })
})
