import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type BurnLedgerEntry, getBurnEntry, resetBurnLedgerCache, upsertBurnEntry } from '@/utils/burnLedger'
import { getPendingBurnRead, recordPendingBurnRead, resetPendingBurnReadCache } from '@/utils/pendingBurnReads'
import { flushBurnTrackRetries, MAX_TRACK_ATTEMPTS, registerBurnTrack } from '../burnTrackRetry'

const { trackBurn } = vi.hoisted(() => ({ trackBurn: vi.fn() }))

vi.mock('../MatrixBurnAfterReadService', () => ({
  matrixBurnAfterReadService: { trackBurn }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

const USER = '@me:test'
const INPUT = { roomId: '!r:test', eventId: '$e', ttlMs: 60_000, mediaUrls: ['mxc://a'] }

const entry = (eventId: string, overrides: Partial<BurnLedgerEntry> = {}): BurnLedgerEntry => ({
  eventId,
  roomId: '!r:test',
  senderId: USER,
  ttlMs: 60_000,
  deleteAt: 0,
  state: 'pending',
  mediaUrls: [],
  updatedAt: 1,
  trackState: 'pending',
  trackAttempts: 0,
  ...overrides
})

describe('burnTrackRetry', () => {
  beforeEach(() => {
    localStorage.clear()
    resetBurnLedgerCache()
    resetPendingBurnReadCache()
    trackBurn.mockReset()
  })

  it('登记成功标记 tracked，并用已读回执回写 deleteAt', async () => {
    upsertBurnEntry(USER, entry('$e'))
    recordPendingBurnRead('$e', 1_000)
    trackBurn.mockResolvedValue(true)

    await expect(registerBurnTrack(USER, INPUT)).resolves.toBe(true)

    expect(trackBurn).toHaveBeenCalledWith('!r:test', {
      eventId: '$e',
      ttlMs: 60_000,
      media: [{ url: 'mxc://a' }]
    })
    const stored = getBurnEntry(USER, '$e')
    expect(stored?.trackState).toBe('tracked')
    // 已读回执先于 track 到达：deleteAt = readAt + ttlMs
    expect(stored?.deleteAt).toBe(61_000)
    expect(getPendingBurnRead('$e')).toBeNull()
  })

  it('登记失败保留 pending 补偿状态，且不清除待处理回执', async () => {
    upsertBurnEntry(USER, entry('$e'))
    recordPendingBurnRead('$e', 1_000)
    trackBurn.mockResolvedValue(false)

    await expect(registerBurnTrack(USER, INPUT)).resolves.toBe(false)

    const stored = getBurnEntry(USER, '$e')
    expect(stored?.trackState).toBe('pending')
    expect(stored?.deleteAt).toBe(0)
    expect(getPendingBurnRead('$e')).toBe(1_000)
  })

  it('参数非法时不发请求', async () => {
    await expect(registerBurnTrack('', INPUT)).resolves.toBe(false)
    await expect(registerBurnTrack(USER, { ...INPUT, ttlMs: 0 })).resolves.toBe(false)
    await expect(registerBurnTrack(USER, { ...INPUT, eventId: '' })).resolves.toBe(false)

    expect(trackBurn).not.toHaveBeenCalled()
  })

  it('flush 重试待补偿条目并累加重试次数', async () => {
    upsertBurnEntry(USER, entry('$e'))
    trackBurn.mockResolvedValue(true)

    await flushBurnTrackRetries(USER)

    expect(trackBurn).toHaveBeenCalledTimes(1)
    const stored = getBurnEntry(USER, '$e')
    expect(stored?.trackState).toBe('tracked')
    expect(stored?.trackAttempts).toBe(1)
  })

  it('超过重试上限后标记 failed 并停止补偿', async () => {
    upsertBurnEntry(USER, entry('$e', { trackAttempts: MAX_TRACK_ATTEMPTS }))
    trackBurn.mockResolvedValue(true)

    await flushBurnTrackRetries(USER)

    // 第 MAX+1 次尝试不再请求服务端，直接放弃
    expect(trackBurn).not.toHaveBeenCalled()
    expect(getBurnEntry(USER, '$e')?.trackState).toBe('failed')
  })

  it('没有待补偿条目时不请求服务端', async () => {
    upsertBurnEntry(USER, entry('$e', { trackState: 'tracked' }))

    await flushBurnTrackRetries(USER)

    expect(trackBurn).not.toHaveBeenCalled()
  })
})
