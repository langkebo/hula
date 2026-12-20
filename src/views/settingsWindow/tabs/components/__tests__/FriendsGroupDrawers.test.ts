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
    emits: ['click'],
    template: '<button class="n-button" @click="$emit(\'click\')"><slot /></button>'
  }
}))

import FriendsGroupDrawers from '../FriendsGroupDrawers.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const mountDrawers = (overrides: Record<string, unknown> = {}) =>
  mount(FriendsGroupDrawers, {
    props: {
      showCreate: true,
      showEdit: true,
      newGroupName: '新分组',
      editGroupName: '旧分组',
      'onUpdate:showCreate': vi.fn(),
      'onUpdate:showEdit': vi.fn(),
      'onUpdate:newGroupName': vi.fn(),
      'onUpdate:editGroupName': vi.fn(),
      onCreate: vi.fn(),
      onSave: vi.fn(),
      ...overrides
    }
  })

const buttonByText = (wrapper: ReturnType<typeof mountDrawers>, text: string) =>
  wrapper.findAll('.n-button').filter((button) => button.text() === text)

describe('FriendsGroupDrawers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染创建与编辑抽屉及其标题、输入框和按钮', () => {
    const wrapper = mountDrawers()

    const titles = wrapper.findAll('.drawer-title').map((item) => item.text())
    expect(titles).toEqual([
      resolved('setting.friends.groups.create_title'),
      resolved('setting.friends.groups.edit_title')
    ])
    const inputs = wrapper.findAll('.n-input')
    expect(inputs).toHaveLength(2)
    expect(inputs[0].attributes('value')).toBe('新分组')
    expect(inputs[0].attributes('placeholder')).toBe(resolved('setting.friends.groups.name_placeholder'))
    expect(inputs[1].attributes('value')).toBe('旧分组')
    expect(inputs[1].attributes('placeholder')).toBe(resolved('setting.friends.groups.edit_placeholder'))
    expect(buttonByText(wrapper, resolved('setting.common.cancel'))).toHaveLength(2)
    expect(buttonByText(wrapper, resolved('setting.friends.groups.create_confirm'))).toHaveLength(1)
    expect(buttonByText(wrapper, resolved('setting.common.save'))).toHaveLength(1)
  })

  it('创建组名输入同步新分组名，点击创建触发 create', async () => {
    const onUpdateNewName = vi.fn()
    const onCreate = vi.fn()
    const wrapper = mountDrawers({ 'onUpdate:newGroupName': onUpdateNewName, onCreate })

    await wrapper.findAll('.n-input')[0].setValue('好友')
    expect(onUpdateNewName).toHaveBeenCalledWith('好友')

    await buttonByText(wrapper, resolved('setting.friends.groups.create_confirm'))[0].trigger('click')
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('编辑组名输入同步编辑分组名，点击保存触发 save', async () => {
    const onUpdateEditName = vi.fn()
    const onSave = vi.fn()
    const wrapper = mountDrawers({ 'onUpdate:editGroupName': onUpdateEditName, onSave })

    await wrapper.findAll('.n-input')[1].setValue('同事')
    expect(onUpdateEditName).toHaveBeenCalledWith('同事')

    await buttonByText(wrapper, resolved('setting.common.save'))[0].trigger('click')
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('点击取消与抽屉关闭事件同步各自 show 状态', async () => {
    const onUpdateShowCreate = vi.fn()
    const onUpdateShowEdit = vi.fn()
    const wrapper = mountDrawers({
      'onUpdate:showCreate': onUpdateShowCreate,
      'onUpdate:showEdit': onUpdateShowEdit
    })

    const cancelButtons = buttonByText(wrapper, resolved('setting.common.cancel'))
    await cancelButtons[0].trigger('click')
    expect(onUpdateShowCreate).toHaveBeenCalledWith(false)

    await cancelButtons[1].trigger('click')
    expect(onUpdateShowEdit).toHaveBeenCalledWith(false)

    const drawers = wrapper.findAllComponents({ name: 'NDrawer' })
    await drawers[0].vm.$emit('update:show', false)
    expect(onUpdateShowCreate).toHaveBeenCalledTimes(2)
    await drawers[1].vm.$emit('update:show', false)
    expect(onUpdateShowEdit).toHaveBeenCalledTimes(2)
  })
})
