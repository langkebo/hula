import type { MatrixClient } from 'matrix-js-sdk'
import { CryptoEvent, VerificationPhase } from 'matrix-js-sdk/crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 使用 vi.hoisted 创建 logSpy，使其在模块加载（vi.mock 工厂执行）时即可用
const logSpy = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  child: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => logSpy
}))

import { matrixClientService } from '../../MatrixClientService'
import { VerificationService } from '../MatrixVerificationService'

/**
 * SDK VerificationRequest 的真身形状（仅取本服务实际使用的成员）。
 *
 * 注意：不接受 `verificationRequests` 这类幻影成员——它在本仓的
 * vendored matrix-js-sdk 中并不存在，服务改为在自己的注册表中登记真身对象。
 */
interface FakeVerifier {
  getShowSasCallbacks: ReturnType<typeof vi.fn>
  verify: ReturnType<typeof vi.fn>
}

interface FakeSdkRequest {
  transactionId: string
  /** SDK 对端用户字段名为 otherUserId（不是 userId） */
  otherUserId: string
  /** SDK 对端设备字段名为 otherDeviceId（不是 deviceId） */
  otherDeviceId: string
  methods: string[]
  phase: VerificationPhase
  initiatedByMe: boolean
  accept: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  otherPartySupportsMethod: ReturnType<typeof vi.fn>
  startVerification: ReturnType<typeof vi.fn>
  verifier: FakeVerifier | undefined
  /** 登记在 fake 上的 Change 处理器，测试用 emitChange 触发 */
  changeHandlers: Array<() => void>
  on: ReturnType<typeof vi.fn>
  off: ReturnType<typeof vi.fn>
}

function makeSdkRequest(overrides: Partial<FakeSdkRequest> = {}): FakeSdkRequest {
  const changeHandlers: Array<() => void> = []
  const request: FakeSdkRequest = {
    transactionId: 'txn-1',
    otherUserId: '@user:example.com',
    otherDeviceId: 'DEVICE123',
    methods: ['m.sas.v1'],
    phase: VerificationPhase.Requested,
    initiatedByMe: false,
    accept: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    otherPartySupportsMethod: vi.fn(() => true),
    startVerification: vi.fn(),
    verifier: undefined,
    changeHandlers,
    on: vi.fn((_event: string, handler: () => void) => {
      changeHandlers.push(handler)
    }),
    off: vi.fn((_event: string, handler: () => void) => {
      const index = changeHandlers.indexOf(handler)
      if (index >= 0) changeHandlers.splice(index, 1)
    }),
    ...overrides
  }
  return request
}

function emitChange(request: FakeSdkRequest): void {
  for (const handler of [...request.changeHandlers]) handler()
}

describe('MatrixVerificationService', () => {
  let service: VerificationService
  let mockClient: Partial<MatrixClient>
  let mockCrypto: {
    requestDeviceVerification: ReturnType<typeof vi.fn>
    getDeviceVerificationStatus: ReturnType<typeof vi.fn>
    isCrossSigningReadyLocally: ReturnType<typeof vi.fn>
  }
  let receivedHandler: ((request: FakeSdkRequest) => void) | undefined

  beforeEach(() => {
    service = new VerificationService()
    receivedHandler = undefined

    mockCrypto = {
      requestDeviceVerification: vi.fn(),
      getDeviceVerificationStatus: vi.fn(),
      isCrossSigningReadyLocally: vi.fn().mockResolvedValue(true)
    }

    mockClient = {
      getCrypto: vi.fn(() => mockCrypto as unknown as ReturnType<MatrixClient['getCrypto']>),
      getUserId: vi.fn(() => '@test:example.com'),
      getDeviceId: vi.fn(() => 'TEST_DEVICE')
    }

    // on/off 用宽签名 stub：本测试只关心服务是否订阅了 CryptoEvent.VerificationRequestReceived
    const onStub = vi.fn((event: string, handler: (request: FakeSdkRequest) => void) => {
      if (event === CryptoEvent.VerificationRequestReceived) {
        receivedHandler = handler
      }
    })
    mockClient.on = onStub as unknown as MatrixClient['on']
    mockClient.off = vi.fn() as unknown as MatrixClient['off']

    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(mockClient as MatrixClient)
    service.initialize()

    // 重置 logSpy 调用记录，避免用例间相互污染
    logSpy.info.mockClear()
    logSpy.error.mockClear()
    logSpy.warn.mockClear()
    logSpy.debug.mockClear()
  })

  describe('startSasVerification', () => {
    it('应该在未调用 initialize 时回退到 matrixClientService 并补绑监听', async () => {
      const bare = new VerificationService()
      mockCrypto.requestDeviceVerification.mockResolvedValue(makeSdkRequest({ transactionId: 'fallback-transaction' }))

      const result = await bare.startSasVerification('@user:example.com', 'DEVICE123')

      expect(result).toBe('fallback-transaction')
      expect(matrixClientService.getClient).toHaveBeenCalled()
      expect(mockClient.on).toHaveBeenCalled()
    })

    it('应该成功开始 SAS 验证', async () => {
      mockCrypto.requestDeviceVerification.mockResolvedValue(makeSdkRequest({ transactionId: 'test-transaction-123' }))

      const result = await service.startSasVerification('@user:example.com', 'DEVICE123')

      expect(result).toBe('test-transaction-123')
      expect(mockCrypto.requestDeviceVerification).toHaveBeenCalledWith('@user:example.com', 'DEVICE123')
    })

    it('应该在加密未启用时抛出错误', async () => {
      mockClient.getCrypto = vi.fn(() => undefined)

      await expect(service.startSasVerification('@user:example.com', 'DEVICE123')).rejects.toThrow('加密未启用')
    })

    it('本机交叉签名私钥未就绪时应尽早失败，而不是发起请求', async () => {
      mockCrypto.isCrossSigningReadyLocally.mockResolvedValueOnce(false)

      await expect(service.startSasVerification('@user:example.com', 'DEVICE123')).rejects.toThrow(
        /交叉签名私钥尚未在本机就绪/
      )
      expect(mockCrypto.requestDeviceVerification).not.toHaveBeenCalled()
    })

    it('验证本人其他设备时不要求本机交叉签名私钥就绪', async () => {
      mockCrypto.isCrossSigningReadyLocally.mockResolvedValue(false)
      mockCrypto.requestDeviceVerification.mockResolvedValue(makeSdkRequest({ transactionId: 'self-device-txn' }))

      const result = await service.startSasVerification('@test:example.com', 'DEVICE123')

      expect(result).toBe('self-device-txn')
      expect(mockCrypto.isCrossSigningReadyLocally).not.toHaveBeenCalled()
      expect(mockCrypto.requestDeviceVerification).toHaveBeenCalledWith('@test:example.com', 'DEVICE123')
    })

    it('应该处理验证请求失败', async () => {
      mockCrypto.requestDeviceVerification.mockRejectedValue(new Error('Network error'))

      await expect(service.startSasVerification('@user:example.com', 'DEVICE123')).rejects.toThrow('Network error')
    })
  })

  describe('verification actions', () => {
    it('应该接受已有的验证请求，而不是重新发起事务', async () => {
      const request = makeSdkRequest()
      receivedHandler?.(request)

      await expect(service.acceptVerification('txn-1')).resolves.toBeUndefined()
      expect(request.accept).toHaveBeenCalledTimes(1)
      expect(mockCrypto.requestDeviceVerification).not.toHaveBeenCalled()
    })

    it('接受本人其他设备的验证请求时不要求本机交叉签名私钥就绪', async () => {
      mockCrypto.isCrossSigningReadyLocally.mockResolvedValue(false)
      const request = makeSdkRequest({ transactionId: 'txn-self', otherUserId: '@test:example.com' })
      receivedHandler?.(request)

      await expect(service.acceptVerification('txn-self')).resolves.toBeUndefined()
      expect(request.accept).toHaveBeenCalledTimes(1)
      expect(mockCrypto.isCrossSigningReadyLocally).not.toHaveBeenCalled()
    })

    it('接受其他用户的验证请求时本机交叉签名私钥未就绪应尽早失败', async () => {
      mockCrypto.isCrossSigningReadyLocally.mockResolvedValue(false)
      const request = makeSdkRequest({ transactionId: 'txn-other', otherUserId: '@user:example.com' })
      receivedHandler?.(request)

      await expect(service.acceptVerification('txn-other')).rejects.toThrow(/交叉签名私钥尚未在本机就绪/)
      expect(request.accept).not.toHaveBeenCalled()
    })

    it('应该在找不到现有验证请求时抛错，而不是重新发起验证', async () => {
      await expect(service.acceptVerification('txn-2')).rejects.toThrow('txn-2')
      expect(mockCrypto.requestDeviceVerification).not.toHaveBeenCalled()
    })

    it('应该确认 SAS 并调用 ShowSas 回调的 confirm', async () => {
      const confirm = vi.fn(async () => undefined)
      const request = makeSdkRequest({
        transactionId: 'txn-3',
        phase: VerificationPhase.Started,
        verifier: {
          getShowSasCallbacks: vi.fn(() => ({
            sas: { emoji: [['🐶', 'Dog']] },
            confirm,
            mismatch: vi.fn(),
            cancel: vi.fn()
          })),
          verify: vi.fn(async () => undefined)
        }
      })
      receivedHandler?.(request)

      await expect(service.confirmSas('txn-3')).resolves.toBeUndefined()
      expect(confirm).toHaveBeenCalledTimes(1)
    })

    it('应该在取消现有验证时清理注册表', async () => {
      const request = makeSdkRequest({ transactionId: 'txn-4' })
      receivedHandler?.(request)

      await expect(service.cancelVerification('txn-4', 'user_cancelled')).resolves.toBeUndefined()
      expect(request.cancel).toHaveBeenCalledWith()

      // 已注销：再次操作必须报「未找到」
      await expect(service.acceptVerification('txn-4')).rejects.toThrow(/was not found/)
    })

    it('SDK .10 校验下取消不向 cancel() 传自定义 reason', async () => {
      const cancel = vi.fn(async (params?: { code?: string; reason?: string }) => {
        if (params?.reason !== undefined && params.reason !== 'User declined') {
          throw new Error('ValidationError: only supports the default cancellation')
        }
      })
      const request = makeSdkRequest({ transactionId: 'txn-custom-reason', cancel })
      receivedHandler?.(request)

      await expect(service.cancelVerification('txn-custom-reason', 'component_unmounted')).resolves.toBeUndefined()
      expect(cancel).toHaveBeenCalledWith()
      await expect(service.acceptVerification('txn-custom-reason')).rejects.toThrow(/was not found/)
    })

    it('远端取消进入 Cancelled 时通知终态订阅并以 cancelled 清理事务', async () => {
      const request = makeSdkRequest({ transactionId: 'txn-remote-cancel', phase: VerificationPhase.Started })
      receivedHandler?.(request)
      const listener = vi.fn()
      service.subscribeTransactionTerminal('txn-remote-cancel', listener)

      request.phase = VerificationPhase.Cancelled
      emitChange(request)

      expect(listener).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenCalledWith({ transactionId: 'txn-remote-cancel', state: 'cancelled' })
      await expect(service.acceptVerification('txn-remote-cancel')).rejects.toThrow(/was not found/)
    })

    it('远端完成进入 Done 时通知终态订阅为 done', async () => {
      const request = makeSdkRequest({ transactionId: 'txn-remote-done', phase: VerificationPhase.Started })
      receivedHandler?.(request)
      const listener = vi.fn()
      service.subscribeTransactionTerminal('txn-remote-done', listener)

      request.phase = VerificationPhase.Done
      emitChange(request)

      expect(listener).toHaveBeenCalledWith({ transactionId: 'txn-remote-done', state: 'done' })
    })

    it('取消不存在的事务按幂等成功处理，不抛 request not found', async () => {
      const listener = vi.fn()
      service.subscribeTransactionTerminal('txn-missing', listener)

      await expect(service.cancelVerification('txn-missing', 'user_cancelled')).resolves.toBeUndefined()
      expect(listener).toHaveBeenCalledWith({ transactionId: 'txn-missing', state: 'cancelled' })
    })

    it('SDK 取消报 request not found 时按幂等成功处理并注销事务', async () => {
      const request = makeSdkRequest({
        transactionId: 'txn-gone',
        cancel: vi.fn(async () => {
          throw new Error('Cannot cancel: verification request txn-gone was not found')
        })
      })
      receivedHandler?.(request)
      const listener = vi.fn()
      service.subscribeTransactionTerminal('txn-gone', listener)

      await expect(service.cancelVerification('txn-gone', 'user_cancelled')).resolves.toBeUndefined()
      expect(listener).toHaveBeenCalledWith({ transactionId: 'txn-gone', state: 'cancelled' })
      await expect(service.acceptVerification('txn-gone')).rejects.toThrow(/was not found/)
    })
  })

  describe('SAS 自动驱动（D10）', () => {
    it('进入 Started 后自动对 verifier 调用 verify()，且幂等只调一次', async () => {
      const verify = vi.fn(async () => undefined)
      const request = makeSdkRequest({
        transactionId: 'txn-drive',
        phase: VerificationPhase.Started,
        verifier: { getShowSasCallbacks: vi.fn(() => null), verify }
      })
      receivedHandler?.(request)

      emitChange(request)
      emitChange(request)
      await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1))
    })

    it('本端发起且对端接受后自动 startVerification(m.sas.v1) 并 verify()', async () => {
      const verify = vi.fn(async () => undefined)
      const verifier = { getShowSasCallbacks: vi.fn(() => null), verify }
      const request = makeSdkRequest({
        transactionId: 'txn-ready',
        phase: VerificationPhase.Ready,
        initiatedByMe: true,
        // 本端 mock 设备 ID 为 TEST_DEVICE；对端 ID 字典序更大 => 本端为主启动侧
        otherDeviceId: 'ZZZ_DEVICE',
        startVerification: vi.fn(async () => verifier)
      })
      receivedHandler?.(request)

      emitChange(request)

      await vi.waitFor(() => {
        expect(request.startVerification).toHaveBeenCalledWith('m.sas.v1')
        expect(verify).toHaveBeenCalled()
      })
    })

    it('非主启动侧（设备 ID 字典序更大）不在 Ready 立即启动，宽限期后兜底接管 SAS', async () => {
      vi.useFakeTimers()
      try {
        const verify = vi.fn(async () => undefined)
        const verifier = { getShowSasCallbacks: vi.fn(() => null), verify }
        const request = makeSdkRequest({
          transactionId: 'txn-peer',
          phase: VerificationPhase.Ready,
          initiatedByMe: false,
          startVerification: vi.fn(async () => verifier)
        })
        receivedHandler?.(request)

        emitChange(request)
        await vi.advanceTimersByTimeAsync(1000)
        expect(request.startVerification).not.toHaveBeenCalled()

        await vi.advanceTimersByTimeAsync(5000)
        expect(request.startVerification).toHaveBeenCalledWith('m.sas.v1')
        expect(verify).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('非主启动侧在宽限期内收到对端 start（进入 Started）后清理兜底定时器，不再自行启动', async () => {
      vi.useFakeTimers()
      try {
        const verify = vi.fn(async () => undefined)
        const request = makeSdkRequest({
          transactionId: 'txn-peer-started',
          phase: VerificationPhase.Ready,
          initiatedByMe: false,
          startVerification: vi.fn()
        })
        receivedHandler?.(request)

        emitChange(request)
        await vi.advanceTimersByTimeAsync(1000)

        request.phase = VerificationPhase.Started
        request.verifier = { getShowSasCallbacks: vi.fn(() => null), verify }
        emitChange(request)
        await vi.advanceTimersByTimeAsync(10000)

        expect(request.startVerification).not.toHaveBeenCalled()
        expect(verify).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('对端设备未知时不启动 SAS（SDK 会抛 other device is unknown）', async () => {
      const request = makeSdkRequest({
        transactionId: 'txn-unknown-device',
        phase: VerificationPhase.Ready,
        initiatedByMe: true,
        otherDeviceId: '',
        startVerification: vi.fn()
      })
      receivedHandler?.(request)

      emitChange(request)

      expect(request.startVerification).not.toHaveBeenCalled()
    })
  })

  describe('事务清理（D11）', () => {
    it('终态事务不再出现在待处理列表', async () => {
      const request = makeSdkRequest({ transactionId: 'txn-old' })
      receivedHandler?.(request)

      request.phase = VerificationPhase.Done
      emitChange(request)

      await expect(service.getPendingVerifications()).resolves.toEqual([])
      await expect(service.acceptVerification('txn-old')).rejects.toThrow(/was not found/)
    })

    it('待处理列表按时间倒序，避免「取第一条」命中旧事务', async () => {
      const older = makeSdkRequest({ transactionId: 'txn-a', otherDeviceId: 'DEVICE_A' })
      receivedHandler?.(older)
      await new Promise((resolve) => setTimeout(resolve, 2))
      const newer = makeSdkRequest({ transactionId: 'txn-b', otherDeviceId: 'DEVICE_B' })
      receivedHandler?.(newer)

      const pending = await service.getPendingVerifications()

      expect(pending.map((item) => item.transactionId)).toEqual(['txn-b', 'txn-a'])
    })

    it('reset() 丢弃全部事务（登出后旧事务不可再操作）', async () => {
      const request = makeSdkRequest({ transactionId: 'txn-reset' })
      receivedHandler?.(request)

      service.reset()

      await expect(service.getPendingVerifications()).resolves.toEqual([])
      await expect(service.acceptVerification('txn-reset')).rejects.toThrow(/was not found/)
      expect(request.off).toHaveBeenCalled()
    })
  })

  describe('isDeviceVerified', () => {
    it('应该返回设备验证状态', async () => {
      mockCrypto.getDeviceVerificationStatus.mockResolvedValue({
        isVerified: vi.fn(() => true)
      })

      const result = await service.isDeviceVerified('@user:example.com', 'DEVICE123')

      expect(result).toBe(true)
      expect(mockCrypto.getDeviceVerificationStatus).toHaveBeenCalledWith('@user:example.com', 'DEVICE123')
    })

    it('应该在加密未启用时返回 false', async () => {
      mockClient.getCrypto = vi.fn(() => undefined)

      const result = await service.isDeviceVerified('@user:example.com', 'DEVICE123')

      expect(result).toBe(false)
    })

    it('应该在获取状态失败时返回 false', async () => {
      mockCrypto.getDeviceVerificationStatus.mockRejectedValue(new Error('Failed'))

      const result = await service.isDeviceVerified('@user:example.com', 'DEVICE123')

      expect(result).toBe(false)
    })
  })

  describe('getPendingVerifications', () => {
    it('应该在没有缓存请求时返回空数组', async () => {
      const result = await service.getPendingVerifications()

      expect(result).toEqual([])
    })

    it('应该返回已登记的待处理验证请求', async () => {
      receivedHandler?.(
        makeSdkRequest({
          transactionId: 'pending-transaction',
          otherUserId: '@user:example.com',
          otherDeviceId: 'DEVICE123',
          methods: ['m.sas.v1']
        })
      )

      const result = await service.getPendingVerifications()

      // 视图把 SDK 的 otherUserId/otherDeviceId 归一化为 userId/deviceId
      expect(result).toEqual([
        expect.objectContaining({
          transactionId: 'pending-transaction',
          userId: '@user:example.com',
          deviceId: 'DEVICE123',
          methods: ['m.sas.v1']
        })
      ])
    })
  })

  describe('getCurrentUserId / getCurrentDeviceId 错误吞没', () => {
    it('getCurrentUserId 在获取客户端失败时应返回 null 并记录 error 日志', () => {
      vi.mocked(matrixClientService.getClient).mockImplementation(() => {
        throw new Error('client not initialized')
      })

      const result = service.getCurrentUserId()

      expect(result).toBeNull()
      expect(logSpy.error).toHaveBeenCalledTimes(1)
    })

    it('getCurrentDeviceId 在获取客户端失败时应返回 null 并记录 error 日志', () => {
      vi.mocked(matrixClientService.getClient).mockImplementation(() => {
        throw new Error('client not initialized')
      })

      const result = service.getCurrentDeviceId()

      expect(result).toBeNull()
      expect(logSpy.error).toHaveBeenCalledTimes(1)
    })
  })
})
