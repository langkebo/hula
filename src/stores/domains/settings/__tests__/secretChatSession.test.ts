import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isSecretChatUnlocked,
  lockSecretChatSession,
  onSecretChatLocked,
  resetSecretChatSessionForTest,
  startSecretChatAutoLock,
  stopSecretChatAutoLock,
  touchSecretChatSession,
  unlockSecretChatSession
} from '../secretChatSession'

describe('secretChatSession', () => {
  beforeEach(() => {
    resetSecretChatSessionForTest()
    vi.useFakeTimers()
  })

  afterEach(() => {
    resetSecretChatSessionForTest()
    vi.useRealTimers()
  })

  it('初始为锁定态', () => {
    expect(isSecretChatUnlocked()).toBe(false)
  })

  it('解锁后为上锁态，主动上锁后归零', () => {
    unlockSecretChatSession()
    expect(isSecretChatUnlocked()).toBe(true)

    lockSecretChatSession()
    expect(isSecretChatUnlocked()).toBe(false)
  })

  it('锁定会通知监听方，注销后不再通知', () => {
    const listener = vi.fn()
    const off = onSecretChatLocked(listener)

    unlockSecretChatSession()
    lockSecretChatSession('测试')
    expect(listener).toHaveBeenCalledTimes(1)

    off()
    unlockSecretChatSession()
    lockSecretChatSession('测试')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('已锁定时重复上锁不重复通知', () => {
    const listener = vi.fn()
    onSecretChatLocked(listener)
    lockSecretChatSession()
    lockSecretChatSession()
    expect(listener).not.toHaveBeenCalled()
  })

  it('空闲超时自动上锁', () => {
    unlockSecretChatSession()
    startSecretChatAutoLock(() => 1) // 1 分钟

    // 巡检间隔 30s：推进 2 个间隔 + 超过 1 分钟空闲
    vi.advanceTimersByTime(30_000)
    expect(isSecretChatUnlocked()).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(isSecretChatUnlocked()).toBe(false)

    stopSecretChatAutoLock()
  })

  it('活动会刷新空闲计时', () => {
    unlockSecretChatSession()
    startSecretChatAutoLock(() => 1)

    vi.advanceTimersByTime(45_000)
    touchSecretChatSession()
    vi.advanceTimersByTime(45_000)
    expect(isSecretChatUnlocked()).toBe(true)

    stopSecretChatAutoLock()
  })
})
