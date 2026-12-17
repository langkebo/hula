import { createPinia, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import { useSettingStore } from '@/stores/domains/settings/setting'
import type { SessionItem } from '../chat'
import { useSessionUnreadStore } from '../sessionUnread'

const makeSession = (overrides: Partial<SessionItem> & { roomId: string }): SessionItem =>
  ({
    unreadCount: 0,
    activeTime: 0,
    ...overrides
  }) as SessionItem

describe('useSessionUnreadStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  describe('set', () => {
    it('persists count under the user namespace', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 3)
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(3)
    })

    it('stamps the ledger entry with the write time', () => {
      const store = useSessionUnreadStore()
      const before = Date.now()
      store.set('uid-1', 'room-a', 3)
      expect(store.cacheStore['uid-1']?.['room-a']?.updatedAt).toBeGreaterThanOrEqual(before)
    })

    it('sanitizes negative and NaN values to 0', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', -5)
      store.set('uid-1', 'room-b', NaN)
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(0)
      expect(store.cacheStore['uid-1']?.['room-b']?.count).toBe(0)
    })

    it('floors fractional counts', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 4.9)
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(4)
    })

    it('is a no-op when uid is missing', () => {
      const store = useSessionUnreadStore()
      store.set(undefined, 'room-a', 5)
      expect(store.cacheStore).toEqual({})
    })
  })

  describe('settle', () => {
    it('只扣减指定条数并推进水位，避免下一次 apply 把未读抬回来', () => {
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 5, activeTime: 200 })])

      const deducted = store.settle('uid-1', 'room-a', 2)

      expect(deducted).toBe(2)
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(3)
      expect(store.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(2)

      // 焚毁只删消息、不改变未读快照：apply 应把界面角标降到 3，而不是抬回 5
      const updates = store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 5, activeTime: 200 })])
      expect(updates).toEqual({ 'room-a': 3 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(3)
    })

    it('不超过账本当前计数，无账本时为空操作', () => {
      const store = useSessionUnreadStore()
      expect(store.settle('uid-1', 'room-a', 2)).toBe(0)
      store.set('uid-1', 'room-a', 1)
      expect(store.settle('uid-1', 'room-a', 5)).toBe(1)
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(0)
    })
  })

  describe('setLastRead', () => {
    it('records the activeTime when none was tracked', () => {
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      expect(store.lastReadActiveTimeStore['uid-1']?.['room-a']).toBe(100)
    })

    it('keeps the larger of new vs existing activeTime', () => {
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      store.setLastRead('uid-1', 'room-a', 50)
      expect(store.lastReadActiveTimeStore['uid-1']?.['room-a']).toBe(100)
      store.setLastRead('uid-1', 'room-a', 200)
      expect(store.lastReadActiveTimeStore['uid-1']?.['room-a']).toBe(200)
    })

    it('ignores zero activeTime', () => {
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 0)
      expect(store.lastReadActiveTimeStore['uid-1']?.['room-a']).toBeUndefined()
    })
  })

  describe('remove', () => {
    it('removes a single roomId from a user', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 3)
      store.set('uid-1', 'room-b', 2)
      store.remove('uid-1', 'room-a')
      expect(store.cacheStore['uid-1']?.['room-a']).toBeUndefined()
      expect(store.cacheStore['uid-1']?.['room-b']?.count).toBe(2)
    })

    it('purges the user namespace once empty', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 3)
      store.setLastRead('uid-1', 'room-a', 100)
      store.remove('uid-1', 'room-a')
      expect(store.cacheStore['uid-1']).toBeUndefined()
      expect(store.lastReadActiveTimeStore['uid-1']).toBeUndefined()
    })

    it('is a no-op when room not tracked', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 3)
      store.remove('uid-1', 'unknown')
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(3)
    })
  })

  describe('apply', () => {
    it('returns empty updates for missing uid or empty sessions', () => {
      const store = useSessionUnreadStore()
      expect(store.apply(undefined, [makeSession({ roomId: 'a' })])).toEqual({})
      expect(store.apply('uid-1', [])).toEqual({})
    })

    it('caches and surfaces server count when no prior state exists', () => {
      const store = useSessionUnreadStore()
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 5, activeTime: 100 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({})
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(5)
    })

    it('zeroes unread when activeTime <= lastReadTime', () => {
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 200)
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 5, activeTime: 100 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({ 'room-a': 0 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(0)
    })

    it('keeps the larger ledger count with receipts enabled when the server reports fewer', () => {
      // 回执开时服务端计数理论上是真源，但 synapse-rust 的 notification_count 恒为 0；
      // 直接采信会把本机账本增量清零（会话列表重建时角标归零），因此与情况 3b 一致，
      // 只允许服务端向上覆盖。
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 99)
      store.setLastRead('uid-1', 'room-a', 100)
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 7, activeTime: 200 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({ 'room-a': 99 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(99)
    })

    it('zeroes unread when activeTime is 0 with a recorded lastReadTime', () => {
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 3, activeTime: 0 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({ 'room-a': 0 })
    })

    it('takes the larger server count when no lastReadTime and the server reports more', () => {
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 10)
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 20, activeTime: 500 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({})
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(20)
    })

    it('adopts the smaller server count when no lastReadTime and no newer message (another device read it)', () => {
      // 收敛方向一（回执关）：服务端更小、且账本写入之后没有新消息 → 采信服务端。
      // 与下面「有更新消息时不得覆盖」用例反向配对，两者共同钉住 noNewerMessage 判据。
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 10)
      // activeTime 早于账本写入时间：账本记完账之后没有新消息
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 3, activeTime: Date.now() - 60_000 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({})
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(3)
      // 水位与观测值同步写回，下一次 apply 不会退回旧账本
      expect(store.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(0)
      expect(store.cacheStore['uid-1']?.['room-a']?.observedServerCount).toBe(3)
    })

    it('keeps Math.max(cached, server) with receipts enabled when the server reports fewer', () => {
      // 回执开时服务端即真源，本用例钉住 case-3b 的既有行为：跨设备收敛只在回执关时启用。
      useSettingStore().setSendReadReceiptsEnabled(true)
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 10)
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 3, activeTime: Date.now() - 60_000 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({ 'room-a': 10 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(10)
    })

    it('keeps the ledger count with receipts off when the server reports fewer but a newer message exists', () => {
      // 收敛方向二（回执关）：服务端更小，但 activeTime 晚于账本写入 → 账本之后还有本机没记账的
      // 新消息，用更小的服务端值覆盖会抹掉这条真实未读。回执开时收敛分支本身不启用，所以必须
      // 显式关闭回执，用例才真正覆盖 noNewerMessage 判据（此前默认回执开，属于假绿）。
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      store.set('uid-1', 'room-a', 10)
      // activeTime 晚于账本写入时间：账本记完之后又来了一条还没记账的消息
      const sessions = [makeSession({ roomId: 'room-a', unreadCount: 3, activeTime: Date.now() + 60_000 })]
      const updates = store.apply('uid-1', sessions)
      expect(updates).toEqual({ 'room-a': 10 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(10)
      // 没有任何一条被误判成已结算：水位保持 0，观测值只记录服务端快照
      expect(store.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(0)
      expect(store.cacheStore['uid-1']?.['room-a']?.observedServerCount).toBe(3)
    })

    it('folds messages that arrived while the app was closed into case 2 with the settled watermark', () => {
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      // 本机读完 3 条：关闭已读回执时服务端累计的 3 条都已被本机结算
      store.markRead('uid-1', 'room-a', 3)
      // 关闭期间来 1 条：服务端累计 4、activeTime 200
      const updates = store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 4, activeTime: 200 })])
      expect(updates).toEqual({ 'room-a': 1 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(1)
    })

    it('re-bases the settled watermark when the server count falls below it (another device read the room)', () => {
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      // 本机读完 3 条：水位 3、账本 0
      store.markRead('uid-1', 'room-a', 3)

      // 别的设备随后把房间读完（服务端归零），关闭期间只来了 1 条：服务端累计 1 < 水位 3。
      // 旧水位已失效（服务端那一轮计数被重置），必须整体重算而不是做减法。
      const first = store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 1, activeTime: 200 })])
      expect(first).toEqual({})
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(1)
      expect(store.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(0)

      // 下一条消息：水位已经重算，服务端累计 2 就是 2 条真实未读
      const second = store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 2, activeTime: 300 })])
      expect(second).toEqual({})
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(2)
    })

    it('trusts the ledger instead of the server delta for the currently open room', () => {
      // 评审 Important #2：房间开着时到达的消息不增加界面未读，服务端累计却 +1。
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      store.markRead('uid-1', 'room-a', 3)

      // 服务端累计 4（已读的 3 + 刚看到的 1），但 room-a 正开着 → 角标必须保持账本值 0
      const updates = store.apply(
        'uid-1',
        [makeSession({ roomId: 'room-a', unreadCount: 4, activeTime: 200 })],
        'room-a'
      )
      expect(updates).toEqual({ 'room-a': 0 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(0)
      // 水位被对齐到服务端快照，房间关闭后的增量仍然算得对
      expect(store.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(4)

      const afterClose = store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 5, activeTime: 300 })], '')
      expect(afterClose).toEqual({ 'room-a': 1 })
    })

    it('adopts the server count for the currently open room with receipts enabled when no ledger exists', () => {
      useSettingStore().setSendReadReceiptsEnabled(true)
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)

      const updates = store.apply(
        'uid-1',
        [makeSession({ roomId: 'room-a', unreadCount: 4, activeTime: 200 })],
        'room-a'
      )
      expect(updates).toEqual({})
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(4)
    })

    it('does not resurrect unread for the currently open room with receipts enabled when a ledger exists', () => {
      // 房间开着时收到的消息已经显示在视图里，服务端累计（本后端恒为 0，真实后端会 +1）
      // 都不能折算成未读；账本值才是可见性真值。
      useSettingStore().setSendReadReceiptsEnabled(true)
      const store = useSessionUnreadStore()
      store.setLastRead('uid-1', 'room-a', 100)
      store.set('uid-1', 'room-a', 0)

      const updates = store.apply(
        'uid-1',
        [makeSession({ roomId: 'room-a', unreadCount: 4, activeTime: 200 })],
        'room-a'
      )
      expect(updates).toEqual({ 'room-a': 0 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(0)
      expect(store.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(4)
    })
  })

  describe('apply + persist（冷启动水合）', () => {
    // 与 src/stores/index.ts 一致：全新 pinia + 持久化插件，只让 state 来自 localStorage。
    const bootPersistedPinia = () => {
      const pinia = createPinia()
      pinia.use(createPersistedState({ auto: false }))
      createApp({}).use(pinia)
      setActivePinia(pinia)
    }

    it('keeps trusting the hydrated ledger for case 2 (cacheStore is persisted)', async () => {
      localStorage.clear()

      bootPersistedPinia()
      useSettingStore().setSendReadReceiptsEnabled(false)
      useSessionUnreadStore().setLastRead('uid-1', 'room-a', 100)
      useSessionUnreadStore().set('uid-1', 'room-a', 1)
      await nextTick()
      expect(localStorage.getItem('sessionUnread')).not.toBeNull()

      // 冷启动：账本只能来自 localStorage 水合
      bootPersistedPinia()
      useSettingStore().setSendReadReceiptsEnabled(false)
      const store = useSessionUnreadStore()
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(1)

      // 服务端因为没有 m.read 仍报累计 4，账本（1）必须优先
      const updates = store.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 4, activeTime: 200 })])
      expect(updates).toEqual({ 'room-a': 1 })
      expect(store.cacheStore['uid-1']?.['room-a']?.count).toBe(1)
    })

    /**
     * 回归（整分支评审 I1）：跨设备收敛不能只靠 `activeTime <= updatedAt`。
     *
     * 账本条目来自服务端快照（从未打开过的房间，没有 lastRead）：第一次启动服务端报 3。
     * 本机离线期间别的设备把房间读完（服务端归零），随后又来了一条新事件，`activeTime`
     * 因此前移到账本写入之后。冷启动时服务端只剩 1 条，正确未读就是这 1 条；旧实现因为
     * `noNewerMessage = false` 退回 `Math.max(3, 1) = 3`，把别的设备已读掉的 2 条重新挂回来。
     */
    it('冷启动收敛：账本来自服务端快照时，别的设备已读且 activeTime 前移仍采信服务端', async () => {
      localStorage.clear()

      // 第一次启动：服务端报 3 条未读，房间从未打开（无 lastRead 记录），账本整体持久化
      bootPersistedPinia()
      useSettingStore().setSendReadReceiptsEnabled(false)
      const first = useSessionUnreadStore()
      const ledgerAt = Date.now() - 60_000
      first.apply('uid-1', [makeSession({ roomId: 'room-a', unreadCount: 3, activeTime: ledgerAt })])
      expect(first.cacheStore['uid-1']?.['room-a']?.count).toBe(3)
      expect(first.cacheStore['uid-1']?.['room-a']?.settledServerCount).toBe(0)
      await nextTick()

      // 冷启动：离线期间别的设备读完（服务端归零）后又来 1 条新事件，activeTime 前移
      bootPersistedPinia()
      useSettingStore().setSendReadReceiptsEnabled(false)
      const restarted = useSessionUnreadStore()
      expect(restarted.cacheStore['uid-1']?.['room-a']?.count).toBe(3)

      const updates = restarted.apply('uid-1', [
        makeSession({ roomId: 'room-a', unreadCount: 1, activeTime: ledgerAt + 120_000 })
      ])

      expect(updates).toEqual({})
      expect(restarted.cacheStore['uid-1']?.['room-a']?.count).toBe(1)
    })
  })

  describe('reset', () => {
    const bootPersistedPinia = () => {
      const pinia = createPinia()
      pinia.use(createPersistedState({ auto: false }))
      createApp({}).use(pinia)
      setActivePinia(pinia)
    }

    it('清空内存账本：换号后写入不会把旧账号条目重新写回 localStorage', async () => {
      localStorage.clear()
      bootPersistedPinia()
      useSettingStore().setSendReadReceiptsEnabled(false)
      const first = useSessionUnreadStore()
      first.set('uid-old', 'room-a', 2)
      first.setLastRead('uid-old', 'room-a', 100)
      await nextTick()
      expect(localStorage.getItem('sessionUnread')).toContain('uid-old')

      // 显式登出：清内存 store 再删持久化键（SessionLogoutService 的顺序）
      first.reset()
      expect(first.cacheStore).toEqual({})
      expect(first.lastReadActiveTimeStore).toEqual({})
      localStorage.removeItem('sessionUnread')

      // 下一个账号登录后的任何一次写入：持久化只应包含新账号，旧账号条目不得复活
      const second = useSessionUnreadStore()
      second.set('uid-new', 'room-b', 1)
      await nextTick()
      const persisted = JSON.parse(localStorage.getItem('sessionUnread') ?? '{}')
      expect(Object.keys(persisted.cacheStore ?? {})).toEqual(['uid-new'])
      expect(persisted.lastReadActiveTimeStore?.['uid-old']).toBeUndefined()
    })
  })
})
