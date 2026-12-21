import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
vi.mock('@/composables/common/useActionFeedback', () => ({ useActionFeedback: () => ({ showFeedback: vi.fn() }) }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn() })
}))

const svc = vi.hoisted(() => ({
  acceptVerification: vi.fn(),
  getSasView: vi.fn(),
  waitForSasView: vi.fn(),
  confirmSas: vi.fn(),
  waitForDeviceVerified: vi.fn(),
  mismatchSas: vi.fn(),
  cancelVerification: vi.fn(),
  getPendingVerifications: vi.fn(),
  startSasVerification: vi.fn(),
  startSasVerificationWithCurrentUser: vi.fn(),
  getCurrentUserId: vi.fn(),
  subscribeTransactionTerminal: vi.fn()
}))

vi.mock('@/services/matrix/crypto/MatrixVerificationService', () => ({
  matrixVerificationService: svc
}))

import { useDeviceVerifyFlow } from '../useDeviceVerifyFlow'

/**
 * 安全回归：SAS 必须真实取自 SDK 并呈现给用户。
 *
 * 历史缺陷（V5）：`emojis` 被声明并重置为 []，但**从未赋值**——没有任何地方订阅
 * SDK 的 ShowSas 回调。移动端因此渲染一个空的 4x4 网格并要求用户点击"匹配"，
 * 用户确认了一个从未展示过的短认证字符串，形成假的安全信号。
 */

describe('useDeviceVerifyFlow SAS 生命周期', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    svc.acceptVerification.mockResolvedValue(undefined)
    svc.confirmSas.mockResolvedValue(undefined)
    svc.waitForDeviceVerified.mockResolvedValue(true)
    svc.mismatchSas.mockResolvedValue(undefined)
    svc.cancelVerification.mockResolvedValue(undefined)
    svc.getPendingVerifications.mockResolvedValue([])
    svc.subscribeTransactionTerminal = vi.fn(() => () => {})
  })

  it('接受验证请求后载入可展示的 SAS（emoji + decimal）', async () => {
    svc.waitForSasView.mockResolvedValue({
      emoji: [
        ['🐶', 'Dog'],
        ['🐱', 'Cat']
      ],
      decimal: [1234, 5678, 9012]
    })

    const flow = useDeviceVerifyFlow()
    await flow.acceptVerification('txn-1')

    expect(svc.waitForSasView.mock.calls[0][0]).toBe('txn-1')
    expect(flow.emojis.value).toHaveLength(2)
    // MobileDeviceVerifyDialog 读取的是 description 字段
    expect(flow.emojis.value[0]).toEqual({ emoji: '🐶', description: 'Dog' })
    expect(flow.sasDecimal.value).toEqual([1234, 5678, 9012])
  })

  it('SDK 无 SAS 可展示时进入失败态，不得让用户确认空白 SAS', async () => {
    svc.waitForSasView.mockRejectedValue(new Error('no SAS yet'))

    const flow = useDeviceVerifyFlow()
    const ok = await flow.acceptVerification('txn-1')

    expect(ok).toBe(false)
    expect(flow.step.value).toBe('failed')
    expect(flow.emojis.value).toEqual([])
    expect(flow.errorMessage.value).toBe('verification.errors.sas_failed')
    expect(flow.canRetry.value).toBe(true)
  })

  it('SAS 载入失败后可按原事务重试成功（K4）', async () => {
    svc.waitForSasView.mockRejectedValueOnce(new Error('network timeout'))
    const flow = useDeviceVerifyFlow()
    const ok = await flow.acceptVerification('txn-retry')

    expect(ok).toBe(false)
    expect(flow.step.value).toBe('failed')
    expect(flow.errorMessage.value).toBe('verification.errors.sas_failed')

    svc.waitForSasView.mockResolvedValueOnce({ emoji: [['🐶', 'Dog']], decimal: null }) // fixture-literal-ok: 内部验证服务视图桩，非后端响应
    const retried = await flow.retry()

    expect(retried).toBe(true)
    expect(flow.step.value).toBe('showKey')
    expect(flow.errorMessage.value).toBeNull()
    expect(flow.canRetry.value).toBe(false)
    expect(flow.emojis.value).toEqual([{ emoji: '🐶', description: 'Dog' }])
    expect(svc.waitForSasView).toHaveBeenLastCalledWith('txn-retry', expect.anything())
  })

  it('接受请求失败后重试会重新调用 acceptVerification（K4）', async () => {
    svc.acceptVerification.mockRejectedValueOnce(new Error('offline'))
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })
    const flow = useDeviceVerifyFlow()

    expect(await flow.acceptVerification('txn-accept')).toBe(false)
    expect(flow.step.value).toBe('failed')
    expect(flow.errorMessage.value).toBe('verification.errors.accept_failed')
    expect(flow.canRetry.value).toBe(true)

    expect(await flow.retry()).toBe(true)
    expect(svc.acceptVerification).toHaveBeenCalledTimes(2)
    expect(flow.step.value).toBe('showKey')
    expect(flow.errorMessage.value).toBeNull()
  })

  it('确认失败后重试沿用原判定并完成验证（K4）', async () => {
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })
    svc.confirmSas.mockRejectedValueOnce(new Error('offline'))
    const flow = useDeviceVerifyFlow({ userId: '@alice:example.org', deviceId: 'DEV_A' })

    await flow.acceptVerification('txn-confirm')
    expect(await flow.confirmSas(true)).toBe(false)
    expect(flow.step.value).toBe('failed')
    expect(flow.errorMessage.value).toBe('verification.errors.confirm_failed')
    expect(flow.canRetry.value).toBe(true)

    expect(await flow.retry()).toBe(true)
    expect(svc.confirmSas).toHaveBeenCalledTimes(2)
    expect(flow.step.value).toBe('success')
    expect(flow.errorMessage.value).toBeNull()
  })

  it('用户判定不匹配时走 mismatchSas（发送 m.mismatched_sas），而非普通取消', async () => {
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })

    const flow = useDeviceVerifyFlow()
    await flow.acceptVerification('txn-1')
    await flow.confirmSas(false)

    expect(svc.mismatchSas).toHaveBeenCalledWith('txn-1')
    expect(flow.step.value).toBe('rejected')
  })

  it('用户确认匹配且设备确实已验证时进入成功态', async () => {
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })
    svc.waitForDeviceVerified.mockResolvedValue(true)

    const flow = useDeviceVerifyFlow({ userId: '@alice:example.org', deviceId: 'DEV_A' })
    await flow.acceptVerification('txn-1')
    const ok = await flow.confirmSas(true)

    expect(svc.confirmSas).toHaveBeenCalledWith('txn-1')
    // 判据必须是 crypto store 的真实状态，而不是「confirm 没抛错」
    expect(svc.waitForDeviceVerified).toHaveBeenCalledWith('@alice:example.org', 'DEV_A', expect.anything())
    expect(ok).toBe(true)
    expect(flow.step.value).toBe('success')
  })

  /**
   * P0-③ 回归：本端 confirm 只发送自己的 MAC，协议可能还没收尾。
   * 对端尚未确认（或点了「不匹配」）时设备仍未 verified —— 此时必须显示「等待对方确认」，
   * 绝不能给出「验证成功」这个假安全信号。
   */
  it('确认后设备仍未 verified 时进入等待态，不得宣称成功', async () => {
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })
    svc.waitForDeviceVerified.mockResolvedValue(false)

    const flow = useDeviceVerifyFlow({ userId: '@alice:example.org', deviceId: 'DEV_A' })
    await flow.acceptVerification('txn-1')
    const ok = await flow.confirmSas(true)

    expect(ok).toBe(false)
    expect(flow.step.value).toBe('awaiting')
    expect(flow.isFinished.value).toBe(true)
  })

  it('远端取消时清空当前事务、进入 cancelled 并刷新待处理列表', async () => {
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })
    let terminalListener: ((event: { transactionId: string; state: 'done' | 'cancelled' }) => void) | undefined
    svc.subscribeTransactionTerminal.mockImplementation(
      (_transactionId: string, listener: (event: { transactionId: string; state: 'done' | 'cancelled' }) => void) => {
        terminalListener = listener
        return vi.fn()
      }
    )

    const flow = useDeviceVerifyFlow()
    await flow.acceptVerification('txn-remote')
    expect(flow.step.value).toBe('showKey')
    expect(flow.currentTransactionId.value).toBe('txn-remote')

    expect(terminalListener).toBeTypeOf('function')
    terminalListener?.({ transactionId: 'txn-remote', state: 'cancelled' })

    expect(flow.step.value).toBe('cancelled')
    expect(flow.currentTransactionId.value).toBeNull()
    expect(flow.errorMessage.value).toBeNull()
    await vi.waitFor(() => expect(svc.getPendingVerifications).toHaveBeenCalled())
  })

  it('本地取消后再次取消按幂等处理，不重复请求 SDK', async () => {
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })

    const flow = useDeviceVerifyFlow()
    await flow.acceptVerification('txn-local')
    await flow.cancelVerification('user_cancelled')

    expect(svc.cancelVerification).toHaveBeenCalledTimes(1)
    expect(svc.cancelVerification).toHaveBeenCalledWith('txn-local', 'user_cancelled')
    expect(flow.step.value).toBe('cancelled')
    expect(flow.currentTransactionId.value).toBeNull()

    await flow.cancelVerification('user_cancelled')
    expect(svc.cancelVerification).toHaveBeenCalledTimes(1)
    expect(flow.step.value).toBe('cancelled')
  })

  it('本账号其它设备经 startSasVerificationWithCurrentUser 发起，跨用户仍走 startSasVerification', async () => {
    svc.getCurrentUserId.mockReturnValue('@alice:example.com')
    svc.startSasVerificationWithCurrentUser.mockResolvedValue('txn-self')
    svc.startSasVerification.mockResolvedValue('txn-other')
    svc.waitForSasView.mockResolvedValue({ emoji: [['🐶', 'Dog']], decimal: null })
    const flow = useDeviceVerifyFlow()

    expect(await flow.startSas('@alice:example.com', 'SELF_LAPTOP')).toBe(true)
    expect(svc.startSasVerificationWithCurrentUser).toHaveBeenCalledWith('SELF_LAPTOP')
    expect(svc.startSasVerification).not.toHaveBeenCalled()
    expect(flow.currentTransactionId.value).toBe('txn-self')

    expect(await flow.startSas('@bob:example.com', 'BOB_PHONE')).toBe(true)
    expect(svc.startSasVerification).toHaveBeenCalledWith('@bob:example.com', 'BOB_PHONE')
  })
})
