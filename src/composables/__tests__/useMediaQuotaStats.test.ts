import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeQuotaStats,
  makeQuotaStatsOk,
  makeQuotaStatsUnavailable
} from '@/services/matrix/media/__tests__/fixtures/quota'
import { useMediaQuotaStats } from '../useMediaQuotaStats'

const { getQuotaStatsMock, ensureSessionReadyMock } = vi.hoisted(() => ({
  getQuotaStatsMock: vi.fn(),
  ensureSessionReadyMock: vi.fn()
}))

vi.mock('@/services/matrix/media/MatrixMediaService', () => ({
  matrixMediaService: { getQuotaStats: getQuotaStatsMock }
}))

vi.mock('@/composables/common/useWindowSessionReady', () => ({
  useWindowSessionReady: () => ({ ensureSessionReady: ensureSessionReadyMock })
}))

describe('useMediaQuotaStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureSessionReadyMock.mockResolvedValue('ready')
  })

  it('取到配额时进入 ready 并保留用量', async () => {
    getQuotaStatsMock.mockResolvedValue(
      makeQuotaStatsOk(makeQuotaStats({ storageBytes: 1, mediaCount: 2, limitBytes: 3 }))
    )

    const quota = useMediaQuotaStats()
    void quota.load()
    await flushPromises()

    expect(quota.state.value).toBe('ready')
    expect(quota.stats.value).toEqual({
      storageBytes: 1,
      mediaCount: 2,
      limitBytes: 3,
      unlimited: false,
      limitSource: null,
      maxFileSize: null
    })
  })

  it('服务端不支持时进入 unsupported，用量清空', async () => {
    getQuotaStatsMock.mockResolvedValue(makeQuotaStatsUnavailable('unsupported'))

    const quota = useMediaQuotaStats()
    void quota.load()
    await flushPromises()

    expect(quota.state.value).toBe('unsupported')
    expect(quota.stats.value).toBeNull()
  })

  it('本次取不到时进入 unavailable，重试成功后回到 ready', async () => {
    getQuotaStatsMock
      .mockResolvedValueOnce(makeQuotaStatsUnavailable('unavailable'))
      .mockResolvedValueOnce(makeQuotaStatsOk(makeQuotaStats({ storageBytes: 5, mediaCount: 1, limitBytes: 10 })))

    const quota = useMediaQuotaStats()
    void quota.load()
    await flushPromises()
    expect(quota.state.value).toBe('unavailable')

    void quota.load()
    await flushPromises()
    expect(quota.state.value).toBe('ready')
    expect(quota.stats.value?.mediaCount).toBe(1)
  })

  it('先等待窗口会话就绪，再请求媒体配额（独立窗口冷启动）', async () => {
    getQuotaStatsMock.mockResolvedValue(
      makeQuotaStatsOk(makeQuotaStats({ storageBytes: 5, mediaCount: 1, limitBytes: 10 }))
    )
    let resolveSession!: (state: 'ready') => void
    ensureSessionReadyMock.mockReturnValue(
      new Promise<'ready'>((resolve) => {
        resolveSession = resolve
      })
    )

    const quota = useMediaQuotaStats()
    const pending = quota.load()
    await flushPromises()

    expect(getQuotaStatsMock).not.toHaveBeenCalled()
    expect(quota.state.value).toBe('loading')

    resolveSession('ready')
    await pending

    expect(ensureSessionReadyMock).toHaveBeenCalledTimes(1)
    expect(getQuotaStatsMock).toHaveBeenCalledTimes(1)
    expect(quota.state.value).toBe('ready')
    expect(quota.stats.value?.mediaCount).toBe(1)
  })

  it.each(['no-session', 'error'] as const)('会话未就绪(%s)时不请求配额并进入 unavailable', async (sessionState) => {
    ensureSessionReadyMock.mockResolvedValue(sessionState)

    const quota = useMediaQuotaStats()
    await quota.load()

    expect(getQuotaStatsMock).not.toHaveBeenCalled()
    expect(quota.state.value).toBe('unavailable')
    expect(quota.stats.value).toBeNull()
  })

  it('会话恢复失败后重试，就绪时回到 ready', async () => {
    ensureSessionReadyMock.mockResolvedValueOnce('error').mockResolvedValueOnce('ready')
    getQuotaStatsMock.mockResolvedValue(
      makeQuotaStatsOk(makeQuotaStats({ storageBytes: 1, mediaCount: 2, limitBytes: 3 }))
    )

    const quota = useMediaQuotaStats()
    await quota.load()
    expect(quota.state.value).toBe('unavailable')
    expect(getQuotaStatsMock).not.toHaveBeenCalled()

    await quota.load()
    expect(quota.state.value).toBe('ready')
    expect(getQuotaStatsMock).toHaveBeenCalledTimes(1)
  })
})
