import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const { actionFacade, groupStore, state } = vi.hoisted(() => ({
  actionFacade: {
    leaveRoom: vi.fn(),
    dissolveRoom: vi.fn(),
    getRoomVisibility: vi.fn().mockResolvedValue('private'),
    setRoomVisibility: vi.fn().mockResolvedValue(undefined)
  },
  groupStore: {
    loadRoomMembers: vi.fn(),
    getMembersByRoomId: vi.fn()
  },
  state: {
    members: [] as Array<Record<string, unknown>>,
    currentUserId: '@me:hs'
  }
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: actionFacade,
  matrixRoomReadFacade: {
    getRecentMemberChanges: vi.fn().mockResolvedValue({ status: 'empty' }),
    getRoomServiceTypes: vi.fn().mockResolvedValue({ status: 'empty' })
  }
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: { getUserId: () => state.currentUserId }
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => groupStore
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: vi.fn() })
}))

vi.mock('@/composables/room/useRoomUpgradeFlow', () => ({
  useRoomUpgradeFlow: () => ({
    currentVersion: ref('11'),
    availableVersions: ref([]),
    loading: ref(false),
    upgrading: ref(false),
    canUpgrade: ref(false),
    load: vi.fn(),
    upgrade: vi.fn()
  })
}))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    NSelect: defineComponent({
      name: 'NSelect',
      props: ['value', 'options', 'loading', 'disabled'],
      setup: () => () => h('select')
    }),
    NSwitch: defineComponent({
      name: 'NSwitch',
      props: ['value', 'loading'],
      emits: ['update:value'],
      setup: () => () => h('button', { type: 'button' })
    }),
    NButton: defineComponent({
      name: 'NButton',
      props: ['loading', 'disabled', 'type', 'size'],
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
  RoomServiceTypesSection: { template: '<div />' },
  RoomEventDiagnosticsSection: { template: '<div />' }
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

describe('AdvancedTab 群主解散入口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.currentUserId = '@me:hs'
    groupStore.getMembersByRoomId.mockImplementation(() => state.members)
    groupStore.loadRoomMembers.mockResolvedValue(undefined)
    actionFacade.leaveRoom.mockResolvedValue(undefined)
    actionFacade.dissolveRoom.mockResolvedValue(undefined)
  })

  it('群主看到“解散群聊”并调用 dissolveRoom', async () => {
    state.members = [member('@me:hs', 100, { isCreator: true })]
    const AdvancedTab = (await import('../AdvancedTab.vue')).default
    const wrapper = mount(AdvancedTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    const dissolveButton = wrapper.find('[data-testid="advanced-dissolve-button"]')
    expect(dissolveButton.exists()).toBe(true)
    expect(wrapper.find('[data-testid="advanced-leave-button"]').exists()).toBe(false)
    const pop = wrapper
      .findAll('.n-popconfirm')
      .find((item) => item.element === dissolveButton.element.closest('.n-popconfirm'))
    await pop!.find('.n-popconfirm-positive').trigger('click')
    await flushPromises()
    expect(actionFacade.dissolveRoom).toHaveBeenCalledWith('!r:hs')
    expect(actionFacade.leaveRoom).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('普通成员只看到“退出房间”', async () => {
    state.members = [member('@owner:hs', 100, { isCreator: true }), member('@me:hs', 0)]
    const AdvancedTab = (await import('../AdvancedTab.vue')).default
    const wrapper = mount(AdvancedTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid="advanced-dissolve-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="advanced-leave-button"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
