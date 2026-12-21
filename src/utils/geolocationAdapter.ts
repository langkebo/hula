import { invoke } from '@tauri-apps/api/core'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('GeolocationAdapter')

export interface AdapterPositionOptions {
  enableHighAccuracy?: boolean
  timeout?: number
  maximumAge?: number
}

/** 与 GeolocationPositionError 结构兼容的错误类型（原生路径无法返回宿主对象） */
export interface AdapterGeolocationError extends Error {
  readonly code: number
  readonly PERMISSION_DENIED: 1
  readonly POSITION_UNAVAILABLE: 2
  readonly TIMEOUT: 3
}

type NativeErrorKey =
  | 'permission_denied'
  | 'position_unavailable'
  | 'location_services_disabled'
  | 'unsupported'
  | 'timeout'

interface NativePositionPayload {
  latitude: number
  longitude: number
  accuracy: number
  altitude: number | null
  altitudeAccuracy: number | null
  heading: number | null
  speed: number | null
  timestamp: number
}

interface NativeWatchSnapshot {
  position: NativePositionPayload | null
  error: string | null
}

const NATIVE_ERROR_CODE_MAP: Record<NativeErrorKey, number> = {
  permission_denied: 1,
  position_unavailable: 2,
  location_services_disabled: 2,
  unsupported: 2,
  timeout: 3
}

const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_MAXIMUM_AGE_MS = 60000
const NATIVE_AUTH_TIMEOUT_MS = 60000
const NATIVE_WATCH_INTERVAL_MS = 5000

export function createGeolocationError(code: number, message = 'geolocation error'): AdapterGeolocationError {
  const error = new Error(message) as AdapterGeolocationError
  Object.defineProperties(error, {
    code: { value: code, enumerable: true },
    PERMISSION_DENIED: { value: 1 },
    POSITION_UNAVAILABLE: { value: 2 },
    TIMEOUT: { value: 3 }
  })
  return error
}

/**
 * Apple 平台（macOS / iOS）：WKWebView 未实现 geolocation 委托，网页 API 可能恒返回
 * PERMISSION_DENIED，统一走自研 CoreLocation 命令 `get_geolocation_position` 兜底。
 */
export function isAppleNativeGeolocation(): boolean {
  const platform = import.meta.env.TAURI_ENV_PLATFORM
  return hasTauriRuntime() && (platform === 'darwin' || platform === 'ios')
}

/**
 * Android 原生持续定位：实时位置共享期间由前台定位服务采集位置（退后台 JS 定时器会被挂起），
 * 前端轮询插件快照后仍走 Matrix SDK 服务层上报。
 */
export function isAndroidNativeGeolocation(): boolean {
  const platform = import.meta.env.TAURI_ENV_PLATFORM
  return hasTauriRuntime() && platform === 'android'
}

export function isGeolocationSupported(): boolean {
  if (isAppleNativeGeolocation() || isAndroidNativeGeolocation()) return true
  return typeof navigator !== 'undefined' && Boolean(navigator.geolocation)
}

/** 从任意定位错误对象安全提取数值错误码（无匹配时返回 0） */
export function getGeolocationErrorCode(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (typeof code === 'number') return code
  }
  return 0
}

function extractNativeErrorKey(raw: unknown): NativeErrorKey {
  const value =
    typeof raw === 'string'
      ? raw
      : raw instanceof Error
        ? raw.message
        : raw && typeof raw === 'object' && 'message' in raw
          ? String((raw as { message: unknown }).message)
          : ''
  if (value in NATIVE_ERROR_CODE_MAP) return value as NativeErrorKey
  return 'position_unavailable'
}

function toNativeGeolocationError(raw: unknown): AdapterGeolocationError {
  const key = extractNativeErrorKey(raw)
  return createGeolocationError(NATIVE_ERROR_CODE_MAP[key], key)
}

function buildNativePosition(payload: NativePositionPayload): GeolocationPosition {
  const coords = {
    latitude: payload.latitude,
    longitude: payload.longitude,
    accuracy: payload.accuracy,
    altitude: payload.altitude,
    altitudeAccuracy: payload.altitudeAccuracy,
    heading: payload.heading,
    speed: payload.speed,
    toJSON: () => ({
      latitude: payload.latitude,
      longitude: payload.longitude,
      accuracy: payload.accuracy,
      altitude: payload.altitude,
      altitudeAccuracy: payload.altitudeAccuracy,
      heading: payload.heading,
      speed: payload.speed
    })
  } as GeolocationCoordinates
  return {
    coords,
    timestamp: payload.timestamp,
    toJSON: () => ({ coords, timestamp: payload.timestamp })
  } as GeolocationPosition
}

export async function requestCurrentPosition(options: AdapterPositionOptions = {}): Promise<GeolocationPosition> {
  const resolved = {
    enableHighAccuracy: options.enableHighAccuracy ?? true,
    timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
    maximumAge: options.maximumAge ?? DEFAULT_MAXIMUM_AGE_MS
  }
  if (isAppleNativeGeolocation()) {
    try {
      const payload = await invoke<NativePositionPayload>('get_geolocation_position', {
        timeoutMs: resolved.timeout,
        authTimeoutMs: NATIVE_AUTH_TIMEOUT_MS
      })
      return buildNativePosition(payload)
    } catch (err) {
      logger.error('原生定位获取失败', err)
      throw toNativeGeolocationError(err)
    }
  }
  return new Promise<GeolocationPosition>((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(createGeolocationError(2, 'geolocation unsupported'))
      return
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, resolved)
  })
}

function startNavigatorWatch(
  onUpdate: (position: GeolocationPosition) => void,
  onError: (error: unknown) => void,
  resolved: Required<AdapterPositionOptions>
): () => void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError(createGeolocationError(2, 'geolocation unsupported'))
    return () => {}
  }
  const watchId = navigator.geolocation.watchPosition(onUpdate, (error) => onError(error), resolved)
  return () => {
    navigator.geolocation.clearWatch(watchId)
  }
}

function startNativeWatch(
  onUpdate: (position: GeolocationPosition) => void,
  onError: (error: unknown) => void,
  resolved: Required<AdapterPositionOptions>
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let fallbackStop: (() => void) | null = null
  let lastTimestamp: number | null = null

  const scheduleNext = (): void => {
    if (stopped) return
    timer = setTimeout(() => {
      void tick()
    }, NATIVE_WATCH_INTERVAL_MS)
  }

  const tick = async (): Promise<void> => {
    if (stopped) return
    try {
      const snapshot = await invoke<NativeWatchSnapshot>('get_geolocation_watch_snapshot')
      if (stopped) return
      if (snapshot.error) {
        onError(toNativeGeolocationError(snapshot.error))
        // 权限或系统定位开关在后台恢复后，重新拉起原生监听以自动续传
        if (snapshot.error === 'permission_denied' || snapshot.error === 'location_services_disabled') {
          void invoke('start_geolocation_watch').catch((err) => {
            logger.warn('重试启动原生持续定位失败', err)
          })
        }
      } else if (snapshot.position && snapshot.position.timestamp !== lastTimestamp) {
        lastTimestamp = snapshot.position.timestamp
        onUpdate(buildNativePosition(snapshot.position))
      }
    } catch (err) {
      if (stopped) return
      logger.error('读取原生定位快照失败', err)
      onError(toNativeGeolocationError(err))
    }
    scheduleNext()
  }

  const begin = async (): Promise<void> => {
    if (isAndroidNativeGeolocation()) {
      // Android 运行时定位权限依赖 WebView 地理定位请求触发弹窗，这里非阻塞预检一次；
      // 权限未授予时原生快照返回 permission_denied，后续 tick 会自动重试启动。
      void requestCurrentPosition(resolved).catch((err) => {
        logger.warn('Android 定位权限预检未通过', err)
      })
    }
    try {
      await invoke('start_geolocation_watch')
    } catch (err) {
      if (stopped) return
      if (extractNativeErrorKey(err) === 'unsupported') {
        // 无原生 watch 实现的平台回退 navigator.geolocation
        fallbackStop = startNavigatorWatch(onUpdate, onError, resolved)
        return
      }
      logger.error('启动原生持续定位失败', err)
      onError(toNativeGeolocationError(err))
      return
    }
    if (stopped) {
      void invoke('stop_geolocation_watch').catch((err) => {
        logger.warn('停止原生持续定位失败', err)
      })
      return
    }
    void tick()
  }

  void begin()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = null
    if (fallbackStop) {
      fallbackStop()
      fallbackStop = null
      return
    }
    void invoke('stop_geolocation_watch').catch((err) => {
      logger.warn('停止原生持续定位失败', err)
    })
  }
}

export function startWatchingPosition(
  onUpdate: (position: GeolocationPosition) => void,
  onError: (error: unknown) => void,
  options: AdapterPositionOptions = {}
): () => void {
  const resolved = {
    enableHighAccuracy: options.enableHighAccuracy ?? true,
    timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
    maximumAge: options.maximumAge ?? DEFAULT_MAXIMUM_AGE_MS
  }
  if (isAppleNativeGeolocation() || isAndroidNativeGeolocation()) {
    return startNativeWatch(onUpdate, onError, resolved)
  }
  return startNavigatorWatch(onUpdate, onError, resolved)
}
