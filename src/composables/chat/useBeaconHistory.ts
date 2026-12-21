import { computed, onUnmounted, ref } from 'vue'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import { wgs84ToGcj02 } from '@/utils/CoordinateTransform'
import { createLogger } from '@/utils/Logger'
import { useTimerManager } from '@/utils/TimerManager'

const logger = createLogger('useBeaconHistory')

/** 轨迹点：坐标为 GCJ-02，可直接交给 `StaticProxyMap` 显示 */
export interface BeaconHistoryPoint {
  eventId: string
  timestamp: number
  latitude: number
  longitude: number
  uncertainty?: number | undefined
  altitude?: number | undefined
}

export const BEACON_HISTORY_LIMIT = 200
export const BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS = 200
export const BEACON_HISTORY_PLAYBACK_MAX_DELAY_MS = 3000

/**
 * 根据相邻轨迹点的真实时间差计算回放间隔，并限制在可感知的上下限内，
 * 避免长时间共享过程中出现数分钟停顿或毫秒级闪现。
 */
export function resolveBeaconPlaybackDelay(currentTimestamp: number, nextTimestamp: number): number {
  const gap = nextTimestamp - currentTimestamp
  if (!Number.isFinite(gap) || gap <= 0) return BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS
  return Math.min(BEACON_HISTORY_PLAYBACK_MAX_DELAY_MS, Math.max(BEACON_HISTORY_PLAYBACK_MIN_DELAY_MS, gap))
}

const toHistoryPoints = (
  locations: Awaited<ReturnType<typeof matrixBeaconService.getBeaconLocationHistoryPage>>['locations']
): BeaconHistoryPoint[] =>
  locations
    .map((item) => {
      const gcj = wgs84ToGcj02(item.latitude, item.longitude)
      return {
        eventId: item.event_id,
        timestamp: item.timestamp,
        latitude: gcj.lat,
        longitude: gcj.lng,
        uncertainty: item.uncertainty,
        altitude: item.altitude
      }
    })
    .sort((a, b) => a.timestamp - b.timestamp)

/**
 * Beacon 历史轨迹加载与回放控制。
 *
 * - `load` 从 `MatrixBeaconService.getBeaconLocationHistoryPage` 拉取位置事件，
 *   按时间升序并转换为地图显示所需的 GCJ-02 坐标；失败时置 `error` 以区分空态。
 * - `loadMore` 使用上一页游标继续加载更早轨迹，按 eventId 去重后合并。
 * - `togglePlayback` 按相邻点真实时间差推进当前轨迹点，到达末尾自动停止。
 */
export function useBeaconHistory() {
  const timerManager = useTimerManager()
  const points = ref<BeaconHistoryPoint[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref(false)
  const hasMore = ref(false)
  const currentIndex = ref(0)
  const playing = ref(false)

  let playTimer: number | undefined
  let nextBatch: string | undefined
  let lastRequest: { roomId: string; beaconInfoEventId: string } | undefined
  // 并发加载保护：只采纳最后一次请求的结果
  let requestId = 0

  const total = computed(() => points.value.length)
  const currentPoint = computed<BeaconHistoryPoint | null>(() => points.value[currentIndex.value] ?? null)
  const progress = computed(() => (total.value ? currentIndex.value + 1 : 0))

  const clearPlayTimer = () => {
    if (playTimer !== undefined) {
      timerManager.clearTimeout(playTimer)
      playTimer = undefined
    }
  }

  const stopPlayback = () => {
    clearPlayTimer()
    playing.value = false
  }

  const reset = () => {
    stopPlayback()
    points.value = []
    currentIndex.value = 0
    error.value = false
    hasMore.value = false
    loadingMore.value = false
    nextBatch = undefined
  }

  const load = async (roomId: string, beaconInfoEventId: string) => {
    const token = ++requestId
    lastRequest = { roomId, beaconInfoEventId }
    reset()
    loading.value = true
    try {
      const page = await matrixBeaconService.getBeaconLocationHistoryPage(roomId, beaconInfoEventId, {
        limit: BEACON_HISTORY_LIMIT
      })
      if (token !== requestId) return
      points.value = toHistoryPoints(page.locations)
      nextBatch = page.nextBatch
      hasMore.value = Boolean(page.nextBatch)
      currentIndex.value = 0
    } catch (err) {
      logger.warn('Failed to load beacon location history:', err)
      if (token === requestId) {
        points.value = []
        error.value = true
        nextBatch = undefined
        hasMore.value = false
      }
    } finally {
      if (token === requestId) loading.value = false
    }
  }

  const loadMore = async () => {
    if (!nextBatch || loading.value || loadingMore.value || !lastRequest) return
    const token = requestId
    const from = nextBatch
    loadingMore.value = true
    try {
      const page = await matrixBeaconService.getBeaconLocationHistoryPage(
        lastRequest.roomId,
        lastRequest.beaconInfoEventId,
        { from, limit: BEACON_HISTORY_LIMIT }
      )
      if (token !== requestId) return
      stopPlayback()
      const byId = new Map<string, BeaconHistoryPoint>()
      for (const point of [...points.value, ...toHistoryPoints(page.locations)]) {
        byId.set(point.eventId, point)
      }
      points.value = [...byId.values()].sort((a, b) => a.timestamp - b.timestamp)
      currentIndex.value = 0
      nextBatch = page.nextBatch
      hasMore.value = Boolean(page.nextBatch)
    } catch (err) {
      logger.warn('Failed to load more beacon location history:', err)
    } finally {
      if (token === requestId) loadingMore.value = false
    }
  }

  const retry = async () => {
    if (!lastRequest) return
    await load(lastRequest.roomId, lastRequest.beaconInfoEventId)
  }

  const seek = (index: number) => {
    if (!points.value.length) return
    const lastIndex = points.value.length - 1
    const clamped = Math.max(0, Math.min(lastIndex, Math.round(index)))
    currentIndex.value = clamped
    if (clamped === lastIndex) {
      stopPlayback()
      return
    }
    if (playing.value) {
      clearPlayTimer()
      scheduleNextStep()
    }
  }

  const scheduleNextStep = () => {
    if (!playing.value) return
    const lastIndex = points.value.length - 1
    if (currentIndex.value >= lastIndex) {
      stopPlayback()
      return
    }
    const current = points.value[currentIndex.value]
    const next = points.value[currentIndex.value + 1]
    if (!current || !next) {
      stopPlayback()
      return
    }
    playTimer = timerManager.setTimeout(
      () => {
        playTimer = undefined
        if (!playing.value) return
        if (currentIndex.value >= points.value.length - 1) {
          stopPlayback()
          return
        }
        currentIndex.value += 1
        if (currentIndex.value >= points.value.length - 1) stopPlayback()
        else scheduleNextStep()
      },
      resolveBeaconPlaybackDelay(current.timestamp, next.timestamp)
    )
  }

  const startPlayback = () => {
    if (playing.value || points.value.length < 2) return
    if (currentIndex.value >= points.value.length - 1) currentIndex.value = 0
    playing.value = true
    scheduleNextStep()
  }

  const togglePlayback = () => {
    if (playing.value) stopPlayback()
    else startPlayback()
  }

  const dispose = () => {
    requestId += 1
    stopPlayback()
  }

  onUnmounted(dispose)

  return {
    points,
    loading,
    loadingMore,
    error,
    hasMore,
    currentIndex,
    currentPoint,
    total,
    progress,
    playing,
    load,
    loadMore,
    retry,
    seek,
    togglePlayback,
    stopPlayback,
    reset,
    dispose
  }
}
