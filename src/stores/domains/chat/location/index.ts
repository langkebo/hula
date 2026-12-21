import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { StoresEnum } from '@/enums'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import { type LocationData, matrixLocationService } from '@/services/matrix/media/MatrixLocationService'
import { startWatchingPosition } from '@/utils/geolocationAdapter'
import { createLogger } from '@/utils/Logger'
import { buildGeoUri } from '@/utils/location'

const logger = createLogger('LocationStore')

/** 到期自动停止失败后的退避重试间隔。 */
const EXPIRY_STOP_RETRY_DELAY_MS = 5000
/** 到期自动停止的最大连续重试次数：耗尽后放弃，避免失败任务永久占用定时器。 */
const EXPIRY_STOP_MAX_RETRIES = 3
/** 实时位置共享的周期发布间隔。 */
const LIVE_PUBLISH_INTERVAL_MS = 15000

/** 活跃信标状态（以 beacon_info 事件 ID 为键） */
interface ActiveBeacon {
  roomId: string
  owner: string
  description?: string | undefined
  timeout?: number | undefined
  /** beacon 起始时间戳（m.ts），用于计算到期时间 */
  timestamp: number
  isLive: boolean
  latestUri?: string | undefined
}

/**
 * 位置 / beacon 实时共享 Store。
 *
 * 统一管理 live share 的状态，替代组件里零散的局部 ref。
 * 覆盖「开启 → 周期发布 → 超时/手动停止 → 过期清理 → 会话恢复」完整闭环。
 */
export const useLocationStore = defineStore(StoresEnum.LOCATION, () => {
  const activeBeacons = ref<Map<string, ActiveBeacon>>(new Map())
  const currentLocation = ref<LocationData | null>(null)

  /** 当前用户仍处于 live 的信标（他人信标仅展示，不参与本地共享态）。 */
  const ownLiveBeaconIds = computed<string[]>(() => {
    const userId = matrixClientService.getUserId()
    if (!userId) return []
    const ids: string[] = []
    for (const [beaconInfoEventId, beacon] of activeBeacons.value) {
      if (beacon.isLive && beacon.owner === userId) ids.push(beaconInfoEventId)
    }
    return ids
  })
  const sharing = computed(() => ownLiveBeaconIds.value.length > 0)

  /** 到期定时器（以 beacon_info 事件 ID 为键），到期后自动停止对应信标。 */
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 到期自动停止的连续失败次数（以 beacon_info 事件 ID 为键），成功后清零。 */
  const expiryStopRetryCounts = new Map<string, number>()
  /** 周期发布会话（以 beacon_info 事件 ID 为键）：位置监听 + 15s 定时发布。 */
  const liveSessions = new Map<
    string,
    { stopWatch: () => void; timer: ReturnType<typeof setInterval> | null; latest: LocationData | null }
  >()

  function stopLiveTracking(beaconInfoEventId: string): void {
    const session = liveSessions.get(beaconInfoEventId)
    if (!session) return
    if (session.timer !== null) {
      clearInterval(session.timer)
    }
    session.stopWatch()
    liveSessions.delete(beaconInfoEventId)
  }

  function stopAllLiveTracking(): void {
    for (const beaconInfoEventId of Array.from(liveSessions.keys())) {
      stopLiveTracking(beaconInfoEventId)
    }
  }

  /**
   * 启动实时发布：监听设备位置并每 15s 重发最新位置。
   * 停止/过期/重建会话时必须调用 stopLiveTracking，确保不再后台定位与上报。
   */
  function startLiveTracking(beaconInfoEventId: string): void {
    const beacon = activeBeacons.value.get(beaconInfoEventId)
    if (!beacon?.isLive) return
    stopLiveTracking(beaconInfoEventId)

    const session: {
      stopWatch: () => void
      timer: ReturnType<typeof setInterval> | null
      latest: LocationData | null
    } = {
      stopWatch: () => {},
      timer: null,
      latest: null
    }
    liveSessions.set(beaconInfoEventId, session)

    session.stopWatch = startWatchingPosition(
      (position) => {
        if (liveSessions.get(beaconInfoEventId) !== session) return
        const location: LocationData = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          ...(typeof position.coords.altitude === 'number' && Number.isFinite(position.coords.altitude)
            ? { altitude: position.coords.altitude }
            : {}),
          timestamp: position.timestamp
        }
        session.latest = location
        currentLocation.value = location
        void publishLocation(beaconInfoEventId, location).catch((error) => {
          logger.warn('位置更新发布失败，等待周期重试:', error)
        })
      },
      (error) => {
        logger.warn('实时位置监听失败，等待下次更新或周期重试:', error)
      }
    )
    session.timer = setInterval(() => {
      if (liveSessions.get(beaconInfoEventId) !== session || !session.latest) return
      void publishLocation(beaconInfoEventId, session.latest).catch((error) => {
        logger.warn('周期位置发布失败:', error)
      })
    }, LIVE_PUBLISH_INTERVAL_MS)
  }

  function clearExpiryTimer(beaconInfoEventId: string): void {
    const timer = expiryTimers.get(beaconInfoEventId)
    if (timer !== undefined) {
      clearTimeout(timer)
      expiryTimers.delete(beaconInfoEventId)
    }
  }

  function clearAllExpiryTimers(): void {
    for (const timer of expiryTimers.values()) {
      clearTimeout(timer)
    }
    expiryTimers.clear()
    expiryStopRetryCounts.clear()
  }

  /** 依据 timestamp + timeout 计算剩余时长并排定到期定时器；到期即调用 stopLiveShare。 */
  function scheduleExpiry(beaconInfoEventId: string, beacon: ActiveBeacon): void {
    clearExpiryTimer(beaconInfoEventId)
    if (beacon.timeout === undefined || beacon.timeout <= 0) return

    const remaining = beacon.timestamp + beacon.timeout - Date.now()
    if (remaining <= 0) {
      // 已过期：立即停止（信标已写入 activeBeacons，stopLiveShare 可定位到它）
      void stopLiveShare(beaconInfoEventId).catch((error) => handleExpiryStopFailure(beaconInfoEventId, error))
      return
    }

    expiryTimers.set(
      beaconInfoEventId,
      setTimeout(() => {
        expiryTimers.delete(beaconInfoEventId)
        void stopLiveShare(beaconInfoEventId).catch((error) => handleExpiryStopFailure(beaconInfoEventId, error))
      }, remaining)
    )
  }

  /**
   * 到期自动停止失败时的兜底：短暂退避后重新调度 stopLiveShare。
   * 否则定时器已删除、isLive/sharing 未复位，信标会永久卡在 live 态。
   */
  function handleExpiryStopFailure(beaconInfoEventId: string, error: unknown): void {
    const attempts = (expiryStopRetryCounts.get(beaconInfoEventId) ?? 0) + 1
    if (attempts > EXPIRY_STOP_MAX_RETRIES) {
      expiryStopRetryCounts.delete(beaconInfoEventId)
      logger.error(`到期自动停止连续失败 ${EXPIRY_STOP_MAX_RETRIES} 次，放弃重试:`, beaconInfoEventId, error)
      return
    }
    expiryStopRetryCounts.set(beaconInfoEventId, attempts)
    logger.warn(`到期自动停止失败（第 ${attempts} 次），短暂退避后重试:`, beaconInfoEventId, error)
    expiryTimers.set(
      beaconInfoEventId,
      setTimeout(() => {
        expiryTimers.delete(beaconInfoEventId)
        void stopLiveShare(beaconInfoEventId).catch((err) => handleExpiryStopFailure(beaconInfoEventId, err))
      }, EXPIRY_STOP_RETRY_DELAY_MS)
    )
  }

  /**
   * 开启实时位置共享：创建 beacon_info，取一次当前位置并发布首个 m.beacon。
   * 返回 beacon_info 事件 ID（供后续 publishLocation / stopLiveShare 使用）。
   */
  async function startLiveShare(roomId: string, description?: string, timeout?: number): Promise<string> {
    const beacon = await matrixBeaconService.createBeacon({
      roomId,
      ...(description !== undefined ? { description } : {}),
      ...(timeout !== undefined ? { timeout } : {})
    })

    // 本地会话以开启时刻为起始时间（服务端 m.ts 即创建时刻，二者相差毫秒级），
    // 与 SDK checkLiveness 的「timestamp + timeout」口径一致。
    const active: ActiveBeacon = {
      roomId,
      owner: beacon.user_id,
      description: beacon.description,
      timeout: beacon.timeout,
      timestamp: Date.now(),
      isLive: beacon.is_live,
      latestUri: undefined
    }
    activeBeacons.value.set(beacon.event_id, active)
    scheduleExpiry(beacon.event_id, active)

    try {
      const location = await matrixLocationService.getCurrentPosition()
      await publishLocation(beacon.event_id, location)
    } catch (error) {
      // 信标已创建成功，定位失败不阻塞共享开启（后续由位置监听与周期发布重试）
      logger.warn('获取初始位置失败，信标已创建但未发布位置:', error)
    }

    startLiveTracking(beacon.event_id)

    return beacon.event_id
  }

  /** 发布一次信标位置（m.beacon 事件），并更新 latestUri / currentLocation。 */
  async function publishLocation(beaconInfoEventId: string, loc: LocationData): Promise<void> {
    const beacon = activeBeacons.value.get(beaconInfoEventId)
    if (!beacon) {
      logger.warn('publishLocation: 未找到 beaconInfoEventId', beaconInfoEventId)
      return
    }

    // 停止（含到期自动停止）后不得继续后台定位并上报（Blocker 1：隐私级）。
    if (!beacon.isLive) {
      logger.warn('publishLocation: 信标已停止，跳过位置发布', beaconInfoEventId)
      return
    }

    await matrixBeaconService.updateBeaconLocation({
      roomId: beacon.roomId,
      beaconInfoEventId,
      latitude: loc.latitude,
      longitude: loc.longitude,
      ...(loc.accuracy !== undefined ? { uncertainty: loc.accuracy } : {}),
      ...(loc.altitude !== undefined ? { altitude: loc.altitude } : {})
    })

    const latestUri = buildGeoUri({
      latitude: loc.latitude,
      longitude: loc.longitude,
      uncertainty: loc.accuracy,
      altitude: loc.altitude
    })
    activeBeacons.value.set(beaconInfoEventId, { ...beacon, latestUri })
    currentLocation.value = { ...loc }
  }

  /** 停止实时共享：发送 live:false 的 beacon_info state event，并关闭共享标志。 */
  async function stopLiveShare(beaconInfoEventId: string): Promise<void> {
    const beacon = activeBeacons.value.get(beaconInfoEventId)
    if (!beacon) return

    clearExpiryTimer(beaconInfoEventId)

    const stopped = await matrixBeaconService.stopBeacon(beacon.roomId, beaconInfoEventId)
    if (!stopped) {
      throw new Error('停止信标失败')
    }

    stopLiveTracking(beaconInfoEventId)
    activeBeacons.value.set(beaconInfoEventId, { ...beacon, isLive: false })
    // 停止成功即清零失败计数，避免同一信标下一次到期被历史失败次数拖累。
    expiryStopRetryCounts.delete(beaconInfoEventId)
    currentLocation.value = null
  }

  /**
   * 会话恢复：从服务端重建某房间的活跃信标并恢复共享态。
   * 重连 / 重启后调用（app 就绪或进入房间时），并为仍 live 的信标重建到期定时器。
   * 采用合并语义：只替换该房间的信标，不覆盖其它房间仍在共享的信标及其到期定时器。
   */
  async function restoreActiveBeacons(roomId: string, isStale?: () => boolean): Promise<void> {
    const beacons = await matrixBeaconService.getActiveBeacons(roomId)

    // 异步返回后先做一次失效判定：调用方若已切到别的房间，丢弃本次结果，
    // 避免旧房间的恢复结果覆盖新房间的信标与共享状态（H-10）。
    if (isStale?.()) {
      logger.info(`[LocationStore] 房间已切换，丢弃过期的信标恢复结果: ${roomId}`)
      return
    }

    // 合并语义：仅清除该房间下的旧信标及其到期定时器，不触碰其它房间的信标。
    const currentUserId = matrixClientService.getUserId()
    for (const [beaconInfoEventId, beacon] of activeBeacons.value) {
      if (beacon.roomId === roomId) {
        clearExpiryTimer(beaconInfoEventId)
        stopLiveTracking(beaconInfoEventId)
        activeBeacons.value.delete(beaconInfoEventId)
      }
    }

    for (const beacon of beacons) {
      const active: ActiveBeacon = {
        roomId: beacon.room_id,
        owner: beacon.user_id,
        description: beacon.description,
        timeout: beacon.timeout,
        timestamp: beacon.last_updated,
        isLive: beacon.is_live,
        latestUri: undefined
      }
      activeBeacons.value.set(beacon.event_id, active)
      scheduleExpiry(beacon.event_id, active)
      const remaining =
        active.timeout === undefined || active.timeout <= 0 ? Infinity : active.timestamp + active.timeout - Date.now()
      if (active.isLive && currentUserId !== null && active.owner === currentUserId && remaining > 0) {
        startLiveTracking(beacon.event_id)
      }
    }

    currentLocation.value = null
  }

  /** 重置所有位置 / 信标状态。 */
  function reset(): void {
    stopAllLiveTracking()
    clearAllExpiryTimers()
    activeBeacons.value = new Map()
    currentLocation.value = null
  }

  return {
    activeBeacons,
    sharing,
    ownLiveBeaconIds,
    currentLocation,
    startLiveShare,
    publishLocation,
    stopLiveShare,
    restoreActiveBeacons,
    reset
  }
})
