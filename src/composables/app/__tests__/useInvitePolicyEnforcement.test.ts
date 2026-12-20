import { describe, expect, it, vi } from 'vitest'
import { makeInvitePolicy } from '@/services/matrix/user/__tests__/fixtures/invitePolicy'
import { DEFAULT_INVITE_POLICY, type InvitePolicy } from '@/services/matrix/user/invitePolicy'
import type { InvitePolicyEnforcerOptions } from '@/services/matrix/user/invitePolicyEnforcer'
import { createInvitePolicyReadySync, useInvitePolicyEnforcement } from '../useInvitePolicyEnforcement'

/**
 * 邀请策略的挂载层：把强制点接到连接生命周期上。
 *
 * 关键行为（都曾是想当然就会漏掉的点）：
 * 1. 只在连接建立后启动——客户端没起来时 on/off 是空操作
 * 2. 启动时把好友列表同步进策略的 contacts，否则"允许非联系人私聊"关闭后
 *    会把所有好友的邀请也拒掉
 * 3. 断开时停止，避免登出后仍持有旧客户端
 */

interface Harness {
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  undo: ReturnType<typeof vi.fn>
  canUndo: ReturnType<typeof vi.fn>
}

function harness() {
  const enforcer: Harness = {
    start: vi.fn(() => true),
    stop: vi.fn(),
    undo: vi.fn(async () => true),
    canUndo: vi.fn(() => true)
  }
  const policyRef: { value: InvitePolicy } = { value: { ...DEFAULT_INVITE_POLICY } }
  const getPolicy = vi.fn((): InvitePolicy => policyRef.value)
  const getPolicyStrict = vi.fn(async (): Promise<InvitePolicy | null> => policyRef.value)
  const savePolicy = vi.fn(async (_policy: InvitePolicy) => true)
  const getContacts = vi.fn(async (): Promise<string[]> => ['@friend:server'])
  const captured: { options?: InvitePolicyEnforcerOptions } = {}

  const deps = {
    createEnforcer: vi.fn((options: InvitePolicyEnforcerOptions) => {
      captured.options = options
      return enforcer as never
    }),
    getCurrentUserId: vi.fn((): string | undefined => '@me:example.org'),
    getPolicy,
    getPolicyStrict,
    savePolicy,
    getContacts,
    onDeclined: vi.fn()
  }
  return { enforcer, deps, getPolicy, getPolicyStrict, savePolicy, getContacts, policyRef, captured }
}

describe('useInvitePolicyEnforcement', () => {
  it('exposes start/stop/undo/canUndo', () => {
    const { deps } = harness()
    const api = useInvitePolicyEnforcement(deps)
    expect(typeof api.start).toBe('function')
    expect(typeof api.stop).toBe('function')
    expect(typeof api.undo).toBe('function')
    expect(typeof api.canUndo).toBe('function')
  })

  it('creates the enforcer with the current user and policy accessors', () => {
    const { deps, captured } = harness()
    const api = useInvitePolicyEnforcement(deps)
    api.start()
    expect(deps.createEnforcer).toHaveBeenCalled()
    expect(captured.options?.getCurrentUserId()).toBe('@me:example.org')
    expect(captured.options?.getPolicy()).toMatchObject({ mode: 'allow_all' })
  })

  it('starts the enforcer on start', () => {
    const { deps, enforcer } = harness()
    useInvitePolicyEnforcement(deps).start()
    expect(enforcer.start).toHaveBeenCalledTimes(1)
  })

  it('is idempotent — start twice only starts once', () => {
    const { deps, enforcer } = harness()
    const api = useInvitePolicyEnforcement(deps)
    api.start()
    api.start()
    expect(enforcer.start).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failed start so a later attempt can retry', () => {
    // 客户端未就绪时 start() 返回 false：旧实现会把半启动实例缓存下来，
    // 整场会话都不再重试，邀请策略永久失效。
    const { deps, enforcer } = harness()
    enforcer.start.mockReturnValueOnce(false)
    const api = useInvitePolicyEnforcement(deps)
    api.start()
    expect(deps.createEnforcer).toHaveBeenCalledTimes(1)
    expect(enforcer.start).toHaveBeenCalledTimes(1)

    api.start()
    expect(deps.createEnforcer).toHaveBeenCalledTimes(2)
    expect(enforcer.start).toHaveBeenCalledTimes(2)

    // 成功后才缓存，之后再次调用保持幂等
    api.start()
    expect(deps.createEnforcer).toHaveBeenCalledTimes(2)
  })

  it('stops the enforcer on stop', () => {
    const { deps, enforcer } = harness()
    const api = useInvitePolicyEnforcement(deps)
    api.start()
    api.stop()
    expect(enforcer.stop).toHaveBeenCalledTimes(1)
  })

  it('can be restarted after stop', () => {
    const { deps, enforcer } = harness()
    const api = useInvitePolicyEnforcement(deps)
    api.start()
    api.stop()
    api.start()
    expect(enforcer.start).toHaveBeenCalledTimes(2)
  })

  it('syncs contacts into the policy so friends are not treated as strangers', async () => {
    const { deps, savePolicy } = harness()
    const api = useInvitePolicyEnforcement(deps)
    await api.syncContacts()
    expect(savePolicy).toHaveBeenCalledWith(expect.objectContaining({ contacts: ['@friend:server'] }))
  })

  it('does not write the policy when the contact list is unchanged', async () => {
    const { deps, savePolicy, policyRef } = harness()
    policyRef.value = { ...policyRef.value, contacts: ['@friend:server'] }
    const api = useInvitePolicyEnforcement(deps)
    await api.syncContacts()
    expect(savePolicy).not.toHaveBeenCalled()
  })

  it('writes the policy when a contact is removed', async () => {
    const { deps, savePolicy, policyRef } = harness()
    policyRef.value = { ...policyRef.value, contacts: ['@friend:server', '@gone:server'] }
    const api = useInvitePolicyEnforcement(deps)
    await api.syncContacts()
    expect(savePolicy).toHaveBeenCalledWith(expect.objectContaining({ contacts: ['@friend:server'] }))
  })

  it('preserves all other policy fields while syncing contacts', async () => {
    const { deps, savePolicy, policyRef } = harness()
    policyRef.value = { ...policyRef.value, mode: 'blocklist', blocklist: ['@bad:server'], allowStrangers: false }
    const api = useInvitePolicyEnforcement(deps)
    await api.syncContacts()
    expect(savePolicy).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'blocklist', blocklist: ['@bad:server'], allowStrangers: false })
    )
  })

  it('does not throw when loading contacts fails', async () => {
    const { deps, getContacts } = harness()
    getContacts.mockRejectedValueOnce(new Error('offline'))
    const api = useInvitePolicyEnforcement(deps)
    await expect(api.syncContacts()).resolves.toBeUndefined()
  })

  /**
   * C1 回归：启动时的 contacts 同步曾用宽松读（localStorage 缓存/默认值）整对象 PUT。
   * 新设备 / 清缓存 / 换账号后，服务端的 mode/blocklist/allowlist/allowStrangers/
   * 好友请求字段会被默认值静默覆盖。现在必须严格重读、只合并 contacts。
   */
  it('writes from the strict server read, preserving every field it does not own', async () => {
    const { deps, savePolicy, getPolicyStrict } = harness()
    getPolicyStrict.mockResolvedValueOnce(
      makeInvitePolicy({
        mode: 'allowlist',
        blocklist: ['@blocked:evil.org'],
        allowlist: ['@boss:corp.org'],
        allowStrangers: false,
        allowFriendRequests: false,
        autoAcceptFriends: true,
        requireFriendRequestMessage: false,
        contacts: []
      })
    )
    const api = useInvitePolicyEnforcement(deps)
    await api.syncContacts()
    expect(savePolicy).toHaveBeenCalledWith({
      mode: 'allowlist',
      blocklist: ['@blocked:evil.org'],
      allowlist: ['@boss:corp.org'],
      allowStrangers: false,
      allowFriendRequests: false,
      autoAcceptFriends: true,
      requireFriendRequestMessage: false,
      contacts: ['@friend:server']
    })
  })

  it('skips the write entirely when the strict read fails', async () => {
    const { deps, savePolicy, getPolicyStrict } = harness()
    getPolicyStrict.mockRejectedValueOnce(new Error('network down'))
    const api = useInvitePolicyEnforcement(deps)
    await expect(api.syncContacts()).resolves.toBeUndefined()
    expect(savePolicy).not.toHaveBeenCalled()
  })

  it('creates from defaults only when the account never stored a policy', async () => {
    const { deps, savePolicy, getPolicyStrict } = harness()
    getPolicyStrict.mockResolvedValueOnce(null)
    const api = useInvitePolicyEnforcement(deps)
    await api.syncContacts()
    expect(savePolicy).toHaveBeenCalledWith({ ...DEFAULT_INVITE_POLICY, contacts: ['@friend:server'] })
  })

  it('delegates undo to the enforcer', async () => {
    const { deps, enforcer } = harness()
    const api = useInvitePolicyEnforcement(deps)
    api.start()
    await expect(api.undo('!r:example.org')).resolves.toBe(true)
    expect(enforcer.undo).toHaveBeenCalledWith('!r:example.org')
  })

  it('returns false from undo before start', async () => {
    const { deps } = harness()
    await expect(useInvitePolicyEnforcement(deps).undo('!r:example.org')).resolves.toBe(false)
  })

  it('reports canUndo as false before start', () => {
    const { deps } = harness()
    expect(useInvitePolicyEnforcement(deps).canUndo('!r:example.org')).toBe(false)
  })
})

describe('createInvitePolicyReadySync', () => {
  function harness() {
    const events: string[] = []
    const ensureSessionReady = vi.fn(async (): Promise<'ready' | 'no-session' | 'error'> => 'ready')
    const start = vi.fn(() => events.push('start'))
    const syncContacts = vi.fn(async () => {
      events.push('sync')
    })
    const onError = vi.fn()
    let enabled = true
    const api = createInvitePolicyReadySync({
      ensureSessionReady,
      start,
      syncContacts,
      isEnabled: () => enabled,
      onError
    })
    return {
      api,
      events,
      ensureSessionReady,
      start,
      syncContacts,
      onError,
      setEnabled: (value: boolean) => {
        enabled = value
      }
    }
  }

  it('waits for the session to become ready before starting and syncing contacts', async () => {
    const { api, ensureSessionReady, start, syncContacts, events } = harness()
    let resolveReady: (state: 'ready' | 'no-session' | 'error') => void = () => {}
    ensureSessionReady.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReady = resolve
        })
    )

    api.request()
    await Promise.resolve()
    expect(start).not.toHaveBeenCalled()
    expect(syncContacts).not.toHaveBeenCalled()

    resolveReady('ready')
    await vi.waitFor(() => expect(syncContacts).toHaveBeenCalledTimes(1))
    expect(events).toEqual(['start', 'sync'])
  })

  it('does not start or sync when there is no session or recovery fails', async () => {
    const { api, ensureSessionReady, start, syncContacts } = harness()
    ensureSessionReady.mockResolvedValueOnce('no-session')
    api.request()
    await vi.waitFor(() => expect(ensureSessionReady).toHaveBeenCalledTimes(1))
    expect(start).not.toHaveBeenCalled()
    expect(syncContacts).not.toHaveBeenCalled()

    ensureSessionReady.mockResolvedValueOnce('error')
    api.request()
    await vi.waitFor(() => expect(ensureSessionReady).toHaveBeenCalledTimes(2))
    expect(start).not.toHaveBeenCalled()
    expect(syncContacts).not.toHaveBeenCalled()
  })

  it('does nothing while disabled', async () => {
    const { api, ensureSessionReady, setEnabled } = harness()
    setEnabled(false)
    api.request()
    await Promise.resolve()
    expect(ensureSessionReady).not.toHaveBeenCalled()
  })

  it('merges concurrent triggers into a single run with one trailing sync', async () => {
    const { api, ensureSessionReady, syncContacts } = harness()
    let resolveReady: (state: 'ready' | 'no-session' | 'error') => void = () => {}
    ensureSessionReady.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReady = resolve
        })
    )

    api.request()
    api.request()
    api.request()
    expect(ensureSessionReady).toHaveBeenCalledTimes(1)

    resolveReady('ready')
    // 首次运行 + 尾随补跑各同步一次，之后不再继续排队
    await vi.waitFor(() => expect(syncContacts).toHaveBeenCalledTimes(2))
    expect(ensureSessionReady).toHaveBeenCalledTimes(2)
  })

  it('reports errors through onError without rejecting', async () => {
    const { api, syncContacts, onError } = harness()
    const failure = new Error('sync boom')
    syncContacts.mockRejectedValueOnce(failure)

    api.request()
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure))
  })
})
