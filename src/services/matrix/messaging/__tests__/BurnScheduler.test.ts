import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type BurnLedgerEntry,
  getDueBurns,
  loadBurnLedger,
  markBurnPurgeAttempt,
  markBurnPurged,
  resetBurnLedgerCache,
  upsertBurnEntry
} from '@/utils/burnLedger'
import { BurnScheduler } from '../BurnScheduler'
import { type BurnPurgeReason, BurnPurgeService } from '../burnPurge'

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
    const purge = vi.fn().mockResolvedValue(true)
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

  it('noticeMs 将清理延后，为已焚毁遮罩预留展示时间', async () => {
    const purge = vi.fn().mockResolvedValue(true)
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge, noticeMs: 2_500 })
    upsertBurnEntry('@a:test', baseEntry('$e1', Date.now() + 1_000))

    scheduler.start()
    await vi.advanceTimersByTimeAsync(3_499)
    expect(purge).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2)
    expect(purge).toHaveBeenCalledTimes(1)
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
    const purge = vi.fn().mockResolvedValue(true)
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

  it('drain 前先补偿待登记 track，再进行到期清理', async () => {
    const calls: string[] = []
    const purge = vi.fn(async () => {
      calls.push('purge')
      return true
    })
    const flushTrackRetries = vi.fn(async () => void calls.push('flush'))
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge, flushTrackRetries })
    upsertBurnEntry('@a:test', baseEntry('$e1', Date.now() + 1_000))

    scheduler.start()
    // 首次 drain 只武装定时器，不应误报顺序
    await vi.advanceTimersByTimeAsync(0)
    calls.length = 0

    await vi.advanceTimersByTimeAsync(1_001)
    expect(flushTrackRetries).toHaveBeenCalledWith('@a:test')
    // 补偿必须早于取到期集合：补偿可能回写 deleteAt
    expect(calls).toEqual(['flush', 'purge'])
    scheduler.stop()
  })

  it('到期后由清理管线把账本落 purged，且不会重复清理', async () => {
    const markPurged = vi.fn((userId: string, eventId: string) => markBurnPurged(userId, eventId))
    const purgeService = new BurnPurgeService({
      removeFromMemory: vi.fn(),
      deleteLocalRows: vi.fn(async () => {}),
      redactSearch: vi.fn(async () => {}),
      purgeMedia: vi.fn(async () => {}),
      markPurged,
      markPurgeAttempt: vi.fn(() => 1),
      settleConsumed: vi.fn()
    })
    const scheduler = new BurnScheduler({
      getUserId: () => '@a:test',
      purge: (userId, entries, reason) => purgeService.purge(userId, entries, reason)
    })
    upsertBurnEntry('@a:test', baseEntry('$e1', Date.now() + 1_000))

    scheduler.start()
    await vi.advanceTimersByTimeAsync(1_001)

    expect(markPurged).toHaveBeenCalledWith('@a:test', '$e1')
    expect(loadBurnLedger('@a:test').get('$e1')?.state).toBe('purged')

    // 已 purged 的条目不再进入到期集合，重扫也不会二次清理
    scheduler.rescan()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(markPurged).toHaveBeenCalledTimes(1)
    scheduler.stop()
  })

  it('清理失败时保留 pending，并按失败次数指数退避重试', async () => {
    const purgeService = new BurnPurgeService({
      removeFromMemory: vi.fn(),
      deleteLocalRows: vi.fn(async () => Promise.reject(new Error('db down'))),
      redactSearch: vi.fn(async () => {}),
      purgeMedia: vi.fn(async () => {}),
      markPurged: markBurnPurged,
      markPurgeAttempt: (userId, eventId) => markBurnPurgeAttempt(userId, eventId),
      settleConsumed: vi.fn()
    })
    const purge = vi.fn((userId: string, entries: BurnLedgerEntry[], reason: BurnPurgeReason) =>
      purgeService.purge(userId, entries, reason)
    )
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge })
    upsertBurnEntry('@a:test', baseEntry('$e1', Date.now() + 1_000))

    scheduler.start()
    await vi.advanceTimersByTimeAsync(1_001)
    expect(loadBurnLedger('@a:test').get('$e1')).toMatchObject({
      state: 'pending',
      purgeAttempts: 1
    })

    // 失败 1 次后退避 2s，期间不再触发
    purge.mockClear()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(purge).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_001)
    expect(purge).toHaveBeenCalledTimes(1)
    scheduler.stop()
  })
})
