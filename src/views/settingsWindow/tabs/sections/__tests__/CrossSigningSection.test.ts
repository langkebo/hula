import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import CrossSigningSection from '@/views/settingsWindow/tabs/sections/CrossSigningSection.vue'

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['size', 'type', 'loading'],
    emits: ['click'],
    template:
      '<button class="n-button" :data-loading="loading ? \'true\' : \'false\'" @click="$emit(\'click\')"><slot /></button>'
  },
  NSwitch: {
    name: 'NSwitch',
    props: ['value'],
    emits: ['update:value'],
    template: '<div class="n-switch" :data-value="String(value)" @click="$emit(\'update:value\', !value)" />'
  }
}))

const cryptoPreferences = vi.hoisted(() => ({
  trustCrossSignedDevices: false,
  setTrustCrossSignedDevices: vi.fn()
}))

vi.mock('@/composables/encryption/useCryptoUserPreferences', () => ({
  useCryptoUserPreferences: () => cryptoPreferences
}))

const showFeedback = vi.hoisted(() => vi.fn())

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback })
}))

const storeState = vi.hoisted(() => ({
  crossSigningSetup: false,
  crossSigningKeysInSecretStorage: false,
  crossSigningKeysLocalOnly: false,
  crossSigningKeysLost: false,
  storeCrossSigningKeysInSecretStorage: vi.fn()
}))

vi.mock('@/stores/domains/settings/encryption', () => ({
  useEncryptionStore: () => storeState
}))

const t = (key: string, params?: Record<string, unknown>) => interpolate(resolveMessage(key) ?? key, params)

const setStore = (overrides: Partial<typeof storeState>) => {
  storeState.crossSigningSetup = false
  storeState.crossSigningKeysInSecretStorage = false
  storeState.crossSigningKeysLocalOnly = false
  storeState.crossSigningKeysLost = false
  Object.assign(storeState, overrides)
}

describe('CrossSigningSection', () => {
  beforeEach(() => {
    setStore({})
    showFeedback.mockClear()
    storeState.storeCrossSigningKeysInSecretStorage.mockReset()
    cryptoPreferences.trustCrossSignedDevices = false
    cryptoPreferences.setTrustCrossSignedDevices.mockReset()
  })

  it('渲染交叉签名信任开关，默认关闭并可切换', async () => {
    const wrapper = mount(CrossSigningSection)

    const toggle = wrapper.find('[data-testid="trust-cross-signed-switch"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.attributes('data-value')).toBe('false')

    await toggle.trigger('click')
    expect(cryptoPreferences.setTrustCrossSignedDevices).toHaveBeenCalledWith(true)
  })

  it('未建立交叉签名且无本地私钥时仅展示设置入口', () => {
    const wrapper = mount(CrossSigningSection)

    expect(wrapper.find('.section-title').text()).toBe(t('setting.encryption.cross_signing_section'))
    const descs = wrapper.findAll('.setting-desc').map((node) => node.text())
    expect(descs).toEqual([
      t('setting.encryption.setup_incomplete'),
      t('setting.encryption.cross_signing_storage_missing'),
      t('setting.encryption.trust_cross_signed_devices_desc')
    ])

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.text()).toBe(t('setting.encryption.setup_action'))
    expect(wrapper.find('.cross-signing-hint').exists()).toBe(false)
  })

  it('已建立交叉签名且私钥已入 4S 时展示完成状态且无补齐按钮', async () => {
    setStore({ crossSigningSetup: true, crossSigningKeysInSecretStorage: true })
    const wrapper = mount(CrossSigningSection)

    const descs = wrapper.findAll('.setting-desc').map((node) => node.text())
    expect(descs).toEqual([
      t('setting.encryption.setup_complete'),
      t('setting.encryption.cross_signing_storage_ok'),
      t('setting.encryption.trust_cross_signed_devices_desc')
    ])

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.text()).toBe(t('setting.encryption.manage'))

    await buttons[0]?.trigger('click')
    expect(wrapper.emitted('manage')).toHaveLength(1)
  })

  it('O-6：公钥存在但私钥丢失时展示私钥丢失说明与重置入口', async () => {
    setStore({ crossSigningSetup: false, crossSigningKeysLost: true })
    const wrapper = mount(CrossSigningSection)

    const descs = wrapper.findAll('.setting-desc').map((node) => node.text())
    expect(descs).toEqual([
      t('setting.encryption.cross_signing_keys_lost_desc'),
      t('setting.encryption.cross_signing_storage_missing'),
      t('setting.encryption.trust_cross_signed_devices_desc')
    ])

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.text()).toBe(t('setting.encryption.cross_signing_reset_action'))
    expect(wrapper.find('[data-test="cross-signing-keys-lost-hint"]').text()).toBe(
      t('setting.encryption.cross_signing_reset_impact_hint')
    )

    await buttons[0]?.trigger('click')
    expect(wrapper.emitted('manage')).toHaveLength(1)
  })

  it('私钥仅存本机时展示补齐按钮与提示，并显示 loading 状态', async () => {
    setStore({ crossSigningSetup: true, crossSigningKeysLocalOnly: true })
    let resolveStore: (value: string) => void = () => {}
    storeState.storeCrossSigningKeysInSecretStorage.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveStore = resolve
        })
    )
    const wrapper = mount(CrossSigningSection, { attachTo: document.body })

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[1]?.text()).toBe(t('setting.encryption.cross_signing_store_action'))
    expect(wrapper.find('.cross-signing-hint').text()).toBe(t('setting.encryption.cross_signing_local_only_hint'))

    await buttons[1]?.trigger('click')
    expect(buttons[1]?.attributes('data-loading')).toBe('true')

    resolveStore('success')
    await flushPromises()
    expect(buttons[1]?.attributes('data-loading')).toBe('false')
    wrapper.unmount()
  })

  it('补齐成功时提示成功且不触发 needs-setup', async () => {
    setStore({ crossSigningSetup: true, crossSigningKeysLocalOnly: true })
    storeState.storeCrossSigningKeysInSecretStorage.mockResolvedValue('success')
    const wrapper = mount(CrossSigningSection)

    await wrapper.findAll('button')[1]?.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('needs-setup')).toBeUndefined()
    expect(showFeedback).toHaveBeenCalledWith(t('setting.encryption.cross_signing_store_success'), 'success')
  })

  it('4S 未配置时派发 needs-setup 并给出警告', async () => {
    setStore({ crossSigningSetup: true, crossSigningKeysLocalOnly: true })
    storeState.storeCrossSigningKeysInSecretStorage.mockResolvedValue('needs-setup')
    const wrapper = mount(CrossSigningSection)

    await wrapper.findAll('button')[1]?.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('needs-setup')).toHaveLength(1)
    expect(showFeedback).toHaveBeenCalledWith(t('setting.encryption.cross_signing_store_needs_setup'), 'warning')
  })

  it('保存失败时提示错误', async () => {
    setStore({ crossSigningSetup: true, crossSigningKeysLocalOnly: true })
    storeState.storeCrossSigningKeysInSecretStorage.mockResolvedValue('failed')
    const wrapper = mount(CrossSigningSection)

    await wrapper.findAll('button')[1]?.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('needs-setup')).toBeUndefined()
    expect(showFeedback).toHaveBeenCalledWith(t('setting.encryption.cross_signing_store_failed'), 'error')
  })
})
