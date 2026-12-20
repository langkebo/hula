import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { FriendRequest } from '@/composables/settings/useFriendsSettings'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import FriendsPendingSection from '@/views/settingsWindow/tabs/components/FriendsPendingSection.vue'

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['size', 'type'],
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

const incoming: FriendRequest[] = [
  { user_id: '@alice:example.org', message: '我是 Alice' },
  { user_id: '@bob:example.org' }
]
const outgoing: FriendRequest[] = [{ user_id: '@carol:example.org' }]

describe('FriendsPendingSection', () => {
  it('loading 透传给 n-spin 并展示区块标题', () => {
    const wrapper = mount(FriendsPendingSection, {
      props: { loading: true, incoming: [], outgoing: [] }
    })

    expect(wrapper.find('.section-title').text()).toBe(t('setting.friends.pending.title'))
    expect(wrapper.find('.n-spin').attributes('data-show')).toBe('true')
  })

  it('无请求时展示两个空态与 0 计数', () => {
    const wrapper = mount(FriendsPendingSection, {
      props: { loading: false, incoming: [], outgoing: [] }
    })

    const titles = wrapper.findAll('.subsection-title').map((node) => node.text())
    expect(titles).toEqual([
      t('setting.friends.pending.incoming_title', { count: '0' }),
      t('setting.friends.pending.outgoing_title', { count: '0' })
    ])

    const emptyStates = wrapper.findAll('.empty-state')
    expect(emptyStates).toHaveLength(2)
    expect(wrapper.text()).toContain(t('setting.friends.pending.incoming_empty'))
    expect(wrapper.text()).toContain(t('setting.friends.pending.outgoing_empty'))
  })

  it('展示收到/发出请求的详情并分别派发 accept / reject / cancel', async () => {
    const wrapper = mount(FriendsPendingSection, {
      props: { loading: false, incoming, outgoing }
    })

    const titles = wrapper.findAll('.subsection-title').map((node) => node.text())
    expect(titles).toEqual([
      t('setting.friends.pending.incoming_title', { count: '2' }),
      t('setting.friends.pending.outgoing_title', { count: '1' })
    ])
    expect(wrapper.findAll('.empty-state')).toHaveLength(0)

    const incomingItems = wrapper.findAll('.request-section')[0]?.findAll('.request-item') ?? []
    expect(incomingItems).toHaveLength(2)
    expect(incomingItems[0]?.find('.request-user').text()).toBe('@alice:example.org')
    expect(incomingItems[0]?.find('.request-message').text()).toBe('"我是 Alice"')
    expect(incomingItems[1]?.find('.request-user').text()).toBe('@bob:example.org')
    expect(incomingItems[1]?.find('.request-message').exists()).toBe(false)

    const acceptButton = incomingItems[0]?.findAll('button')[0]
    const rejectButton = incomingItems[0]?.findAll('button')[1]
    expect(acceptButton?.text()).toBe(t('setting.friends.pending.accept'))
    expect(rejectButton?.text()).toBe(t('setting.friends.pending.reject'))

    await acceptButton?.trigger('click')
    await rejectButton?.trigger('click')
    expect(wrapper.emitted('accept')).toEqual([[incoming[0]]])
    expect(wrapper.emitted('reject')).toEqual([[incoming[0]]])

    const outgoingItem = wrapper.find('.request-section--second .request-item')
    expect(outgoingItem.find('.request-user').text()).toBe('@carol:example.org')
    expect(outgoingItem.find('.request-status').text()).toBe(t('setting.friends.pending.waiting'))

    const cancelButton = outgoingItem.find('button')
    expect(cancelButton.text()).toBe(t('setting.common.cancel'))
    await cancelButton.trigger('click')
    expect(wrapper.emitted('cancel')).toEqual([[outgoing[0]]])
  })
})
