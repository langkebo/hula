import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { showFeedbackMock, actionFacade, memberFacade, groupStore, state } = vi.hoisted(() => ({
  showFeedbackMock: vi.fn(),
  actionFacade: {
    inviteUser: vi.fn(),
    kickUser: vi.fn(),
    banUser: vi.fn(),
    canWriteStateEvent: vi.fn(() => true),
    getAliases: vi.fn().mockResolvedValue([])
  },
  memberFacade: {
    setMemberAsAdmin: vi.fn(),
    removeMemberAsAdmin: vi.fn(),
    transferOwnership: vi.fn()
  },
  groupStore: {
    loadRoomMembers: vi.fn(),
    getMembersByRoomId: vi.fn(),
    getMembersLoadError: vi.fn(),
    loadGroupInfo: vi.fn(),
    getGroupDetailByRoomId: vi.fn()
  },
  state: {
    members: [] as Array<Record<string, unknown>>,
    currentUserId: '@me:hs'
  }
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: actionFacade,
  matrixRoomMemberFacade: memberFacade,
  matrixRoomReadFacade: {
    getRecentMemberChanges: vi.fn().mockResolvedValue({ status: 'empty' }),
    getRoomServiceTypes: vi.fn().mockResolvedValue({ status: 'empty' })
  }
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock })
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => groupStore
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getUserId: () => state.currentUserId
  }
}))

vi.mock('@/services/matrix/media/MatrixMediaService', () => ({
  matrixMediaService: { getThumbnailUrl: () => 'blob:thumb' }
}))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    NInput: defineComponent({
      name: 'NInput',
      props: ['value', 'placeholder', 'clearable'],
      emits: ['update:value'],
      setup:
        (props, { emit }) =>
        () =>
          h('input', {
            value: props.value ?? '',
            onInput: (e: Event) => emit('update:value', (e.target as HTMLInputElement).value)
          })
    }),
    NButton: defineComponent({
      name: 'NButton',
      props: {
        loading: Boolean,
        disabled: Boolean,
        type: String,
        size: String,
        quaternary: Boolean
      },
      emits: ['click'],
      setup:
        (props, { slots, emit, attrs }) =>
        () =>
          h(
            'button',
            {
              ...attrs,
              type: 'button',
              disabled: Boolean(props.disabled || props.loading),
              onClick: () => emit('click')
            },
            slots.default?.()
          )
    }),
    NSpin: defineComponent({
      name: 'NSpin',
      props: ['show', 'size'],
      setup:
        (_, { slots }) =>
        () =>
          h('div', { class: 'n-spin' }, slots.default?.())
    }),
    NAvatar: defineComponent({
      name: 'NAvatar',
      props: ['src', 'size', 'round'],
      setup: () => () => h('div', { class: 'n-avatar' })
    }),
    NTag: defineComponent({
      name: 'NTag',
      props: ['type', 'size', 'bordered'],
      setup:
        (_, { slots }) =>
        () =>
          h('span', slots.default?.())
    }),
    NAlert: defineComponent({
      name: 'NAlert',
      props: ['type', 'showIcon'],
      setup:
        (_, { slots }) =>
        () =>
          h('div', { class: 'n-alert' }, slots.default?.())
    }),
    NEmpty: defineComponent({
      name: 'NEmpty',
      props: ['description', 'size'],
      setup: () => () => h('div', { class: 'n-empty' })
    }),
    NDivider: defineComponent({ name: 'NDivider', setup: () => () => h('hr') }),
    NPopconfirm: defineComponent({
      name: 'NPopconfirm',
      emits: ['positive-click'],
      setup:
        (_, { slots, emit }) =>
        () =>
          h('span', { class: 'n-popconfirm' }, [
            slots.trigger?.(),
            h(
              'button',
              {
                type: 'button',
                class: 'n-popconfirm-positive',
                onClick: () => emit('positive-click')
              },
              'ok'
            )
          ])
    })
  }
})

const globalStubs = {
  EmptyState: { template: '<div />' },
  PartialStateBanner: { template: '<div />' },
  RecentMemberChangesSection: { template: '<div />' }
}

async function confirmAction(wrapper: ReturnType<typeof mount>, testId: string) {
  const target = wrapper.find(`[data-testid="${testId}"]`)
  expect(target.exists()).toBe(true)
  const popDom = target.element.closest('.n-popconfirm')
  const pop = wrapper.findAll('.n-popconfirm').find((item) => item.element === popDom)
  expect(pop).toBeDefined()
  await pop!.find('.n-popconfirm-positive').trigger('click')
  await flushPromises()
}

const member = (userId: string, powerLevel: number, extra: Record<string, unknown> = {}) => ({
  userId,
  displayName: userId,
  powerLevel,
  isCreator: false,
  isModerator: powerLevel >= 50,
  membership: 'join',
  roleId: powerLevel >= 100 ? 0 : powerLevel >= 50 ? 1 : 2,
  ...extra
})

describe('MembersTab 群管理入口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.currentUserId = '@me:hs'
    groupStore.getMembersByRoomId.mockImplementation(() => state.members)
    groupStore.getMembersLoadError.mockReturnValue(null)
    groupStore.loadRoomMembers.mockResolvedValue(undefined)
    groupStore.loadGroupInfo.mockResolvedValue(undefined)
    memberFacade.setMemberAsAdmin.mockResolvedValue(undefined)
    memberFacade.removeMemberAsAdmin.mockResolvedValue(undefined)
    memberFacade.transferOwnership.mockResolvedValue(undefined)
  })

  it('群主可对普通成员设管理员并踢出，转让群主入口禁用并提示不支持', async () => {
    state.members = [
      member('@me:hs', 100, { isCreator: true, displayName: '我' }),
      member('@bob:hs', 0, { displayName: 'Bob' })
    ]
    const MembersTab = (await import('../MembersTab.vue')).default
    const wrapper = mount(MembersTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid="members-set-admin-@bob:hs"]').exists()).toBe(true)
    const transferButton = wrapper.find('[data-testid="members-transfer-owner-@bob:hs"]')
    expect(transferButton.exists()).toBe(true)
    expect(transferButton.attributes('disabled')).toBeDefined()
    expect(transferButton.element.parentElement?.getAttribute('title')).toBe(
      'room.settings_drawer.transfer_owner_unsupported'
    )
    expect(wrapper.find('[data-testid="members-kick-@bob:hs"]').exists()).toBe(true)

    await confirmAction(wrapper, 'members-set-admin-@bob:hs')
    expect(memberFacade.setMemberAsAdmin).toHaveBeenCalledWith('!r:hs', '@bob:hs')
    expect(memberFacade.transferOwnership).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('群主可撤销管理员身份', async () => {
    state.members = [
      member('@me:hs', 100, { isCreator: true, displayName: '我' }),
      member('@admin:hs', 50, { isModerator: true, roleId: 1, displayName: 'Admin' })
    ]
    const MembersTab = (await import('../MembersTab.vue')).default
    const wrapper = mount(MembersTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid="members-revoke-admin-@admin:hs"]').exists()).toBe(true)
    await confirmAction(wrapper, 'members-revoke-admin-@admin:hs')
    expect(memberFacade.removeMemberAsAdmin).toHaveBeenCalledWith('!r:hs', '@admin:hs')
    wrapper.unmount()
  })

  it('管理员只能管理普通成员，不能踢管理员/群主、不能设管理员或转让群主', async () => {
    state.currentUserId = '@admin:hs'
    state.members = [
      member('@owner:hs', 100, { isCreator: true, displayName: 'Owner' }),
      member('@admin:hs', 50, { isModerator: true, roleId: 1, displayName: 'Admin' }),
      member('@bob:hs', 0, { displayName: 'Bob' })
    ]
    const MembersTab = (await import('../MembersTab.vue')).default
    const wrapper = mount(MembersTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid="members-kick-@bob:hs"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="members-kick-@owner:hs"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="members-set-admin-@bob:hs"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="members-transfer-owner-@bob:hs"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('普通成员看不到任何管理按钮', async () => {
    state.currentUserId = '@bob:hs'
    state.members = [
      member('@owner:hs', 100, { isCreator: true, displayName: 'Owner' }),
      member('@bob:hs', 0, { displayName: 'Bob' })
    ]
    const MembersTab = (await import('../MembersTab.vue')).default
    const wrapper = mount(MembersTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid^="members-kick-"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid^="members-set-admin-"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid^="members-transfer-owner-"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
