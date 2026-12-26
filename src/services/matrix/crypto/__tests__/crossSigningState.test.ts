import { describe, expect, it } from 'vitest'
import { classifyCrossSigningState, isCrossSigningEstablished, isCrossSigningKeysLost } from '../crossSigningState'

describe('classifyCrossSigningState', () => {
  it('空状态或查询失败归为 unknown', () => {
    expect(classifyCrossSigningState(null)).toBe('unknown')
    expect(classifyCrossSigningState(undefined)).toBe('unknown')
  })

  it('公钥存在但本机与 4S 都无私钥归为 keys-lost（O-6 线上实测状态）', () => {
    const state = classifyCrossSigningState({
      publicKeysOnDevice: true,
      privateKeysInSecretStorage: false,
      privateKeysCachedLocally: false
    })
    expect(state).toBe('keys-lost')
    expect(isCrossSigningKeysLost(state)).toBe(true)
    expect(isCrossSigningEstablished(state)).toBe(false)
  })

  it('私钥本地可用且已入 4S 才是 ready', () => {
    const state = classifyCrossSigningState({
      publicKeysOnDevice: true,
      privateKeysInSecretStorage: true,
      privateKeysCachedLocally: true
    })
    expect(state).toBe('ready')
    expect(isCrossSigningEstablished(state)).toBe(true)
    expect(isCrossSigningKeysLost(state)).toBe(false)
  })

  it('私钥仅本地缓存、未入 4S 归为 ready-local-only', () => {
    const state = classifyCrossSigningState({
      publicKeysOnDevice: true,
      privateKeysInSecretStorage: false,
      privateKeysCachedLocally: true
    })
    expect(state).toBe('ready-local-only')
    expect(isCrossSigningEstablished(state)).toBe(true)
  })

  it('本机无私钥但 4S 有私钥归为 restore-available，不能当私钥丢失', () => {
    const state = classifyCrossSigningState({
      publicKeysOnDevice: false,
      privateKeysInSecretStorage: true,
      privateKeysCachedLocally: false
    })
    expect(state).toBe('restore-available')
    expect(isCrossSigningEstablished(state)).toBe(true)
    expect(isCrossSigningKeysLost(state)).toBe(false)
  })

  it('既无公钥也无任何私钥归为 not-setup', () => {
    const state = classifyCrossSigningState({
      publicKeysOnDevice: false,
      privateKeysInSecretStorage: false,
      privateKeysCachedLocally: false
    })
    expect(state).toBe('not-setup')
    expect(isCrossSigningEstablished(state)).toBe(false)
    expect(isCrossSigningKeysLost(state)).toBe(false)
  })

  it('字段缺省按 false 处理，不把旧状态误判为私钥丢失', () => {
    expect(classifyCrossSigningState({})).toBe('not-setup')
    expect(classifyCrossSigningState({ publicKeysOnDevice: true })).toBe('keys-lost')
  })
})
