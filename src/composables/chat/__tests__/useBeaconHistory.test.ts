import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

const { getBeaconLocationHistoryPageMock, wgs84ToGcj02Mock } = vi.hoisted(() => ({
  getBeaconLocationHistoryPageMock: vi.fn(),
  wgs84ToGcj02Mock: vi.fn((lat: number, lng: number) => ({ lat: lat + 0.01, lng: lng + 0.01 }))
}))

vi.mock('@/services/matrix/media/MatrixBeaconService', () => ({
  matrixBeaconService: {
    getBeaconLocationHistoryPage: getBeaconLocationHistoryPageMock
  }
}))

vi.mock('@/utils/CoordinateTransform', () => ({
  wgs84ToGcj02: wgs84ToGcj02Mock
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

import {
  BEACON_HISTORY_LIMIT,
  BEACON_HISTORY_PLAYBACK_MAX_DELAY_MS,
  BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS,
  resolveBeaconPlaybackDelay,
  useBeaconHistory
} from '@/composables/chat/useBeaconHistory'

type BeaconHistoryApi = ReturnType<typeof useBeaconHistory>

const mountComposable = () => {
  let api: BeaconHistoryApi | undefined
  const Wrapper = defineComponent({
    setup() {
      api = useBeaconHistory()
      return () => null
    }
  })
  const wrapper = mount(Wrapper)
  if (!api) throw new Error('useBeaconHistory did not initialize')
  return { api, wrapper }
}

const makeLocation = (overrides: Partial<Record<string, unknown>> = {}) => ({
  event_id: 'event',
  beacon_info_id: '$beacon_info',
  timestamp: 1000,
  latitude: 39.9,
  longitude: 116.3,
  ...overrides
})

describe('resolveBeaconPlaybackDelay', () => {
  it('按相邻点时间差计算并限制在上下限内', () => {
    expect(resolveBeaconPlaybackDelay(1000, 1500)).toBe(500)
    expect(resolveBeaconPlaybackDelay(1000, 1050)).toBe(BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS)
    expect(resolveBeaconPlaybackDelay(1000, 60000)).toBe(BEACON_HISTORY_PLAYBACK_MAX_DELAY_MS)
    expect(resolveBeaconPlaybackDelay(1000, 1000)).toBe(BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS)
    expect(resolveBeaconPlaybackDelay(1000, Number.NaN)).toBe(BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS)
  })
})

describe('useBeaconHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    getBeaconLocationHistoryPageMock.mockResolvedValue({
      locations: [
        makeLocation({ event_id: 'b', timestamp: 2000, latitude: 39.92, longitude: 116.32 }),
        makeLocation({ event_id: 'a', timestamp: 1000, latitude: 39.9, longitude: 116.3, uncertainty: 8, altitude: 50 })
      ]
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('加载历史并按时间升序转换为 GCJ-02 坐标', async () => {
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    expect(getBeaconLocationHistoryPageMock).toHaveBeenCalledWith('!room:id', '$beacon_info', {
      limit: BEACON_HISTORY_LIMIT
    })
    expect(api.loading.value).toBe(false)
    expect(api.error.value).toBe(false)
    expect(api.total.value).toBe(2)
    expect(api.points.value.map((point) => point.eventId)).toEqual(['a', 'b'])
    expect(api.points.value[0]).toEqual({
      eventId: 'a',
      timestamp: 1000,
      latitude: 39.91,
      longitude: 116.31,
      uncertainty: 8,
      altitude: 50
    })
    expect(api.currentIndex.value).toBe(0)
    expect(api.currentPoint.value?.eventId).toBe('a')
    expect(api.progress.value).toBe(1)
    wrapper.unmount()
  })

  it('加载失败时清空轨迹并标记 error，可通过 retry 恢复', async () => {
    getBeaconLocationHistoryPageMock.mockRejectedValueOnce(new Error('network'))
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    expect(api.points.value).toEqual([])
    expect(api.loading.value).toBe(false)
    expect(api.error.value).toBe(true)
    expect(api.currentPoint.value).toBeNull()
    expect(api.progress.value).toBe(0)

    await api.retry()

    expect(getBeaconLocationHistoryPageMock).toHaveBeenCalledTimes(2)
    expect(api.error.value).toBe(false)
    expect(api.total.value).toBe(2)
    wrapper.unmount()
  })

  it('空轨迹加载成功时不标记 error 且 hasMore 反映游标状态', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValueOnce({ locations: [], nextBatch: 'older' })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    expect(api.points.value).toEqual([])
    expect(api.error.value).toBe(false)
    expect(api.hasMore.value).toBe(true)
    wrapper.unmount()
  })

  it('回放按真实时间差推进并在末尾自动停止', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({
      locations: [
        makeLocation({ event_id: 'a', timestamp: 1000 }),
        makeLocation({ event_id: 'b', timestamp: 1500 }),
        makeLocation({ event_id: 'c', timestamp: 3000 })
      ]
    })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    expect(api.playing.value).toBe(true)

    vi.advanceTimersByTime(499)
    expect(api.currentIndex.value).toBe(0)
    vi.advanceTimersByTime(1)
    expect(api.currentIndex.value).toBe(1)
    expect(api.playing.value).toBe(true)

    vi.advanceTimersByTime(1499)
    expect(api.currentIndex.value).toBe(1)
    vi.advanceTimersByTime(1)
    expect(api.currentIndex.value).toBe(2)
    expect(api.playing.value).toBe(false)

    wrapper.unmount()
  })

  it('极短时间差按最小延迟推进，极长时间差按最大延迟推进', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({
      locations: [
        makeLocation({ event_id: 'a', timestamp: 1000 }),
        makeLocation({ event_id: 'b', timestamp: 1050 }),
        makeLocation({ event_id: 'c', timestamp: 61050 })
      ]
    })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    vi.advanceTimersByTime(BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS - 1)
    expect(api.currentIndex.value).toBe(0)
    vi.advanceTimersByTime(1)
    expect(api.currentIndex.value).toBe(1)

    vi.advanceTimersByTime(BEACON_HISTORY_PLAYBACK_MAX_DELAY_MS - 1)
    expect(api.currentIndex.value).toBe(1)
    vi.advanceTimersByTime(1)
    expect(api.currentIndex.value).toBe(2)
    expect(api.playing.value).toBe(false)
    wrapper.unmount()
  })

  it('再次播放时从起点重新开始', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({
      locations: [makeLocation({ event_id: 'a', timestamp: 1000 }), makeLocation({ event_id: 'b', timestamp: 1500 })]
    })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    vi.advanceTimersByTime(500)
    expect(api.currentIndex.value).toBe(1)
    expect(api.playing.value).toBe(false)

    api.togglePlayback()
    expect(api.playing.value).toBe(true)
    expect(api.currentIndex.value).toBe(0)

    vi.advanceTimersByTime(500)
    expect(api.currentIndex.value).toBe(1)
    wrapper.unmount()
  })

  it('seek 会夹取范围、重排回放定时器并在末点停止播放', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({
      locations: [
        makeLocation({ event_id: 'a', timestamp: 1000 }),
        makeLocation({ event_id: 'b', timestamp: 1500 }),
        makeLocation({ event_id: 'c', timestamp: 2000 })
      ]
    })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    vi.advanceTimersByTime(200)
    api.seek(1)
    vi.advanceTimersByTime(499)
    expect(api.currentIndex.value).toBe(1)
    vi.advanceTimersByTime(1)
    expect(api.currentIndex.value).toBe(2)
    expect(api.playing.value).toBe(false)

    api.togglePlayback()
    api.seek(99)
    expect(api.currentIndex.value).toBe(2)
    expect(api.playing.value).toBe(false)

    api.seek(-5)
    expect(api.currentIndex.value).toBe(0)
    wrapper.unmount()
  })

  it('loadMore 使用游标加载更早轨迹并按 eventId 去重合并', async () => {
    getBeaconLocationHistoryPageMock
      .mockResolvedValueOnce({
        locations: [makeLocation({ event_id: 'b', timestamp: 2000 }), makeLocation({ event_id: 'a', timestamp: 1000 })],
        nextBatch: 'cursor_1'
      })
      .mockResolvedValueOnce({
        locations: [makeLocation({ event_id: 'a', timestamp: 1000 }), makeLocation({ event_id: 'c', timestamp: 500 })]
      })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')
    expect(api.hasMore.value).toBe(true)

    await api.loadMore()

    expect(getBeaconLocationHistoryPageMock).toHaveBeenLastCalledWith('!room:id', '$beacon_info', {
      from: 'cursor_1',
      limit: BEACON_HISTORY_LIMIT
    })
    expect(api.points.value.map((point) => point.eventId)).toEqual(['c', 'a', 'b'])
    expect(api.hasMore.value).toBe(false)
    expect(api.loadingMore.value).toBe(false)

    await api.loadMore()
    expect(getBeaconLocationHistoryPageMock).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('loadMore 失败时保留已加载轨迹并重置 loadingMore', async () => {
    getBeaconLocationHistoryPageMock
      .mockResolvedValueOnce({
        locations: [makeLocation({ event_id: 'a', timestamp: 1000 })],
        nextBatch: 'cursor_1'
      })
      .mockRejectedValueOnce(new Error('network'))
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    await api.loadMore()

    expect(api.points.value.map((point) => point.eventId)).toEqual(['a'])
    expect(api.hasMore.value).toBe(true)
    expect(api.loadingMore.value).toBe(false)
    wrapper.unmount()
  })

  it('组件卸载时清理回放定时器', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({
      locations: [makeLocation({ event_id: 'a', timestamp: 1000 }), makeLocation({ event_id: 'b', timestamp: 1500 })]
    })
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')
    api.togglePlayback()
    expect(api.playing.value).toBe(true)

    wrapper.unmount()

    vi.advanceTimersByTime(5000)
    expect(api.currentIndex.value).toBe(0)
  })

  it('并发加载时只采纳最后一次请求结果', async () => {
    let resolveFirst: ((value: { locations: ReturnType<typeof makeLocation>[] }) => void) | undefined
    getBeaconLocationHistoryPageMock.mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
    getBeaconLocationHistoryPageMock.mockResolvedValueOnce({
      locations: [makeLocation({ event_id: 'latest', timestamp: 5000 })]
    })

    const { api, wrapper } = mountComposable()
    const firstLoad = api.load('!room:id', '$first')
    await api.load('!room:id', '$second')
    resolveFirst?.({ locations: [makeLocation({ event_id: 'stale', timestamp: 100 })] })
    await firstLoad

    expect(api.points.value.map((point) => point.eventId)).toEqual(['latest'])
    expect(api.loading.value).toBe(false)
    wrapper.unmount()
  })
})
