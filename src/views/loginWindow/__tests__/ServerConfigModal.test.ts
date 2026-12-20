import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

const isValidHttp = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

const backend = vi.hoisted(() => ({
  discoverAndSaveMatrixEndpoints: vi.fn(),
  isPotentialHomeserverInput: vi.fn((value: string) => /^https?:\/\/\S+$/.test(value)),
  isValidHttpUrl: vi.fn((value: string) => {
    try {
      const url = new URL(value)
      return url.protocol === 'http:' || url.protocol === 'https:'
    } catch {
      return false
    }
  }),
  saveMatrixHomeserverUrl: vi.fn((value: string) => `saved-hs:${value}`),
  saveMatrixIdentityServerUrl: vi.fn((value: string) => `saved-id:${value}`)
}))

const showFeedback = vi.hoisted(() => vi.fn())

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })
}))

vi.mock('@/services/backend', () => ({
  DEFAULT_MATRIX_HOMESERVER_URL: 'http://localhost:8008',
  DEFAULT_MATRIX_IDENTITY_SERVER_URL: '',
  ...backend
}))

vi.mock('naive-ui', () => ({
  NFlex: { name: 'NFlex', template: '<div><slot /></div>' },
  NFormItem: {
    name: 'NFormItem',
    props: ['label'],
    template: '<div class="n-form-item-stub"><span class="form-label">{{ label }}</span><slot /></div>'
  },
  NInput: {
    name: 'NInput',
    props: ['value', 'placeholder'],
    emits: ['update:value'],
    template:
      '<input class="n-input-stub" :value="value" :placeholder="placeholder" @input="$emit(\'update:value\', $event.target.value)" />'
  },
  NAlert: { name: 'NAlert', template: '<div class="n-alert-stub"><slot /></div>' },
  NButton: {
    name: 'NButton',
    props: ['type'],
    emits: ['click'],
    template: '<button class="n-button-stub" @click="$emit(\'click\')"><slot /></button>'
  }
}))

vi.mock('@/components/common/BaseRightDrawer.vue', () => ({
  default: {
    name: 'BaseRightDrawer',
    props: ['show', 'title'],
    template: '<div v-if="show" class="drawer-stub"><slot /></div>'
  }
}))

import ServerConfigModal from '../ServerConfigModal.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const mountModal = (overrides: Record<string, unknown> = {}) => {
  const wrapper = mount(ServerConfigModal, {
    props: {
      show: true,
      homeserverUrl: 'http://localhost:8008',
      identityServerUrl: '',
      'onUpdate:show': vi.fn(),
      'onUpdate:homeserverUrl': vi.fn(),
      'onUpdate:identityServerUrl': vi.fn(),
      ...overrides
    }
  })
  return wrapper
}

const buttonByText = (wrapper: ReturnType<typeof mountModal>, text: string) =>
  wrapper.findAll('.n-button-stub').find((button) => button.text() === text)!

describe('ServerConfigModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    backend.isPotentialHomeserverInput.mockImplementation((value: string) => /^https?:\/\/\S+$/.test(value))
    backend.isValidHttpUrl.mockImplementation(isValidHttp)
    backend.discoverAndSaveMatrixEndpoints.mockResolvedValue({
      homeserverUrl: 'http://resolved:8008',
      identityServerUrl: 'http://resolved-id'
    })
  })

  it('渲染标题、字段标签与提示', () => {
    const wrapper = mountModal()

    expect(wrapper.find('.drawer-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain(resolved('login.server_config.homeserver_label'))
    expect(wrapper.text()).toContain(resolved('login.server_config.identity_label'))
    expect(wrapper.text()).toContain(resolved('login.server_config.restart_hint'))
    expect(wrapper.findAll('.n-input-stub')).toHaveLength(2)
  })

  it('homeserver 格式非法时仅警告且不调用发现保存', async () => {
    const wrapper = mountModal({ homeserverUrl: 'not-a-url' })

    await buttonByText(wrapper, resolved('login.server_config.save')).trigger('click')
    await flushPromises()

    expect(backend.discoverAndSaveMatrixEndpoints).not.toHaveBeenCalled()
    expect(showFeedback).toHaveBeenCalledWith(resolved('login.server_config.homeserver_invalid'), 'warning')
  })

  it('identity server 格式非法时仅警告且不调用发现保存', async () => {
    const wrapper = mountModal({ identityServerUrl: 'bad url' })

    await buttonByText(wrapper, resolved('login.server_config.save')).trigger('click')
    await flushPromises()

    expect(backend.discoverAndSaveMatrixEndpoints).not.toHaveBeenCalled()
    expect(showFeedback).toHaveBeenCalledWith(resolved('login.server_config.identity_invalid'), 'warning')
  })

  it('保存成功时更新模型、关闭抽屉并提示成功', async () => {
    const onUpdateShow = vi.fn()
    const onUpdateHomeserver = vi.fn()
    const onUpdateIdentity = vi.fn()
    const wrapper = mountModal({
      identityServerUrl: 'https://id.tjg.im',
      'onUpdate:show': onUpdateShow,
      'onUpdate:homeserverUrl': onUpdateHomeserver,
      'onUpdate:identityServerUrl': onUpdateIdentity
    })

    await buttonByText(wrapper, resolved('login.server_config.save')).trigger('click')
    await flushPromises()

    expect(backend.discoverAndSaveMatrixEndpoints).toHaveBeenCalledWith('http://localhost:8008', {
      homeserverUrl: 'http://localhost:8008',
      identityServerUrl: 'https://id.tjg.im'
    })
    expect(onUpdateHomeserver).toHaveBeenCalledWith('http://resolved:8008')
    expect(onUpdateIdentity).toHaveBeenCalledWith('saved-id:https://id.tjg.im')
    expect(onUpdateShow).toHaveBeenCalledWith(false)
    expect(showFeedback).toHaveBeenCalledWith(resolved('login.server_config.save_success'), 'success')
  })

  it('身份服务器留空时采用发现服务返回值', async () => {
    const onUpdateIdentity = vi.fn()
    const wrapper = mountModal({ 'onUpdate:identityServerUrl': onUpdateIdentity })

    await buttonByText(wrapper, resolved('login.server_config.save')).trigger('click')
    await flushPromises()

    expect(onUpdateIdentity).toHaveBeenCalledWith('http://resolved-id')
  })

  it('发现保存失败时提示错误且不关闭', async () => {
    backend.discoverAndSaveMatrixEndpoints.mockRejectedValueOnce(new Error('network'))
    const onUpdateShow = vi.fn()
    const wrapper = mountModal({ 'onUpdate:show': onUpdateShow })

    await buttonByText(wrapper, resolved('login.server_config.save')).trigger('click')
    await flushPromises()

    expect(onUpdateShow).not.toHaveBeenCalled()
    expect(showFeedback).toHaveBeenCalledWith(resolved('login.server_config.save_failed'), 'error')
  })

  it('重置恢复默认地址并提示成功', async () => {
    const onUpdateHomeserver = vi.fn()
    const onUpdateIdentity = vi.fn()
    const wrapper = mountModal({
      'onUpdate:homeserverUrl': onUpdateHomeserver,
      'onUpdate:identityServerUrl': onUpdateIdentity
    })

    await buttonByText(wrapper, resolved('login.server_config.reset')).trigger('click')

    expect(onUpdateHomeserver).toHaveBeenCalledWith('saved-hs:http://localhost:8008')
    expect(onUpdateIdentity).toHaveBeenCalledWith('saved-id:')
    expect(showFeedback).toHaveBeenCalledWith(resolved('login.server_config.reset_success'), 'success')
  })

  it('取消关闭抽屉且不触发保存', async () => {
    const onUpdateShow = vi.fn()
    const wrapper = mountModal({ 'onUpdate:show': onUpdateShow })

    await buttonByText(wrapper, resolved('login.server_config.cancel')).trigger('click')

    expect(onUpdateShow).toHaveBeenCalledWith(false)
    expect(backend.discoverAndSaveMatrixEndpoints).not.toHaveBeenCalled()
  })
})
