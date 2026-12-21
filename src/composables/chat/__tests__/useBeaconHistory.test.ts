import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

const { getBeaconLocationHistoryMock, wgs84ToGcj02Mock } = vi.hoisted(() => ({
  getBeaconLocationHistoryMock: vi.fn(),
  wgs84ToGcj02Mock: vi.fn((lat: number, lng: number) => ({ lat: lat + 0.01, lng: lng + 0.01 }))
}))

vi.mock('@/services/matrix/media/MatrixBeaconService', () => ({
  matrixBeaconService: {
    getBeaconLocationHistory: getBeaconLocationHistoryMock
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
  BEACON_HISTORY_PLAYBACK_INTERVAL_MS,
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

describe('useBeaconHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    getBeaconLocationHistoryMock.mockResolvedValue([
      makeLocation({ event_id: 'b', timestamp: 2000, latitude: 39.92, longitude: 116.32 }),
      makeLocation({ event_id: 'a', timestamp: 1000, latitude: 39.9, longitude: 116.3, uncertainty: 8, altitude: 50 })
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('加载历史并按时间升序转换为 GCJ-02 坐标', async () => {
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    expect(getBeaconLocationHistoryMock).toHaveBeenCalledWith('!room:id', '$beacon_info', BEACON_HISTORY_LIMIT)
    expect(api.loading.value).toBe(false)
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

  it('加载失败时清空轨迹且不抛错', async () => {
    getBeaconLocationHistoryMock.mockRejectedValueOnce(new Error('network'))
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    expect(api.points.value).toEqual([])
    expect(api.loading.value).toBe(false)
    expect(api.currentPoint.value).toBeNull()
    expect(api.progress.value).toBe(0)
    wrapper.unmount()
  })

  it('回放按固定间隔推进并在末尾自动停止', async () => {
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    expect(api.playing.value).toBe(true)

    vi.advanceTimersByTime(BEACON_HISTORY_PLAYBACK_INTERVAL_MS)
    expect(api.currentIndex.value).toBe(1)
    expect(api.playing.value).toBe(false)

    wrapper.unmount()
  })

  it('再次播放时从起点重新开始', async () => {
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    vi.advanceTimersByTime(BEACON_HISTORY_PLAYBACK_INTERVAL_MS)
    expect(api.currentIndex.value).toBe(1)
    expect(api.playing.value).toBe(false)

    api.togglePlayback()
    expect(api.playing.value).toBe(true)
    expect(api.currentIndex.value).toBe(0)

    vi.advanceTimersByTime(BEACON_HISTORY_PLAYBACK_INTERVAL_MS)
    expect(api.currentIndex.value).toBe(1)
    wrapper.unmount()
  })

  it('seek 会夹取范围并在末点停止播放', async () => {
    getBeaconLocationHistoryMock.mockResolvedValue([
      makeLocation({ event_id: 'a', timestamp: 1000 }),
      makeLocation({ event_id: 'b', timestamp: 2000 }),
      makeLocation({ event_id: 'c', timestamp: 3000 })
    ])
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')

    api.togglePlayback()
    api.seek(99)
    expect(api.currentIndex.value).toBe(2)
    expect(api.playing.value).toBe(false)

    api.seek(-5)
    expect(api.currentIndex.value).toBe(0)
    wrapper.unmount()
  })

  it('组件卸载时清理回放定时器', async () => {
    const { api, wrapper } = mountComposable()
    await api.load('!room:id', '$beacon_info')
    api.togglePlayback()
    expect(api.playing.value).toBe(true)

    wrapper.unmount()

    vi.advanceTimersByTime(BEACON_HISTORY_PLAYBACK_INTERVAL_MS)
    expect(api.currentIndex.value).toBe(0)
  })

  it('并发加载时只采纳最后一次请求结果', async () => {
    let resolveFirst: ((value: ReturnType<typeof makeLocation>[]) => void) | undefined
    getBeaconLocationHistoryMock.mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
    getBeaconLocationHistoryMock.mockResolvedValueOnce([makeLocation({ event_id: 'latest', timestamp: 5000 })])

    const { api, wrapper } = mountComposable()
    const firstLoad = api.load('!room:id', '$first')
    await api.load('!room:id', '$second')
    resolveFirst?.([makeLocation({ event_id: 'stale', timestamp: 100 })])
    await firstLoad

    expect(api.points.value.map((point) => point.eventId)).toEqual(['latest'])
    expect(api.loading.value).toBe(false)
    wrapper.unmount()
  })
})
