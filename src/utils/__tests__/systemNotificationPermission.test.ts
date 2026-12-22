import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  invoke: vi.fn(),
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  hasTauriRuntime: vi.fn(),
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => hoisted.invoke(...args)
}))

vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: () => hoisted.isPermissionGranted(),
  requestPermission: () => hoisted.requestPermission()
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: () => hoisted.hasTauriRuntime()
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => hoisted.logger
}))

import {
  getSystemNotificationPermissionStatus,
  isSystemNotificationPermissionGranted,
  REQUEST_PERMISSION_TIMEOUT_MS,
  requestSystemNotificationPermission
} from '@/services/matrix/notifications/systemNotificationPermission'

describe('systemNotificationPermission（K-47）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.hasTauriRuntime.mockReturnValue(true)
    hoisted.invoke.mockResolvedValue(false)
    hoisted.isPermissionGranted.mockResolvedValue(true)
    hoisted.requestPermission.mockResolvedValue('granted')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('Tauri 环境绕过插件缓存直查原生命令', async () => {
    hoisted.invoke.mockResolvedValue(false)
    hoisted.isPermissionGranted.mockResolvedValue(true)

    expect(await isSystemNotificationPermissionGranted()).toBe(false)
    expect(await getSystemNotificationPermissionStatus()).toBe('denied')
    expect(hoisted.invoke).toHaveBeenCalledWith('plugin:notification|is_permission_granted')
    expect(hoisted.isPermissionGranted).not.toHaveBeenCalled()
  })

  it('原生命令返回已授权时状态为 granted', async () => {
    hoisted.invoke.mockResolvedValue(true)

    expect(await isSystemNotificationPermissionGranted()).toBe(true)
    expect(await getSystemNotificationPermissionStatus()).toBe('granted')
  })

  it('原生命令查询失败时回退插件实现', async () => {
    hoisted.invoke.mockRejectedValue(new Error('plugin unavailable'))
    hoisted.isPermissionGranted.mockResolvedValue(true)

    expect(await getSystemNotificationPermissionStatus()).toBe('granted')
    expect(hoisted.isPermissionGranted).toHaveBeenCalled()
  })

  it('非 Tauri 环境直接使用插件实现', async () => {
    hoisted.hasTauriRuntime.mockReturnValue(false)
    hoisted.isPermissionGranted.mockResolvedValue(true)

    expect(await isSystemNotificationPermissionGranted()).toBe(true)
    expect(hoisted.invoke).not.toHaveBeenCalled()
  })

  it('已授权时申请直接返回 true，不调用 requestPermission', async () => {
    hoisted.invoke.mockResolvedValue(true)

    expect(await requestSystemNotificationPermission()).toBe(true)
    expect(hoisted.requestPermission).not.toHaveBeenCalled()
  })

  it('未授权时调用 requestPermission 并以授权结果为准', async () => {
    hoisted.invoke.mockResolvedValue(false)
    hoisted.requestPermission.mockResolvedValue('granted')

    expect(await requestSystemNotificationPermission()).toBe(true)
    expect(hoisted.requestPermission).toHaveBeenCalledTimes(1)
  })

  it('requestPermission 挂起时超时回查原生状态返回 true', async () => {
    vi.useFakeTimers()
    hoisted.invoke.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    hoisted.requestPermission.mockReturnValue(new Promise(() => {}))

    const pending = requestSystemNotificationPermission()
    await vi.advanceTimersByTimeAsync(REQUEST_PERMISSION_TIMEOUT_MS)

    expect(await pending).toBe(true)
    expect(hoisted.invoke).toHaveBeenCalledTimes(2)
  })

  it('requestPermission 挂起且原生仍未授权时超时返回 false', async () => {
    vi.useFakeTimers()
    hoisted.invoke.mockResolvedValue(false)
    hoisted.requestPermission.mockReturnValue(new Promise(() => {}))

    const pending = requestSystemNotificationPermission()
    await vi.advanceTimersByTimeAsync(REQUEST_PERMISSION_TIMEOUT_MS)

    expect(await pending).toBe(false)
  })

  it('用户查看权限弹窗超过 5 秒时不提前超时，避免授权前启动保活服务丢通知', async () => {
    vi.useFakeTimers()
    hoisted.invoke.mockResolvedValue(false)
    let resolveRequest: (value: string) => void = () => {}
    hoisted.requestPermission.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveRequest = resolve
      })
    )

    let settled = false
    const pending = requestSystemNotificationPermission().then((granted) => {
      settled = true
      return granted
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(settled).toBe(false)

    resolveRequest('granted')
    await vi.advanceTimersByTimeAsync(0)
    expect(await pending).toBe(true)
  })
})
