import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { MittEnum } from '@/enums'

const { handlers, getRoomEventEncryptionInfoMock } = vi.hoisted(() => ({
  handlers: new Map<string, (payload: unknown) => void>(),
  getRoomEventEncryptionInfoMock: vi.fn()
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    on: (event: string, handler: (payload: unknown) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event)
  }
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomReadFacade: {
    getRoomEventEncryptionInfo: (...args: unknown[]) => getRoomEventEncryptionInfoMock(...args)
  }
}))

vi.mock('@/plugins/i18n', () => ({
  useTypedI18n: () => ({ t: (key: string) => key })
}))

import EventEncryptionInfoOverlay from '../EventEncryptionInfoOverlay.vue'

const baseInfo = {
  algorithm: 'm.megolm.v1.aes-sha2',
  sender: '@alice:e',
  senderDeviceId: 'DEVICE1',
  senderKey: 'curve-key',
  sessionId: 'session-1',
  keyStatus: 'verified',
  shieldColour: 0,
  shieldReason: null
}

const query = (id: string): HTMLElement | null => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('EventEncryptionInfoOverlay', () => {
  let wrapper: ReturnType<typeof mount>

  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    wrapper?.unmount()
  })

  const mountOverlay = () => {
    wrapper = mount(EventEncryptionInfoOverlay, { attachTo: document.body })
  }

  const openOverlay = async (payload: Record<string, unknown> = { roomId: '!r:e', eventId: '$e' }) => {
    handlers.get(MittEnum.OPEN_EVENT_ENCRYPTION_INFO)?.(payload)
    await nextTick()
    await flushPromises()
  }

  it('已解密加密消息展示算法、发送设备、密钥状态与原因', async () => {
    getRoomEventEncryptionInfoMock.mockResolvedValue({
      status: 'ok',
      info: { ...baseInfo, keyStatus: 'unverified', shieldColour: 1, shieldReason: 1 }
    })
    mountOverlay()

    await openOverlay()

    expect(getRoomEventEncryptionInfoMock).toHaveBeenCalledWith('!r:e', '$e')
    expect(query('event-encryption-algorithm')?.textContent).toBe('m.megolm.v1.aes-sha2')
    expect(query('event-encryption-sender-device')?.textContent).toBe('DEVICE1')
    expect(query('event-encryption-key-status')?.textContent).toBe('message.event_encryption_info.status.unverified')
    expect(query('event-encryption-reason')?.textContent).toBe(
      'message.event_encryption_info.reason.unverified_identity'
    )
    expect(query('event-encryption-session-id')?.textContent).toBe('session-1')
  })

  it('无法解密消息展示降级提示与缺少密钥状态', async () => {
    getRoomEventEncryptionInfoMock.mockResolvedValue({
      status: 'undecryptable',
      info: { ...baseInfo, keyStatus: 'missing', shieldColour: null, shieldReason: null }
    })
    mountOverlay()

    await openOverlay()

    expect(query('event-encryption-warning')?.textContent).toBe('message.event_encryption_info.undecryptable_hint')
    expect(query('event-encryption-key-status')?.textContent).toBe('message.event_encryption_info.status.missing')
    expect(query('event-encryption-algorithm')?.textContent).toBe('m.megolm.v1.aes-sha2')
    expect(query('event-encryption-sender-device')?.textContent).toBe('DEVICE1')
    expect(query('event-encryption-reason')).toBeNull()
  })

  it('明文事件展示未加密状态', async () => {
    getRoomEventEncryptionInfoMock.mockResolvedValue({ status: 'unencrypted' })
    mountOverlay()

    await openOverlay()

    expect(query('event-encryption-status')?.textContent).toBe('message.event_encryption_info.unencrypted')
    expect(query('event-encryption-row')).toBeNull()
  })

  it('事件缺失与读取失败分别展示对应状态', async () => {
    getRoomEventEncryptionInfoMock.mockResolvedValue({ status: 'empty' })
    mountOverlay()
    await openOverlay()
    expect(query('event-encryption-status')?.textContent).toBe('message.event_encryption_info.empty')

    getRoomEventEncryptionInfoMock.mockResolvedValue({ status: 'error' })
    await openOverlay()
    expect(query('event-encryption-status')?.textContent).toBe('message.event_encryption_info.error')
  })

  it('点击遮罩或按 Escape 关闭，缺少参数不打开', async () => {
    getRoomEventEncryptionInfoMock.mockResolvedValue({ status: 'ok', info: baseInfo })
    mountOverlay()

    await openOverlay({ roomId: '!r:e' })
    expect(query('event-encryption-overlay')).toBeNull()
    expect(getRoomEventEncryptionInfoMock).not.toHaveBeenCalled()

    await openOverlay()
    expect(query('event-encryption-overlay')).not.toBeNull()

    query('event-encryption-mask')?.click()
    await nextTick()
    expect(query('event-encryption-overlay')).toBeNull()

    await openOverlay()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(query('event-encryption-overlay')).toBeNull()
  })
})
