import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  armCrossSigningLoginPassword,
  clearCrossSigningLoginPassword,
  takeCrossSigningLoginPassword
} from '../crossSigningLoginCredential'

describe('crossSigningLoginCredential', () => {
  afterEach(() => {
    clearCrossSigningLoginPassword()
    vi.useRealTimers()
  })

  it('arm 后的密码只能被消费一次', () => {
    armCrossSigningLoginPassword('secret')
    expect(takeCrossSigningLoginPassword()).toBe('secret')
    expect(takeCrossSigningLoginPassword()).toBeNull()
  })

  it('空密码不会被暂存', () => {
    armCrossSigningLoginPassword('')
    expect(takeCrossSigningLoginPassword()).toBeNull()
  })

  it('超过 TTL 的密码会被丢弃', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'))
    armCrossSigningLoginPassword('secret', 1000)
    vi.advanceTimersByTime(1001)
    expect(takeCrossSigningLoginPassword()).toBeNull()
  })

  it('重复 arm 覆盖旧凭据', () => {
    armCrossSigningLoginPassword('first')
    armCrossSigningLoginPassword('second')
    expect(takeCrossSigningLoginPassword()).toBe('second')
    expect(takeCrossSigningLoginPassword()).toBeNull()
  })

  it('clear 后凭据立即失效', () => {
    armCrossSigningLoginPassword('secret')
    clearCrossSigningLoginPassword()
    expect(takeCrossSigningLoginPassword()).toBeNull()
  })
})
