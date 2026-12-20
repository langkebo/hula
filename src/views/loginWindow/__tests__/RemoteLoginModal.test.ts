import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

const hoisted = vi.hoisted(() => ({
  close: vi.fn().mockResolvedValue(undefined),
  show: vi.fn().mockResolvedValue(undefined),
  getWindowPayload: vi.fn(),
  isMac: vi.fn(() => false)
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('naive-ui', () => ({
  NConfigProvider: { name: 'NConfigProvider', template: '<div class="config-provider-stub"><slot /></div>' },
  NFlex: { name: 'NFlex', template: '<div><slot /></div>' },
  NButton: {
    name: 'NButton',
    emits: ['click'],
    template: '<button class="n-button-stub" @click="$emit(\'click\')"><slot /></button>'
  },
  darkTheme: { name: 'dark' },
  lightTheme: { name: 'light' }
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: vi.fn(async () => ({
    close: hoisted.close,
    show: hoisted.show
  }))
}))

vi.mock('@/utils/AppHarness', () => ({ hasTauriRuntime: () => true }))

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({ getWindowPayload: hoisted.getWindowPayload })
}))

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => ({ themeContent: 'light' })
}))

vi.mock('@/utils/CssUtils', () => ({ cssVar: (name: string) => name }))

vi.mock('@/utils/PlatformConstants', () => ({ isMac: () => hoisted.isMac() }))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() })
}))

import RemoteLoginModal from '../RemoteLoginModal.vue'

enableAutoUnmount(afterEach)

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

describe('RemoteLoginModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.isMac.mockReturnValue(false)
    hoisted.getWindowPayload.mockResolvedValue({ ip: '203.0.113.7' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('挂载后显示窗口并读取载荷 IP 展示警示信息', async () => {
    const wrapper = mount(RemoteLoginModal, {
      global: { directives: { clickable: {} } }
    })
    await flushPromises()

    expect(hoisted.show).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain(resolved('login.remote_login.title'))
    expect(wrapper.text()).toContain(interpolate(resolved('login.remote_login.description'), { ip: '203.0.113.7' }))
    expect(wrapper.text()).toContain('203.0.113.7')
  })

  it('载荷缺失时重试后回退为未知 IP', async () => {
    vi.useFakeTimers()
    hoisted.getWindowPayload.mockResolvedValue(null)
    const wrapper = mount(RemoteLoginModal, {
      global: { directives: { clickable: {} } }
    })

    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(100)
    }
    await flushPromises()

    expect(hoisted.getWindowPayload).toHaveBeenCalledTimes(5)
    expect(wrapper.text()).toContain(resolved('login.remote_login.unknown_ip'))
  })

  it('非 macOS 点击顶部关闭图标关闭窗口', async () => {
    const wrapper = mount(RemoteLoginModal, {
      global: { directives: { clickable: {} } }
    })
    await flushPromises()

    await wrapper.find('svg.w-12px').trigger('click')

    expect(hoisted.close).toHaveBeenCalledTimes(1)
  })

  it('macOS 不显示顶部关闭图标，点击确认按钮同样关闭窗口', async () => {
    hoisted.isMac.mockReturnValue(true)
    const wrapper = mount(RemoteLoginModal, {
      global: { directives: { clickable: {} } }
    })
    await flushPromises()

    expect(wrapper.find('svg.w-12px').exists()).toBe(false)
    await wrapper.find('.n-button-stub').trigger('click')

    expect(hoisted.close).toHaveBeenCalledTimes(1)
  })
})
