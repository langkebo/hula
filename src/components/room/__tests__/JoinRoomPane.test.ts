import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import JoinRoomPane from '../JoinRoomPane.vue'
import { makePublicRoomsPage } from './fixtures/publicRooms'

// === Mocks ===
const {
  joinRoomMock,
  openMsgSessionMock,
  showFeedbackMock,
  routerBackMock,
  formValidateMock,
  searchPublicRoomsPageMock
} = vi.hoisted(() => ({
  joinRoomMock: vi.fn(),
  openMsgSessionMock: vi.fn(),
  showFeedbackMock: vi.fn(),
  routerBackMock: vi.fn(),
  formValidateMock: vi.fn().mockResolvedValue(true),
  searchPublicRoomsPageMock: vi.fn()
}))

// draftData 必须在 vi.hoisted 外部声明（reactive 在 hoisting 阶段不可用）
const draftData = reactive({ roomIdOrAlias: '', reason: '' })

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key)
  })
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock })
}))

vi.mock('@/composables/chat/openMsgSession', () => ({
  openMsgSession: openMsgSessionMock
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: { joinRoom: joinRoomMock }
}))

vi.mock('@/stores/domains/widget/rightViewDraft', () => ({
  useRightViewDraftStore: () => ({
    // Pinia setup store 自动解包 ref，mock 中直接返回 reactive 对象模拟此行为
    joinRoom: draftData,
    saveJoinRoom: vi.fn((patch: Partial<typeof draftData>) => {
      Object.assign(draftData, patch)
    }),
    clearJoinRoom: vi.fn(() => {
      draftData.roomIdOrAlias = ''
      draftData.reason = ''
    }),
    restoredHint: null,
    setRestoredHint: vi.fn()
  })
}))

vi.mock('@/router', () => ({
  default: { back: routerBackMock, push: vi.fn(), replace: vi.fn() }
}))

vi.mock('@/enums', () => ({
  RoomTypeEnum: { GROUP: 'group', SINGLE: 'single' }
}))

vi.mock('@/services/matrix/MatrixSearchService', () => ({
  matrixSearchService: { searchPublicRoomsPage: searchPublicRoomsPageMock }
}))

vi.mock('@/components/room/PublicRoomDiscovery.vue', () => ({
  default: defineComponent({
    name: 'PublicRoomDiscovery',
    props: {
      rooms: { type: Array, default: () => [] },
      loading: { type: Boolean, default: false },
      nextBatch: { default: null }
    },
    emits: ['search', 'join', 'loadMore'],
    setup(props) {
      return () =>
        h(
          'div',
          {
            class: 'public-room-discovery-stub',
            'data-next-batch': props.nextBatch ?? '',
            'data-loading': String(props.loading)
          },
          (props.rooms as Array<Record<string, unknown>>).map((room) =>
            h(
              'div',
              {
                class: 'stub-room',
                'data-room-id': room.roomId as string,
                'data-members': String(room.numJoinedMembers),
                'data-topic': (room.topic as string | undefined) ?? '',
                'data-federated': String(room.isFederated === true)
              },
              room.name as string
            )
          )
        )
    }
  })
}))

// Mock naive-ui: NForm exposes validate() via ref
vi.mock('naive-ui', () => {
  return {
    NForm: defineComponent({
      name: 'NForm',
      props: { model: Object, rules: Object, labelPlacement: String, labelWidth: [String, Number] },
      setup(_, { slots }) {
        return () => h('form', { class: 'n-form' }, [slots.default?.()])
      },
      methods: { validate: formValidateMock }
    }),
    NFormItem: defineComponent({
      name: 'NFormItem',
      props: { label: String, path: String },
      setup(_, { slots }) {
        return () => h('div', { class: 'n-form-item' }, [h('label', _.label), slots.default?.()])
      }
    }),
    NInput: defineComponent({
      name: 'NInput',
      props: {
        value: { type: String, default: '' },
        placeholder: String,
        clearable: Boolean,
        type: { type: String, default: 'text' }
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('textarea', {
            class: 'n-input',
            value: props.value,
            placeholder: props.placeholder,
            onInput: (e: Event) => emit('update:value', (e.target as HTMLInputElement).value)
          })
      }
    }),
    NButton: defineComponent({
      name: 'NButton',
      props: { type: String, loading: Boolean, size: String },
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              class: ['n-button', `n-button--${props.type || 'default'}`],
              disabled: props.loading,
              onClick: (e: MouseEvent) => emit('click', e)
            },
            [slots.default?.()]
          )
      }
    }),
    NScrollbar: defineComponent({
      name: 'NScrollbar',
      setup(_, { slots }) {
        return () => h('div', { class: 'n-scrollbar' }, [slots.default?.()])
      }
    }),
    NAlert: defineComponent({
      name: 'NAlert',
      props: { type: String, bordered: Boolean },
      setup(_, { slots }) {
        return () => h('div', { class: 'n-alert' }, [slots.default?.()])
      }
    })
  }
})

// === Fixtures ===
const mountPane = () => mount(JoinRoomPane)

const switchToDiscovery = async (wrapper: ReturnType<typeof mountPane>) => {
  await wrapper.findAll('.join-room-pane__tab')[1]!.trigger('click')
  await flushPromises()
}

const publicRoomResult = (overrides: Record<string, unknown> = {}) => ({
  roomId: '!pub:remote.org',
  roomName: 'Public Room',
  topic: 'Public topic',
  memberCount: 12,
  isJoined: false,
  isDirect: false,
  isFederated: true,
  ...overrides
})

const setFormData = async (wrapper: ReturnType<typeof mountPane>, roomIdOrAlias: string, reason = '') => {
  const inputs = wrapper.findAll('.n-input')
  // 第一个 input 是 roomIdOrAlias，第二个是 reason
  await inputs[0].setValue(roomIdOrAlias)
  await inputs[1].setValue(reason)
  await wrapper.vm.$nextTick()
}

describe('JoinRoomPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    draftData.roomIdOrAlias = ''
    draftData.reason = ''
    formValidateMock.mockResolvedValue(true)
    joinRoomMock.mockResolvedValue({ roomId: '!new-room:server', name: 'New Room' })
    openMsgSessionMock.mockResolvedValue(undefined)
    searchPublicRoomsPageMock.mockResolvedValue({ rooms: [], nextBatch: null })
  })

  // (a) 渲染
  it('renders the join room form with roomIdOrAlias and reason fields', () => {
    const wrapper = mountPane()
    expect(wrapper.find('.join-room-pane').exists()).toBe(true)
    expect(wrapper.findAll('.n-form-item')).toHaveLength(2)
    expect(wrapper.find('button.n-button--primary').exists()).toBe(true)
  })

  // (b) 输入 roomIdOrAlias
  it('binds roomIdOrAlias and reason inputs to form data', async () => {
    const wrapper = mountPane()
    await setFormData(wrapper, '!room:server', 'want to join')

    const vm = wrapper.vm as unknown as { formData: { roomIdOrAlias: string; reason: string } }
    expect(vm.formData.roomIdOrAlias).toBe('!room:server')
    expect(vm.formData.reason).toBe('want to join')
  })

  // (c) 提交调用 matrixRoomActionFacade.joinRoom
  it('calls matrixRoomActionFacade.joinRoom on submit', async () => {
    const wrapper = mountPane()
    await setFormData(wrapper, '!room:server', 'reason')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(joinRoomMock).toHaveBeenCalledWith('!room:server')
  })

  // (e) 成功后跳转 chat
  it('opens message session and navigates back on successful join', async () => {
    const wrapper = mountPane()
    await setFormData(wrapper, '!room:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(openMsgSessionMock).toHaveBeenCalledWith('!new-room:server', 'group')
    expect(showFeedbackMock).toHaveBeenCalledWith('room.join.success', 'success')
    expect(routerBackMock).toHaveBeenCalled()
  })

  it('clears draft on successful join', async () => {
    const wrapper = mountPane()
    await setFormData(wrapper, '!room:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    // clearJoinRoom 重置 draftData
    expect(draftData.roomIdOrAlias).toBe('')
    expect(draftData.reason).toBe('')
  })

  // (f) 错误 Toast — 各种 errcode
  it('shows not_found error toast when joinRoom rejects with M_NOT_FOUND', async () => {
    joinRoomMock.mockRejectedValue({ errcode: 'M_NOT_FOUND' })
    const wrapper = mountPane()
    await setFormData(wrapper, '!missing:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.join.not_found', 'error')
  })

  it('shows already_joined warning when joinRoom rejects with M_ALREADY_JOINED', async () => {
    joinRoomMock.mockRejectedValue({ errcode: 'M_ALREADY_JOINED' })
    const wrapper = mountPane()
    await setFormData(wrapper, '!joined:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.join.already_joined', 'warning')
  })

  it('shows forbidden error when joinRoom rejects with M_FORBIDDEN', async () => {
    joinRoomMock.mockRejectedValue({ errcode: 'M_FORBIDDEN' })
    const wrapper = mountPane()
    await setFormData(wrapper, '!forbidden:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.join.forbidden', 'error')
  })

  it('shows generic error toast for unknown error codes', async () => {
    joinRoomMock.mockRejectedValue(new Error('network'))
    const wrapper = mountPane()
    await setFormData(wrapper, '!room:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.join.failed', 'error')
  })

  // 表单校验失败不提交
  it('does not call joinRoom when form validation fails', async () => {
    formValidateMock.mockRejectedValue(new Error('validation failed'))
    const wrapper = mountPane()
    await setFormData(wrapper, '!room:server')
    await wrapper.find('button.n-button--primary').trigger('click')
    await flushPromises()

    expect(joinRoomMock).not.toHaveBeenCalled()
  })

  // (d) 草稿恢复
  it('restores draft from store on mount and shows hint', async () => {
    draftData.roomIdOrAlias = '!draft:server'
    draftData.reason = 'draft reason'
    const wrapper = mountPane()
    await flushPromises()

    const vm = wrapper.vm as unknown as { formData: { roomIdOrAlias: string; reason: string } }
    expect(vm.formData.roomIdOrAlias).toBe('!draft:server')
    expect(vm.formData.reason).toBe('draft reason')
    expect(wrapper.find('.join-room-pane__hint').exists()).toBe(true)
  })

  it('does not show restored hint when no draft exists', () => {
    const wrapper = mountPane()
    expect(wrapper.find('.join-room-pane__hint').exists()).toBe(false)
  })

  // 自动同步草稿
  it('saves draft to store when form data changes', async () => {
    const wrapper = mountPane()
    await setFormData(wrapper, '!sync:server', 'sync reason')
    await flushPromises()

    expect(draftData.roomIdOrAlias).toBe('!sync:server')
    expect(draftData.reason).toBe('sync reason')
  })

  // 桌面端公共房间目录入口
  it('switches to discover tab and loads public room directory on first switch', async () => {
    searchPublicRoomsPageMock.mockResolvedValue({ rooms: [publicRoomResult()], nextBatch: 'cursor-1' })
    const wrapper = mountPane()

    expect(wrapper.findAll('.join-room-pane__tab')).toHaveLength(2)
    expect(searchPublicRoomsPageMock).not.toHaveBeenCalled()

    await switchToDiscovery(wrapper)

    expect(searchPublicRoomsPageMock).toHaveBeenCalledTimes(1)
    expect(searchPublicRoomsPageMock).toHaveBeenCalledWith('', undefined)
    const discovery = wrapper.findComponent({ name: 'PublicRoomDiscovery' })
    expect(discovery.props('nextBatch')).toBe('cursor-1')
    const card = wrapper.find('.stub-room')
    expect(card.attributes('data-room-id')).toBe('!pub:remote.org')
    expect(card.attributes('data-members')).toBe('12')
    expect(card.attributes('data-topic')).toBe('Public topic')
    expect(card.attributes('data-federated')).toBe('true')
  })

  it('reloads public rooms from the first page when the search query changes', async () => {
    searchPublicRoomsPageMock
      .mockResolvedValueOnce(makePublicRoomsPage([publicRoomResult()], 'cursor-1'))
      .mockResolvedValueOnce(
        makePublicRoomsPage([
          publicRoomResult({ roomId: '!found:example.com', roomName: 'Found Room', memberCount: 5 })
        ])
      )
    const wrapper = mountPane()
    await switchToDiscovery(wrapper)

    wrapper.findComponent({ name: 'PublicRoomDiscovery' }).vm.$emit('search', 'matrix')
    await flushPromises()

    expect(searchPublicRoomsPageMock).toHaveBeenLastCalledWith('matrix', undefined)
    const cards = wrapper.findAll('.stub-room')
    expect(cards).toHaveLength(1)
    expect(cards[0]!.attributes('data-room-id')).toBe('!found:example.com')
  })

  it('appends the next page when the discovery list emits loadMore with a cursor', async () => {
    searchPublicRoomsPageMock
      .mockResolvedValueOnce(makePublicRoomsPage([publicRoomResult()], 'cursor-1'))
      .mockResolvedValueOnce(
        makePublicRoomsPage(
          [
            publicRoomResult(),
            publicRoomResult({ roomId: '!second:example.com', roomName: 'Second Room', memberCount: 4 })
          ],
          'cursor-2'
        )
      )
    const wrapper = mountPane()
    await switchToDiscovery(wrapper)

    wrapper.findComponent({ name: 'PublicRoomDiscovery' }).vm.$emit('loadMore', 'cursor-1')
    await flushPromises()

    expect(searchPublicRoomsPageMock).toHaveBeenLastCalledWith('', { since: 'cursor-1' })
    expect(wrapper.findAll('.stub-room')).toHaveLength(2)
    expect(wrapper.findComponent({ name: 'PublicRoomDiscovery' }).props('nextBatch')).toBe('cursor-2')
  })

  it('joins a public room and opens the session when the discovery list emits join', async () => {
    searchPublicRoomsPageMock.mockResolvedValue({ rooms: [publicRoomResult()], nextBatch: null })
    const wrapper = mountPane()
    await switchToDiscovery(wrapper)

    wrapper.findComponent({ name: 'PublicRoomDiscovery' }).vm.$emit('join', '!pub:remote.org')
    await flushPromises()

    expect(joinRoomMock).toHaveBeenCalledWith('!pub:remote.org')
    expect(showFeedbackMock).toHaveBeenCalledWith('room.join.success', 'success')
    expect(openMsgSessionMock).toHaveBeenCalledWith('!new-room:server', 'group')
    expect(routerBackMock).toHaveBeenCalled()
  })

  it('shows an error toast when the public room directory fails to load', async () => {
    searchPublicRoomsPageMock.mockRejectedValue(new Error('network down'))
    const wrapper = mountPane()

    await switchToDiscovery(wrapper)

    expect(showFeedbackMock).toHaveBeenCalledWith('room.discovery.load_failed', 'error')
  })
})
