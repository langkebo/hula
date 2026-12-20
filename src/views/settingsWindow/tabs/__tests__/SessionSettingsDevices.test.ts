import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon', 'width'], template: '<i class="icon-stub" :data-icon="icon" />' }
}))

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['disabled'],
    emits: ['click'],
    template:
      '<button class="n-button" :disabled="disabled" @click="$emit(\'click\')"><slot name="icon" /><slot /></button>'
  },
  NDivider: { name: 'NDivider', template: '<hr />' },
  NEmpty: { name: 'NEmpty', props: ['description'], template: '<div class="n-empty">{{ description }}</div>' },
  NSpin: { name: 'NSpin', props: ['show'], template: '<div class="n-spin"><slot /></div>' },
  NTag: { name: 'NTag', template: '<span class="n-tag"><slot /></span>' }
}))

vi.mock('@/components/common/ErrorState.vue', () => ({
  default: {
    name: 'ErrorState',
    props: ['title', 'retryText'],
    emits: ['retry'],
    template:
      '<div class="error-state"><span>{{ title }}</span><button class="error-retry" @click="$emit(\'retry\')">{{ retryText }}</button></div>'
  }
}))

import type { DeviceInfo } from '@/services/matrix/user/MatrixAccountService'
import SessionSettingsDevices from '../SessionSettingsDevices.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const createDevice = (overrides: Partial<DeviceInfo> = {}): DeviceInfo => ({
  deviceId: 'DEV1',
  userId: '@user:example.com',
  displayName: 'Device 1',
  lastSeenIp: '',
  lastSeenTs: 0,
  lastSeenUserAgent: '',
  ...overrides
})

const mountDevices = (overrides: Record<string, unknown> = {}) =>
  mount(SessionSettingsDevices, {
    props: {
      currentDevice: createDevice({ deviceId: 'CUR', displayName: 'My Laptop' }),
      otherDevices: [],
      currentDeviceId: 'CUR',
      loading: false,
      loadFailed: false,
      deviceIcon: (device: DeviceInfo) => `icon:${device.deviceId}`,
      formatTime: (timestamp: number) => `time:${timestamp}`,
      logoutAllDisabled: false,
      ...overrides
    }
  })

const buttonByText = (wrapper: ReturnType<typeof mountDevices>, text: string) =>
  wrapper.findAll('.n-button').find((button) => button.text() === text)

describe('SessionSettingsDevices', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染当前设备信息与重命名/刷新入口', () => {
    const wrapper = mountDevices()

    expect(wrapper.text()).toContain(resolved('setting.sessions.current_device'))
    expect(wrapper.find('.device-name').text()).toBe('My Laptop')
    expect(wrapper.find('.device-id').text()).toBe('CUR')
    expect(buttonByText(wrapper, resolved('setting.sessions.rename'))).toBeTruthy()
    expect(wrapper.find('.icon-stub[data-icon="mdi:refresh"]').exists()).toBe(true)
  })

  it('当前设备缺少名称与 ID 时显示回退文案', () => {
    const wrapper = mountDevices({ currentDevice: undefined, currentDeviceId: null })

    expect(wrapper.find('.device-name').text()).toBe(resolved('setting.sessions.current_device_fallback'))
    expect(wrapper.find('.device-id').text()).toBe('-')
  })

  it('点击重命名当前设备与刷新按钮触发对应事件', async () => {
    const wrapper = mountDevices()
    const current = createDevice({ deviceId: 'CUR', displayName: 'My Laptop' })
    await buttonByText(wrapper, resolved('setting.sessions.rename'))!.trigger('click')

    expect(wrapper.emitted('rename')?.[0]).toEqual([current])

    const refreshButton = wrapper
      .findAll('.n-button')
      .find((button) => button.find('.icon-stub[data-icon="mdi:refresh"]').exists())!
    await refreshButton.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('加载失败时显示错误态并可重试', async () => {
    const wrapper = mountDevices({ loadFailed: true })

    expect(wrapper.find('[data-test="session-devices-error"]').exists()).toBe(true)
    expect(wrapper.find('.error-state').text()).toContain(resolved('common.load_failed'))

    await wrapper.find('.error-retry').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('渲染其他设备列表并触发重命名/登出事件', async () => {
    const other = createDevice({
      deviceId: 'OTHER',
      displayName: 'Phone',
      lastSeenIp: '10.0.0.8',
      lastSeenTs: 1700000000000
    })
    const wrapper = mountDevices({ otherDevices: [other] })

    expect(wrapper.findAll('.device-item')).toHaveLength(1)
    expect(wrapper.text()).toContain('Phone')
    expect(wrapper.text()).toContain('10.0.0.8')
    expect(wrapper.text()).toContain(interpolate(resolved('setting.sessions.last_active'), {}))

    const buttons = wrapper.findAll('.device-item .n-button')
    await buttons[0].trigger('click')
    expect(wrapper.emitted('rename')?.[0]).toEqual([other])
    await buttons[1].trigger('click')
    expect(wrapper.emitted('delete')?.[0]).toEqual([other])
  })

  it('其他设备与当前设备 ID 相同时显示当前标记', () => {
    const wrapper = mountDevices({
      otherDevices: [createDevice({ deviceId: 'CUR', displayName: 'same' })]
    })

    expect(wrapper.find('.n-tag').text()).toBe(resolved('setting.sessions.current'))
  })

  it('无其他设备时显示空状态', () => {
    const wrapper = mountDevices({ otherDevices: [] })

    expect(wrapper.find('.n-empty').text()).toBe(resolved('setting.sessions.no_other_devices'))
  })

  it('当前设备被禁用退出全部按钮时保留 disabled 属性', () => {
    const wrapper = mountDevices({ logoutAllDisabled: true })

    const button = buttonByText(wrapper, resolved('setting.sessions.logout_all_action'))!
    expect(button.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain(resolved('setting.sessions.logout_all_other_devices'))
    expect(wrapper.text()).toContain(resolved('setting.sessions.logout_all_other_devices_desc'))
  })

  it('点击退出全部其他设备触发 logout-all', async () => {
    const wrapper = mountDevices()
    await buttonByText(wrapper, resolved('setting.sessions.logout_all_action'))!.trigger('click')

    expect(wrapper.emitted('logout-all')).toHaveLength(1)
  })
})
