import { beforeEach, describe, expect, it } from 'vitest'
import { getDueBurns, loadBurnLedger, markBurnPurged, resetBurnLedgerCache, upsertBurnEntry } from '../burnLedger'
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
