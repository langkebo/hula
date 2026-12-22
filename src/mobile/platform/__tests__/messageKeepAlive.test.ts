import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  isAndroid: vi.fn(() => true),
  hasTauriRuntime: vi.fn(() => true),
  isGranted: vi.fn(),
  requestPermission: vi.fn(),
  invokeSilently: vi.fn()
}))

vi.mock('@/utils/PlatformConstants', () => ({ isAndroid: mocks.isAndroid }))
vi.mock('@/utils/AppHarness', () => ({ hasTauriRuntime: mocks.hasTauriRuntime }))
vi.mock('@/services/matrix/notifications/systemNotificationPermission', () => ({
  isSystemNotificationPermissionGranted: mocks.isGranted,
  requestSystemNotificationPermission: mocks.requestPermission
}))
vi.mock('@/utils/TauriInvokeHandler', () => ({ invokeSilently: mocks.invokeSilently }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

async function loadModule() {
  vi.resetModules()
  return import('@/mobile/platform/messageKeepAlive')
}

describe('mobile messageKeepAlive', () => {
  beforeEach(() => {
    mocks.isAndroid.mockReturnValue(true)
    mocks.hasTauriRuntime.mockReturnValue(true)
    mocks.isGranted.mockReset()
    mocks.requestPermission.mockReset()
    mocks.invokeSilently.mockReset()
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
    mocks.invokeSilently.mockResolvedValue(true)
    const { startMessageKeepAlive } = await loadModule()

    await startMessageKeepAlive()
    await startMessageKeepAlive()

    expect(mocks.isGranted).toHaveBeenCalledTimes(1)
    expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
    expect(mocks.invokeSilently).toHaveBeenCalledTimes(1)
    expect(mocks.invokeSilently).toHaveBeenCalledWith('start_message_keep_alive')
  })

  it('已授权时不弹权限请求，仍启动前台服务', async () => {
    mocks.isGranted.mockResolvedValue(true)
    mocks.invokeSilently.mockResolvedValue(true)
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

  it('停止时仅在已启动后调用一次停止命令', async () => {
    mocks.isGranted.mockResolvedValue(true)
    mocks.invokeSilently.mockResolvedValue(true)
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
