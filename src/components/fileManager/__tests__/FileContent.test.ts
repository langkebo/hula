import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'
import { ref } from 'vue'
import FileContent from '../FileContent.vue'

interface UploadState {
  uploading: Ref<boolean>
  targetsLoading: Ref<boolean>
  targetRoomId: Ref<string>
  targetOptions: Ref<{ label: string; value: string }[]>
  uploadInputRef: Ref<HTMLInputElement | null>
  loadUploadTargets: ReturnType<typeof vi.fn>
  triggerUpload: ReturnType<typeof vi.fn>
  handleUploadChange: ReturnType<typeof vi.fn>
}

const holder = vi.hoisted(() => ({ state: null as UploadState | null }))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('@/composables/common/useDownload', () => ({
  useDownload: () => ({ downloadFile: vi.fn() })
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({ getUserDisplayName: () => '' })
}))

vi.mock('../useFileManagerUpload', async () => {
  const { ref: createRef } = await import('vue')
  const state: UploadState = {
    uploading: createRef(false),
    targetsLoading: createRef(false),
    targetRoomId: createRef(''),
    targetOptions: createRef([{ label: 'Alice', value: '!room-a:matrix.test' }]),
    uploadInputRef: createRef<HTMLInputElement | null>(null),
    loadUploadTargets: vi.fn(),
    triggerUpload: vi.fn(),
    handleUploadChange: vi.fn()
  }
  holder.state = state
  return { useFileManagerUpload: () => state }
})

function mountFileContent() {
  return mount(FileContent, {
    global: {
      provide: {
        fileManagerState: {
          timeGroupedFiles: ref([]),
          loading: ref(false),
          loadError: ref(''),
          searchKeyword: ref(''),
          activeNavigation: ref('myFiles'),
          selectedUser: ref(''),
          selectedRoom: ref(''),
          userList: ref([]),
          setSearchKeyword: vi.fn(),
          setSelectedUser: vi.fn(),
          retryLoad: vi.fn()
        }
      }
    }
  })
}

describe('FileContent 上传入口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const state = holder.state!
    state.uploading.value = false
    state.targetsLoading.value = false
    state.targetRoomId.value = ''
    state.uploadInputRef.value = null
  })

  it('渲染上传工具条并在挂载时加载目标会话', async () => {
    const wrapper = mountFileContent()
    await flushPromises()

    expect(wrapper.find('[data-testid="file-manager-upload-toolbar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="file-manager-upload-button"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="file-manager-upload-input"]').exists()).toBe(true)
    expect(holder.state!.loadUploadTargets).toHaveBeenCalledTimes(1)
  })

  it('未选择目标会话时上传按钮禁用，选中后点击触发文件选择', async () => {
    const wrapper = mountFileContent()
    await flushPromises()

    const button = wrapper.find('[data-testid="file-manager-upload-button"]')
    expect(button.attributes('disabled')).toBeDefined()

    holder.state!.targetRoomId.value = '!room-a:matrix.test'
    await wrapper.vm.$nextTick()
    expect(button.attributes('disabled')).toBeUndefined()

    await button.trigger('click')
    expect(holder.state!.triggerUpload).toHaveBeenCalledTimes(1)
  })

  it('文件选择变化时交给上传逻辑处理', async () => {
    const wrapper = mountFileContent()
    await flushPromises()

    const input = wrapper.find('[data-testid="file-manager-upload-input"]')
    await input.trigger('change')
    expect(holder.state!.handleUploadChange).toHaveBeenCalledTimes(1)
  })
})
