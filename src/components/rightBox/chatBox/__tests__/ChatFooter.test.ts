import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive, ref } from 'vue'
import { RoomTypeEnum } from '@/enums'
import ChatFooter from '../ChatFooter.vue'

const {
  showFeedbackMock,
  showErrorMock,
  toggleRoomBurnMock,
  sendEmojiDirectMock,
  sendFilesDirectMock,
  sendLinkPreviewDirectMock,
  historySetEmojiMock,
  loggerErrorMock,
  mittOnMock,
  mittOffMock,
  mittEmitMock,
  joinRoomMock,
  leaveRoomMock,
  getSessionListMock,
  routerReplaceMock
} = vi.hoisted(() => ({
  showFeedbackMock: vi.fn(),
  showErrorMock: vi.fn(),
  toggleRoomBurnMock: vi.fn(),
  sendEmojiDirectMock: vi.fn(),
  sendFilesDirectMock: vi.fn(),
  sendLinkPreviewDirectMock: vi.fn(),
  historySetEmojiMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  mittOnMock: vi.fn(),
  mittOffMock: vi.fn(),
  mittEmitMock: vi.fn(),
  joinRoomMock: vi.fn(),
  leaveRoomMock: vi.fn(),
  getSessionListMock: vi.fn(),
  routerReplaceMock: vi.fn()
}))

const burnAfterReadState = ref(false)
let mobileState = false
let globalStore: ReturnType<typeof reactive<{ currentSession: { type: RoomTypeEnum }; currentSessionRoomId: string }>>
let contactStore: ReturnType<typeof reactive<{ contactsList: Array<{ uid: string }> }>>
let chatStore: ReturnType<typeof reactive<{ isMsgMultiChoose: boolean }>>
let historyStore: ReturnType<typeof reactive<{ emoji: string[]; setEmoji: typeof historySetEmojiMock }>>
let settingStore: ReturnType<
  typeof reactive<{
    screenshotConcealEnabled: boolean
    screenshotShortcut: string
    setScreenshotConceal: (value: boolean) => void
  }>
>

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn()
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn()
}))

vi.mock('@vueuse/core', () => ({
  useDebounceFn: (fn: (...args: unknown[]) => unknown) => fn
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({
    replace: routerReplaceMock
  })
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: {
    joinRoom: joinRoomMock,
    leaveRoom: leaveRoomMock
  }
}))

vi.mock('@/common/constants', () => ({
  FOOTER_HEIGHT: 80,
  MAX_FOOTER_HEIGHT: 390,
  MIN_FOOTER_HEIGHT: 200
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: showFeedbackMock,
    showError: showErrorMock
  })
}))

vi.mock('@/composables/useBurnAfterRead', () => ({
  useBurnAfterRead: () => ({
    toggleRoomBurn: toggleRoomBurnMock,
    isRoomBurnEnabled: () => burnAfterReadState.value
  })
}))

vi.mock('@/composables/chat/useChatLayout', () => ({
  useChatLayoutGlobal: () => ({
    footerHeight: ref(240),
    setFooterHeight: vi.fn()
  })
}))

vi.mock('@/composables/common/useCommon', () => ({
  useCommon: () => ({
    insertNodeAtRange: vi.fn(),
    triggerInputEvent: vi.fn(),
    processFiles: vi.fn(),
    imgPaste: vi.fn()
  })
}))

vi.mock('@/composables/common/useGlobalShortcut', () => ({
  useGlobalShortcut: () => ({
    handleScreenshot: vi.fn()
  })
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    on: mittOnMock,
    off: mittOffMock,
    emit: mittEmitMock
  }
}))

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({
    createWebviewWindow: vi.fn()
  })
}))

vi.mock('@/services/matrix/MatrixClientService', () => {
  const matrixClientService = {
    getClient: vi.fn(),
    getRoom: vi.fn(() => null)
  }
  return { matrixClientService }
})

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => chatStore
}))

vi.mock('@/stores/domains/chat/contacts', () => ({
  useContactStore: () => contactStore
}))

vi.mock('@/stores/domains/chat/emoji', () => ({
  useEmojiStore: () => ({
    emojiList: []
  })
}))

vi.mock('@/stores/domains/chat/history', () => ({
  useHistoryStore: () => historyStore
}))

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => settingStore
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => globalStore
}))

vi.mock('@/utils/FileUtil', () => ({
  default: {
    openAndCopyFile: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: loggerErrorMock,
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

// 移动端判定由构建期入口装配，vitest 走桌面入口恒为 false；
// 这里 mock 门面返回响应式判定，用于覆盖移动端专属交互分支。
vi.mock('@/composables/usePlatform', async () => {
  const { computed } = await import('vue')
  return {
    useIsMobile: () => computed(() => mobileState)
  }
})

const MsgInputStub = defineComponent({
  name: 'MsgInput',
  setup(_, { expose }) {
    expose({
      messageInputDom: document.createElement('div'),
      showFileModal: vi.fn(),
      sendEmojiDirect: sendEmojiDirectMock,
      focus: vi.fn(),
      getLastEditRange: vi.fn(() => null),
      updateSelectionRange: vi.fn(),
      sendVoiceDirect: vi.fn(),
      sendFilesDirect: sendFilesDirectMock,
      sendLinkPreviewDirect: sendLinkPreviewDirectMock,
      isVoiceMode: false
    })

    return () => null
  }
})

const mountComponent = () =>
  mount(ChatFooter, {
    props: {
      detailId: '@friend:example.com'
    },
    global: {
      stubs: {
        MsgInput: MsgInputStub,
        ChatMsgMultiChoose: true,
        LinkPreviewPane: true,
        FooterOverlays: true,
        FooterToolbar: true,
        MobilePanel: true,
        'n-flex': {
          template: '<div><slot /></div>'
        },
        'n-popover': {
          template: '<div><slot name="trigger" /><slot /></div>'
        },
        'n-checkbox': {
          template: '<input type="checkbox" />'
        }
      }
    }
  })

describe('ChatFooter', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    burnAfterReadState.value = false
    mobileState = false

    globalStore = reactive({
      currentSession: {
        type: RoomTypeEnum.SINGLE
      },
      currentSessionRoomId: '!room:example.com'
    })

    contactStore = reactive({
      contactsList: [{ uid: '@friend:example.com' }]
    })

    chatStore = reactive({
      isMsgMultiChoose: false,
      getSessionList: getSessionListMock
    })

    historyStore = reactive({
      emoji: [],
      setEmoji: historySetEmojiMock
    })

    settingStore = reactive({
      screenshotConcealEnabled: false,
      screenshotShortcut: 'Cmd+Shift+A',
      linkPreviewEnabled: true,
      setScreenshotConceal: vi.fn()
    })

    toggleRoomBurnMock.mockImplementation(async () => {
      burnAfterReadState.value = !burnAfterReadState.value
      return true
    })
    sendEmojiDirectMock.mockResolvedValue(undefined)
    sendFilesDirectMock.mockResolvedValue(undefined)
    sendLinkPreviewDirectMock.mockResolvedValue(undefined)
    joinRoomMock.mockResolvedValue(undefined)
    leaveRoomMock.mockResolvedValue(undefined)
    getSessionListMock.mockResolvedValue(undefined)
    routerReplaceMock.mockResolvedValue(undefined)
  })

  it('uses action feedback for burn-after-read enable and disable states', async () => {
    const enableWrapper = mountComponent()

    await (enableWrapper.vm as unknown as { toggleBurnAfterRead: () => Promise<void> }).toggleBurnAfterRead()
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('editor.burn_after_read_enabled', 'success')

    burnAfterReadState.value = true
    const disableWrapper = mountComponent()
    await (disableWrapper.vm as unknown as { toggleBurnAfterRead: () => Promise<void> }).toggleBurnAfterRead()
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('editor.burn_after_read_disabled', 'info')
  })

  it('uses action feedback for burn-after-read toggle failure', async () => {
    const failure = Object.assign(new Error('burn_after_read_requires_mutual_friend'), {
      errcode: 'burn_after_read_requires_mutual_friend'
    })
    toggleRoomBurnMock.mockRejectedValueOnce(failure)
    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { toggleBurnAfterRead: () => Promise<void> }).toggleBurnAfterRead()
    await flushPromises()

    // K-38：透传原始错误给 showError 统一映射错误码，不能误报「已关闭」
    expect(showErrorMock).toHaveBeenCalledWith(failure, 'error')
    expect(showFeedbackMock).not.toHaveBeenCalledWith('editor.burn_after_read_disabled', 'info')
  })

  it('shows error instead of disabled toast when toggleRoomBurn resolves false', async () => {
    toggleRoomBurnMock.mockResolvedValueOnce(false)
    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { toggleBurnAfterRead: () => Promise<void> }).toggleBurnAfterRead()
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.burn.update_failed', 'error')
    expect(showFeedbackMock).not.toHaveBeenCalledWith('editor.burn_after_read_disabled', 'info')
  })

  it('uses action feedback for mobile send-file failure', async () => {
    sendFilesDirectMock.mockRejectedValueOnce(new Error('send failed'))
    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { handleMoreSendFiles: (files: File[]) => Promise<void> }).handleMoreSendFiles([
      new File(['demo'], 'demo.txt', { type: 'text/plain' })
    ])
    await flushPromises()

    expect(loggerErrorMock).toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('发送文件失败', 'error')
  })

  it('uses action feedback for mobile emoji send failure', async () => {
    mobileState = true
    sendEmojiDirectMock.mockRejectedValueOnce(new Error('emoji failed'))
    const wrapper = mountComponent()
    await flushPromises()

    await (
      wrapper.vm as unknown as {
        emojiHandle: (item: { renderUrl: string; serverUrl: string }, type: 'emoji-url') => Promise<void>
      }
    ).emojiHandle(
      {
        renderUrl: 'https://example.com/render.webp',
        serverUrl: 'https://example.com/server.webp'
      },
      'emoji-url'
    )
    await flushPromises()

    expect(sendEmojiDirectMock).toHaveBeenCalledWith('https://example.com/server.webp')
    expect(historySetEmojiMock).toHaveBeenCalledWith(['https://example.com/server.webp'])
    expect(showFeedbackMock).toHaveBeenCalledWith('发送表情包失败', 'error')
  })

  it('forwards link preview payload to MsgInput', async () => {
    const wrapper = mountComponent()
    await flushPromises()

    const payload = {
      url: 'https://example.com/a',
      title: 'Example',
      description: 'Example description',
      imageUrl: 'mxc://hs.test/thumb'
    }
    await (
      wrapper.vm as unknown as { handleLinkPreviewSubmit: (value: typeof payload) => Promise<void> }
    ).handleLinkPreviewSubmit(payload)
    await flushPromises()

    expect(sendLinkPreviewDirectMock).toHaveBeenCalledWith(payload)
  })

  it('uses action feedback when link preview send fails', async () => {
    sendLinkPreviewDirectMock.mockRejectedValueOnce(new Error('send failed'))
    const wrapper = mountComponent()
    await flushPromises()

    await (
      wrapper.vm as unknown as {
        handleLinkPreviewSubmit: (value: { url: string; title: string }) => Promise<void>
      }
    ).handleLinkPreviewSubmit({ url: 'https://example.com/a', title: 'Example' })
    await flushPromises()

    expect(loggerErrorMock).toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('chat.link_preview.send_failed', 'error')
  })

  it('accepts a room invite from the readonly overlay and refreshes the session list', async () => {
    const wrapper = mountComponent()
    await flushPromises()

    await (wrapper.vm as unknown as { handleAcceptRoomInvite: () => Promise<void> }).handleAcceptRoomInvite()
    await flushPromises()

    expect(joinRoomMock).toHaveBeenCalledWith('!room:example.com')
    expect(getSessionListMock).toHaveBeenCalledWith(true)
    expect(showFeedbackMock).toHaveBeenCalledWith('editor.room_invite_accepted', 'success')
    expect(routerReplaceMock).not.toHaveBeenCalled()
  })

  it('rejects a room invite, refreshes the list and leaves the chat page', async () => {
    mobileState = true
    const wrapper = mountComponent()
    await flushPromises()

    await (wrapper.vm as unknown as { handleRejectRoomInvite: () => Promise<void> }).handleRejectRoomInvite()
    await flushPromises()

    expect(leaveRoomMock).toHaveBeenCalledWith('!room:example.com')
    expect(getSessionListMock).toHaveBeenCalledWith(true)
    expect(showFeedbackMock).toHaveBeenCalledWith('editor.room_invite_rejected', 'success')
    expect(routerReplaceMock).toHaveBeenCalledWith('/mobile/message')
  })

  it('surfaces join failure when accepting an invite fails', async () => {
    const failure = new Error('join failed')
    joinRoomMock.mockRejectedValueOnce(failure)
    const wrapper = mountComponent()
    await flushPromises()

    await (wrapper.vm as unknown as { handleAcceptRoomInvite: () => Promise<void> }).handleAcceptRoomInvite()
    await flushPromises()

    expect(loggerErrorMock).toHaveBeenCalled()
    expect(showErrorMock).toHaveBeenCalledWith(failure, 'error')
    expect(getSessionListMock).not.toHaveBeenCalled()
  })
})
