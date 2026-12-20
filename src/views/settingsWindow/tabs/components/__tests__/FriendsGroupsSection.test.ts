import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { FriendGroup } from '@/composables/settings/useFriendsSettings'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import FriendsGroupsSection from '@/views/settingsWindow/tabs/components/FriendsGroupsSection.vue'

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['size', 'quaternary', 'type'],
    emits: ['click'],
    template: '<button class="n-button" @click="$emit(\'click\')"><slot /></button>'
  },
  NSpin: {
    name: 'NSpin',
    props: ['show'],
    template: '<div class="n-spin" :data-show="show ? \'true\' : \'false\'"><slot /></div>'
  }
}))

const t = (key: string, params?: Record<string, unknown>) => interpolate(resolveMessage(key) ?? key, params)

const groups: FriendGroup[] = [
  { group_id: 'g-1', name: '同事', member_count: 3 },
  { group_id: 'g-2', name: '家人', member_count: 5 }
]

describe('FriendsGroupsSection', () => {
  it('loading 透传给 n-spin 并展示区块标题', () => {
    const wrapper = mount(FriendsGroupsSection, { props: { loading: true, groups: [] } })

    expect(wrapper.find('.section-title').text()).toBe(t('setting.friends.groups.title'))
    expect(wrapper.find('.n-spin').attributes('data-show')).toBe('true')
  })

  it('无分组时展示空态而不是列表', () => {
    const wrapper = mount(FriendsGroupsSection, { props: { loading: false, groups: [] } })

    expect(wrapper.find('.group-list').exists()).toBe(false)
    expect(wrapper.find('.empty-state').exists()).toBe(true)
    expect(wrapper.text()).toContain(t('setting.friends.groups.empty'))
  })

  it('有分组时渲染名称、成员数与编辑/删除按钮', async () => {
    const wrapper = mount(FriendsGroupsSection, { props: { loading: false, groups } })

    const items = wrapper.findAll('.group-item')
    expect(items).toHaveLength(2)
    expect(items[0]?.find('.group-name').text()).toBe('同事')
    expect(items[0]?.find('.group-count').text()).toBe(t('setting.friends.groups.member_count', { count: '3' }))
    expect(items[1]?.find('.group-name').text()).toBe('家人')

    const actions = items[0]?.findAll('.group-actions button') ?? []
    expect(actions).toHaveLength(2)
    expect(actions[0]?.text()).toBe(t('setting.friends.common.edit'))
    expect(actions[1]?.text()).toBe(t('setting.friends.common.delete'))

    await actions[0]?.trigger('click')
    await actions[1]?.trigger('click')
    expect(wrapper.emitted('edit')).toEqual([[groups[0]]])
    expect(wrapper.emitted('delete')).toEqual([[groups[0]]])
  })

  it('点击新建分组按钮派发 create', async () => {
    const wrapper = mount(FriendsGroupsSection, { props: { loading: false, groups: [] } })

    const createButton = wrapper.find('.create-group-btn')
    expect(createButton.text()).toBe(t('setting.friends.groups.create_action'))

    await createButton.trigger('click')
    expect(wrapper.emitted('create')).toHaveLength(1)
  })
})
