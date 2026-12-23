import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendWithRetry } from '../messageSendRetry'

describe('sendWithRetry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('单次尝试超时后按退避重试，最终抛出超时错误而不是永久挂起', async () => {
    vi.useFakeTimers()
    const sendFn = vi.fn(() => new Promise<never>(() => {}))
    const pending = sendWithRetry(sendFn, '发送消息')
    const assertion = expect(pending).rejects.toThrow('发送消息 timed out after 15000ms')

    await vi.advanceTimersByTimeAsync(60000)
    await assertion
    expect(sendFn).toHaveBeenCalledTimes(3)
  })

  it('重试后可成功返回结果', async () => {
    vi.useFakeTimers()
    const sendFn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce('event-id')
    const pending = sendWithRetry(sendFn, '发送消息')

    await vi.advanceTimersByTimeAsync(2000)
    await expect(pending).resolves.toBe('event-id')
    expect(sendFn).toHaveBeenCalledTimes(2)
  })
})
