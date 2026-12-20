import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('naive-ui', () => ({
  NModal: {
    name: 'NModal',
    props: ['show', 'title'],
    emits: ['update:show'],
    template: '<div class="n-modal"><h3 class="modal-title">{{ title }}</h3><slot /><slot name="footer" /></div>'
  },
  NInput: {
    name: 'NInput',
    props: ['value', 'placeholder', 'type'],
    emits: ['update:value', 'keyup'],
    template:
      '<input class="n-input" :type="type" :value="value" :placeholder="placeholder" @input="$emit(\'update:value\', $event.target.value)" @keyup="$emit(\'keyup\', $event)" />'
  },
  NButton: {
    name: 'NButton',
    props: ['loading'],
    emits: ['click'],
    template: '<button class="n-button" :data-loading="String(loading)" @click="$emit(\'click\')"><slot /></button>'
  }
}))

import SessionSettingsUiaDialog from '../SessionSettingsUiaDialog.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const mountDialog = (overrides: Record<string, unknown> = {}) =>
  mount(SessionSettingsUiaDialog, {
    props: {
      show: true,
      password: '',
      submitting: false,
      'onUpdate:show': vi.fn(),
      'onUpdate:password': vi.fn(),
      onSubmit: vi.fn(),
      onCancel: vi.fn(),
      ...overrides
    }
  })

const buttonByText = (wrapper: ReturnType<typeof mountDialog>, text: string) =>
  wrapper.findAll('.n-button').find((button) => button.text() === text)!

describe('SessionSettingsUiaDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染标题、说明、密码输入框与按钮', () => {
    const wrapper = mountDialog()

    expect(wrapper.find('.modal-title').text()).toBe(resolved('setting.sessions.uia_password_title'))
    expect(wrapper.find('.uia-password-desc').text()).toBe(resolved('setting.sessions.uia_password_desc'))
    const input = wrapper.find('.n-input')
    expect(input.attributes('type')).toBe('password')
    expect(input.attributes('placeholder')).toBe(resolved('setting.sessions.uia_password_placeholder'))
    expect(buttonByText(wrapper, resolved('setting.common.cancel'))).toBeTruthy()
    expect(buttonByText(wrapper, resolved('setting.common.confirm'))).toBeTruthy()
  })

  it('输入密码时向上同步 update:password', async () => {
    const onUpdatePassword = vi.fn()
    const wrapper = mountDialog({ 'onUpdate:password': onUpdatePassword })

    await wrapper.find('.n-input').setValue('secret')

    expect(onUpdatePassword).toHaveBeenCalledWith('secret')
  })

  it('点击取消触发 cancel', async () => {
    const onCancel = vi.fn()
    const wrapper = mountDialog({ onCancel })

    await buttonByText(wrapper, resolved('setting.common.cancel')).trigger('click')

    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('点击确认与回车均触发 submit', async () => {
    const onSubmit = vi.fn()
    const wrapper = mountDialog({ onSubmit })

    await buttonByText(wrapper, resolved('setting.common.confirm')).trigger('click')
    expect(onSubmit).toHaveBeenCalledTimes(1)

    await wrapper.find('.n-input').trigger('keyup', { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(2)
  })

  it('提交中确认按钮处于 loading 状态且关闭事件透传', async () => {
    const onUpdateShow = vi.fn()
    const wrapper = mountDialog({ submitting: true, 'onUpdate:show': onUpdateShow })

    expect(buttonByText(wrapper, resolved('setting.common.confirm')).attributes('data-loading')).toBe('true')
    await wrapper.findComponent({ name: 'NModal' }).vm.$emit('update:show', false)
    expect(onUpdateShow).toHaveBeenCalledWith(false)
  })
})
