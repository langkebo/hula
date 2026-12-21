import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

const mocks = vi.hoisted(() => ({
  getCapabilityStatus: vi.fn(),
  isSupported: vi.fn()
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/services/matrix/MatrixCapabilityService', () => ({
  useServerCapability: () => ({ getCapabilityStatus: mocks.getCapabilityStatus })
}))

vi.mock('@/services/matrix/crypto/MatrixDehydratedDeviceService', () => ({
  matrixDehydratedDeviceService: { isSupported: mocks.isSupported }
}))

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    emits: ['click'],
    template: '<button class="n-button" @click="$emit(\'click\')"><slot /></button>'
  },
  NSwitch: {
    name: 'NSwitch',
    props: ['value', 'loading'],
    emits: ['update:value'],
    template: '<div class="n-switch" :data-value="String(value)" @click="$emit(\'update:value\', !value)" />'
  }
}))

const cryptoPreferences = vi.hoisted(() => ({
  dehydratedDeviceAutoMaintenance: false,
  setDehydratedDeviceAutoMaintenance: vi.fn()
}))

vi.mock('@/composables/encryption/useCryptoUserPreferences', () => ({
  useCryptoUserPreferences: () => cryptoPreferences
}))

vi.mock('@/components/encryption/DehydratedDeviceManager.vue', () => ({
  default: {
    name: 'DehydratedDeviceManager',
    props: ['show'],
    emits: ['update:show'],
    template: '<div class="dehydrated-manager" :data-show="String(show)" />'
  }
}))

import DehydratedDeviceSection from '../DehydratedDeviceSection.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

describe('DehydratedDeviceSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCapabilityStatus.mockReturnValue('supported')
    mocks.isSupported.mockReturnValue(true)
    cryptoPreferences.dehydratedDeviceAutoMaintenance = false
    cryptoPreferences.setDehydratedDeviceAutoMaintenance.mockReset()
  })

  it('渲染自动维护开关，默认关闭并可显式开启', async () => {
    const wrapper = mount(DehydratedDeviceSection)

    const toggle = wrapper.find('[data-testid="dehydrated-auto-maintenance-switch"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.attributes('data-value')).toBe('false')

    await toggle.trigger('click')
    expect(cryptoPreferences.setDehydratedDeviceAutoMaintenance).toHaveBeenCalledWith(true)
  })

  it('能力受支持且加密后端提供接口时渲染区块', () => {
    const wrapper = mount(DehydratedDeviceSection)

    expect(wrapper.find('[data-testid="dehydrated-device-section"]').exists()).toBe(true)
    expect(wrapper.text()).toContain(resolved('setting.encryption.dehydrated_device_section'))
    expect(wrapper.text()).toContain(resolved('setting.encryption.dehydrated_device_label'))
    expect(wrapper.text()).toContain(resolved('setting.encryption.dehydrated_device_desc'))
    expect(wrapper.find('.n-button').text()).toBe(resolved('setting.encryption.manage'))
    expect(wrapper.find('.dehydrated-manager').attributes('data-show')).toBe('false')
  })

  it('服务端未声明能力（unknown/unsupported）时不渲染区块', () => {
    mocks.getCapabilityStatus.mockReturnValue('unknown')
    const unknownWrapper = mount(DehydratedDeviceSection)
    expect(unknownWrapper.find('[data-testid="dehydrated-device-section"]').exists()).toBe(false)

    mocks.getCapabilityStatus.mockReturnValue('unsupported')
    const unsupportedWrapper = mount(DehydratedDeviceSection)
    expect(unsupportedWrapper.find('[data-testid="dehydrated-device-section"]').exists()).toBe(false)
  })

  it('加密后端不支持脱水设备管理时不渲染区块', () => {
    mocks.isSupported.mockReturnValue(false)
    const wrapper = mount(DehydratedDeviceSection)

    expect(wrapper.find('[data-testid="dehydrated-device-section"]').exists()).toBe(false)
  })

  it('点击管理按钮打开 DehydratedDeviceManager', async () => {
    const wrapper = mount(DehydratedDeviceSection)

    await wrapper.find('.n-button').trigger('click')

    expect(wrapper.find('.dehydrated-manager').attributes('data-show')).toBe('true')
  })
})
