import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { actionFacade, groupStore } = vi.hoisted(() => ({
  actionFacade: {
    setRoomName: vi.fn(),
    setRoomTopic: vi.fn(),
    setRoomAvatar: vi.fn(),
    canWriteStateEvent: vi.fn(() => false)
  },
  groupStore: {
    loadGroupInfo: vi.fn(),
    getGroupDetailByRoomId: vi.fn(() => ({
      name: '原名',
      topic: '原话题',
      avatar: '',
      memberCount: 3
    }))
  }
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: actionFacade
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: vi.fn() })
}))

vi.mock('@/composables/user/useAvatarUpload', () => ({
  useAvatarUpload: () => ({
    localImageUrl: { value: '' },
    showCropper: { value: false },
    openAvatarCropper: vi.fn(),
    handleFileChange: vi.fn(),
    handleCrop: vi.fn()
  })
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => groupStore
}))

vi.mock('@/services/matrix/media/MatrixMediaService', () => ({
  matrixMediaService: { getThumbnailUrl: () => '' }
}))

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>()
  return { ...actual, useClipboard: () => ({ copy: vi.fn() }) }
})

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    NInput: defineComponent({
      name: 'NInput',
      props: ['value', 'type', 'rows', 'disabled', 'placeholder'],
      emits: ['update:value'],
      setup:
        (props, { emit }) =>
        () => {
          const tag = props.type === 'textarea' ? 'textarea' : 'input'
          return h(tag, {
            disabled: props.disabled,
            value: props.value ?? '',
            onInput: (e: Event) => emit('update:value', (e.target as HTMLInputElement).value)
          })
        }
    }),
    NButton: defineComponent({
      name: 'NButton',
      props: ['loading', 'disabled', 'type', 'size', 'quaternary'],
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
          h('div', slots.default?.())
    }),
    NAlert: defineComponent({
      name: 'NAlert',
      props: ['type', 'showIcon'],
      setup:
        (_, { slots }) =>
        () =>
          h('div', { class: 'n-alert' }, slots.default?.())
    })
  }
})

const globalStubs = {
  PartialStateBanner: { template: '<div />' },
  AvatarCropper: { template: '<div />' }
}

describe('BasicTab 群资料权限门禁', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    actionFacade.canWriteStateEvent.mockReturnValue(false)
  })

  it('无权限时显示提示并禁用保存、头像上传与移除', async () => {
    const BasicTab = (await import('../BasicTab.vue')).default
    const wrapper = mount(BasicTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid="basic-no-permission"]').exists()).toBe(true)
    expect((wrapper.find('[data-testid="basic-save"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-testid="basic-upload-avatar"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('input').element as HTMLInputElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('有权限时保持原有保存流程', async () => {
    actionFacade.canWriteStateEvent.mockReturnValue(true)
    actionFacade.setRoomName.mockResolvedValue(undefined)
    actionFacade.setRoomTopic.mockResolvedValue(undefined)
    const BasicTab = (await import('../BasicTab.vue')).default
    const wrapper = mount(BasicTab, { props: { roomId: '!r:hs' }, global: { stubs: globalStubs } })
    await flushPromises()

    expect(wrapper.find('[data-testid="basic-no-permission"]').exists()).toBe(false)
    await wrapper.find('[data-testid="basic-save"]').trigger('click')
    await flushPromises()
    expect(actionFacade.setRoomName).toHaveBeenCalledWith('!r:hs', '原名')
    expect(actionFacade.setRoomTopic).toHaveBeenCalledWith('!r:hs', '原话题')
    wrapper.unmount()
  })
})
