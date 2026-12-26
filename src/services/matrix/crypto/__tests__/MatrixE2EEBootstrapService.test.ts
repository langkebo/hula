import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatrixClient } from '@/services/matrix/sdk'
import { ClientEvent, RoomMemberEvent, RoomStateEvent } from '@/services/matrix/sdk'
import type { VerificationRequest } from '@/types/matrix-extensions'
import { matrixClientService } from '../../MatrixClientService'
import { CryptoHealthMonitor } from '../CryptoHealthMonitor'
import { cryptoSDKAdapter } from '../CryptoSDKAdapter'
import {
  armCrossSigningLoginPassword,
  clearCrossSigningLoginPassword,
  takeCrossSigningLoginPassword
} from '../crossSigningLoginCredential'
import { matrixCryptoService } from '../MatrixCryptoService'
import { matrixE2EEBootstrapService } from '../MatrixE2EEBootstrapService'

// 共享同一个 logger 实例，便于断言"密钥备份未启用"这类提示到底落在哪个级别、报了几次
const hoisted = vi.hoisted(() => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  },
  verification: {
    initialize: vi.fn(),
    reset: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => hoisted.logger
}))

vi.mock('../MatrixVerificationService', () => ({
  matrixVerificationService: {
    initialize: () => hoisted.verification.initialize(),
    reset: () => hoisted.verification.reset()
  }
}))

vi.mock('@/common/matrixErrorTranslator', () => ({
  formatMatrixError: (err: unknown) => `formatted:${String(err)}`
}))

vi.mock('../../MatrixClientService', () => ({
  matrixClientService: { getClient: vi.fn() }
}))

vi.mock('../CryptoHealthMonitor', () => ({
  CryptoHealthMonitor: vi.fn(function (this: {
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    getStatus: ReturnType<typeof vi.fn>
    registerCallbacks: ReturnType<typeof vi.fn>
  }) {
    this.start = vi.fn()
    this.stop = vi.fn()
    this.getStatus = vi.fn()
    this.registerCallbacks = vi.fn()
  })
}))

vi.mock('../MatrixCryptoService', () => ({
  matrixCryptoService: {
    initializeCrypto: vi.fn(),
    getCryptoStatus: vi.fn(),
    requestDeviceVerification: vi.fn(),
    enableEncryption: vi.fn()
  }
}))

vi.mock('../CryptoSDKAdapter', () => ({
  cryptoSDKAdapter: {
    isEncryptionAvailable: vi.fn(),
    getCryptoStatus: vi.fn(),
    getCrossSigningStatus: vi.fn(),
    readCrossSigningStatusForAutoSetup: vi.fn(),
    getDevices: vi.fn(),
    getDevice: vi.fn(),
    verifyDevice: vi.fn(),
    unverifyDevice: vi.fn(),
    getDeviceVerificationStatus: vi.fn(),
    backupKeys: vi.fn(),
    setupKeyBackup: vi.fn(),
    restoreKeys: vi.fn(),
    exportKeys: vi.fn(),
    importKeys: vi.fn(),
    setupCrossSigning: vi.fn(),
    restoreCrossSigningFromSecretStorage: vi.fn(),
    isRoomEncrypted: vi.fn(),
    invalidateCryptoCache: vi.fn()
  }
}))

const mockedClientService = vi.mocked(matrixClientService)
const mockedCryptoService = vi.mocked(matrixCryptoService)
const mockedSDKAdapter = vi.mocked(cryptoSDKAdapter)

// The singleton is constructed once at import time, so capture the single
// healthMonitor instance here to assert against it in tests.
const healthMonitorInstance = (
  CryptoHealthMonitor as unknown as {
    mock: { instances: Array<unknown> }
  }
).mock.instances[0] as {
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  getStatus: ReturnType<typeof vi.fn>
  registerCallbacks: ReturnType<typeof vi.fn>
}

function mockClient(client?: Record<string, unknown>): void {
  const base = {
    getUserId: vi.fn().mockReturnValue('@alice:matrix.org'),
    on: vi.fn(),
    off: vi.fn(),
    getCrypto: vi.fn().mockReturnValue({ forceDiscardSession: vi.fn().mockResolvedValue(undefined) }),
    ...client
  }
  mockedClientService.getClient.mockReturnValue(base as unknown as MatrixClient)
}

type LogSpy = { mock: { calls: unknown[][] } }

/** 统计包含关键词的日志条数（只关心第一参数，即消息体） */
function countLogs(spy: LogSpy, keyword: string): number {
  return spy.mock.calls.filter((call) => String(call[0]).includes(keyword)).length
}

beforeEach(() => {
  vi.clearAllMocks()
  clearCrossSigningLoginPassword()
  matrixE2EEBootstrapService.reset()
})

describe('MatrixE2EEBootstrapService', () => {
  describe('bootstrapE2EE', () => {
    it('returns early when no client is available', async () => {
      mockedClientService.getClient.mockReturnValue(undefined as unknown as MatrixClient)
      await expect(matrixE2EEBootstrapService.bootstrapE2EE()).resolves.toBeUndefined()
      expect(mockedCryptoService.initializeCrypto).not.toHaveBeenCalled()
    })

    it('initializes crypto, validates, and marks E2EE as initialized', async () => {
      mockClient()
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: true
      })

      await matrixE2EEBootstrapService.bootstrapE2EE()

      expect(mockedCryptoService.initializeCrypto).toHaveBeenCalled()
      expect(mockedSDKAdapter.isEncryptionAvailable).toHaveBeenCalled()
      const status = await matrixE2EEBootstrapService.getE2EESettingsStatus()
      expect(status.isInitialized).toBe(true)
    })

    it('rethrows the error when initialization fails', async () => {
      mockClient()
      mockedCryptoService.initializeCrypto.mockRejectedValue(new Error('init failed'))

      await expect(matrixE2EEBootstrapService.bootstrapE2EE()).rejects.toThrow('init failed')
      const status = await matrixE2EEBootstrapService.getE2EESettingsStatus()
      expect(status.isInitialized).toBe(false)
    })
  })

  describe('F4 · 密钥备份未启用提示', () => {
    function setupKeyBackupDisabled(): void {
      mockClient()
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: false
      })
    }

    it('密钥备份未启用时只记 INFO，不再刷 WARN', async () => {
      setupKeyBackupDisabled()

      await matrixE2EEBootstrapService.bootstrapE2EE()

      expect(countLogs(hoisted.logger.warn, '密钥备份')).toBe(0)
      expect(countLogs(hoisted.logger.info, '密钥备份')).toBe(1)
    })

    it('同一会话内重复 bootstrap 只提示一次', async () => {
      setupKeyBackupDisabled()

      await matrixE2EEBootstrapService.bootstrapE2EE()
      await matrixE2EEBootstrapService.bootstrapE2EE()

      expect(countLogs(hoisted.logger.info, '密钥备份')).toBe(1)
    })
  })

  describe('getE2EESettingsStatus', () => {
    it('returns all-false status when no client', async () => {
      mockedClientService.getClient.mockReturnValue(undefined as unknown as MatrixClient)
      await expect(matrixE2EEBootstrapService.getE2EESettingsStatus()).resolves.toEqual({
        isInitialized: false,
        isCryptoEnabled: false,
        isCrossSigningReady: false,
        isKeyBackupEnabled: false
      })
    })

    it('returns status reflecting crypto values', async () => {
      mockClient()
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: false
      })
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)

      await expect(matrixE2EEBootstrapService.getE2EESettingsStatus()).resolves.toEqual({
        isInitialized: false,
        isCryptoEnabled: true,
        isCrossSigningReady: true,
        isKeyBackupEnabled: false
      })
    })
  })

  describe('ensureE2EEReady', () => {
    it('bootstraps when not initialized', async () => {
      mockClient()
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: true
      })

      await matrixE2EEBootstrapService.ensureE2EEReady()
      expect(mockedCryptoService.initializeCrypto).toHaveBeenCalledTimes(1)
    })

    it('does not re-bootstrap when already initialized', async () => {
      mockClient()
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: true
      })

      await matrixE2EEBootstrapService.ensureE2EEReady()
      await matrixE2EEBootstrapService.ensureE2EEReady()
      expect(mockedCryptoService.initializeCrypto).toHaveBeenCalledTimes(1)
    })
  })

  describe('passthrough methods', () => {
    it('getCryptoStatus delegates to cryptoSDKAdapter', async () => {
      mockedSDKAdapter.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: true
      })
      await expect(matrixE2EEBootstrapService.getCryptoStatus()).resolves.toEqual({
        crossSigningReady: true,
        keyBackupEnabled: true
      })
      expect(mockedSDKAdapter.getCryptoStatus).toHaveBeenCalled()
    })

    it('getCrossSigningStatus delegates to cryptoSDKAdapter', async () => {
      // R-2：类型现在要求三个独立事实（公钥在本机 / 私钥已入 4S / 私钥在本机可用）
      const result = {
        privateKeysCached: true,
        crossSigningVerified: true,
        isSetup: true,
        publicKeysOnDevice: true,
        privateKeysInSecretStorage: true,
        privateKeysCachedLocally: true
      }
      mockedSDKAdapter.getCrossSigningStatus.mockResolvedValue(result)
      await expect(matrixE2EEBootstrapService.getCrossSigningStatus()).resolves.toEqual(result)
    })

    it('isEncryptionAvailable delegates to cryptoSDKAdapter', async () => {
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      await expect(matrixE2EEBootstrapService.isEncryptionAvailable()).resolves.toBe(true)
    })

    it('isRoomEncrypted delegates to cryptoSDKAdapter', async () => {
      mockedSDKAdapter.isRoomEncrypted.mockResolvedValue(true)
      await expect(matrixE2EEBootstrapService.isRoomEncrypted('!room:matrix.org')).resolves.toBe(true)
      expect(mockedSDKAdapter.isRoomEncrypted).toHaveBeenCalledWith('!room:matrix.org')
    })

    it('setupCrossSigning delegates to cryptoSDKAdapter', async () => {
      mockedSDKAdapter.setupCrossSigning.mockResolvedValue(undefined)
      await matrixE2EEBootstrapService.setupCrossSigning({ password: 'secret' })
      expect(mockedSDKAdapter.setupCrossSigning).toHaveBeenCalledWith({ password: 'secret' })
    })

    it('enableEncryption delegates to matrixCryptoService', async () => {
      mockedCryptoService.enableEncryption.mockResolvedValue(undefined)
      await matrixE2EEBootstrapService.enableEncryption('!room:matrix.org', 'm.megolm.v1.aes-sha2')
      expect(mockedCryptoService.enableEncryption).toHaveBeenCalledWith('!room:matrix.org', 'm.megolm.v1.aes-sha2')
    })

    it('requestDeviceVerification delegates to matrixCryptoService', async () => {
      const verificationRequest = { transactionId: 'tx-1' } as unknown as VerificationRequest
      mockedCryptoService.requestDeviceVerification.mockResolvedValue(verificationRequest)
      await expect(matrixE2EEBootstrapService.requestDeviceVerification('@alice:matrix.org', 'DEV1')).resolves.toBe(
        verificationRequest
      )
      expect(mockedCryptoService.requestDeviceVerification).toHaveBeenCalledWith('@alice:matrix.org', 'DEV1')
    })

    it('getDevices delegates to cryptoSDKAdapter', async () => {
      mockedSDKAdapter.getDevices.mockResolvedValue([])
      await matrixE2EEBootstrapService.getDevices('@alice:matrix.org')
      expect(mockedSDKAdapter.getDevices).toHaveBeenCalledWith('@alice:matrix.org')
    })

    it('backupKeys delegates to cryptoSDKAdapter', async () => {
      mockedSDKAdapter.backupKeys.mockResolvedValue(undefined)
      await matrixE2EEBootstrapService.backupKeys()
      expect(mockedSDKAdapter.backupKeys).toHaveBeenCalled()
    })
  })

  describe('health monitoring', () => {
    it('startHealthMonitoring calls healthMonitor.start', () => {
      matrixE2EEBootstrapService.startHealthMonitoring()
      expect(healthMonitorInstance.start).toHaveBeenCalled()
    })

    it('stopHealthMonitoring calls healthMonitor.stop', () => {
      matrixE2EEBootstrapService.stopHealthMonitoring()
      expect(healthMonitorInstance.stop).toHaveBeenCalled()
    })

    it('getHealthStatus returns status from healthMonitor', () => {
      const status = { healthy: true }
      healthMonitorInstance.getStatus.mockReturnValue(status)
      expect(matrixE2EEBootstrapService.getHealthStatus()).toEqual(status)
    })

    it('registerHealthCallbacks forwards to healthMonitor', () => {
      const callbacks = { onHealthy: vi.fn() }
      matrixE2EEBootstrapService.registerHealthCallbacks(callbacks as never)
      expect(healthMonitorInstance.registerCallbacks).toHaveBeenCalledWith(callbacks)
    })
  })

  describe('reset', () => {
    it('stops monitoring, invalidates cache and resets initialized flag', async () => {
      mockClient()
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: true
      })
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      await matrixE2EEBootstrapService.bootstrapE2EE()

      matrixE2EEBootstrapService.reset()

      expect(mockedSDKAdapter.invalidateCryptoCache).toHaveBeenCalled()
      expect(healthMonitorInstance.stop).toHaveBeenCalled()
      const status = await matrixE2EEBootstrapService.getE2EESettingsStatus()
      expect(status.isInitialized).toBe(false)
    })
  })

  describe('K-22 登录后交叉签名自动初始化', () => {
    const allAbsent = {
      publicKeysOnDevice: false,
      privateKeysInSecretStorage: false,
      privateKeysCachedLocally: false
    }

    async function bootstrapWith(
      options: { crossSigningReady?: boolean; autoStatus?: typeof allAbsent } = {}
    ): Promise<void> {
      mockClient()
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: options.crossSigningReady ?? false,
        keyBackupEnabled: true
      })
      mockedSDKAdapter.readCrossSigningStatusForAutoSetup.mockResolvedValue(options.autoStatus ?? allAbsent)
      await matrixE2EEBootstrapService.bootstrapE2EE()
    }

    it('账号无交叉签名且登录凭据可用时自动创建并上传，凭据一次性消费', async () => {
      mockedSDKAdapter.setupCrossSigning.mockResolvedValue(undefined)
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith()

      expect(mockedSDKAdapter.setupCrossSigning).toHaveBeenCalledWith({
        password: 'login-password',
        setupNewCrossSigning: true
      })
      expect(takeCrossSigningLoginPassword()).toBeNull()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('created')
      const status = await matrixE2EEBootstrapService.getE2EESettingsStatus()
      expect(status.isInitialized).toBe(true)
    })

    it('账号已有交叉签名公钥时跳过，不覆盖账号级密钥', async () => {
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith({
        autoStatus: { ...allAbsent, publicKeysOnDevice: true }
      })

      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(takeCrossSigningLoginPassword()).toBeNull()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('existing-keys')
    })

    it('私钥仅在 4S 时调用 SDK 从 4S 恢复并签名当前设备，不新建身份', async () => {
      mockedSDKAdapter.restoreCrossSigningFromSecretStorage.mockResolvedValue('restored')
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith({
        autoStatus: { ...allAbsent, privateKeysInSecretStorage: true }
      })

      expect(mockedSDKAdapter.restoreCrossSigningFromSecretStorage).toHaveBeenCalledTimes(1)
      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(takeCrossSigningLoginPassword()).toBeNull()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('secret-storage-recovery')
    })

    it('4S 有私钥且公钥也在本机时仍走恢复（公钥判断不拦截）', async () => {
      mockedSDKAdapter.restoreCrossSigningFromSecretStorage.mockResolvedValue('restored')
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith({
        autoStatus: { ...allAbsent, publicKeysOnDevice: true, privateKeysInSecretStorage: true }
      })

      expect(mockedSDKAdapter.restoreCrossSigningFromSecretStorage).toHaveBeenCalledTimes(1)
      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('secret-storage-recovery')
    })

    it('crossSigningReady 为真但本机缺私钥、4S 有私钥时仍执行 SDK 恢复', async () => {
      mockedSDKAdapter.restoreCrossSigningFromSecretStorage.mockResolvedValue('restored')
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith({
        crossSigningReady: true,
        autoStatus: { ...allAbsent, privateKeysInSecretStorage: true }
      })

      expect(mockedSDKAdapter.restoreCrossSigningFromSecretStorage).toHaveBeenCalledTimes(1)
      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('secret-storage-recovery')
    })

    it('4S 恢复失败时记录状态并警告，不阻塞 E2EE 初始化', async () => {
      mockedSDKAdapter.restoreCrossSigningFromSecretStorage.mockResolvedValue('failed')
      armCrossSigningLoginPassword('login-password')

      await expect(
        bootstrapWith({
          autoStatus: { ...allAbsent, privateKeysInSecretStorage: true }
        })
      ).resolves.toBeUndefined()

      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('secret-storage-recovery')
      expect(countLogs(hoisted.logger.warn, '从 4S 恢复交叉签名私钥失败')).toBe(1)
    })

    it('本机存在未上传的交叉签名私钥时不重复创建', async () => {
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith({
        autoStatus: { ...allAbsent, privateKeysCachedLocally: true }
      })

      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('local-keys-only')
    })

    it('无登录凭据（冷启动 / SSO）时跳过并记录状态，不阻塞引导', async () => {
      await bootstrapWith()

      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('no-credential')
      const status = await matrixE2EEBootstrapService.getE2EESettingsStatus()
      expect(status.isInitialized).toBe(true)
    })

    it('自动上传失败仅记录状态，不阻塞 E2EE 初始化', async () => {
      mockedSDKAdapter.setupCrossSigning.mockRejectedValue(new Error('upload failed'))
      armCrossSigningLoginPassword('login-password')

      await expect(bootstrapWith()).resolves.toBeUndefined()

      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('failed')
      expect(countLogs(hoisted.logger.warn, '交叉签名自动初始化失败')).toBe(1)
      const status = await matrixE2EEBootstrapService.getE2EESettingsStatus()
      expect(status.isInitialized).toBe(true)
    })

    it('状态读取失败时不创建新密钥（避免误判为无密钥覆盖账号密钥）', async () => {
      armCrossSigningLoginPassword('login-password')
      mockClient()
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: false,
        keyBackupEnabled: true
      })
      mockedSDKAdapter.readCrossSigningStatusForAutoSetup.mockRejectedValue(new Error('status read failed'))

      await matrixE2EEBootstrapService.bootstrapE2EE()

      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('failed')
    })

    it('交叉签名已就绪时清理遗留凭据并标记 already-ready', async () => {
      armCrossSigningLoginPassword('login-password')

      await bootstrapWith({ crossSigningReady: true })

      expect(mockedSDKAdapter.readCrossSigningStatusForAutoSetup).toHaveBeenCalledTimes(1)
      expect(mockedSDKAdapter.restoreCrossSigningFromSecretStorage).not.toHaveBeenCalled()
      expect(mockedSDKAdapter.setupCrossSigning).not.toHaveBeenCalled()
      expect(takeCrossSigningLoginPassword()).toBeNull()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('already-ready')
    })

    it('reset 清理自动初始化状态与待消费凭据', async () => {
      armCrossSigningLoginPassword('login-password')
      matrixE2EEBootstrapService.reset()

      expect(takeCrossSigningLoginPassword()).toBeNull()
      expect(matrixE2EEBootstrapService.getCrossSigningAutoBootstrapResult()).toBe('idle')
    })
  })

  describe('K-39 成员移除后轮换 outbound 群会话', () => {
    function createRotationClient() {
      const forceDiscardSession = vi.fn().mockResolvedValue(undefined)
      const on = vi.fn()
      const off = vi.fn()
      mockClient({ on, off, getCrypto: () => ({ forceDiscardSession }) })
      mockedCryptoService.initializeCrypto.mockResolvedValue(undefined)
      mockedSDKAdapter.isEncryptionAvailable.mockResolvedValue(true)
      mockedCryptoService.getCryptoStatus.mockResolvedValue({
        crossSigningReady: true,
        keyBackupEnabled: true
      })
      return { forceDiscardSession, on, off }
    }

    it('bootstrap 初始化验证服务并监听成员事件，非本人 leave 触发 forceDiscardSession', async () => {
      const { forceDiscardSession, on } = createRotationClient()

      await matrixE2EEBootstrapService.bootstrapE2EE()

      expect(hoisted.verification.initialize).toHaveBeenCalled()
      const entry = (on.mock.calls as unknown[][]).find((call) => call[0] === RoomMemberEvent.Membership)
      expect(entry).toBeTruthy()
      const handler = entry?.[1] as (event: unknown) => void

      handler({
        getContent: () => ({ membership: 'leave' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      expect(forceDiscardSession).toHaveBeenCalledWith('!room:matrix.org')

      forceDiscardSession.mockClear()
      handler({
        getContent: () => ({ membership: 'ban' }),
        getStateKey: () => '@charlie:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      expect(forceDiscardSession).toHaveBeenCalledWith('!room:matrix.org')

      forceDiscardSession.mockClear()
      handler({
        getContent: () => ({ membership: 'leave' }),
        getStateKey: () => '@alice:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      handler({
        getContent: () => ({ membership: 'join' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      expect(forceDiscardSession).not.toHaveBeenCalled()
    })

    it('重复 bootstrap 不重复注册监听，reset 时解绑并重置验证服务', async () => {
      const { on, off } = createRotationClient()

      await matrixE2EEBootstrapService.bootstrapE2EE()
      await matrixE2EEBootstrapService.bootstrapE2EE()

      const membershipRegistrations = (on.mock.calls as unknown[][]).filter(
        (call) => call[0] === RoomMemberEvent.Membership
      )
      expect(membershipRegistrations).toHaveLength(1)

      hoisted.verification.reset.mockClear()
      matrixE2EEBootstrapService.reset()

      expect(hoisted.verification.reset).toHaveBeenCalled()
      expect(off).toHaveBeenCalledWith(RoomMemberEvent.Membership, membershipRegistrations[0][1])
      expect(off).toHaveBeenCalledWith(RoomStateEvent.Members, membershipRegistrations[0][1])
      const rawRegistrations = (on.mock.calls as unknown[][]).filter((call) => call[0] === ClientEvent.Event)
      expect(rawRegistrations).toHaveLength(1)
      expect(off).toHaveBeenCalledWith(ClientEvent.Event, rawRegistrations[0][1])
    })

    it('K-43 SlidingSync 走 RoomStateEvent.Members 时也能触发轮换，同一事件不重复触发', async () => {
      const { forceDiscardSession, on } = createRotationClient()

      await matrixE2EEBootstrapService.bootstrapE2EE()

      const memberEntry = (on.mock.calls as unknown[][]).find((call) => call[0] === RoomStateEvent.Members)
      expect(memberEntry).toBeTruthy()
      const membershipEntry = (on.mock.calls as unknown[][]).find((call) => call[0] === RoomMemberEvent.Membership)
      const memberHandler = memberEntry?.[1] as (event: unknown) => void
      const membershipHandler = membershipEntry?.[1] as (event: unknown) => void

      const leaveEvent = {
        getId: () => '$leave-event',
        getContent: () => ({ membership: 'leave' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      }
      memberHandler(leaveEvent)
      membershipHandler(leaveEvent)
      expect(forceDiscardSession).toHaveBeenCalledTimes(1)
      expect(forceDiscardSession).toHaveBeenCalledWith('!room:matrix.org')

      forceDiscardSession.mockClear()
      memberHandler({
        getId: () => '$self-leave',
        getContent: () => ({ membership: 'leave' }),
        getStateKey: () => '@alice:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      memberHandler({
        getId: () => '$join-event',
        getContent: () => ({ membership: 'join' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      expect(forceDiscardSession).not.toHaveBeenCalled()
    })

    it('原始事件通道兜底：仅收到 ClientEvent.Event 的成员 leave 也触发轮换且与状态通道去重', async () => {
      const { forceDiscardSession, on } = createRotationClient()

      await matrixE2EEBootstrapService.bootstrapE2EE()

      const rawEntry = (on.mock.calls as unknown[][]).find((call) => call[0] === ClientEvent.Event)
      expect(rawEntry).toBeTruthy()
      const rawHandler = rawEntry?.[1] as (event: unknown) => void

      const leaveEvent = {
        getType: () => 'm.room.member',
        getId: () => '$raw-leave',
        getContent: () => ({ membership: 'leave' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      }
      rawHandler(leaveEvent)
      expect(forceDiscardSession).toHaveBeenCalledTimes(1)
      expect(forceDiscardSession).toHaveBeenCalledWith('!room:matrix.org')

      const memberEntry = (on.mock.calls as unknown[][]).find((call) => call[0] === RoomStateEvent.Members)
      const memberHandler = memberEntry?.[1] as (event: unknown) => void
      memberHandler(leaveEvent)
      expect(forceDiscardSession).toHaveBeenCalledTimes(1)

      forceDiscardSession.mockClear()
      rawHandler({
        getType: () => 'm.room.message',
        getId: () => '$message',
        getContent: () => ({ membership: 'leave' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      rawHandler({
        getType: () => 'm.room.member',
        getId: () => '$raw-join',
        getContent: () => ({ membership: 'join' }),
        getStateKey: () => '@bob:matrix.org',
        getRoomId: () => '!room:matrix.org'
      })
      expect(forceDiscardSession).not.toHaveBeenCalled()
    })
  })
})
