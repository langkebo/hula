import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { NoticeType, RequestNoticeAgreeStatus } from '@/services/types.ts'
import MobileApplyList from '../MobileApplyList.vue'

const { contactStoreMock, onHandleInviteMock } = vi.hoisted(() => ({
  contactStoreMock: {
    requestFriendsList: [] as Array<Record<string, unknown>>,
    requestLoadError: null as Error | null,
    applyPageOptions: { isLast: true },
    getApplyPage: vi.fn(),
    loadFriendRequests: vi.fn(),
    onHandleInvite: vi.fn()
  },
  onHandleInviteMock: vi.fn()
}))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/stores/domains/chat/contacts', () => ({ useContactStore: () => contactStoreMock }))
vi.mock('@/stores/domains/user/user', () => ({ useUserStore: () => ({ userInfo: { uid: '@me:test' } }) }))
vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({ getUserInfo: vi.fn(() => ({ name: 'Peer', avatar: '' })) })
}))
vi.mock('@/utils/AvatarUtils', () => ({ AvatarUtils: { getAvatarUrl: () => '' } }))
vi.mock('@/utils/TimerManager', () => ({
  useTimerManager: () => ({ setTimeout: (cb: () => void) => setTimeout(cb, 0) })
}))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))
vi.mock('@/mobile/components/common/MobileAsyncState.vue', () => ({
  default: defineComponent({ name: 'MobileAsyncState', template: '<div />' })
}))

const PopoverStub = defineComponent({
  name: 'VanPopover',
  emits: ['select'],
  template: '<div><slot name="reference" /></div>'
})

const mountList = () =>
  mount(MobileApplyList, {
    props: { type: 'friend' },
    global: {
      stubs: {
        'van-button': defineComponent({
          name: 'VanButton',
          emits: ['click'],
          template: '<button @click="$emit(\'click\')"><slot /></button>'
        }),
        'van-popover': PopoverStub
      }
    }
  })

const incomingRequest = () => ({
  applyId: 'apply-1',
  userId: '@peer:test',
  senderId: '@peer:test',
  operateId: '@peer:test',
  direction: 'incoming',
  type: 2,
  eventType: NoticeType.ADD_ME,
  status: RequestNoticeAgreeStatus.UNTREATED,
  content: 'hello'
})

describe('MobileApplyList 好友申请处理', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    contactStoreMock.requestFriendsList = [incomingRequest()]
    contactStoreMock.getApplyPage.mockResolvedValue(undefined)
    contactStoreMock.loadFriendRequests.mockResolvedValue(undefined)
    contactStoreMock.onHandleInvite = onHandleInviteMock
    onHandleInviteMock.mockResolvedValue(undefined)
  })

  it('点击同意时传入完整申请条目，包含 userId 与 direction', async () => {
    const wrapper = mountList()
    await flushPromises()

    await wrapper.find('button').trigger('click')
    await flushPromises()

    expect(onHandleInviteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        applyId: 'apply-1',
        userId: '@peer:test',
        senderId: '@peer:test',
        direction: 'incoming',
        state: RequestNoticeAgreeStatus.ACCEPTED,
        applyType: 'friend',
        markAsRead: true
      })
    )
  })

  it('拒绝申请时同样保留 userId 与 direction', async () => {
    const wrapper = mountList()
    await flushPromises()

    wrapper.findComponent(PopoverStub).vm.$emit('select', { value: 'reject' })
    await flushPromises()

    expect(onHandleInviteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        applyId: 'apply-1',
        userId: '@peer:test',
        direction: 'incoming',
        state: RequestNoticeAgreeStatus.REJECTED,
        applyType: 'friend'
      })
    )
  })
})
