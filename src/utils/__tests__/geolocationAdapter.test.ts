import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock, hasTauriRuntimeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  hasTauriRuntimeMock: vi.fn(() => false)
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@/utils/AppHarness', () => ({ hasTauriRuntime: hasTauriRuntimeMock }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}))

import {
  createGeolocationError,
  isAppleNativeGeolocation,
  isGeolocationSupported,
  requestCurrentPosition,
  startWatchingPosition
} from '@/utils/geolocationAdapter'

const nativePayload = {
  latitude: 31.2304,
  longitude: 121.4737,
  accuracy: 12.5,
  altitude: 8,
  altitudeAccuracy: 4,
  heading: null,
  speed: null,
  timestamp: 1767225600000
}

function enableMacNative(): void {
  hasTauriRuntimeMock.mockReturnValue(true)
  vi.stubEnv('TAURI_ENV_PLATFORM', 'darwin')
}

function enableIosNative(): void {
  hasTauriRuntimeMock.mockReturnValue(true)
  vi.stubEnv('TAURI_ENV_PLATFORM', 'ios')
}

describe('geolocationAdapter', () => {
  const originalGeolocation = navigator.geolocation

  beforeEach(() => {
    invokeMock.mockReset()
    hasTauriRuntimeMock.mockReturnValue(false)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    Object.defineProperty(navigator, 'geolocation', {
      value: originalGeolocation,
      configurable: true
    })
  })

  it('非 macOS 桌面端走 navigator.geolocation', async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 10,
          longitude: 20,
          accuracy: 5,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({})
        },
        timestamp: 123,
        toJSON: () => ({})
      } as GeolocationPosition)
    })
    Object.defineProperty(navigator, 'geolocation', {
      value: { getCurrentPosition, watchPosition: vi.fn(), clearWatch: vi.fn() },
      configurable: true
    })

    expect(isAppleNativeGeolocation()).toBe(false)
    expect(isGeolocationSupported()).toBe(true)

    const position = await requestCurrentPosition({ timeout: 3000 })
    expect(position.coords.latitude).toBe(10)
    expect(getCurrentPosition).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), {
      enableHighAccuracy: true,
      timeout: 3000,
      maximumAge: 60000
    })
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('macOS 桌面端调用原生命令并构造 GeolocationPosition', async () => {
    enableMacNative()
    invokeMock.mockResolvedValue(nativePayload)

    const position = await requestCurrentPosition({ timeout: 8000 })
    expect(invokeMock).toHaveBeenCalledWith('get_geolocation_position', {
      timeoutMs: 8000,
      authTimeoutMs: 60000
    })
    expect(position.coords.latitude).toBe(31.2304)
    expect(position.coords.longitude).toBe(121.4737)
    expect(position.coords.accuracy).toBe(12.5)
    expect(position.coords.altitude).toBe(8)
    expect(position.coords.altitudeAccuracy).toBe(4)
    expect(position.coords.heading).toBeNull()
    expect(position.coords.speed).toBeNull()
    expect(position.timestamp).toBe(1767225600000)
  })

  it('macOS 原生错误映射为 GeolocationPositionError 兼容结构', async () => {
    enableMacNative()
    invokeMock.mockRejectedValue('permission_denied')

    await expect(requestCurrentPosition()).rejects.toMatchObject({
      code: 1,
      PERMISSION_DENIED: 1,
      POSITION_UNAVAILABLE: 2,
      TIMEOUT: 3
    })

    invokeMock.mockRejectedValue(new Error('timeout'))
    await expect(requestCurrentPosition()).rejects.toMatchObject({ code: 3 })

    invokeMock.mockRejectedValue('location_services_disabled')
    await expect(requestCurrentPosition()).rejects.toMatchObject({ code: 2 })
  })

  it('macOS 原生监听按间隔轮询并在清理后停止', async () => {
    enableMacNative()
    vi.useFakeTimers()
    invokeMock.mockResolvedValue(nativePayload)

    const onUpdate = vi.fn()
    const onError = vi.fn()
    const stop = startWatchingPosition(onUpdate, onError)

    await vi.advanceTimersByTimeAsync(0)
    expect(invokeMock).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5000)
    expect(invokeMock).toHaveBeenCalledTimes(2)

    stop()
    await vi.advanceTimersByTimeAsync(20000)
    expect(invokeMock).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })

  it('macOS 原生监听失败时回调错误并继续轮询', async () => {
    enableMacNative()
    vi.useFakeTimers()
    invokeMock.mockRejectedValue('position_unavailable')

    const onUpdate = vi.fn()
    const onError = vi.fn()
    const stop = startWatchingPosition(onUpdate, onError)

    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledTimes(1)
    expect((onError.mock.calls[0][0] as { code: number }).code).toBe(2)

    await vi.advanceTimersByTimeAsync(5000)
    expect(invokeMock).toHaveBeenCalledTimes(2)
    stop()
  })

  it('iOS 原生端也走 CoreLocation 命令并返回定位结果', async () => {
    enableIosNative()
    invokeMock.mockResolvedValue(nativePayload)

    expect(isAppleNativeGeolocation()).toBe(true)
    expect(isGeolocationSupported()).toBe(true)

    const position = await requestCurrentPosition({ timeout: 6000 })
    expect(invokeMock).toHaveBeenCalledWith('get_geolocation_position', {
      timeoutMs: 6000,
      authTimeoutMs: 60000
    })
    expect(position.coords.latitude).toBe(31.2304)
  })

  it('createGeolocationError 暴露定位错误常量', () => {
    const err = createGeolocationError(1, 'permission_denied')
    expect(err.message).toBe('permission_denied')
    expect(err.code).toBe(1)
    expect(err.PERMISSION_DENIED).toBe(1)
  })
})
