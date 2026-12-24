import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import ManageGroupMember from '../ManageGroupMember.vue'

const { groupStoreMock, showConfirmDialogMock, showFeedbackMock, state } = vi.hoisted(() => ({
  groupStoreMock: {
    memberList: [] as Array<Record<string, unknown>>,
    getGroupUserList: vi.fn(),
    getUserInfo: vi.fn(),
    removeGroupMembers: vi.fn(),
    addAdmin: vi.fn(),
    revokeAdmin: vi.fn(),
    transferOwnership: vi.fn(),
    getCurrentUser: vi.fn()
  },
  showConfirmDialogMock: vi.fn(),
  showFeedbackMock: vi.fn(),
  state: { currentUid: '@owner:e', nextAction: 'set-admin' }
}))

vi.mock('vant', () => ({
  showConfirmDialog: showConfirmDialogMock
}))
vi.mock('vant/es/dialog/style', () => ({}))
vi.mock('vant/es/action-sheet/style', () => ({}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock })
}))
vi.mock('#/composables/useSafeBack', () => ({ useSafeBack: () => ({ goBack: vi.fn() }) }))
vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({
    get memberList() {
      return groupStoreMock.memberList
    },
    getGroupUserList: groupStoreMock.getGroupUserList,
    getUserInfo: groupStoreMock.getUserInfo,
    removeGroupMembers: groupStoreMock.removeGroupMembers,
    addAdmin: groupStoreMock.addAdmin,
    revokeAdmin: groupStoreMock.revokeAdmin,
    transferOwnership: groupStoreMock.transferOwnership,
    getCurrentUser: groupStoreMock.getCurrentUser
  })
}))
vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => ({ currentSessionRoomId: '!room:e' })
}))

const MobileAsyncStateStub = defineComponent({
  name: 'MobileAsyncState',
  props: ['state', 'testId', 'minHeight', 'errorText', 'emptyText'],
  emits: ['retry'],
  template: '<div :data-testid="testId + \'-\' + state" />'
})

const ActionSheetStub = defineComponent({
  name: 'VanActionSheet',
  props: ['show', 'actions', 'cancelText'],
  emits: ['select', 'update:show'],
  template: '<div data-testid="member-action-sheet" />'
})

const selectAction = async (wrapper: ReturnType<typeof mount>, value: string) => {
  const sheet = wrapper.findComponent(ActionSheetStub)
  expect(sheet.exists()).toBe(true)
  sheet.vm.$emit('select', { value })
  await flushPromises()
}

const members = [
  {
    uid: '@owner:e',
    userId: '@owner:e',
    displayName: 'Owner',
    name: 'Owner',
    account: 'owner',
    avatar: '',
    activeStatus: 0,
    powerLevel: 100,
    isCreator: true,
    isModerator: true,
    roleId: 0
  },
  {
    uid: '@admin:e',
    userId: '@admin:e',
    displayName: 'Admin',
    name: 'Admin',
    account: 'admin',
    avatar: '',
    activeStatus: 0,
    powerLevel: 50,
    isCreator: false,
    isModerator: true,
    roleId: 1
  },
  {
    uid: '@bob:e',
    userId: '@bob:e',
    displayName: 'Bob',
    name: 'Bob',
    account: 'bob',
    avatar: '',
    activeStatus: 0,
    powerLevel: 0,
    isCreator: false,
    isModerator: false,
    roleId: 2
  }
]

const mountPage = () =>
  mount(ManageGroupMember, {
    global: {
      stubs: {
        HeaderBar: true,
        MobileAsyncState: MobileAsyncStateStub,
        'van-action-sheet': ActionSheetStub,
        'van-search': true,
        'van-empty': true,
        'van-checkbox-group': { template: '<div><slot /></div>' },
        'van-checkbox': { template: '<div><slot /></div>', props: ['name', 'disabled'] },
        'van-button': { template: '<button @click="$emit(\'click\')"><slot /></button>' },
        'van-tag': { template: '<span><slot /></span>' }
      }
    }
  })

describe('ManageGroupMember 移动端角色管理', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.currentUid = '@owner:e'
    state.nextAction = 'set-admin'
    groupStoreMock.memberList = members.map((m) => ({ ...m }))
    groupStoreMock.getGroupUserList.mockResolvedValue(undefined)
    groupStoreMock.getUserInfo.mockImplementation((uid: string) => {
      const member = members.find((m) => m.uid === uid)
      return member ? { name: member.name, account: member.account, avatar: member.avatar } : undefined
    })
    groupStoreMock.getCurrentUser.mockImplementation(
      () => groupStoreMock.memberList.find((m) => m.uid === state.currentUid) ?? null
    )
    groupStoreMock.removeGroupMembers.mockResolvedValue(undefined)
    groupStoreMock.addAdmin.mockResolvedValue(undefined)
    groupStoreMock.revokeAdmin.mockResolvedValue(undefined)
    groupStoreMock.transferOwnership.mockResolvedValue(undefined)
    showConfirmDialogMock.mockResolvedValue(undefined)
  })

  it('群主可见角色标签并可设置管理员', async () => {
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="member-role-@owner:e"]').text()).toBe('home.manage_group_member.role_owner')
    expect(wrapper.find('[data-testid="member-role-@admin:e"]').text()).toBe('home.manage_group_member.role_admin')

    await wrapper.find('[data-testid="manage-member-actions-@bob:e"]').trigger('click')
    await flushPromises()
    const sheet = wrapper.findComponent(ActionSheetStub)
    const actions = sheet.props('actions') as Array<{
      name: string
      value?: string
      disabled?: boolean
      subname?: string
    }>
    expect(actions.map((a) => a.value ?? a.disabled)).toEqual(['set-admin', true, 'remove'])
    expect(actions[1]).toMatchObject({
      disabled: true,
      subname: 'home.manage_group_member.transfer_owner_unsupported'
    })
    await selectAction(wrapper, 'set-admin')

    expect(groupStoreMock.addAdmin).toHaveBeenCalledWith(['@bob:e'])
    expect(showFeedbackMock).toHaveBeenCalledWith('home.manage_group_member.set_admin_success', 'success')
  })

  it('群主可撤销管理员，转让群主入口禁用并提示不支持', async () => {
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.find('[data-testid="manage-member-actions-@admin:e"]').trigger('click')
    await flushPromises()
    await selectAction(wrapper, 'revoke-admin')
    expect(groupStoreMock.revokeAdmin).toHaveBeenCalledWith(['@admin:e'])
    expect(showFeedbackMock).toHaveBeenCalledWith('home.manage_group_member.revoke_admin_success', 'success')

    await wrapper.find('[data-testid="manage-member-actions-@bob:e"]').trigger('click')
    await flushPromises()
    const sheet = wrapper.findComponent(ActionSheetStub)
    const actions = sheet.props('actions') as Array<{
      value?: string
      disabled?: boolean
      subname?: string
    }>
    expect(actions[1]).toMatchObject({
      disabled: true,
      subname: 'home.manage_group_member.transfer_owner_unsupported'
    })
    expect(groupStoreMock.transferOwnership).not.toHaveBeenCalled()
  })

  it('管理员仅能移出普通成员，不能设置管理员或转让群主', async () => {
    state.currentUid = '@admin:e'
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="manage-member-actions-@owner:e"]').exists()).toBe(false)
    await wrapper.find('[data-testid="manage-member-actions-@bob:e"]').trigger('click')
    await flushPromises()

    const sheet = wrapper.findComponent(ActionSheetStub)
    const sheetActions = sheet.props('actions').map((a: { value: string }) => a.value)
    expect(sheetActions).toEqual(['remove'])
    await selectAction(wrapper, 'remove')
    expect(groupStoreMock.removeGroupMembers).toHaveBeenCalledWith(['@bob:e'], '!room:e')
    expect(showFeedbackMock).toHaveBeenCalledWith('home.manage_group_member.remove_one_success', 'success')
  })

  it('普通成员不显示成员管理操作入口', async () => {
    state.currentUid = '@bob:e'
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="manage-member-actions-@bob:e"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manage-member-actions-@admin:e"]').exists()).toBe(false)
  })
})
