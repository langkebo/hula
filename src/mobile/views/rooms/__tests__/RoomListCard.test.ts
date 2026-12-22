import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { RoomCardModel } from '@/mobile/views/rooms/roomListModel'
import RoomListCard from '../RoomListCard.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

const baseRoom: RoomCardModel = {
  roomId: '!room:matrix.test',
  name: '产品讨论组',
  avatarUrl: '',
  memberCount: 8,
  joinRule: 'invite',
  isEncrypted: false,
  creatorId: '@alice:matrix.test',
  memberNames: ['Alice', 'Bob'],
  membership: 'join',
  isPublic: false,
  isOwned: false,
  isInvite: false,
  unreadCount: 3,
  summary: '最后一条消息',
  activeTime: new Date(2026, 10, 13, 8, 7).getTime()
}

const mountCard = (room: Partial<RoomCardModel> = {}) =>
  mount(RoomListCard, {
    props: { room: { ...baseRoom, ...room } },
    global: {
      stubs: {
        MobileRoomCard: { template: '<div class="stub-mobile-room-card" />' },
        'van-swipe-cell': { template: '<div class="stub-swipe-cell"><slot /><slot name="right" /></div>' },
        'van-button': { template: '<button class="stub-button"><slot /></button>' }
      }
    }
  })

describe('RoomListCard', () => {
  it('待处理邀请展示邀请提示与接受/拒绝按钮，不展示左滑退出', () => {
    const wrapper = mountCard({ membership: 'invite', isInvite: true })

    expect(wrapper.find('[data-testid="mobile-room-invite-!room:matrix.test"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-room-invite-accept-!room:matrix.test"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-room-invite-reject-!room:matrix.test"]').exists()).toBe(true)
    expect(wrapper.find('.stub-swipe-cell').exists()).toBe(false)
  })

  it('点击接受/拒绝分别抛出 accept / reject 事件并携带房间 ID', async () => {
    const wrapper = mountCard({ membership: 'invite', isInvite: true })

    await wrapper.find('[data-testid="mobile-room-invite-accept-!room:matrix.test"]').trigger('click')
    await wrapper.find('[data-testid="mobile-room-invite-reject-!room:matrix.test"]').trigger('click')

    expect(wrapper.emitted('accept')).toEqual([['!room:matrix.test']])
    expect(wrapper.emitted('reject')).toEqual([['!room:matrix.test']])
  })

  it('已加入房间保持左滑退出，不出现邀请按钮', async () => {
    const wrapper = mountCard()

    expect(wrapper.find('.stub-swipe-cell').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-room-invite-!room:matrix.test"]').exists()).toBe(false)

    await wrapper.find('.stub-swipe-cell .stub-button').trigger('click')
    expect(wrapper.emitted('leave')).toEqual([['!room:matrix.test']])
  })
})
