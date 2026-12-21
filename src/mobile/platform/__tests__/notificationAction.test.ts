import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  hasTauriRuntime: vi.fn(),
  onAction: vi.fn(),
  isReady: vi.fn(),
  push: vi.fn(),
  invokeSilently: vi.fn(),
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@tauri-apps/plugin-notification', () => ({
  onAction: (...args: unknown[]) => hoisted.onAction(...args)
}))

vi.mock('@/router', () => ({
  default: {
    isReady: () => hoisted.isReady(),
    push: (...args: unknown[]) => hoisted.push(...args)
  }
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: () => hoisted.hasTauriRuntime()
}))

vi.mock('@/utils/TauriInvokeHandler', () => ({
  invokeSilently: (...args: unknown[]) => hoisted.invokeSilently(...args)
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => hoisted.logger
}))

import { registerNotificationRoom } from '@/utils/notificationTapRegistry'
import { extractNotificationRoomId, startMobileNotificationAction } from '../notificationAction'

describe('extractNotificationRoomId（K-41）', () => {
  it('解析 Android 点击载荷中的 notification.extra.roomId', () => {
    expect(
      extractNotificationRoomId({
        actionId: 'open',
        notification: { extra: { roomId: '!room:example.com' } }
      })
    ).toBe('!room:example.com')
  })

  it('解析事件选项中的 extra.roomId', () => {
    expect(extractNotificationRoomId({ extra: { roomId: '!room2:example.com' } })).toBe('!room2:example.com')
  })

  it('非法或缺省载荷返回 null', () => {
    expect(extractNotificationRoomId(null)).toBeNull()
    expect(extractNotificationRoomId(undefined)).toBeNull()
    expect(extractNotificationRoomId({})).toBeNull()
    expect(extractNotificationRoomId({ notification: {} })).toBeNull()
    expect(extractNotificationRoomId({ extra: { roomId: '' } })).toBeNull()
    expect(extractNotificationRoomId({ extra: { roomId: 123 } })).toBeNull()
  })
})

describe('startMobileNotificationAction（K-41 / K-46）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    hoisted.hasTauriRuntime.mockReturnValue(true)
    hoisted.isReady.mockResolvedValue(undefined)
    hoisted.push.mockResolvedValue(undefined)
    hoisted.invokeSilently.mockResolvedValue(null)
  })

  it('非 Tauri 环境不注册监听并返回可调用的清理函数', () => {
    hoisted.hasTauriRuntime.mockReturnValue(false)

    const dispose = startMobileNotificationAction()

    expect(hoisted.onAction).not.toHaveBeenCalled()
    expect(() => dispose()).not.toThrow()
  })

  it('点击通知后按 roomId 跳转会话页', async () => {
    const unregister = vi.fn()
    hoisted.onAction.mockResolvedValue({ unregister })
    const dispose = startMobileNotificationAction()
    await Promise.resolve()

    expect(hoisted.onAction).toHaveBeenCalledTimes(1)
    const handler = hoisted.onAction.mock.calls[0]?.[0] as (payload: unknown) => void
    handler({
      actionId: 'open',
      notification: { extra: { roomId: '!room:example.com' } }
    })

    await vi.waitFor(() => {
      expect(hoisted.push).toHaveBeenCalledWith({
        name: 'mobileChatMain',
        params: { roomId: '!room:example.com' }
      })
    })
    dispose()
    expect(unregister).toHaveBeenCalled()
  })

  it('非法载荷不触发路由跳转', async () => {
    hoisted.onAction.mockResolvedValue({ unregister: vi.fn() })
    const dispose = startMobileNotificationAction()
    await Promise.resolve()

    const handler = hoisted.onAction.mock.calls[0]?.[0] as (payload: unknown) => void
    handler({ actionId: 'open', notification: { extra: {} } })
    await Promise.resolve()

    expect(hoisted.push).not.toHaveBeenCalled()
    dispose()
  })

  it('载荷 notification 为 null 时按原生捕获的通知 ID 反查房间并跳转（K-46）', async () => {
    const roomId = '!room:example.com'
    const notificationId = registerNotificationRoom(roomId)
    hoisted.invokeSilently.mockResolvedValueOnce(null).mockResolvedValueOnce({ notificationId, actionId: 'open' }) // fixture-literal-ok: 原生通知桥 IPC 桩，非 Matrix 后端响应
    hoisted.onAction.mockResolvedValue({ unregister: vi.fn() })

    const dispose = startMobileNotificationAction()
    await Promise.resolve()
    const handler = hoisted.onAction.mock.calls[0]?.[0] as (payload: unknown) => void
    handler({ actionId: 'open', notification: null })

    await vi.waitFor(() => {
      expect(hoisted.push).toHaveBeenCalledWith({
        name: 'mobileChatMain',
        params: { roomId }
      })
    })
    dispose()
  })

  it('冷启动时主动消费原生待处理的通知点击事件（K-46）', async () => {
    const roomId = '!cold:example.com'
    const notificationId = registerNotificationRoom(roomId)
    hoisted.invokeSilently.mockResolvedValue({ notificationId, actionId: 'open' })
    hoisted.onAction.mockResolvedValue({ unregister: vi.fn() })

    const dispose = startMobileNotificationAction()

    await vi.waitFor(() => {
      expect(hoisted.push).toHaveBeenCalledWith({
        name: 'mobileChatMain',
        params: { roomId }
      })
    })
    dispose()
  })

  it('注册完成前调用清理函数，监听就绪后立即注销', async () => {
    const unregister = vi.fn()
    let resolveListener: (listener: { unregister: () => void }) => void = () => {}
    hoisted.onAction.mockReturnValue(
      new Promise((resolve) => {
        resolveListener = resolve
      })
    )

    const dispose = startMobileNotificationAction()
    dispose()
    resolveListener({ unregister })
    await Promise.resolve()

    expect(unregister).toHaveBeenCalled()
  })
})
