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

export function isGeolocationSupported(): boolean {
  if (isAppleNativeGeolocation()) return true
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
  if (isAppleNativeGeolocation()) {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = async (): Promise<void> => {
      if (stopped) return
      try {
        const position = await requestCurrentPosition(resolved)
        if (stopped) return
        onUpdate(position)
      } catch (err) {
        if (stopped) return
        const mapped = err instanceof Error ? err : createGeolocationError(2, 'position_unavailable')
        onError(mapped)
      }
      if (stopped) return
      timer = setTimeout(() => {
        void tick()
      }, NATIVE_WATCH_INTERVAL_MS)
    }
    void tick()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError(createGeolocationError(2, 'geolocation unsupported'))
    return () => {}
  }
  const watchId = navigator.geolocation.watchPosition(onUpdate, (error) => onError(error), resolved)
  return () => {
    navigator.geolocation.clearWatch(watchId)
  }
}
