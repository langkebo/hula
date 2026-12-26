import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive, shallowRef } from 'vue'
import PersonalInfo from '../PersonalInfo.vue'

/**
 * 移动端用户资料区（好友详情 / 我的页共用）。
 *
 * 缺口背景（D-14 / D-15）：
 * - 冷启动好友列表晚于详情页加载时，既有好友被误显示成「+ 添加好友」，头部昵称/ID 为空；
 * - 个人简介（resume）只从群成员缓存取，缓存无 resume 字段且无服务端兜底，永不显示。
 */

const {
  getExtendedProfileMock,
  getContactListMock,
  onDeleteFriendMock,
  showDialogMock,
  showFeedbackMock,
  groupState,
  contactStoreState
} = vi.hoisted(() => ({
  getExtendedProfileMock: vi.fn(),
  getContactListMock: vi.fn(),
  onDeleteFriendMock: vi.fn(),
  showDialogMock: vi.fn(),
  showFeedbackMock: vi.fn(),
  groupState: { allUserInfo: [] as Array<Record<string, unknown>> },
  contactStoreState: {
    listRef: null as null | { value: Array<Record<string, unknown>> }
  }
}))

const bobContact = {
  userId: '@bob:matrix.test',
  displayName: 'Bob备注名',
  account: 'bob',
  avatarUrl: 'mxc://bob',
  friendStatus: 'accepted',
  isDmOnly: false
}

vi.mock('vant', () => ({ showDialog: showDialogMock }))
vi.mock('vant/es/dialog/style', () => ({}))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { uid: '@bob:matrix.test' } }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock })
}))

vi.mock('@/composables/chat/useCreateDirectChat', () => ({
  useCreateDirectChat: () => ({ createDirectChat: vi.fn() })
}))

vi.mock('@/composables/chat/useMessage', () => ({
  useMessage: () => ({ preloadChatRoom: vi.fn() })
}))

vi.mock('@/services/matrix/auth/MatrixSessionService', () => ({
  matrixSessionService: { getSessionDetailWithFriends: vi.fn() }
}))

vi.mock('@/services/matrix/user/MatrixProfileService', () => ({
  profileService: { getExtendedProfile: (...args: unknown[]) => getExtendedProfileMock(...args) }
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({ userInfo: { uid: '@me:matrix.test', name: 'Me', account: 'me', resume: '' } })
}))

vi.mock('@/stores/domains/user/userStatus', () => ({
  useUserStatusStore: () => reactive({ stateList: [] as unknown[], currentState: {} })
}))

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => ({
    getSessionList: vi.fn(),
    getSession: vi.fn(),
    updateSessionLastActiveTime: vi.fn()
  })
}))

vi.mock('@/stores/domains/chat/contacts', () => ({
  useContactStore: () => ({
    get contactsList() {
      return contactStoreState.listRef ? contactStoreState.listRef.value : []
    },
    getContactList: (...args: unknown[]) => getContactListMock(...args),
    onDeleteFriend: (...args: unknown[]) => onDeleteFriendMock(...args)
  })
}))

vi.mock('@/stores/domains/chat/contacts/contactDisplay', () => ({
  getContactDisplayName: (contact: { displayName?: string; userId: string } | null) =>
    contact?.displayName || contact?.userId || ''
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({
    get allUserInfo() {
      return groupState.allUserInfo
    },
    getUserInfo: () => undefined
  })
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => ({ setAddFriendTarget: vi.fn() })
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: { getAvatarUrl: (value: string) => `avatar:${value}` }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

const PersonalInfoHeaderStub = defineComponent({
  name: 'PersonalInfoHeader',
  props: ['userDetailInfo', 'showSkeleton', 'avatarUrl'],
  template:
    '<div data-test="header">{{ showSkeleton ? "skeleton" : "" }}|{{ userDetailInfo?.name }}|{{ userDetailInfo?.account }}|{{ avatarUrl }}</div>'
})

const PersonalInfoActionsStub = defineComponent({
  name: 'PersonalInfoActions',
  props: ['displayResume', 'isMyFriendState', 'loading', 'isBot', 'isMyPage'],
  emits: ['delete-friend'],
  template:
    '<div data-test="actions">{{ displayResume }}|{{ isMyFriendState ? "friend" : "stranger" }}<button data-test="delete" @click="$emit(\'delete-friend\')">del</button></div>'
})

const mountInfo = () =>
  mount(PersonalInfo, {
    props: { isMyPage: false, isShow: true },
    global: {
      stubs: {
        PersonalInfoHeader: PersonalInfoHeaderStub,
        PersonalInfoActions: PersonalInfoActionsStub,
        Transition: false
      }
    }
  })

describe('PersonalInfo 好友详情冷启动与简介展示（D-14 / D-15）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    groupState.allUserInfo = []
    contactStoreState.listRef = shallowRef([])
    getContactListMock.mockResolvedValue(undefined)
    getExtendedProfileMock.mockResolvedValue({})
    onDeleteFriendMock.mockResolvedValue(true)
    showDialogMock.mockResolvedValue(undefined)
  })

  it('联系人列表为空时主动加载，加载后既有好友显示好友态而非「+ 添加好友」', async () => {
    getContactListMock.mockImplementation(async () => {
      contactStoreState.listRef!.value = [bobContact]
    })

    const wrapper = mountInfo()
    await flushPromises()

    expect(getContactListMock).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-test="header"]').text()).toContain('|Bob备注名|bob|')
    expect(wrapper.get('[data-test="header"]').text()).not.toContain('skeleton')
    expect(wrapper.get('[data-test="actions"]').text()).toContain('|friend')
  })

  it('群成员缓存与联系人缓存都未命中时，回退服务端资料补昵称/头像/简介', async () => {
    getExtendedProfileMock.mockResolvedValue({
      displayname: 'BobProfile',
      avatar_url: 'mxc://remote-bob',
      resume: 'T15B9简介'
    })

    const wrapper = mountInfo()
    await flushPromises()

    expect(getExtendedProfileMock).toHaveBeenCalledWith('@bob:matrix.test')
    const header = wrapper.get('[data-test="header"]').text()
    expect(header).toContain('|BobProfile|bob|avatar:mxc://remote-bob')
    expect(header).not.toContain('skeleton')
    expect(wrapper.get('[data-test="actions"]').text()).toContain('T15B9简介|')
  })

  it('命中联系人缓存时展示备注名，并叠加服务端简介', async () => {
    contactStoreState.listRef = shallowRef([bobContact])
    getExtendedProfileMock.mockResolvedValue({ resume: '缓存联系人简介' })

    const wrapper = mountInfo()
    await flushPromises()

    expect(getContactListMock).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="header"]').text()).toContain('|Bob备注名|bob|')
    expect(wrapper.get('[data-test="actions"]').text()).toContain('缓存联系人简介|')
    expect(wrapper.get('[data-test="actions"]').text()).toContain('|friend')
  })

  it('仅 DM 会话联系人（isDmOnly）不算好友，不显示好友态', async () => {
    contactStoreState.listRef = shallowRef([{ ...bobContact, isDmOnly: true }])

    const wrapper = mountInfo()
    await flushPromises()

    expect(wrapper.get('[data-test="actions"]').text()).toContain('|stranger')
  })

  it('删除好友成功后本地立即退出好友态，不依赖联系人列表回流', async () => {
    contactStoreState.listRef = shallowRef([bobContact])

    const wrapper = mountInfo()
    await flushPromises()
    expect(wrapper.get('[data-test="actions"]').text()).toContain('|friend')

    await wrapper.get('[data-test="delete"]').trigger('click')
    await flushPromises()

    expect(onDeleteFriendMock).toHaveBeenCalledWith('@bob:matrix.test')
    expect(wrapper.get('[data-test="actions"]').text()).toContain('|stranger')
  })
})
