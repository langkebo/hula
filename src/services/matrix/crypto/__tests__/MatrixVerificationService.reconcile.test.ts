import type { MatrixClient } from 'matrix-js-sdk'
import { CryptoEvent, VerificationPhase } from 'matrix-js-sdk/crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

function makeSdkRequest(transactionId: string, phase = VerificationPhase.Requested) {
  return {
    transactionId,
    otherUserId: '@alice:example.com',
    otherDeviceId: 'ALICE_PHONE',
    methods: ['m.sas.v1'],
    phase,
    on: vi.fn(),
    off: vi.fn()
  }
}

describe('VerificationService 进行中请求启动对账', () => {
  let service: VerificationService
  let mockClient: Partial<MatrixClient>
  let inProgressRequests: ReturnType<typeof makeSdkRequest>[]
  let receivedHandler: ((request: unknown) => void) | undefined

  beforeEach(() => {
    service = new VerificationService()
    inProgressRequests = []
    receivedHandler = undefined
    logSpy.info.mockClear()
    logSpy.warn.mockClear()

    const on = vi.fn((event: unknown, handler: unknown) => {
      if (event === CryptoEvent.VerificationRequestReceived) {
        receivedHandler = handler as (request: unknown) => void
      }
      return {} as MatrixClient
    })

    mockClient = {
      getCrypto: vi.fn(
        () =>
          ({
            getVerificationRequestsToDeviceInProgress: vi.fn(() => inProgressRequests)
          }) as never
      ),
      on,
      off: vi.fn(),
      getUserId: vi.fn(() => '@alice:example.com'),
      getDeviceId: vi.fn(() => 'CURRENT_DEVICE')
    }

    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(mockClient as MatrixClient)
  })

  it('冷启动 initialize 时恢复 SDK 中仍在进行中的验证请求', () => {
    inProgressRequests = [makeSdkRequest('txn-cold')]

    service.initialize()

    return expect(service.getPendingVerifications()).resolves.toEqual([
      expect.objectContaining({ transactionId: 'txn-cold', userId: '@alice:example.com', deviceId: 'ALICE_PHONE' })
    ])
  })

  it('弹窗打开读取待处理请求前先对账，冷启动未 initialize 也可恢复', async () => {
    inProgressRequests = [makeSdkRequest('txn-open')]

    const pending = await service.getPendingVerifications()

    expect(pending).toHaveLength(1)
    expect(pending[0]?.transactionId).toBe('txn-open')
  })

  it('已通过事件登记的请求不会被对账重复注册', async () => {
    service.initialize()
    const existing = makeSdkRequest('txn-dup')
    const another = makeSdkRequest('txn-new')
    receivedHandler?.(existing)
    inProgressRequests = [existing, another]

    const pending = await service.getPendingVerifications()

    expect(pending.map((item) => item.transactionId).sort()).toEqual(['txn-dup', 'txn-new'])
    // 现有请求只登记过一次（事件路径），对账不应再次绑定 change 监听
    expect(existing.on).toHaveBeenCalledTimes(1)
    expect(another.on).toHaveBeenCalledTimes(1)
  })

  it('重复对账不会重复登记同一事务', async () => {
    inProgressRequests = [makeSdkRequest('txn-once')]
    service.initialize()

    await service.getPendingVerifications()
    await service.getPendingVerifications()

    const pending = await service.getPendingVerifications()
    expect(pending).toHaveLength(1)
    expect(inProgressRequests[0]?.on).toHaveBeenCalledTimes(1)
  })

  it('跳过已进入终态的请求', async () => {
    service.initialize()
    inProgressRequests = [
      makeSdkRequest('txn-done', VerificationPhase.Done),
      makeSdkRequest('txn-cancelled', VerificationPhase.Cancelled),
      makeSdkRequest('txn-active')
    ]

    const pending = await service.getPendingVerifications()

    expect(pending.map((item) => item.transactionId)).toEqual(['txn-active'])
  })

  it('crypto 不可用或查询抛错时安全降级不抛出', async () => {
    mockClient.getCrypto = vi.fn(() => undefined as never)
    service.initialize()
    await expect(service.getPendingVerifications()).resolves.toEqual([])

    mockClient.getCrypto = vi.fn(
      () =>
        ({
          getVerificationRequestsToDeviceInProgress: vi.fn(() => {
            throw new Error('store broken')
          })
        }) as never
    )
    service.initialize()
    await expect(service.getPendingVerifications()).resolves.toEqual([])
  })
})
