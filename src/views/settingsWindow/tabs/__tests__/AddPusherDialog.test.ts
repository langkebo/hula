import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

const mocks = vi.hoisted(() => ({
  showFeedback: vi.fn(),
  setPusherByBody: vi.fn(),
  loggerError: vi.fn()
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: mocks.showFeedback })
}))

vi.mock('@/services/matrix/notifications/MatrixNotificationService', () => ({
  matrixNotificationService: { setPusherByBody: mocks.setPusherByBody }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: mocks.loggerError, warn: vi.fn(), info: vi.fn() })
}))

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
  NSelect: {
    name: 'NSelect',
    props: ['value', 'options'],
    emits: ['update:value'],
    template: '<div class="n-select" :data-value="value" />'
  },
  NButton: {
    name: 'NButton',
    emits: ['click'],
    template: '<button class="n-button" @click="$emit(\'click\')"><slot /></button>'
  }
}))

import AddPusherDialog from '../AddPusherDialog.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const mountDialog = (overrides: Record<string, unknown> = {}) =>
  mount(AddPusherDialog, {
    props: {
      show: true,
      'onUpdate:show': vi.fn(),
      onAdded: vi.fn(),
      ...overrides
    }
  })

const buttonByText = (wrapper: ReturnType<typeof mountDialog>, text: string) =>
  wrapper.findAll('.n-button').find((button) => button.text() === text)!

const fillInput = async (wrapper: ReturnType<typeof mountDialog>, placeholderKey: string, value: string) => {
  const input = wrapper.findAll('.n-input').find((item) => item.attributes('placeholder') === resolved(placeholderKey))!
  await input.setValue(value)
}

describe('AddPusherDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.setPusherByBody.mockResolvedValue(undefined)
  })

  it('渲染标题、全部字段与按钮', () => {
    const wrapper = mountDialog()

    expect(wrapper.find('.drawer-title').text()).toBe(resolved('setting.push.add_pusher.title'))
    const labels = wrapper.findAll('.form-label').map((item) => item.text())
    expect(labels).toEqual([
      resolved('setting.push.add_pusher.kind_label'),
      resolved('setting.push.add_pusher.app_id_label'),
      resolved('setting.push.add_pusher.app_display_name_label'),
      resolved('setting.push.add_pusher.device_display_name_label'),
      resolved('setting.push.add_pusher.pushkey_label'),
      resolved('setting.push.add_pusher.lang_label')
    ])
    expect(wrapper.findAll('.n-input')).toHaveLength(5)
    expect(wrapper.find('.n-select').attributes('data-value')).toBe('http')
    expect(buttonByText(wrapper, resolved('setting.push.add_pusher.cancel'))).toBeTruthy()
    expect(buttonByText(wrapper, resolved('setting.push.add_pusher.confirm'))).toBeTruthy()
  })

  it('缺少 app_id 或 pushkey 时警告且不调用服务', async () => {
    const wrapper = mountDialog()

    await buttonByText(wrapper, resolved('setting.push.add_pusher.confirm')).trigger('click')
    expect(mocks.showFeedback).toHaveBeenCalledWith(resolved('setting.push.add_pusher.required'), 'warning')
    expect(mocks.setPusherByBody).not.toHaveBeenCalled()
  })

  it('填写必填项后提交成功：调用服务、提示成功、关闭抽屉并触发 added', async () => {
    const onUpdateShow = vi.fn()
    const onAdded = vi.fn()
    const wrapper = mountDialog({ 'onUpdate:show': onUpdateShow, onAdded })

    await fillInput(wrapper, 'setting.push.add_pusher.app_id_placeholder', 'com.example.app')
    await fillInput(wrapper, 'setting.push.add_pusher.pushkey_placeholder', 'push-key-1')
    await fillInput(wrapper, 'setting.push.add_pusher.app_display_name_placeholder', 'My App')
    await fillInput(wrapper, 'setting.push.add_pusher.device_display_name_placeholder', 'My Device')

    await buttonByText(wrapper, resolved('setting.push.add_pusher.confirm')).trigger('click')
    await flushPromises()

    expect(mocks.setPusherByBody).toHaveBeenCalledWith({
      kind: 'http',
      app_id: 'com.example.app',
      app_display_name: 'My App',
      device_display_name: 'My Device',
      pushkey: 'push-key-1',
      lang: 'en',
      data: {}
    })
    expect(mocks.showFeedback).toHaveBeenCalledWith(resolved('setting.push.add_pusher.success'), 'success')
    expect(onUpdateShow).toHaveBeenCalledWith(false)
    expect(onAdded).toHaveBeenCalledTimes(1)
  })

  it('提交失败时记录日志并提示错误，不关闭抽屉', async () => {
    mocks.setPusherByBody.mockRejectedValueOnce(new Error('network'))
    const onUpdateShow = vi.fn()
    const onAdded = vi.fn()
    const wrapper = mountDialog({ 'onUpdate:show': onUpdateShow, onAdded })

    await fillInput(wrapper, 'setting.push.add_pusher.app_id_placeholder', 'com.example.app')
    await fillInput(wrapper, 'setting.push.add_pusher.pushkey_placeholder', 'push-key-1')
    await buttonByText(wrapper, resolved('setting.push.add_pusher.confirm')).trigger('click')
    await flushPromises()

    expect(mocks.loggerError).toHaveBeenCalled()
    expect(mocks.showFeedback).toHaveBeenCalledWith(resolved('setting.push.add_pusher.failed'), 'error')
    expect(onUpdateShow).not.toHaveBeenCalledWith(false)
    expect(onAdded).not.toHaveBeenCalled()
  })

  it('点击取消关闭抽屉而不提交', async () => {
    const onUpdateShow = vi.fn()
    const wrapper = mountDialog({ 'onUpdate:show': onUpdateShow })

    await buttonByText(wrapper, resolved('setting.push.add_pusher.cancel')).trigger('click')

    expect(onUpdateShow).toHaveBeenCalledWith(false)
    expect(mocks.setPusherByBody).not.toHaveBeenCalled()
  })
})
