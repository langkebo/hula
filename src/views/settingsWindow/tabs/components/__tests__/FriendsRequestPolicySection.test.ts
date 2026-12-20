import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    emits: ['click'],
    template: '<button class="n-button" @click="$emit(\'click\')"><slot /></button>'
  },
  NSwitch: {
    name: 'NSwitch',
    props: ['value'],
    emits: ['update:value'],
    template: '<button class="n-switch" :data-value="String(value)" @click="$emit(\'update:value\', !value)" />'
  }
}))

import FriendsRequestPolicySection from '../FriendsRequestPolicySection.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const mountSection = (overrides: Record<string, unknown> = {}) =>
  mount(FriendsRequestPolicySection, {
    props: {
      loadFailed: false,
      allowFriendRequests: true,
      autoAcceptFriends: false,
      requireFriendRequestMessage: true,
      'onUpdate:allowFriendRequests': vi.fn(),
      'onUpdate:autoAcceptFriends': vi.fn(),
      'onUpdate:requireFriendRequestMessage': vi.fn(),
      onToggle: vi.fn(),
      onRetry: vi.fn(),
      ...overrides
    }
  })

describe('FriendsRequestPolicySection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染标题、三项策略及开关初始状态', () => {
    const wrapper = mountSection()

    expect(wrapper.find('.section-title').text()).toBe(resolved('setting.friends.requests.title'))
    const labels = wrapper.findAll('.setting-label').map((item) => item.text())
    expect(labels).toEqual([
      resolved('setting.friends.requests.allow_label'),
      resolved('setting.friends.requests.auto_accept_label'),
      resolved('setting.friends.requests.message_required_label')
    ])
    const switches = wrapper.findAll('.n-switch')
    expect(switches).toHaveLength(3)
    expect(switches.map((item) => item.attributes('data-value'))).toEqual(['true', 'false', 'true'])
  })

  it('切换接收好友请求开关时先更新模型再通知保存', async () => {
    const calls: string[] = []
    const onUpdate = vi.fn(() => calls.push('update'))
    const onToggle = vi.fn(() => calls.push('toggle'))
    const wrapper = mountSection({ 'onUpdate:allowFriendRequests': onUpdate, onToggle })

    await wrapper.findAll('.n-switch')[0].trigger('click')

    expect(onUpdate).toHaveBeenCalledWith(false)
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(['update', 'toggle'])
  })

  it('切换自动接受开关与留言必填开关时 emit 对应事件', async () => {
    const onAuto = vi.fn()
    const onMessage = vi.fn()
    const onToggle = vi.fn()
    const wrapper = mountSection({
      'onUpdate:autoAcceptFriends': onAuto,
      'onUpdate:requireFriendRequestMessage': onMessage,
      onToggle
    })

    await wrapper.findAll('.n-switch')[1].trigger('click')
    expect(onAuto).toHaveBeenCalledWith(true)

    await wrapper.findAll('.n-switch')[2].trigger('click')
    expect(onMessage).toHaveBeenCalledWith(false)
    expect(onToggle).toHaveBeenCalledTimes(2)
  })

  it('加载失败时显示错误与重试按钮且不渲染开关', async () => {
    const onRetry = vi.fn()
    const wrapper = mountSection({ loadFailed: true, onRetry })

    expect(wrapper.find('[data-test="friend-policy-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="friend-policy-error"]').text()).toContain(resolved('common.load_failed'))
    expect(wrapper.findAll('.n-switch')).toHaveLength(0)

    await wrapper.find('[data-test="friend-policy-retry"]').trigger('click')
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
