import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('naive-ui', () => ({
  NDrawer: {
    name: 'NDrawer',
    props: ['show'],
    emits: ['update:show'],
    template: '<div class="n-drawer"><slot /></div>'
  },
  NDrawerContent: {
    name: 'NDrawerContent',
    props: ['title'],
    template:
      '<div class="n-drawer-content"><h3 class="drawer-title">{{ title }}</h3><slot /><slot name="footer" /></div>'
  },
  NForm: { name: 'NForm', template: '<form><slot /></form>' },
  NFormItem: {
    name: 'NFormItem',
    props: ['label'],
    template: '<div class="n-form-item"><span class="form-label">{{ label }}</span><slot /></div>'
  },
  NInput: {
    name: 'NInput',
    props: ['value', 'placeholder'],
    emits: ['update:value'],
    template:
      '<input class="n-input" :value="value" :placeholder="placeholder" @input="$emit(\'update:value\', $event.target.value)" />'
  },
  NButton: {
    name: 'NButton',
    props: ['loading'],
    emits: ['click'],
    template: '<button class="n-button" :data-loading="String(loading)" @click="$emit(\'click\')"><slot /></button>'
  }
}))

import SessionSettingsRenameDrawer from '../SessionSettingsRenameDrawer.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const mountDrawer = (overrides: Record<string, unknown> = {}) =>
  mount(SessionSettingsRenameDrawer, {
    props: {
      show: true,
      name: 'My Laptop',
      renaming: false,
      'onUpdate:show': vi.fn(),
      'onUpdate:name': vi.fn(),
      onConfirm: vi.fn(),
      ...overrides
    }
  })

const buttonByText = (wrapper: ReturnType<typeof mountDrawer>, text: string) =>
  wrapper.findAll('.n-button').find((button) => button.text() === text)!

describe('SessionSettingsRenameDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染标题、设备名输入框与取消/确认按钮', () => {
    const wrapper = mountDrawer()

    expect(wrapper.find('.drawer-title').text()).toBe(resolved('setting.sessions.rename_device_title'))
    expect(wrapper.find('.form-label').text()).toBe(resolved('setting.sessions.device_name'))
    const input = wrapper.find('.n-input')
    expect(input.attributes('value')).toBe('My Laptop')
    expect(input.attributes('placeholder')).toBe(resolved('setting.sessions.device_name_placeholder'))
    expect(buttonByText(wrapper, resolved('setting.common.cancel'))).toBeTruthy()
    expect(buttonByText(wrapper, resolved('setting.common.confirm'))).toBeTruthy()
  })

  it('输入设备名时向上同步 update:name', async () => {
    const onUpdateName = vi.fn()
    const wrapper = mountDrawer({ 'onUpdate:name': onUpdateName })

    await wrapper.find('.n-input').setValue('New Name')

    expect(onUpdateName).toHaveBeenCalledWith('New Name')
  })

  it('点击取消关闭抽屉，点击确认触发 confirm', async () => {
    const onUpdateShow = vi.fn()
    const onConfirm = vi.fn()
    const wrapper = mountDrawer({ 'onUpdate:show': onUpdateShow, onConfirm })

    await buttonByText(wrapper, resolved('setting.common.cancel')).trigger('click')
    expect(onUpdateShow).toHaveBeenCalledWith(false)

    await buttonByText(wrapper, resolved('setting.common.confirm')).trigger('click')
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('重命名进行中时确认按钮处于 loading 状态', () => {
    const wrapper = mountDrawer({ renaming: true })

    const confirm = buttonByText(wrapper, resolved('setting.common.confirm'))
    expect(confirm.attributes('data-loading')).toBe('true')
  })

  it('抽屉关闭事件透传 update:show', async () => {
    const onUpdateShow = vi.fn()
    const wrapper = mountDrawer({ 'onUpdate:show': onUpdateShow })

    await wrapper.findComponent({ name: 'NDrawer' }).vm.$emit('update:show', false)

    expect(onUpdateShow).toHaveBeenCalledWith(false)
  })
})
