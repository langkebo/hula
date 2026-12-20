import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

const hoisted = vi.hoisted(() => ({
  push: vi.fn(),
  showFeedback: vi.fn(),
  updateSettings: vi.fn(),
  parseStoredProxySettings: vi.fn(),
  emptyProxy: {
    apiType: '',
    apiIp: '',
    apiPort: '',
    apiSuffix: '',
    wsType: '',
    wsIp: '',
    wsPort: '',
    wsSuffix: ''
  }
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('naive-ui', () => ({
  NConfigProvider: { name: 'NConfigProvider', template: '<div class="config-provider-stub"><slot /></div>' },
  NFlex: { name: 'NFlex', template: '<div><slot /></div>' },
  NTabs: {
    name: 'NTabs',
    emits: ['update:value'],
    template:
      '<div class="n-tabs-stub"><button class="tab-api" @click="$emit(\'update:value\', \'api\')">api</button><button class="tab-ws" @click="$emit(\'update:value\', \'ws\')">ws</button><slot /></div>'
  },
  NTabPane: {
    name: 'NTabPane',
    props: ['name', 'tab'],
    template: '<div class="n-tab-pane-stub" :data-name="name"><slot /></div>'
  },
  NSelect: {
    name: 'NSelect',
    props: ['value', 'options'],
    emits: ['update:value'],
    template:
      '<div class="n-select-stub" :data-value="value"><button v-for="option in options" :key="option.value" class="n-select-option" :data-value="option.value" @click="$emit(\'update:value\', option.value)">{{ option.label }}</button></div>'
  },
  NCollapseTransition: {
    name: 'NCollapseTransition',
    props: ['show'],
    template: '<div v-if="show" class="collapse-stub"><slot /></div>'
  },
  NInput: {
    name: 'NInput',
    props: ['value', 'placeholder'],
    emits: ['update:value'],
    template:
      '<input class="n-input-stub" :value="value" :placeholder="placeholder" @input="$emit(\'update:value\', $event.target.value)" />'
  },
  darkTheme: { name: 'dark' },
  lightTheme: { name: 'light' }
}))

vi.mock('@/router', () => ({ default: { push: hoisted.push } }))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: hoisted.showFeedback })
}))

vi.mock('@/services/backend', () => ({
  getDefaultMatrixEndpointConfig: () => ({ homeserverUrl: 'http://localhost:8008' })
}))

vi.mock('@/services/backend/tauriCommand', () => ({
  updateSettings: hoisted.updateSettings
}))

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => ({ themeContent: 'light' })
}))

vi.mock('@/utils/proxySettings', () => ({
  createEmptyProxySettings: () => ({ ...hoisted.emptyProxy }),
  parseStoredProxySettings: hoisted.parseStoredProxySettings
}))

vi.mock('@/utils/StringUtils.ts', () => ({
  addSlashToHead: (value: string) => (value.startsWith('/') ? value : `/${value}`)
}))

vi.mock('@/components/windows/ActionBar.vue', () => ({
  default: { name: 'ActionBar', template: '<div class="action-bar-stub" />' }
}))

import Network from '../Network.vue'

enableAutoUnmount(afterEach)

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const proxyRecord = {
  apiType: 'http',
  apiIp: '10.0.0.2',
  apiPort: '8080',
  apiSuffix: 'custom',
  wsType: '',
  wsIp: '',
  wsPort: '',
  wsSuffix: ''
}

const findAction = (wrapper: ReturnType<typeof mount>, text: string) =>
  wrapper.findAll('p.cursor-pointer').find((item) => item.text() === text)!

describe('Network', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    hoisted.parseStoredProxySettings.mockReturnValue(proxyRecord)
    hoisted.updateSettings.mockResolvedValue(undefined)
  })

  it('渲染标题、两个标签页与保存/返回操作', () => {
    const wrapper = mount(Network)

    expect(wrapper.text()).toContain(resolved('login.network.title'))
    expect(wrapper.findAll('.n-tab-pane-stub').map((pane) => pane.attributes('data-name'))).toEqual(['api', 'ws'])
    expect(wrapper.find('.action-bar-stub').exists()).toBe(true)
    expect(findAction(wrapper, resolved('login.network.actions.save')).text()).toBe(
      resolved('login.network.actions.save')
    )
    expect(findAction(wrapper, resolved('login.network.actions.back')).text()).toBe(
      resolved('login.network.actions.back')
    )
  })

  it('挂载时读取合法 proxySettings 并回填输入', async () => {
    localStorage.setItem('proxySettings', JSON.stringify(proxyRecord))
    const wrapper = mount(Network)
    await flushPromises()

    expect(hoisted.parseStoredProxySettings).toHaveBeenCalledWith(JSON.stringify(proxyRecord), 'http://localhost:8008')
    const selectValue = wrapper.find('.n-select-stub').attributes('data-value')
    expect(selectValue).toBe('http')
    const inputs = wrapper.findAll('input.n-input-stub')
    expect((inputs[0].element as HTMLInputElement).value).toBe('10.0.0.2')
    expect((inputs[1].element as HTMLInputElement).value).toBe('8080')
    expect((inputs[2].element as HTMLInputElement).value).toBe('custom')
  })

  it('存储内容无法解析时清除 proxySettings', () => {
    localStorage.setItem('proxySettings', '{bad json')
    hoisted.parseStoredProxySettings.mockReturnValueOnce(null)
    mount(Network)

    expect(localStorage.getItem('proxySettings')).toBeNull()
  })

  it('代理配置不完整时提示 warning 且不调用 updateSettings', async () => {
    hoisted.parseStoredProxySettings.mockReturnValueOnce({
      ...hoisted.emptyProxy,
      apiType: 'http',
      apiIp: '10.0.0.2',
      apiPort: ''
    })
    localStorage.setItem('proxySettings', '{}')
    const wrapper = mount(Network)

    await findAction(wrapper, resolved('login.network.actions.save')).trigger('click')
    await flushPromises()

    expect(hoisted.showFeedback).toHaveBeenCalledWith(resolved('login.network.messages.incomplete'), 'warning')
    expect(hoisted.updateSettings).not.toHaveBeenCalled()
  })

  it('API 标签保存时规范化后缀、写入本地存储并同步 Tauri 设置', async () => {
    const wrapper = mount(Network)
    const apiSelect = wrapper.findAll('.n-select-stub')[0]
    await apiSelect.find('[data-value="http"]').trigger('click')
    const inputs = wrapper.findAll('input.n-input-stub')
    await inputs[0].setValue('10.0.0.9')
    await inputs[1].setValue('9000')
    await inputs[2].setValue('matrix')

    await findAction(wrapper, resolved('login.network.actions.save')).trigger('click')
    await flushPromises()

    const stored = JSON.parse(localStorage.getItem('proxySettings') ?? '{}')
    expect(stored.apiIp).toBe('10.0.0.9')
    expect(stored.apiPort).toBe('9000')
    expect(stored.apiSuffix).toBe('/matrix')
    expect(hoisted.updateSettings).toHaveBeenCalledWith({
      baseUrl: 'http://10.0.0.9:9000/matrix',
      wsUrl: '://:'
    })
    expect(hoisted.showFeedback).toHaveBeenCalledWith(resolved('login.network.messages.save_success'), 'success')
  })

  it('切换到 WS 标签保存时规范化 wsSuffix', async () => {
    const wrapper = mount(Network)
    await wrapper.find('.tab-ws').trigger('click')
    const wsSelect = wrapper.findAll('.n-select-stub')[1]
    await wsSelect.find('[data-value="wss"]').trigger('click')
    const lastThree = wrapper.findAll('input.n-input-stub').slice(-3)
    await lastThree[0].setValue('ws.example.com')
    await lastThree[1].setValue('443')
    await lastThree[2].setValue('/ws')

    await findAction(wrapper, resolved('login.network.actions.save')).trigger('click')
    await flushPromises()

    const stored = JSON.parse(localStorage.getItem('proxySettings') ?? '{}')
    expect(stored.wsIp).toBe('ws.example.com')
    expect(stored.wsPort).toBe('443')
    expect(stored.wsSuffix).toBe('/ws')
    expect(hoisted.updateSettings).toHaveBeenCalledWith({
      baseUrl: '://:',
      wsUrl: 'wss://ws.example.com:443/ws'
    })
  })

  it('updateSettings 失败时反馈错误信息', async () => {
    hoisted.updateSettings.mockRejectedValueOnce(new Error('rpc failed'))
    const wrapper = mount(Network)

    await findAction(wrapper, resolved('login.network.actions.save')).trigger('click')
    await flushPromises()

    const error = new Error('rpc failed')
    expect(hoisted.showFeedback).toHaveBeenCalledWith(
      interpolate(resolved('login.network.messages.save_failed'), { error }),
      'error'
    )
  })

  it('点击返回跳转登录页', async () => {
    const wrapper = mount(Network)

    await findAction(wrapper, resolved('login.network.actions.back')).trigger('click')

    expect(hoisted.push).toHaveBeenCalledWith('/login')
  })
})
