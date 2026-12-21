import { describe, expect, it, vi } from 'vitest'
import { OpenClawGatewayClient, type OpenClawSocketLike } from '../openClawGatewayClient'
import { OPENCLAW_PROTOCOL_VERSION, type OpenClawEventFrame } from '../types'

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

const createFakeSocket = () => {
  const sent: string[] = []
  const socket: OpenClawSocketLike = {
    send: vi.fn((data: string) => {
      sent.push(data)
    }),
    close: vi.fn(),
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null
  }
  const open = () => socket.onopen?.({})
  const receive = (frame: unknown) => socket.onmessage?.({ data: JSON.stringify(frame) })
  return { socket, sent, open, receive }
}

describe('OpenClawGatewayClient', () => {
  it('拒绝非 ws/wss 网关地址', async () => {
    const client = new OpenClawGatewayClient(() => createFakeSocket().socket)
    await expect(client.connect({ gatewayUrl: 'http://localhost:18789', token: '' })).rejects.toThrow(
      'OpenClaw 网关地址必须以 ws:// 或 wss:// 开头'
    )
  })

  it('连接后发送 connect 握手并解析 hello-ok', async () => {
    const fake = createFakeSocket()
    const client = new OpenClawGatewayClient(() => fake.socket)

    const connectPromise = client.connect({ gatewayUrl: 'ws://127.0.0.1:18789/ws', token: 'tok' })
    expect(fake.socket.send).not.toHaveBeenCalled()
    fake.open()

    expect(fake.sent).toHaveLength(1)
    const connectFrame = JSON.parse(fake.sent[0])
    expect(connectFrame.type).toBe('req')
    expect(connectFrame.method).toBe('connect')
    expect(connectFrame.params).toMatchObject({
      minProtocol: OPENCLAW_PROTOCOL_VERSION,
      maxProtocol: OPENCLAW_PROTOCOL_VERSION,
      role: 'operator',
      scopes: ['operator.read', 'operator.write'],
      auth: { token: 'tok' }
    })
    expect(connectFrame.params.client).toMatchObject({ mode: 'ui', deviceFamily: 'desktop' })

    fake.receive({ type: 'event', event: 'connect.challenge', payload: { nonce: 'n1', ts: 1 } })
    fake.receive({
      type: 'res',
      id: connectFrame.id,
      ok: true,
      payload: { protocol: 4, server: { version: '1.0.0' } }
    })

    await expect(connectPromise).resolves.toMatchObject({ protocol: 4 })
    expect(client.isConnected).toBe(true)
  })

  it('握手失败时拒绝并清理连接', async () => {
    const fake = createFakeSocket()
    const client = new OpenClawGatewayClient(() => fake.socket)
    const connectPromise = client.connect({ gatewayUrl: 'ws://127.0.0.1:18789/ws', token: 'bad' })
    fake.open()
    const connectFrame = JSON.parse(fake.sent[0])

    fake.receive({
      type: 'res',
      id: connectFrame.id,
      ok: false,
      error: { code: 'AUTH_FAILED', message: 'invalid token' }
    })

    await expect(connectPromise).rejects.toThrow('invalid token (AUTH_FAILED)')
    expect(client.isConnected).toBe(false)
  })

  it('请求响应按 id 匹配，并分发事件（忽略 challenge）', async () => {
    const fake = createFakeSocket()
    const client = new OpenClawGatewayClient(() => fake.socket)
    const connectPromise = client.connect({ gatewayUrl: 'ws://127.0.0.1:18789/ws', token: 'tok' })
    fake.open()
    const connectFrame = JSON.parse(fake.sent[0])
    fake.receive({ type: 'res', id: connectFrame.id, ok: true, payload: {} })
    await connectPromise

    const events: OpenClawEventFrame[] = []
    const off = client.onEvent((frame) => events.push(frame))
    fake.receive({ type: 'event', event: 'connect.challenge', payload: {} })
    fake.receive({ type: 'event', event: 'chat', payload: { runId: 'r1', state: 'delta' } })
    expect(events).toHaveLength(1)
    expect(events[0].event).toBe('chat')
    off()

    const requestPromise = client.request<{ runId: string }>('chat.send', { sessionKey: 'main', message: 'hi' })
    const requestFrame = JSON.parse(fake.sent[fake.sent.length - 1])
    expect(requestFrame).toMatchObject({
      type: 'req',
      method: 'chat.send',
      params: { sessionKey: 'main', message: 'hi' }
    })
    fake.receive({ type: 'res', id: requestFrame.id, ok: true, payload: { runId: 'r1' } })
    await expect(requestPromise).resolves.toEqual({ runId: 'r1' })
  })

  it('disconnect 会拒绝所有未完成请求', async () => {
    const fake = createFakeSocket()
    const client = new OpenClawGatewayClient(() => fake.socket)
    const connectPromise = client.connect({ gatewayUrl: 'ws://127.0.0.1:18789/ws', token: 'tok' })
    fake.open()
    const connectFrame = JSON.parse(fake.sent[0])
    fake.receive({ type: 'res', id: connectFrame.id, ok: true, payload: {} })
    await connectPromise

    const pending = client.request('models.list')
    client.disconnect()
    await expect(pending).rejects.toThrow('OpenClaw 网关连接已断开')
    expect(fake.socket.close).toHaveBeenCalled()
  })
})
