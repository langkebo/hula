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
export const BEACON_HISTORY_PLAYBACK_INTERVAL_MS = 700

/**
 * Beacon 历史轨迹加载与回放控制。
 *
 * - `load` 从 `MatrixBeaconService.getBeaconLocationHistory` 拉取位置事件，
 *   按时间升序并转换为地图显示所需的 GCJ-02 坐标。
 * - `togglePlayback` 以固定间隔推进当前轨迹点，到达末尾自动停止。
 */
export function useBeaconHistory() {
  const timerManager = useTimerManager()
  const points = ref<BeaconHistoryPoint[]>([])
  const loading = ref(false)
  const currentIndex = ref(0)
  const playing = ref(false)

  let playTimer: number | undefined
  // 并发加载保护：只采纳最后一次请求的结果
  let requestId = 0

  const total = computed(() => points.value.length)
  const currentPoint = computed<BeaconHistoryPoint | null>(() => points.value[currentIndex.value] ?? null)
  const progress = computed(() => (total.value ? currentIndex.value + 1 : 0))

  const stopPlayback = () => {
    if (playTimer !== undefined) {
      timerManager.clearInterval(playTimer)
      playTimer = undefined
    }
    playing.value = false
  }

  const reset = () => {
    stopPlayback()
    points.value = []
    currentIndex.value = 0
  }

  const load = async (roomId: string, beaconInfoEventId: string) => {
    const token = ++requestId
    reset()
    loading.value = true
    try {
      const history = await matrixBeaconService.getBeaconLocationHistory(
        roomId,
        beaconInfoEventId,
        BEACON_HISTORY_LIMIT
      )
      if (token !== requestId) return
      points.value = history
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
      currentIndex.value = 0
    } catch (error) {
      logger.warn('Failed to load beacon location history:', error)
      if (token === requestId) points.value = []
    } finally {
      if (token === requestId) loading.value = false
    }
  }

  const seek = (index: number) => {
    if (!points.value.length) return
    const clamped = Math.max(0, Math.min(points.value.length - 1, Math.round(index)))
    currentIndex.value = clamped
    if (clamped === points.value.length - 1) stopPlayback()
  }

  const startPlayback = () => {
    if (playing.value || points.value.length < 2) return
    if (currentIndex.value >= points.value.length - 1) currentIndex.value = 0
    playing.value = true
    playTimer = timerManager.setInterval(() => {
      if (currentIndex.value >= points.value.length - 1) {
        stopPlayback()
        return
      }
      currentIndex.value += 1
      if (currentIndex.value >= points.value.length - 1) stopPlayback()
    }, BEACON_HISTORY_PLAYBACK_INTERVAL_MS)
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
    currentIndex,
    currentPoint,
    total,
    progress,
    playing,
    load,
    seek,
    togglePlayback,
    stopPlayback,
    reset,
    dispose
  }
}
