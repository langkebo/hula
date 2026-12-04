import { beforeEach, describe, expect, it } from 'vitest'
import {
  type BurnLedgerEntry,
  getDueBurns,
  getPendingBurnTracks,
  loadBurnLedger,
  markBurnPurged,
  markBurnTrackAttempt,
  markBurnTracked,
  markBurnTrackFailed,
  resetBurnLedgerCache,
  upsertBurnEntry
} from '../burnLedger'
import { BURN_LEDGER_STORAGE_PREFIX, BURNED_MESSAGES_STORAGE_KEY } from '../storageKeys'

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k)
  }
}

const baseEntry = (eventId: string, deleteAt: number) => ({
  eventId,
  roomId: '!r:test',
  senderId: '@me:test',
  ttlMs: 0,
  deleteAt,
  state: 'pending' as const,
  mediaUrls: [],
  updatedAt: 1
})

describe('burnLedger', () => {
  beforeEach(() => resetBurnLedgerCache())

  it('按用户隔离存储，互不可见', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@a:test', baseEntry('$a', 100), storage)
    upsertBurnEntry('@b:test', baseEntry('$b', 100), storage)

    expect([...loadBurnLedger('@a:test', storage).keys()]).toEqual(['$a'])
    expect([...loadBurnLedger('@b:test', storage).keys()]).toEqual(['$b'])
    expect(storage.getItem(`${BURN_LEDGER_STORAGE_PREFIX}@a:test`)).toContain('$a')
  })

  it('只返回已到期且未清理的条目', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$due', 100), storage)
    upsertBurnEntry('@u:test', baseEntry('$future', 900), storage)
    upsertBurnEntry('@u:test', { ...baseEntry('$done', 100), state: 'purged' }, storage)

    expect(getDueBurns('@u:test', 500, storage).map((e) => e.eventId)).toEqual(['$due'])
  })

  it('首次加载把旧黑名单迁移为 purged，避免重装后复活', () => {
    const storage = memoryStorage({ [BURNED_MESSAGES_STORAGE_KEY]: JSON.stringify(['$old1', '$old2']) })
    const ledger = loadBurnLedger('@u:test', storage)

    expect(ledger.get('$old1')?.state).toBe('purged')
    expect(ledger.get('$old2')?.state).toBe('purged')
  })

  it('已有正数 deleteAt 时不被 0 覆盖（保留服务端权威值）', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$e', 500), storage)
    upsertBurnEntry('@u:test', baseEntry('$e', 0), storage)

    expect(loadBurnLedger('@u:test', storage).get('$e')?.deleteAt).toBe(500)
  })

  it('已有正数 deleteAt 时可被新的正数更新', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$e', 500), storage)
    upsertBurnEntry('@u:test', baseEntry('$e', 800), storage)

    expect(loadBurnLedger('@u:test', storage).get('$e')?.deleteAt).toBe(800)
  })

  it('purged 条目不会被新的 pending 写入复活', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$e', 100), storage)
    markBurnPurged('@u:test', '$e', storage)
    upsertBurnEntry('@u:test', baseEntry('$e', 900), storage)

    const entry = loadBurnLedger('@u:test', storage).get('$e')
    expect(entry?.state).toBe('purged')
    expect(entry?.deleteAt).toBe(100)
  })

  it('markBurnPurged 幂等且保留原始 deleteAt', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$e', 100), storage)
    markBurnPurged('@u:test', '$e', storage)
    markBurnPurged('@u:test', '$e', storage)

    const entry = loadBurnLedger('@u:test', storage).get('$e')
    expect(entry?.state).toBe('purged')
    expect(entry?.deleteAt).toBe(100)
  })
})

describe('burnLedger track 补偿状态', () => {
  beforeEach(() => resetBurnLedgerCache())

  const trackEntry = (eventId: string, overrides: Partial<BurnLedgerEntry> = {}): BurnLedgerEntry => ({
    ...baseEntry(eventId, 0),
    roomId: '!r:test',
    senderId: '@me:test',
    trackState: 'pending' as const,
    trackAttempts: 0,
    ...overrides
  })

  it('markBurnTrackAttempt 累加重试次数并保持 pending', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', trackEntry('$e', { trackState: 'failed', trackAttempts: 2 }), storage)

    expect(markBurnTrackAttempt('@u:test', '$e', storage)).toBe(3)
    const entry = loadBurnLedger('@u:test', storage).get('$e')
    expect(entry?.trackState).toBe('pending')
    expect(entry?.trackAttempts).toBe(3)
  })

  it('markBurnTrackAttempt 不修改已 purged 的条目', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', trackEntry('$e'), storage)
    markBurnPurged('@u:test', '$e', storage)

    expect(markBurnTrackAttempt('@u:test', '$e', storage)).toBe(0)
    expect(loadBurnLedger('@u:test', storage).get('$e')?.trackState).toBe('pending')
  })

  it('markBurnTracked 标记已登记且不覆盖 purged 条目', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', trackEntry('$a'), storage)
    upsertBurnEntry('@u:test', trackEntry('$b'), storage)
    markBurnPurged('@u:test', '$b', storage)

    markBurnTracked('@u:test', '$a', storage)
    markBurnTracked('@u:test', '$b', storage)

    const ledger = loadBurnLedger('@u:test', storage)
    expect(ledger.get('$a')?.trackState).toBe('tracked')
    expect(ledger.get('$b')?.trackState).toBe('pending')
    expect(ledger.get('$b')?.state).toBe('purged')
  })

  it('markBurnTrackFailed 标记耗尽但不会把已登记的条目回退', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', trackEntry('$a', { trackState: 'pending' }), storage)
    upsertBurnEntry('@u:test', trackEntry('$b', { trackState: 'tracked' }), storage)

    markBurnTrackFailed('@u:test', '$a', storage)
    markBurnTrackFailed('@u:test', '$b', storage)

    const ledger = loadBurnLedger('@u:test', storage)
    expect(ledger.get('$a')?.trackState).toBe('failed')
    expect(ledger.get('$b')?.trackState).toBe('tracked')
  })

  it('getPendingBurnTracks 只返回待补偿的发送方条目', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', trackEntry('$wait'), storage)
    upsertBurnEntry('@u:test', trackEntry('$done', { trackState: 'tracked' }), storage)
    upsertBurnEntry('@u:test', trackEntry('$gave-up', { trackState: 'failed' }), storage)
    upsertBurnEntry('@u:test', { ...baseEntry('$no-track', 0), roomId: '!r:test' }, storage)
    upsertBurnEntry('@u:test', trackEntry('$no-room', { roomId: '' }), storage)
    upsertBurnEntry('@u:test', trackEntry('$purged'), storage)
    markBurnPurged('@u:test', '$purged', storage)

    expect(getPendingBurnTracks('@u:test', storage).map((e) => e.eventId)).toEqual(['$wait'])
  })
})
