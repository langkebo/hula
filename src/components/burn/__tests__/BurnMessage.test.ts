import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BurnMessage from '../BurnMessage.vue'

const mocks = vi.hoisted(() => ({
  markMessageRead: vi.fn().mockResolvedValue(true),
  updateMsg: vi.fn(),
  deleteMsg: vi.fn(),
  markEventBurned: vi.fn(),
  getPendingBurnRead: vi.fn((): number | null => null),
  clearPendingBurnRead: vi.fn(),
  purgeLocalDeadline: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/composables/useBurnAfterRead', () => ({
  useBurnAfterRead: () => ({ markMessageRead: mocks.markMessageRead })
}))

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => ({ updateMsg: mocks.updateMsg, deleteMsg: mocks.deleteMsg })
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({ userInfo: { uid: '@me:hs' } })
}))

vi.mock('@/utils/burnedMessages', () => ({
  markEventBurned: mocks.markEventBurned
}))

vi.mock('@/utils/pendingBurnReads', () => ({
  getPendingBurnRead: mocks.getPendingBurnRead,
  clearPendingBurnRead: mocks.clearPendingBurnRead
}))

vi.mock('@/services/matrix/messaging/burnPurge', () => ({
  BURNED_NOTICE_MS: 2500,
  purgeLocalDeadline: mocks.purgeLocalDeadline
}))

/**
 * 防止 happy-dom 的 IntersectionObserver 在挂载时触发阅读回调，
 * 本文件只验证「倒计时结束后的本地焚毁」，阅读触发由别处测试覆盖。
 */
class MockIntersectionObserver {
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
}

function mountBurning(overrides: Record<string, unknown> = {}) {
  return mount(BurnMessage, {
    props: {
      msgId: '$m1',
      eventId: '$e1',
      roomId: '!room:hs',
      senderId: '@peer:hs',
      burnAfterRead: true,
      burnDuration: 1,
      isBurning: true,
      ...overrides
    }
  })
}

describe('BurnMessage 焚毁收尾', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.getPendingBurnRead.mockReturnValue(null)
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('挂载时 isBurning 已为 true 也会自动启动倒计时', async () => {
    const wrapper = mountBurning()

    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.find('.burn-message__overlay').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(2500)

    expect(mocks.markEventBurned).toHaveBeenCalledWith('$e1')
    wrapper.unmount()
  })

  it('倒计时结束后先展示已焚毁遮罩，停留窗口结束才写黑名单并清理', async () => {
    const wrapper = mountBurning()

    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.find('.burn-message__overlay').exists()).toBe(true)
    expect(mocks.markEventBurned).not.toHaveBeenCalled()
    expect(mocks.purgeLocalDeadline).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2500)
    expect(mocks.markEventBurned).toHaveBeenCalledTimes(1)
    expect(mocks.markEventBurned).toHaveBeenCalledWith('$e1')
    expect(mocks.purgeLocalDeadline).toHaveBeenCalledWith('@me:hs', '$e1', '!room:hs', [])
    wrapper.unmount()
  })

  it('eventId 缺失时回落用 msgId 作为黑名单键', async () => {
    const wrapper = mountBurning({ eventId: undefined })

    await vi.advanceTimersByTimeAsync(3500)

    expect(mocks.markEventBurned).toHaveBeenCalledWith('$m1')
    expect(mocks.purgeLocalDeadline).toHaveBeenCalledWith('@me:hs', '$m1', '!room:hs', [])
    wrapper.unmount()
  })

  it('倒计时未结束时不会提前焚毁', async () => {
    const wrapper = mountBurning({ burnDuration: 5 })

    await vi.advanceTimersByTimeAsync(1000)

    expect(mocks.markEventBurned).not.toHaveBeenCalled()
    expect(mocks.deleteMsg).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('已读回执先到、消息后加载时按回执时间补算剩余时长', async () => {
    mocks.getPendingBurnRead.mockReturnValue(Date.now() - 3000)
    const wrapper = mountBurning({ isBurning: false, burnDuration: 5 })

    // 回执距今 3s，存活 5s：挂载后应只剩 2s，而不是从 5s 重新开始。
    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.markEventBurned).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.markEventBurned).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2500)
    expect(mocks.markEventBurned).toHaveBeenCalledWith('$e1')
    expect(mocks.clearPendingBurnRead).toHaveBeenCalledWith('$e1')
    wrapper.unmount()
  })

  it('回执时间已超过存活时长时加载即展示已焚毁并进入清理窗口', async () => {
    mocks.getPendingBurnRead.mockReturnValue(Date.now() - 10_000)
    const wrapper = mountBurning({ isBurning: false, burnDuration: 5 })

    expect(mocks.updateMsg).toHaveBeenCalledWith({ msgId: '$m1', isBurning: true })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.burn-message__overlay').exists()).toBe(true)
    expect(mocks.markEventBurned).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2500)
    expect(mocks.markEventBurned).toHaveBeenCalledWith('$e1')
    expect(mocks.purgeLocalDeadline).toHaveBeenCalledWith('@me:hs', '$e1', '!room:hs', [])
    wrapper.unmount()
  })
})

describe('BurnMessage 虚拟列表复用（D-39）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.getPendingBurnRead.mockReturnValue(null)
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('msgId 切换时清除旧消息的已焚毁遮罩，并立即完成旧消息的 pending finalize', async () => {
    const wrapper = mountBurning({ mediaUrls: ['mxc://old'] })

    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.find('.burn-message__overlay').exists()).toBe(true)

    await wrapper.setProps({
      msgId: '$m2',
      eventId: '$e2',
      isBurning: false,
      isBurned: false,
      burnDuration: 30,
      remainingSeconds: 30,
      mediaUrls: ['mxc://new']
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.burn-message__overlay').exists()).toBe(false)
    expect(wrapper.find('.burn-message').classes()).not.toContain('burn-message--burned')
    // 旧消息仍处于遮罩停留窗口，复用实例时必须立即按旧消息上下文收尾
    expect(mocks.markEventBurned).toHaveBeenCalledWith('$e1')
    expect(mocks.purgeLocalDeadline).toHaveBeenCalledWith('@me:hs', '$e1', '!room:hs', ['mxc://old'])

    await vi.advanceTimersByTimeAsync(2500)
    expect(mocks.markEventBurned).not.toHaveBeenCalledWith('$e2')
    expect(mocks.purgeLocalDeadline).not.toHaveBeenCalledWith('@me:hs', '$e2', '!room:hs', ['mxc://new'])
    wrapper.unmount()
  })

  it('复用实例后新消息按自身燃烧状态与剩余秒数独立倒计时', async () => {
    const wrapper = mountBurning()

    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.find('.burn-message__overlay').exists()).toBe(true)

    await wrapper.setProps({
      msgId: '$m2',
      eventId: '$e2',
      isBurning: true,
      isBurned: false,
      burnDuration: 5,
      remainingSeconds: 5
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.burn-message__overlay').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.markEventBurned).not.toHaveBeenCalledWith('$e2')

    await vi.advanceTimersByTimeAsync(4000)
    expect(wrapper.find('.burn-message__overlay').exists()).toBe(true)
    expect(mocks.markEventBurned).not.toHaveBeenCalledWith('$e2')

    await vi.advanceTimersByTimeAsync(2500)
    expect(mocks.markEventBurned).toHaveBeenCalledWith('$e2')
    expect(mocks.purgeLocalDeadline).toHaveBeenCalledWith('@me:hs', '$e2', '!room:hs', [])
    wrapper.unmount()
  })
})
