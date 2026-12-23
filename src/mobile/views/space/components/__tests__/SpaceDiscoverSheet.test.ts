import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import SpaceDiscoverSheet from '../SpaceDiscoverSheet.vue'

const {
  showToastMock,
  showFeedbackMock,
  getPublicSpacesMock,
  searchSpacesMock,
  getSpaceHierarchyMock,
  joinSpaceMock,
  knockSpaceMock
} = vi.hoisted(() => ({
  showToastMock: vi.fn(),
  showFeedbackMock: vi.fn(),
  getPublicSpacesMock: vi.fn(),
  searchSpacesMock: vi.fn(),
  getSpaceHierarchyMock: vi.fn(),
  joinSpaceMock: vi.fn(),
  knockSpaceMock: vi.fn()
}))

vi.mock('vant', () => ({ showToast: showToastMock }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock })
}))
vi.mock('@/services/matrix/room/MatrixSpaceService', () => ({
  matrixSpaceService: {
    getPublicSpaces: getPublicSpacesMock,
    searchSpaces: searchSpacesMock,
    getSpaceHierarchy: getSpaceHierarchyMock,
    joinSpace: joinSpaceMock,
    knockSpace: knockSpaceMock
  }
}))
vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: { getAvatarUrl: (url?: string) => url || 'avatar://fallback' }
}))

const VanActionSheetStub = defineComponent({
  name: 'VanActionSheet',
  props: { show: Boolean, title: String },
  emits: ['update:show'],
  template: '<div v-if="show" data-testid="discover-sheet"><slot /></div>'
})

const VanSearchStub = defineComponent({
  name: 'VanSearch',
  props: { modelValue: String, placeholder: String },
  emits: ['update:modelValue', 'search', 'clear'],
  template:
    '<input class="discover-search-input" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />'
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  props: { loading: Boolean, disabled: Boolean, size: String, type: String },
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
})

const VanEmptyStub = defineComponent({
  name: 'VanEmpty',
  props: { description: String },
  template: '<div class="van-empty">{{ description }}</div>'
})

const VanLoadingStub = defineComponent({
  name: 'VanLoading',
  template: '<div class="van-loading"><slot /></div>'
})

const mountSheet = () =>
  mount(SpaceDiscoverSheet, {
    props: { show: true },
    global: {
      stubs: {
        'van-action-sheet': VanActionSheetStub,
        'van-search': VanSearchStub,
        'van-button': VanButtonStub,
        'van-empty': VanEmptyStub,
        'van-loading': VanLoadingStub,
        'van-icon': true
      }
    }
  })

describe('SpaceDiscoverSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPublicSpacesMock.mockResolvedValue([
      { spaceId: '!space:server', name: 'Public Space', topic: 'Topic', memberCount: 3, joinRule: 'public' }
    ])
    searchSpacesMock.mockResolvedValue([
      { spaceId: '!found:server', name: 'Found Space', memberCount: 2, joinRule: 'knock' }
    ])
    getSpaceHierarchyMock.mockResolvedValue({
      rooms: [
        { room_id: '!child:server', room_type: 'm.space', name: 'Child Space', num_joined_members: 4 },
        { room_id: '!normal:server', room_type: 'm.room', name: 'Not a Space' }
      ]
    })
    joinSpaceMock.mockResolvedValue(undefined)
    knockSpaceMock.mockResolvedValue(undefined)
  })

  it('opens and lists public spaces', async () => {
    const wrapper = mountSheet()
    await flushPromises()

    expect(getPublicSpacesMock).toHaveBeenCalledWith(50, { throwOnError: true })
    expect(wrapper.findAll('[data-testid="space-discover-item"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('Public Space')
  })

  it('searches spaces by keyword', async () => {
    const wrapper = mountSheet()
    await flushPromises()

    await wrapper.find('.discover-search-input').setValue('design')
    await wrapper.find('[data-testid="space-discover-search"]').trigger('click')
    await flushPromises()

    expect(searchSpacesMock).toHaveBeenCalledWith('design', 20, { throwOnError: true })
    expect(wrapper.text()).toContain('Found Space')
  })

  it('joins a public space and emits joined', async () => {
    const wrapper = mountSheet()
    await flushPromises()

    await wrapper.find('[data-testid="space-discover-join"]').trigger('click')
    await flushPromises()

    expect(joinSpaceMock).toHaveBeenCalledWith('!space:server')
    expect(wrapper.emitted('joined')).toEqual([['!space:server']])
    expect(showFeedbackMock).toHaveBeenCalledWith('space.join_success', 'success')
  })

  it('expands child spaces hierarchy', async () => {
    const wrapper = mountSheet()
    await flushPromises()

    await wrapper.find('[data-testid="space-discover-hierarchy"]').trigger('click')
    await flushPromises()

    expect(getSpaceHierarchyMock).toHaveBeenCalledWith('!space:server', { maxDepth: 2 })
    expect(wrapper.findAll('[data-testid="space-discover-child"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('Child Space')
  })
})
