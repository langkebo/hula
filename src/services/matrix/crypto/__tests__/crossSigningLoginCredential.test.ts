import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  armCrossSigningLoginPassword,
  buildSessionUiaAuthData,
  clearCrossSigningLoginPassword,
  clearSessionUiaPassword,
  getSessionUiaPassword,
  setSessionUiaPassword,
  takeCrossSigningLoginPassword
} from '../crossSigningLoginCredential'

describe('crossSigningLoginCredential', () => {
  afterEach(() => {
    clearCrossSigningLoginPassword()
    clearSessionUiaPassword()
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

  it('会话级 UIA 密码可重复读取，并构造 m.login.password authData', () => {
    setSessionUiaPassword('session-secret')
    expect(getSessionUiaPassword()).toBe('session-secret')
    expect(getSessionUiaPassword()).toBe('session-secret')
    expect(buildSessionUiaAuthData('@alice:example.com')).toEqual({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: '@alice:example.com' },
      user: '@alice:example.com',
      password: 'session-secret'
    })
  })

  it('缺少 userId 或密码时 buildSessionUiaAuthData 返回 undefined', () => {
    expect(buildSessionUiaAuthData('@alice:example.com')).toBeUndefined()
    setSessionUiaPassword('session-secret')
    expect(buildSessionUiaAuthData(null)).toBeUndefined()
    expect(buildSessionUiaAuthData('')).toBeUndefined()
  })

  it('登出清理后会话级 UIA 密码失效', () => {
    setSessionUiaPassword('session-secret')
    clearSessionUiaPassword()
    expect(getSessionUiaPassword()).toBeNull()
    expect(buildSessionUiaAuthData('@alice:example.com')).toBeUndefined()
  })
})
