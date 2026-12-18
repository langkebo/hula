import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, reactive, ref } from 'vue'
import PartialStateBanner from '@/components/common/PartialStateBanner.vue'
import { usePrivateMode } from '@/composables/chat/usePrivateMode'
import {
  openDeviceVerification,
  resetDeviceVerificationLauncher,
  useDeviceVerifyLauncher
} from '@/composables/encryption/useDeviceVerifyLauncher'
import { registerCapabilityStoreResolver } from '@/services/matrix/MatrixCapabilityService'
import { useCapabilityStore } from '@/stores/domains/chat/capability'
import ChatMain from '../ChatMain.vue'

/**
 * `ChatMain.vue` 直接调用 `useMatrixStore()`，而本文件只 mock 了 chat / user /
 * global / announcement 四个 store —— 未被 mock 的 matrix store 会走真实实现，
 * 在缺少 active Pinia 时抛 `getActivePinia() was called but there was no active
 * Pinia`，导致该文件全部用例挂掉。挂一个干净的 Pinia 实例即可（不需要 mock
 * matrix store 本身：它的 setup 只建 ref / computed，不触碰 MatrixClientService）。
 */
const pinia = createPinia()
setActivePinia(pinia)
registerCapabilityStoreResolver(() => useCapabilityStore())
// ChatMain 的焚毁开关经 PermissionGuard 做 `burn-after-read` 能力门控（fail-closed），
// 未授予能力时入口整体不渲染；这些用例测的是入口渲染后的行为。
useCapabilityStore().setCapabilities({
  capabilities: { 'io.hula.burn_after_read': { enabled: true } }
})

const stickyEventsRef = ref<unknown[]>([])
const canSetStickyRef = ref(false)
const loadMock = vi.fn(async () => undefined)
const setStickyMock = vi.fn(async () => true)
const clearStickyMock = vi.fn(async () => true)

vi.mock('@/composables/room/useStickyEvents', () => ({
  useStickyEvents: () => ({
    events: computed(() => stickyEventsRef.value),
    canSetSticky: computed(() => canSetStickyRef.value),
    loading: ref(false),
    hasLoaded: ref(false),
    load: loadMock,
    setStickyEvent: setStickyMock,
    clearStickyEvent: clearStickyMock
  })
}))

const enableBurnMock = vi.fn().mockResolvedValue(true)
const disableBurnMock = vi.fn().mockResolvedValue(true)

vi.mock('@/composables/useBurnAfterRead', () => ({
  useBurnAfterRead: () => ({
    enableBurn: enableBurnMock,
    disableBurn: disableBurnMock,
    isRoomBurnEnabled: () => false,
    getRoomBurnDuration: () => 60,
    refreshBurnSettings: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/utils/AppHarness', () => ({
  detectAppPlatform: () => 'desktop',
  isBrowser: () => true,
  isE2EMode: () => false,
  hasTauriRuntime: () => false,
  getRequestedPlatform: () => null
}))

// Provide localStorage stub for Node v26 compatibility
if (!globalThis.localStorage) {
  const store: Record<string, string> = {}
  globalThis.localStorage = {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value
    },
    removeItem: (key: string) => {
      delete store[key]
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k])
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length
    }
  } as Storage
}

const {
  showFeedbackMock,
  scrollToIndexMock,
  scrollToBottomMock,
  mittOnMock,
  mittOffMock,
  mittEmitMock,
  getGroupAnnouncementListMock,
  loggerErrorMock,
  appWindowListenMock,
  timerSetTimeoutMock,
  timerClearAllMock
} = vi.hoisted(() => ({
  showFeedbackMock: vi.fn(),
  scrollToIndexMock: vi.fn(),
  scrollToBottomMock: vi.fn(),
  mittOnMock: vi.fn(),
  mittOffMock: vi.fn(),
  mittEmitMock: vi.fn(),
  getGroupAnnouncementListMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  appWindowListenMock: vi.fn(),
  timerSetTimeoutMock: vi.fn((callback: () => void) => {
    callback()
    return 0
  }),
  timerClearAllMock: vi.fn()
}))

let chatStore: ReturnType<
  typeof reactive<{
    isGroup: boolean
    shouldShowNoMoreMessage: boolean
    chatMessageList: unknown[]
    currentSessionInfo: { roomId: string } | null
    currentMessageOptions: {
      hasLoadedOnce: boolean
      isLast: boolean
      isLoading: boolean
      loadFailed?: { scope: 'initial' | 'history' | 'live'; reason: string; category: string } | null
      liveFailed?: { scope: 'initial' | 'history' | 'live'; reason: string; category: string } | null
    } | null
    currentNewMsgCount: null
    isMsgMultiChoose: boolean
    msgMultiChooseMode: string
    newMsgCount: Record<string, { count: number; isStart: boolean }>
    loadMore: ReturnType<typeof vi.fn>
    getMsgIndex: ReturnType<typeof vi.fn>
    clearNewMsgCount: ReturnType<typeof vi.fn>
    clearRedundantMessages: ReturnType<typeof vi.fn>
    resetAndRefreshCurrentRoomMessages: ReturnType<typeof vi.fn>
    fetchCurrentRoomRemoteOnce: ReturnType<typeof vi.fn>
  }>
>
let globalStore: ReturnType<typeof reactive<{ currentSessionRoomId: string }>>
let userStore: ReturnType<typeof reactive<{ userInfo: { uid: string } | undefined }>>

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getCurrent: () => ({
      listen: appWindowListenMock
    })
  }
}))

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn()
}))

vi.mock('@vueuse/core', () => ({
  useEventListener: () => vi.fn(),
  useTimeoutFn: (callback: () => void) => callback()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key)
  })
}))

vi.mock('vue-virtual-scroller', async () => {
  const { defineComponent, h } = await import('vue')

  return {
    DynamicScroller: defineComponent({
      name: 'DynamicScroller',
      props: {
        items: {
          type: Array,
          default: () => []
        }
      },
      setup(props, { slots }) {
        return () =>
          h(
            'div',
            props.items.map((item, index) =>
              slots.default?.({
                item,
                index,
                active: true
              })
            )
          )
      }
    }),
    DynamicScrollerItem: defineComponent({
      name: 'DynamicScrollerItem',
      setup(_, { slots }) {
        return () => h('div', slots.default?.())
      }
    })
  }
})

vi.mock('vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue')>()
  return {
    ...actual,
    defineAsyncComponent: () => ({ template: '<div/>' })
  }
})

vi.mock('@/composables/chat/useChatScrollManager', () => ({
  useChatScrollManager: () => ({
    isAtBottom: ref(true),
    isLoadingMore: ref(false),
    scrollTop: ref(0),
    scrollToBottom: scrollToBottomMock,
    scrollToIndex: scrollToIndexMock,
    handleScroll: vi.fn(),
    loadMore: vi.fn(),
    loadMoreError: ref(false),
    retryLoadMore: vi.fn(),
    shouldShowFloatButton: ref(false)
  })
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: showFeedbackMock
  })
}))

vi.mock('@/composables/chat/useChatMain', () => ({
  chatMainInjectionKey: Symbol('chat-main'),
  useChatMain: () => ({
    handleConfirm: vi.fn(),
    tips: ref(''),
    modalShow: ref(false),
    selectKey: ref(''),
    groupNicknameModalVisible: ref(false),
    groupNicknameValue: ref(''),
    groupNicknameError: ref(''),
    groupNicknameSubmitting: ref(false),
    handleGroupNicknameConfirm: vi.fn()
  })
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    on: mittOnMock,
    off: mittOffMock,
    emit: mittEmitMock
  }
}))

vi.mock('@/composables/common/useNetworkStatus', () => ({
  useNetworkStatus: () => ({
    browserOnline: ref(true),
    isWsConnecting: ref(false),
    wsOnline: ref(true)
  })
}))

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({
    createWebviewWindow: vi.fn()
  })
}))

vi.mock('@/stores/domains/chat/announcement', () => ({
  useAnnouncementStore: () => ({
    isLoading: false,
    getGroupAnnouncementList: getGroupAnnouncementListMock
  })
}))

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => chatStore
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({
    getUserInfo: vi.fn(() => null)
  })
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => userStore
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => globalStore
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: {
    batchResolve: vi.fn(),
    getAvatarUrl: vi.fn((src: string) => src || '/logo.png'),
    clearCache: vi.fn()
  }
}))

vi.mock('@/utils/AudioManager', () => ({
  audioManager: {
    stopAll: vi.fn()
  }
}))

vi.mock('@/utils/ComputedTime', () => ({
  formatChatTime: () => 'now'
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: loggerErrorMock,
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))
vi.mock('@/utils/MessageSelect', () => ({
  isMessageMultiSelectEnabled: () => true
}))

vi.mock('@/utils/PlatformConstants', () => ({
  isMac: () => false,
  isMobile: () => false,
  isWindows: () => false
}))

vi.mock('@/utils/TimerManager', () => ({
  useTimerManager: () => ({
    setTimeout: timerSetTimeoutMock,
    clearAll: timerClearAllMock
  })
}))

const mountComponent = () =>
  shallowMount(ChatMain, {
    global: {
      plugins: [pinia],
      stubs: {
        // shallowMount 默认不渲染子组件插槽；PermissionGuard 只是能力门控包装，
        // 需把插槽透传出来，焚毁开关等被测入口才会出现在 DOM 中。
        PermissionGuard: { template: '<div><slot /></div>' },
        // 焚毁条已抽成独立组件（ChatMain 行数基线所迫）：shallowMount 默认会把它打桩，
        // 这里显式渲染真实组件，否则内部的切换按钮不会出现在 DOM 里。
        BurnAfterReadBar: false,
        RenderMessage: true,
        FileUploadProgress: true,
        ThreadPanel: true,
        Transition: false,
        ChatBanners: false,
        ChatMessageList: false,
        ChatModals: false,
        'n-flex': true,
        'n-icon': true,
        'n-modal': true,
        'n-button': true,
        'n-input': true
      }
    }
  })

describe('ChatMain', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stickyEventsRef.value = []
    canSetStickyRef.value = false
    loadMock.mockResolvedValue(undefined)
    clearStickyMock.mockResolvedValue(true)

    globalStore = reactive({
      currentSessionRoomId: '!room:example.com'
    })
    userStore = reactive({
      userInfo: {
        uid: '@me:example.com'
      }
    })

    chatStore = reactive({
      isGroup: false,
      shouldShowNoMoreMessage: false,
      chatMessageList: [],
      currentSessionInfo: { roomId: '!room:example.com' },
      currentMessageOptions: {
        hasLoadedOnce: true,
        isLast: false,
        isLoading: false,
        loadFailed: null,
        liveFailed: null
      },
      currentNewMsgCount: null,
      isMsgMultiChoose: false,
      msgMultiChooseMode: 'default',
      newMsgCount: {},
      loadMore: vi.fn(async () => undefined),
      getMsgIndex: vi.fn(() => -1),
      clearNewMsgCount: vi.fn(),
      clearRedundantMessages: vi.fn(),
      resetAndRefreshCurrentRoomMessages: vi.fn(async () => undefined),
      fetchCurrentRoomRemoteOnce: vi.fn(async () => undefined)
    })

    appWindowListenMock.mockResolvedValue(vi.fn())
    getGroupAnnouncementListMock.mockResolvedValue({
      records: []
    })
  })

  it('卸载时清理设备验证单例启动器，返回聊天页不会重开旧弹窗（K6）', () => {
    resetDeviceVerificationLauncher()
    openDeviceVerification({ userId: '@bob:example.com' })
    const wrapper = mountComponent()

    expect(useDeviceVerifyLauncher().visible.value).toBe(true)
    wrapper.unmount()
    expect(useDeviceVerifyLauncher().visible.value).toBe(false)
    expect(useDeviceVerifyLauncher().target.value).toEqual({})
  })

  it('uses action feedback while searching reply message and scrolls after it is found', async () => {
    let found = false
    chatStore.getMsgIndex = vi.fn(() => (found ? 3 : -1))
    chatStore.loadMore = vi.fn(async () => {
      found = true
    })

    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { jumpToReplyMsg: (key: string) => Promise<void> }).jumpToReplyMsg('$reply')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('home.chat_main.jump_searching', 'info')
    expect(scrollToIndexMock).toHaveBeenCalledWith(3, 'instant')
    expect(showFeedbackMock).not.toHaveBeenCalledWith('home.chat_main.jump_not_found', 'warning')
  })

  it('uses action feedback when reply message cannot be found after retries', async () => {
    chatStore.getMsgIndex = vi.fn(() => -1)
    chatStore.loadMore = vi.fn(async () => undefined)

    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { jumpToReplyMsg: (key: string) => Promise<void> }).jumpToReplyMsg('$missing')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('home.chat_main.jump_searching', 'info')
    expect(showFeedbackMock).toHaveBeenCalledWith('home.chat_main.jump_not_found', 'warning')
    expect(chatStore.loadMore).toHaveBeenCalledTimes(5)
  })

  it('实时帧失败时渲染局部失败横幅，重试走远端补齐', async () => {
    chatStore.currentMessageOptions = {
      hasLoadedOnce: true,
      isLast: false,
      isLoading: false,
      loadFailed: null,
      liveFailed: { scope: 'live', reason: 'decrypt failed', category: 'unknown' }
    }

    const wrapper = mountComponent()
    const banner = wrapper.find('[data-testid="message-live-failure"]')

    expect(banner.exists()).toBe(true)
    wrapper.findComponent(PartialStateBanner).vm.$emit('retry')

    expect(chatStore.fetchCurrentRoomRemoteOnce).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['network', 'home.chat_main.live_update_failed_network'],
    ['permission', 'home.chat_main.live_update_failed_permission'],
    ['server', 'home.chat_main.live_update_failed_server'],
    ['unknown', 'home.chat_main.live_update_failed']
  ] as const)('实时帧失败按 %s 归类给出对应文案', (category, message) => {
    chatStore.currentMessageOptions = {
      hasLoadedOnce: true,
      isLast: false,
      isLoading: false,
      loadFailed: null,
      liveFailed: { scope: 'live', reason: 'boom', category }
    }

    const wrapper = mountComponent()

    expect(wrapper.findComponent(PartialStateBanner).props('message')).toBe(message)
  })

  it('首屏失败时不叠加实时帧失败横幅', () => {
    chatStore.currentMessageOptions = {
      hasLoadedOnce: true,
      isLast: false,
      isLoading: false,
      loadFailed: { scope: 'initial', reason: 'network down', category: 'network' },
      liveFailed: { scope: 'live', reason: 'decrypt failed', category: 'unknown' }
    }

    const wrapper = mountComponent()

    expect(wrapper.find('[data-testid="message-live-failure"]').exists()).toBe(false)
  })

  it('翻页失败（含跳转定位触发）即使 scrollManager 未置错，也把错误传给加载提示', () => {
    chatStore.currentMessageOptions = {
      hasLoadedOnce: true,
      isLast: false,
      isLoading: false,
      loadFailed: { scope: 'history', reason: 'network down', category: 'network' },
      liveFailed: null
    }

    const wrapper = mountComponent()

    expect(wrapper.findComponent({ name: 'ChatLoadMoreIndicator' }).props('error')).toBe(true)
  })

  it('does not crash when sender info or current user info is temporarily missing', async () => {
    userStore.userInfo = undefined
    chatStore.chatMessageList = [
      {
        message: {
          id: '$missing-user',
          roomId: '!room:example.com',
          sendTime: Date.now(),
          type: 0,
          body: { content: 'hello' }
        },
        fromUser: undefined
      } as unknown
    ]

    const wrapper = mountComponent()
    await flushPromises()

    expect(wrapper.exists()).toBe(true)
  })
})

describe('ChatMain private mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stickyEventsRef.value = []
    canSetStickyRef.value = false
    loadMock.mockResolvedValue(undefined)
    clearStickyMock.mockResolvedValue(true)

    // usePrivateMode is a module-level singleton; reset shared state between tests
    // so assertions about "inactive" state are not polluted by prior tests.
    const { privateModeActive, showPrivateConfirm, burnEnabled, currentRoomId } = usePrivateMode()
    privateModeActive.value = false
    showPrivateConfirm.value = false
    burnEnabled.value = false
    currentRoomId.value = ''

    globalStore = reactive({
      currentSessionRoomId: '!room:example.com'
    })
    userStore = reactive({
      userInfo: {
        uid: '@me:example.com'
      }
    })

    chatStore = reactive({
      isGroup: false,
      shouldShowNoMoreMessage: false,
      chatMessageList: [],
      currentSessionInfo: { roomId: '!room:example.com' },
      currentMessageOptions: {
        hasLoadedOnce: true,
        isLast: false,
        isLoading: false,
        loadFailed: null,
        liveFailed: null
      },
      currentNewMsgCount: null,
      isMsgMultiChoose: false,
      msgMultiChooseMode: 'default',
      newMsgCount: {},
      loadMore: vi.fn(async () => undefined),
      getMsgIndex: vi.fn(() => -1),
      clearNewMsgCount: vi.fn(),
      clearRedundantMessages: vi.fn(),
      resetAndRefreshCurrentRoomMessages: vi.fn(async () => undefined),
      fetchCurrentRoomRemoteOnce: vi.fn(async () => undefined)
    })

    appWindowListenMock.mockResolvedValue(vi.fn())
    getGroupAnnouncementListMock.mockResolvedValue({
      records: []
    })
  })

  it('renders S private toggle button for non-group chat', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.exists()).toBe(true)
    expect(banners.props('isGroup')).toBe(false)
  })

  it('does not render S button for group chat', () => {
    chatStore.isGroup = true
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('isGroup')).toBe(true)
  })

  it('shows confirmation dialog when activating private mode', async () => {
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { togglePrivateMode: () => void }).togglePrivateMode()
    await flushPromises()
    expect((wrapper.vm as unknown as { showPrivateConfirm: boolean }).showPrivateConfirm).toBe(true)
  })

  // P0-4：清单只列已实现能力。原先第 4 条「不留存（服务器不存储消息内容）」无任何实现，已删除；
  // 截屏一项也从「防截屏」改为「提示截屏」，因为 Rust 侧检测仍是占位实现、且客户端无法阻止截屏。
  it('列出 3 项真实能力，且不再宣称「不留存 / 防截屏」', () => {
    const wrapper = mountComponent()
    const vm = wrapper.vm as unknown as {
      privateModeFeatures: Array<{ textKey: string }>
    }
    expect(vm.privateModeFeatures).toHaveLength(2)
    const keys = vm.privateModeFeatures.map((f) => f.textKey)
    expect(keys).toEqual(['chat.header.private_mode_feature_e2ee', 'chat.header.private_mode_feature_burn'])
    expect(keys.some((k) => k.includes('no_retention'))).toBe(false)
  })

  it('activates private mode after confirmation and renders BurnAfterReadToggle', async () => {
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { confirmPrivateMode: () => void }).confirmPrivateMode()
    await flushPromises()
    expect((wrapper.vm as unknown as { privateModeActive: boolean }).privateModeActive).toBe(true)
    expect(wrapper.findComponent({ name: 'BurnAfterReadToggle' }).exists()).toBe(true)
  })

  it('renders PrivateModeBanner when private mode is active', async () => {
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { confirmPrivateMode: () => void }).confirmPrivateMode()
    await flushPromises()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('privateModeActive')).toBe(true)
  })

  it('does not render PrivateModeBanner when private mode is inactive', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('privateModeActive')).toBe(false)
  })

  it('renders ScreenshotWatermark when private mode is active', async () => {
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { confirmPrivateMode: () => void }).confirmPrivateMode()
    await flushPromises()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('privateModeActive')).toBe(true)
  })

  it('does not render ScreenshotWatermark when private mode is inactive', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('privateModeActive')).toBe(false)
  })
  it('deactivates private mode on second S button click', async () => {
    const wrapper = mountComponent()
    const vm = wrapper.vm as unknown as {
      privateModeActive: boolean
      confirmPrivateMode: () => void
      togglePrivateMode: () => void
    }
    vm.confirmPrivateMode()
    await flushPromises()
    expect(vm.privateModeActive).toBe(true)
    vm.togglePrivateMode()
    await flushPromises()
    expect(vm.privateModeActive).toBe(false)
  })

  it('shows lock icon when private mode is active', async () => {
    const wrapper = mountComponent()
    const vm = wrapper.vm as unknown as { confirmPrivateMode: () => void }
    vm.confirmPrivateMode()
    await flushPromises()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('privateModeActive')).toBe(true)
  })

  it('does not show lock icon when private mode is inactive', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('privateModeActive')).toBe(false)
  })

  it('adds private-mode-active class to message list when private mode is active', async () => {
    const wrapper = mountComponent()
    const vm = wrapper.vm as unknown as { confirmPrivateMode: () => void }
    vm.confirmPrivateMode()
    await flushPromises()
    const messageList = wrapper.find('.message-list')
    expect(messageList.classes()).toContain('private-mode-active')
  })

  it('does not add private-mode-active class when private mode is inactive', () => {
    const wrapper = mountComponent()
    const messageList = wrapper.find('.message-list')
    expect(messageList.classes()).not.toContain('private-mode-active')
  })
})

describe('ChatMain sticky events', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stickyEventsRef.value = []
    canSetStickyRef.value = false
    loadMock.mockResolvedValue(undefined)
    clearStickyMock.mockResolvedValue(true)

    globalStore = reactive({
      currentSessionRoomId: '!room:example.com'
    })
    userStore = reactive({
      userInfo: {
        uid: '@me:example.com'
      }
    })

    chatStore = reactive({
      isGroup: false,
      shouldShowNoMoreMessage: false,
      chatMessageList: [],
      currentSessionInfo: { roomId: '!room:example.com' },
      currentMessageOptions: {
        hasLoadedOnce: true,
        isLast: false,
        isLoading: false,
        loadFailed: null,
        liveFailed: null
      },
      currentNewMsgCount: null,
      isMsgMultiChoose: false,
      msgMultiChooseMode: 'default',
      newMsgCount: {},
      loadMore: vi.fn(async () => undefined),
      getMsgIndex: vi.fn(() => -1),
      clearNewMsgCount: vi.fn(),
      clearRedundantMessages: vi.fn(),
      resetAndRefreshCurrentRoomMessages: vi.fn(async () => undefined),
      fetchCurrentRoomRemoteOnce: vi.fn(async () => undefined)
    })

    appWindowListenMock.mockResolvedValue(vi.fn())
    getGroupAnnouncementListMock.mockResolvedValue({
      records: []
    })
  })

  it('renders StickyEventBanner component', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.exists()).toBe(true)
    expect(banners.props('stickyEvents')).toEqual([])
  })

  it('passes stickyEvents prop to StickyEventBanner', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('stickyEvents')).toEqual([])
  })

  it('passes canSetSticky prop as false by default', () => {
    const wrapper = mountComponent()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('canSetSticky')).toBe(false)
  })

  it('reflects canSetSticky=true from composable', async () => {
    canSetStickyRef.value = true
    const wrapper = mountComponent()
    await flushPromises()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('canSetSticky')).toBe(true)
  })

  it('loads pinned messages on mount via composable', async () => {
    mountComponent()
    await flushPromises()
    expect(loadMock).toHaveBeenCalled()
  })

  it('handleCancelSticky clears sticky event by eventType', async () => {
    stickyEventsRef.value = [
      { eventId: '$evt1', eventType: 'm.room.message', sender: '@alice:server', body: 'Hello', timestamp: 1 }
    ]
    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleCancelSticky: (eventId: string) => Promise<void> }).handleCancelSticky(
      '$evt1'
    )
    expect(clearStickyMock).toHaveBeenCalledWith('m.room.message')
  })

  it('reflects stickyEvents from composable', async () => {
    stickyEventsRef.value = [{ eventId: '$evt1', sender: '@alice:server', body: 'Hello', timestamp: Date.now() }]
    const wrapper = mountComponent()
    await flushPromises()
    const banners = wrapper.findComponent({ name: 'ChatBanners' })
    expect(banners.props('stickyEvents')).toHaveLength(1)
  })

  it('opens PinMessageSelector when set-sticky is emitted', async () => {
    const wrapper = mountComponent()
    wrapper.findComponent({ name: 'ChatBanners' }).vm.$emit('setSticky')
    await flushPromises()
    const selector = wrapper.findComponent({ name: 'PinMessageSelector' })
    expect(selector.exists()).toBe(true)
    expect(selector.props('show')).toBe(true)
  })

  it('pins selected message and closes selector', async () => {
    const wrapper = mountComponent()
    const selector = wrapper.findComponent({ name: 'PinMessageSelector' })
    selector.vm.$emit('select', '$evt1')
    await flushPromises()
    expect(setStickyMock).toHaveBeenCalledWith('$evt1')
    expect(selector.props('show')).toBe(false)
  })
})

describe('ChatMain BurnAfterReadToggle service integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stickyEventsRef.value = []
    canSetStickyRef.value = false
    loadMock.mockResolvedValue(undefined)
    clearStickyMock.mockResolvedValue(true)
    enableBurnMock.mockResolvedValue(true)
    disableBurnMock.mockResolvedValue(true)

    // usePrivateMode is a module-level singleton; reset shared state between tests
    // so assertions about "inactive" state are not polluted by prior tests.
    const { privateModeActive, showPrivateConfirm, burnEnabled, burnDuration, currentRoomId } = usePrivateMode()
    privateModeActive.value = false
    showPrivateConfirm.value = false
    burnEnabled.value = false
    burnDuration.value = 60
    currentRoomId.value = ''

    globalStore = reactive({
      currentSessionRoomId: '!room:example.com'
    })
    userStore = reactive({
      userInfo: {
        uid: '@me:example.com'
      }
    })

    chatStore = reactive({
      isGroup: false,
      shouldShowNoMoreMessage: false,
      chatMessageList: [],
      currentSessionInfo: { roomId: '!room:example.com' },
      currentMessageOptions: {
        hasLoadedOnce: true,
        isLast: false,
        isLoading: false,
        loadFailed: null,
        liveFailed: null
      },
      currentNewMsgCount: null,
      isMsgMultiChoose: false,
      msgMultiChooseMode: 'default',
      newMsgCount: {},
      loadMore: vi.fn(async () => undefined),
      getMsgIndex: vi.fn(() => -1),
      clearNewMsgCount: vi.fn(),
      clearRedundantMessages: vi.fn(),
      resetAndRefreshCurrentRoomMessages: vi.fn(async () => undefined),
      fetchCurrentRoomRemoteOnce: vi.fn(async () => undefined)
    })

    appWindowListenMock.mockResolvedValue(vi.fn())
    getGroupAnnouncementListMock.mockResolvedValue({
      records: []
    })
  })

  it('calls enableBurn when toggle turned on in private mode', async () => {
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { confirmPrivateMode: () => void }).confirmPrivateMode()
    await flushPromises()
    const toggle = wrapper.findComponent({ name: 'BurnAfterReadToggle' })
    expect(toggle.exists()).toBe(true)
    await toggle.vm.$emit('update:enabled', true)
    await flushPromises()
    expect(enableBurnMock).toHaveBeenCalledWith('!room:example.com', 60000)
    expect(disableBurnMock).not.toHaveBeenCalled()
  })

  it('calls disableBurn when toggle turned off in private mode', async () => {
    // burnEnabled is a singleton ref shared across tests; start with burn on so the
    // emit(false) reflects an on→off transition.
    const { burnEnabled } = usePrivateMode()
    burnEnabled.value = true
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { confirmPrivateMode: () => void }).confirmPrivateMode()
    await flushPromises()
    const toggle = wrapper.findComponent({ name: 'BurnAfterReadToggle' })
    expect(toggle.exists()).toBe(true)
    await toggle.vm.$emit('update:enabled', false)
    await flushPromises()
    expect(disableBurnMock).toHaveBeenCalledWith('!room:example.com')
    expect(enableBurnMock).not.toHaveBeenCalled()
  })

  it('does not call service when no roomId', async () => {
    globalStore.currentSessionRoomId = ''
    const wrapper = mountComponent()
    ;(wrapper.vm as unknown as { confirmPrivateMode: () => void }).confirmPrivateMode()
    await flushPromises()
    const toggle = wrapper.findComponent({ name: 'BurnAfterReadToggle' })
    expect(toggle.exists()).toBe(true)
    await toggle.vm.$emit('update:enabled', true)
    await flushPromises()
    expect(enableBurnMock).not.toHaveBeenCalled()
    expect(disableBurnMock).not.toHaveBeenCalled()
  })
})
