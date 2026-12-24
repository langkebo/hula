import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef, triggerRef } from 'vue'
import { makeProfile } from '@/services/matrix/user/__tests__/fixtures/profile'
import FriendInfo from '../FriendInfo.vue'

/**
 * 移动端好友资料页。
 *
 * 缺口背景：资料读取失败时页面会回落成「未知」，把「读不到昵称」伪装成「该用户没有昵称」。
 */

const { getProfileMock, setFriendStatusMock, contactStoreState, showToastMock } = vi.hoisted(() => ({
  getProfileMock: vi.fn(),
  setFriendStatusMock: vi.fn(),
  contactStoreState: {
    contactsList: [] as Array<Record<string, unknown>>,
    reactiveList: null as null | { value: Array<Record<string, unknown>> }
  },
  showToastMock: vi.fn()
}))

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

vi.stubGlobal('ResizeObserver', ResizeObserverStub)

vi.mock('vant', async () => {
  const { defineComponent } = await import('vue')
  const passthrough = (name: string, tag = 'div') =>
    defineComponent({ name, inheritAttrs: false, template: `<${tag} v-bind="$attrs"><slot /></${tag}>` })
  return {
    VanTabs: passthrough('VanTabs'),
    VanTab: passthrough('VanTab'),
    VanEmpty: passthrough('VanEmpty'),
    VanButton: passthrough('VanButton', 'button'),
    showToast: showToastMock
  }
})

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { uid: '@bob:matrix.test' } }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}))

vi.mock('@/router', () => ({ default: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }))

vi.mock('#/components/my/PersonalInfo.vue', () => ({
  default: { name: 'PersonalInfo', template: '<div />' }
}))

vi.mock('@/services/matrix/user/MatrixProfileService', () => ({
  profileService: { getProfile: (...args: unknown[]) => getProfileMock(...args) }
}))

vi.mock('@/stores/domains/chat/contacts', () => ({
  useContactStore: () => ({
    get contactsList() {
      return contactStoreState.reactiveList ? contactStoreState.reactiveList.value : contactStoreState.contactsList
    },
    setFriendStatus: (...args: unknown[]) => setFriendStatusMock(...args)
  })
}))

vi.mock('@/stores/domains/chat/contacts/contactDisplay', () => ({
  getContactDisplayName: (contact: { userId: string }) => contact.userId
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({ allUserInfo: [] })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

const mountPage = () =>
  mount(FriendInfo, {
    global: {
      stubs: {
        PersonalInfo: true,
        HeaderBar: { name: 'HeaderBar', template: '<div />' },
        AutoFixHeightPage: {
          name: 'AutoFixHeightPage',
          template: '<div><slot name="header" /><slot name="container" /></div>'
        }
      }
    }
  })

describe('FriendInfo 资料读取失败不伪装成「未知」', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    contactStoreState.contactsList = []
    setFriendStatusMock.mockResolvedValue(true)
  })

  it('读取失败时显示错误提示与重试入口，而不是「未知」', async () => {
    getProfileMock.mockRejectedValueOnce(new Error('boom'))

    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.text()).toContain('mobile_contact.friend_info.load_failed')
    expect(wrapper.text()).not.toContain('mobile_contact.friend_info.unknown')
    expect(wrapper.find('[data-test="friend-profile-retry"]').exists()).toBe(true)
  })

  it('重试成功后回填昵称并隐藏错误提示', async () => {
    getProfileMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(makeProfile({ displayname: 'Alice' }))

    const wrapper = mountPage()
    await flushPromises()

    await wrapper.find('[data-test="friend-profile-retry"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Alice')
    expect(wrapper.text()).not.toContain('mobile_contact.friend_info.load_failed')
  })
})

describe('K-80 移动端好友资料页屏蔽/解除屏蔽入口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setFriendStatusMock.mockResolvedValue(true)
  })

  it('普通好友显示「屏蔽好友」，点击调用 setFriendStatus(blocked) 并提示成功', async () => {
    contactStoreState.contactsList = [{ userId: '@bob:matrix.test', friendStatus: 'normal' }]
    const wrapper = mountPage()
    await flushPromises()

    const button = wrapper.find('[data-test="friend-block-toggle"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toContain('friend.context.set_blocked')

    await button.trigger('click')
    await flushPromises()

    expect(setFriendStatusMock).toHaveBeenCalledWith('@bob:matrix.test', 'blocked')
    expect(showToastMock).toHaveBeenCalledWith('friend.detail.block_saved')
  })

  it('已屏蔽好友显示「解除屏蔽」，点击调用 setFriendStatus(accepted) 同步服务端', async () => {
    contactStoreState.contactsList = [{ userId: '@bob:matrix.test', friendStatus: 'blocked' }]
    const wrapper = mountPage()
    await flushPromises()

    const button = wrapper.find('[data-test="friend-block-toggle"]')
    expect(button.text()).toContain('friend.context.unblock')

    await button.trigger('click')
    await flushPromises()

    expect(setFriendStatusMock).toHaveBeenCalledWith('@bob:matrix.test', 'accepted')
    expect(showToastMock).toHaveBeenCalledWith('friend.detail.unblock_saved')
  })

  it('原页屏蔽/解除屏蔽后按钮文案随之翻转', async () => {
    const listRef = shallowRef([{ userId: '@bob:matrix.test', friendStatus: 'normal' }])
    contactStoreState.reactiveList = listRef
    setFriendStatusMock.mockImplementation(async (_uid: string, status: string) => {
      listRef.value[0].friendStatus = status === 'blocked' ? 'blocked' : 'normal'
      triggerRef(listRef)
      return true
    })
    const wrapper = mountPage()
    await flushPromises()

    const button = wrapper.find('[data-test="friend-block-toggle"]')
    expect(button.text()).toContain('friend.context.set_blocked')

    await button.trigger('click')
    await flushPromises()
    expect(button.text()).toContain('friend.context.unblock')

    await button.trigger('click')
    await flushPromises()
    expect(button.text()).toContain('friend.context.set_blocked')
  })

  it('服务端同步失败时提示错误而非伪成功', async () => {
    contactStoreState.contactsList = [{ userId: '@bob:matrix.test', friendStatus: 'normal' }]
    setFriendStatusMock.mockResolvedValue(false)
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.find('[data-test="friend-block-toggle"]').trigger('click')
    await flushPromises()

    expect(showToastMock).toHaveBeenCalledWith('friend.detail.block_error')
  })
})
