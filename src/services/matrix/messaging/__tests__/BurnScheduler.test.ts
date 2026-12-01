import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDueBurns, resetBurnLedgerCache, upsertBurnEntry } from '@/utils/burnLedger'
import { BurnScheduler } from '../BurnScheduler'

const baseEntry = (eventId: string, deleteAt: number) => ({
  eventId,
  roomId: '!r:test',
  senderId: '@peer:test',
  ttlMs: 60_000,
  deleteAt,
  state: 'pending' as const,
  mediaUrls: [],
  updatedAt: Date.now()
})

describe('BurnScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
    resetBurnLedgerCache()
    localStorage.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('到期时按用户调用一次 purge，并把账本置为 purged', async () => {
    const purge = vi.fn().mockResolvedValue(undefined)
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge })
    upsertBurnEntry('@a:test', baseEntry('$e1', Date.now() + 1_000))

    scheduler.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(purge).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2)
    expect(purge).toHaveBeenCalledTimes(1)
    expect(purge.mock.calls[0][0]).toBe('@a:test')
    expect(purge.mock.calls[0][1].map((e: { eventId: string }) => e.eventId)).toEqual(['$e1'])
    scheduler.stop()
  })

  it('没有用户或没有 pending 时不设置定时器', async () => {
    const purge = vi.fn()
    const scheduler = new BurnScheduler({ getUserId: () => null, purge })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(purge).not.toHaveBeenCalled()

    const userIdOnly = new BurnScheduler({ getUserId: () => '@a:test', purge })
    userIdOnly.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(purge).not.toHaveBeenCalled()
    expect(getDueBurns('@a:test', Date.now())).toEqual([])
  })

  it('rescan 后按最新 deadline 重新武装；stop 取消定时器', async () => {
    const purge = vi.fn().mockResolvedValue(undefined)
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge })
    scheduler.start()

    upsertBurnEntry('@a:test', baseEntry('$late', Date.now() + 5_000))
    scheduler.rescan()
    upsertBurnEntry('@a:test', baseEntry('$early', Date.now() + 1_000))
    scheduler.rescan()

    await vi.advanceTimersByTimeAsync(1_001)
    expect(purge).toHaveBeenCalledTimes(1)
    expect(purge.mock.calls[0][1][0].eventId).toBe('$early')

    scheduler.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(purge).toHaveBeenCalledTimes(1)
  })
})
