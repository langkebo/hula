import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OpenClawService } from '../OpenClawService'
import type { OpenClawEventFrame } from '../types'

const { loadConfigMock, loadTokenMock } = vi.hoisted(() => ({
  loadConfigMock: vi.fn(),
  loadTokenMock: vi.fn()
}))

vi.mock('../openClawConfigStore', () => ({
  loadOpenClawConfig: loadConfigMock,
  loadOpenClawToken: loadTokenMock
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

const createMockClient = () => {
  let listener: ((frame: OpenClawEventFrame) => void) | null = null
  return {
    isConnected: false,
    connect: vi.fn().mockResolvedValue({}),
    request: vi.fn(),
    disconnect: vi.fn(),
    onEvent: vi.fn((cb: (frame: OpenClawEventFrame) => void) => {
      listener = cb
      return () => {
        listener = null
      }
    }),
    emit: (frame: OpenClawEventFrame) => listener?.(frame),
    hasListener: () => listener !== null
  }
}

describe('OpenClawService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    loadConfigMock.mockReturnValue({ gatewayUrl: 'ws://127.0.0.1:18789/ws', sessionKey: 'main' })
    loadTokenMock.mockResolvedValue('gateway-token')
  })

  it('发送消息前连接网关并转发增量与最终内容', async () => {
    const client = createMockClient()
    client.request.mockResolvedValue({ runId: 'run-1', status: 'started' })
    const service = new OpenClawService(client as never)

    const onDelta = vi.fn()
    const onFinal = vi.fn()
    const handle = await service.sendChatMessage({ content: '你好', onDelta, onFinal })

    expect(client.connect).toHaveBeenCalledWith({
      gatewayUrl: 'ws://127.0.0.1:18789/ws',
      token: 'gateway-token'
    })
    expect(client.request).toHaveBeenCalledWith(
      'chat.send',
      expect.objectContaining({
        sessionKey: 'main',
        message: '你好',
        deliver: false,
        idempotencyKey: expect.any(String)
      })
    )
    expect(handle.runId).toBe('run-1')

    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 1, state: 'delta', deltaText: '你' }
    })
    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 2, state: 'delta', deltaText: '好' }
    })
    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 3, state: 'final' }
    })
    expect(onDelta).toHaveBeenLastCalledWith('你好')
    expect(onFinal).toHaveBeenCalledWith('你好')
  })

  it('delta 带 replace 时替换累计内容，并忽略其他会话或 run 的事件', async () => {
    const client = createMockClient()
    client.request.mockResolvedValue({ runId: 'run-1' })
    const service = new OpenClawService(client as never)
    const onDelta = vi.fn()
    await service.sendChatMessage({ content: 'hi', onDelta })

    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'other', seq: 1, state: 'delta', deltaText: 'ignored' }
    })
    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 2, state: 'delta', deltaText: 'old' }
    })
    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 3, state: 'delta', deltaText: 'new', replace: true }
    })
    expect(onDelta).toHaveBeenLastCalledWith('new')
  })

  it('错误事件与中止事件正确回调', async () => {
    const client = createMockClient()
    client.request.mockResolvedValue({ runId: 'run-1' })
    const service = new OpenClawService(client as never)
    const onError = vi.fn()
    await service.sendChatMessage({ content: 'hi', onError })

    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 1, state: 'error', errorMessage: 'boom' }
    })
    expect(onError).toHaveBeenCalledWith('boom')
    expect(client.hasListener()).toBe(false)

    const onAborted = vi.fn()
    await service.sendChatMessage({ content: 'hi', onAborted })
    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 2, state: 'aborted' }
    })
    expect(onAborted).toHaveBeenCalledWith('')
  })

  it('abort 发送 chat.abort 并停止事件监听', async () => {
    const client = createMockClient()
    client.request.mockResolvedValue({ runId: 'run-1' })
    const service = new OpenClawService(client as never)
    const onDelta = vi.fn()
    const handle = await service.sendChatMessage({ content: 'hi', onDelta })

    await handle.abort()
    expect(client.request).toHaveBeenLastCalledWith('chat.abort', { sessionKey: 'main', runId: 'run-1' })
    expect(client.hasListener()).toBe(false)
    client.emit({
      type: 'event',
      event: 'chat',
      payload: { runId: 'run-1', sessionKey: 'main', seq: 1, state: 'delta', deltaText: 'late' }
    })
    expect(onDelta).not.toHaveBeenCalled()
  })

  it('chat.send 失败时清理监听并抛出错误', async () => {
    const client = createMockClient()
    client.request.mockRejectedValue(new Error('denied'))
    const service = new OpenClawService(client as never)

    await expect(service.sendChatMessage({ content: 'hi' })).rejects.toThrow('denied')
    expect(client.hasListener()).toBe(false)
  })
})
