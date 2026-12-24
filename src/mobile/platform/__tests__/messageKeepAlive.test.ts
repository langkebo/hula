import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  isAndroid: vi.fn(() => true),
  hasTauriRuntime: vi.fn(() => true),
  isGranted: vi.fn(),
  requestPermission: vi.fn(),
  invokeSilently: vi.fn(),
  listen: vi.fn(),
  resumeCallbacks: [] as Array<() => void>
}))

vi.mock('@/utils/PlatformConstants', () => ({ isAndroid: mocks.isAndroid }))
vi.mock('@/utils/AppHarness', () => ({ hasTauriRuntime: mocks.hasTauriRuntime }))
vi.mock('@/services/matrix/notifications/systemNotificationPermission', () => ({
  isSystemNotificationPermissionGranted: mocks.isGranted,
  requestSystemNotificationPermission: mocks.requestPermission
}))
vi.mock('@/utils/TauriInvokeHandler', () => ({ invokeSilently: mocks.invokeSilently }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

async function loadModule() {
  vi.resetModules()
  return import('@/mobile/platform/messageKeepAlive')
}

const triggerSystemResumed = async () => {
  // 动态 import('@tauri-apps/api/event') 异步注册监听，需等待微任务落地
  await new Promise((resolve) => setTimeout(resolve, 0))
  mocks.resumeCallbacks.forEach((cb) => cb())
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('mobile messageKeepAlive', () => {
  beforeEach(() => {
    mocks.isAndroid.mockReturnValue(true)
    mocks.hasTauriRuntime.mockReturnValue(true)
    mocks.isGranted.mockReset()
    mocks.requestPermission.mockReset()
    mocks.invokeSilently.mockReset()
    mocks.listen.mockReset()
    mocks.resumeCallbacks.length = 0
    mocks.listen.mockImplementation(async (event: string, cb: () => void) => {
      if (event === 'system-resumed') {
        mocks.resumeCallbacks.push(cb)
      }
      return () => {}
    })
  })

  it('非 Android 或非 Tauri 环境不申请权限也不启动前台服务', async () => {
    mocks.isAndroid.mockReturnValue(false)
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()

    expect(mocks.isGranted).not.toHaveBeenCalled()
    expect(mocks.invokeSilently).not.toHaveBeenCalled()
  })

  it('首次进入主界面未授权时申请通知权限，并只启动一次前台服务', async () => {
    mocks.isGranted.mockResolvedValue(false)
    mocks.requestPermission.mockResolvedValue(true)
    mocks.invokeSilently.mockResolvedValue({ started: true })
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()
    await startMessageKeepAlive()

    expect(mocks.isGranted).toHaveBeenCalledTimes(1)
    expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
    expect(mocks.invokeSilently).toHaveBeenCalledTimes(1)
    expect(mocks.invokeSilently).toHaveBeenCalledWith('start_message_keep_alive')
  })

  it('先启动前台服务再申请通知权限，避免权限弹窗使应用退后台后启动 FGS（D-01）', async () => {
    const order: string[] = []
    mocks.invokeSilently.mockImplementation(async () => {
      order.push('start_service')
      return { started: true }
    })
    mocks.isGranted.mockImplementation(async () => {
      order.push('check_permission')
      return false
    })
    mocks.requestPermission.mockImplementation(async () => {
      order.push('request_permission')
      return true
    })
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()

    expect(order).toEqual(['start_service', 'check_permission', 'request_permission'])
  })

  it('已授权时不弹权限请求，仍启动前台服务', async () => {
    mocks.isGranted.mockResolvedValue(true)
    mocks.invokeSilently.mockResolvedValue({ started: true })
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()

    expect(mocks.requestPermission).not.toHaveBeenCalled()
    expect(mocks.invokeSilently).toHaveBeenCalledWith('start_message_keep_alive')
  })

  it('前台服务启动失败时复位，下次进入主界面重试且不重复申请权限', async () => {
    mocks.isGranted.mockResolvedValue(true)
    mocks.invokeSilently.mockResolvedValueOnce(null).mockResolvedValueOnce(true)
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()
    await startMessageKeepAlive()

    expect(mocks.isGranted).toHaveBeenCalledTimes(1)
    expect(mocks.invokeSilently).toHaveBeenCalledTimes(2)
  })

  it('原生判定应用不在前台返回 started=false 时复位，并在 system-resumed 后重试启动', async () => {
    mocks.invokeSilently
      .mockResolvedValueOnce({ started: false, reason: 'background' })
      .mockResolvedValueOnce({ started: true })
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()
    expect(mocks.invokeSilently).toHaveBeenCalledTimes(1)

    await triggerSystemResumed()
    expect(mocks.invokeSilently).toHaveBeenCalledTimes(2)
    expect(mocks.invokeSilently).toHaveBeenLastCalledWith('start_message_keep_alive')

    // 已启动后再次回前台不重复调用
    await triggerSystemResumed()
    expect(mocks.invokeSilently).toHaveBeenCalledTimes(2)
  })

  it('停止后 system-resumed 不再重试启动前台服务', async () => {
    const { startMessageKeepAlive, stopMessageKeepAlive } = await loadModule()
    mocks.invokeSilently.mockResolvedValue({ started: true })

    await startMessageKeepAlive()
    await stopMessageKeepAlive()
    mocks.invokeSilently.mockClear()

    await triggerSystemResumed()

    expect(mocks.invokeSilently).not.toHaveBeenCalled()
  })

  it('停止时仅在已启动后调用一次停止命令', async () => {
    mocks.isGranted.mockResolvedValue(true)
    mocks.invokeSilently.mockResolvedValue({ started: true })
    const { startMessageKeepAlive, stopMessageKeepAlive } = await loadModule()

    await stopMessageKeepAlive()
    expect(mocks.invokeSilently).not.toHaveBeenCalled()

    await startMessageKeepAlive()
    await stopMessageKeepAlive()
    await stopMessageKeepAlive()

    expect(mocks.invokeSilently).toHaveBeenCalledTimes(2)
    expect(mocks.invokeSilently).toHaveBeenLastCalledWith('stop_message_keep_alive')
  })
})
