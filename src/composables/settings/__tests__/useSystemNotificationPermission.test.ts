import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { useSystemNotificationPermission } from '../useSystemNotificationPermission'

const { getStatusMock, listenMock, unlistenMock, runtimeState } = vi.hoisted(() => ({
  getStatusMock: vi.fn(),
  listenMock: vi.fn(),
  unlistenMock: vi.fn(),
  runtimeState: { tauri: false }
}))

vi.mock('@/services/matrix/notifications/systemNotificationPermission', () => ({
  canOpenSystemNotificationSettings: () => false,
  getSystemNotificationPermissionStatus: () => getStatusMock(),
  openSystemNotificationSettings: vi.fn().mockResolvedValue(false),
  requestSystemNotificationPermission: vi.fn().mockResolvedValue(false)
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => listenMock(...args)
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: () => runtimeState.tauri
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({ t: (key: string) => key })
}))

function mountComposable() {
  let api!: ReturnType<typeof useSystemNotificationPermission>
  const Comp = defineComponent({
    setup() {
      api = useSystemNotificationPermission()
      return () => h('div')
    }
  })
  const wrapper = mount(Comp)
  return { wrapper, api }
}

describe('useSystemNotificationPermission', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    runtimeState.tauri = false
    getStatusMock.mockResolvedValue('denied')
    listenMock.mockResolvedValue(unlistenMock)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('refreshes permission status on mount', async () => {
    const { wrapper, api } = mountComposable()
    await flushPromises()

    expect(getStatusMock).toHaveBeenCalledTimes(1)
    expect(api.permissionStatus.value).toBe('denied')
    wrapper.unmount()
  })

  it('refreshes permission status when the window regains focus', async () => {
    const { wrapper, api } = mountComposable()
    await flushPromises()

    getStatusMock.mockResolvedValue('granted')
    window.dispatchEvent(new Event('focus'))
    await flushPromises()

    expect(api.permissionStatus.value).toBe('granted')
    wrapper.unmount()
  })

  it('refreshes permission status when the page becomes visible again', async () => {
    const { wrapper, api } = mountComposable()
    await flushPromises()

    getStatusMock.mockResolvedValue('granted')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(api.permissionStatus.value).toBe('granted')
    wrapper.unmount()
  })

  it('skips refresh while the page is hidden', async () => {
    const { wrapper } = mountComposable()
    await flushPromises()
    getStatusMock.mockClear()

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(getStatusMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('refreshes permission status on Tauri system-resumed', async () => {
    runtimeState.tauri = true
    const { wrapper, api } = mountComposable()
    await flushPromises()

    expect(listenMock).toHaveBeenCalledWith('system-resumed', expect.any(Function))
    const handler = listenMock.mock.calls[0]?.[1] as () => void
    getStatusMock.mockResolvedValue('granted')
    handler()
    await flushPromises()

    expect(api.permissionStatus.value).toBe('granted')
    wrapper.unmount()
  })

  it('removes listeners on unmount', async () => {
    runtimeState.tauri = true
    const { wrapper } = mountComposable()
    await flushPromises()

    wrapper.unmount()
    expect(unlistenMock).toHaveBeenCalled()
    getStatusMock.mockClear()

    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(getStatusMock).not.toHaveBeenCalled()
  })
})
