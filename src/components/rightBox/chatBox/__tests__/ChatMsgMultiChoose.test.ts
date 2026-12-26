import { flushPromises, mount } from '@vue/test-utils'
import dayjs from 'dayjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { MittEnum, MsgEnum, RoomTypeEnum, TauriCommand } from '@/enums'
import ChatMsgMultiChoose from '../ChatMsgMultiChoose.vue'

const {
  showFeedbackMock,
  forwardRoomMessagesMock,
  sendStructuredMessageMock,
  invokeWithErrorHandlerMock,
  clearCustomForwardTaskMock,
  resetMultiChooseStateMock,
  buildCustomTaskImageBodyMock,
  openImageViewerMock,
  mittOnMock,
  mittEmitMock,
  loggerErrorMock,
  clipboardWriteTextMock,
  saveDialogMock,
  writeTextFileMock
} = vi.hoisted(() => ({
  showFeedbackMock: vi.fn(),
  forwardRoomMessagesMock: vi.fn(),
  sendStructuredMessageMock: vi.fn(),
  invokeWithErrorHandlerMock: vi.fn(),
  clearCustomForwardTaskMock: vi.fn(),
  resetMultiChooseStateMock: vi.fn(),
  buildCustomTaskImageBodyMock: vi.fn(),
  openImageViewerMock: vi.fn(),
  mittOnMock: vi.fn(),
  mittEmitMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  clipboardWriteTextMock: vi.fn().mockResolvedValue(undefined),
  saveDialogMock: vi.fn(),
  writeTextFileMock: vi.fn()
}))

let chatStore: any
let groupStore: any
let globalStore: any

const createMessage = () => ({
  isCheck: true,
  message: {
    id: 'msg-1',
    roomId: '!source:example.com',
    sendTime: Date.now(),
    type: MsgEnum.TEXT,
    body: {
      content: 'hello'
    }
  },
  fromUser: {
    uid: '@alice:example.com',
    username: 'Alice'
  }
})

const createSession = (overrides: Record<string, unknown> = {}) => ({
  roomId: '!target:example.com',
  remark: '',
  name: 'Target Room',
  avatar: 'mxc://target/avatar',
  type: RoomTypeEnum.GROUP,
  isCheck: false,
  ...overrides
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: saveDialogMock
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  writeTextFile: writeTextFileMock
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: showFeedbackMock
  })
}))

vi.mock('@/services/matrix/messaging/MatrixForwardService', () => ({
  matrixForwardService: {
    forwardRoomMessages: forwardRoomMessagesMock
  }
}))
vi.mock('@/services/matrix/messaging/MatrixMessageService', () => ({
  matrixMessageService: {
    sendStructuredMessage: sendStructuredMessageMock
  }
}))

vi.mock('@/composables/chat/useCustomForwardTask', () => ({
  useCustomForwardTask: () => ({
    clearCustomForwardTask: clearCustomForwardTaskMock,
    resetMultiChooseState: resetMultiChooseStateMock,
    buildCustomTaskImageBody: buildCustomTaskImageBodyMock
  })
}))

vi.mock('@/composables/common/useImageViewer', () => ({
  useImageViewer: () => ({
    openImageViewer: openImageViewerMock
  })
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    on: mittOnMock,
    emit: mittEmitMock
  }
}))

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => chatStore
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => groupStore
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => globalStore
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: {
    getAvatarUrl: (value?: string) => value ?? ''
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: loggerErrorMock
  })
}))

vi.mock('@/utils/MessageSelect', () => ({
  isMessageMultiSelectEnabled: () => true
}))

vi.mock('@/utils/PlatformConstants', () => ({
  isMac: () => false,
  isWindows: () => false
}))

vi.mock('@/utils/TauriInvokeHandler', () => ({
  invokeWithErrorHandler: invokeWithErrorHandlerMock
}))

vi.mock('../ChatMultiMsg.vue', () => ({
  default: {
    name: 'ChatMultiMsg',
    template: '<div data-test="chat-multi-msg"></div>'
  }
}))

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue')

  const passthrough = (name: string) =>
    defineComponent({
      name,
      setup(_, { slots }) {
        return () => h('div', { 'data-test': name }, slots.default?.())
      }
    })

  return {
    NModal: defineComponent({
      name: 'NModal',
      props: {
        show: {
          type: Boolean,
          default: false
        }
      },
      emits: ['update:show'],
      setup(props, { slots, emit }) {
        return () =>
          props.show
            ? h('div', { 'data-test': 'modal' }, [
                h(
                  'button',
                  {
                    type: 'button',
                    'data-test': 'modal-close',
                    onClick: () => emit('update:show', false)
                  },
                  'close'
                ),
                slots.default?.()
              ])
            : null
      }
    }),
    NInput: defineComponent({
      name: 'NInput',
      props: {
        value: {
          type: String,
          default: ''
        }
      },
      emits: ['update:value'],
      setup(props, { emit, slots }) {
        return () =>
          h('div', [
            h('input', {
              value: props.value,
              onInput: (event: Event) => emit('update:value', (event.target as HTMLInputElement).value)
            }),
            ...(slots.prefix?.() ?? []),
            ...(slots.suffix?.() ?? [])
          ])
      }
    }),
    NScrollbar: passthrough('NScrollbar'),
    NFlex: passthrough('NFlex'),
    NAvatar: passthrough('NAvatar'),
    NIcon: passthrough('NIcon'),
    NCheckbox: defineComponent({
      name: 'NCheckbox',
      props: {
        checked: {
          type: Boolean,
          default: false
        }
      },
      emits: ['update:checked'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            type: 'checkbox',
            checked: props.checked,
            onChange: () => emit('update:checked', !props.checked)
          })
      }
    }),
    NButton: defineComponent({
      name: 'NButton',
      props: {
        disabled: {
          type: Boolean,
          default: false
        }
      },
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              type: 'button',
              disabled: props.disabled,
              onClick: () => emit('click')
            },
            slots.default?.()
          )
      }
    })
  }
})

const mountComponent = () => mount(ChatMsgMultiChoose)

const getToolbarButtons = (wrapper: ReturnType<typeof mountComponent>) =>
  wrapper.findAll('button').filter((item) => !item.text())

const getButtonByText = (wrapper: ReturnType<typeof mountComponent>, text: string) => {
  const button = wrapper.findAll('button').find((item) => item.text().includes(text))
  if (!button) {
    throw new Error(`按钮不存在: ${text}`)
  }

  return button
}

describe('ChatMsgMultiChoose', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    chatStore = reactive({
      isMsgMultiChoose: true,
      msgMultiChooseMode: 'default',
      customForwardTask: null,
      sessionList: [createSession()],
      chatMessageList: [createMessage()],
      clearMsgCheck: vi.fn(),
      updateSession: vi.fn(),
      resetSessionSelection: vi.fn(),
      setMsgMultiChoose: vi.fn(),
      deleteMsg: vi.fn(),
      setCustomForwardTask: vi.fn(),
      updateSessionLastActiveTime: vi.fn()
    })

    groupStore = reactive({
      getUserInfo: vi.fn(() => ({ myName: 'Alice' })),
      getGroupDetailByRoomId: vi.fn(() => ({ memberNum: 3 }))
    })

    globalStore = reactive({
      currentSessionRoomId: '!source:example.com'
    })

    forwardRoomMessagesMock.mockResolvedValue([{ success: true }])
    sendStructuredMessageMock.mockResolvedValue(undefined)
    invokeWithErrorHandlerMock.mockResolvedValue(undefined)
    buildCustomTaskImageBodyMock.mockResolvedValue({
      url: 'mxc://image'
    })

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWriteTextMock }
    })
  })

  it('uses action feedback for empty delete selection and save-to-pc warning', async () => {
    chatStore.chatMessageList = []
    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { handleSaveToPc: () => Promise<void> }).handleSaveToPc()
    await flushPromises()
    ;(wrapper.vm as unknown as { handleDeleteClick: () => void }).handleDeleteClick()

    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.select_messages_first', 'warning')
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.select_delete_prompt', 'warning')
  })

  it('uses action feedback for missing room during batch delete', async () => {
    globalStore.currentSessionRoomId = ''
    const wrapper = mountComponent()

    await getToolbarButtons(wrapper)[4]!.trigger('click')
    await flushPromises()
    await getButtonByText(wrapper, 'message.multi_choose.delete_action').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.room_missing', 'error')
  })

  it('uses action feedback for batch delete success and failure', async () => {
    const wrapper = mountComponent()

    await getToolbarButtons(wrapper)[4]!.trigger('click')
    await flushPromises()
    await getButtonByText(wrapper, 'message.multi_choose.delete_action').trigger('click')
    await flushPromises()

    expect(invokeWithErrorHandlerMock).toHaveBeenCalledWith(
      TauriCommand.DELETE_MESSAGE,
      {
        messageId: 'msg-1',
        roomId: '!source:example.com'
      },
      {
        customErrorMessage: 'message.multi_choose.delete_failed_short',
        errorType: expect.anything()
      }
    )
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.delete_success', 'success')
    expect(chatStore.deleteMsg).toHaveBeenCalledWith('msg-1')
    expect(mittEmitMock).toHaveBeenCalledWith(MittEnum.UPDATE_SESSION_LAST_MSG, { roomId: '!source:example.com' })

    invokeWithErrorHandlerMock.mockRejectedValueOnce(new Error('delete failed'))
    const failedWrapper = mountComponent()

    await getToolbarButtons(failedWrapper)[4]!.trigger('click')
    await flushPromises()
    await getButtonByText(failedWrapper, 'message.multi_choose.delete_action').trigger('click')
    await flushPromises()

    expect(loggerErrorMock).toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.delete_failed_retry', 'error')
  })

  it('routes session checkbox changes through updateSession to keep shallowRef sessions reactive', async () => {
    const wrapper = mountComponent()

    await getToolbarButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    await wrapper.find('input[type="checkbox"]').setValue(true)

    expect(chatStore.updateSession).toHaveBeenCalledWith('!target:example.com', { isCheck: true })
  })

  it('removes a selected session through updateSession so the selection list refreshes', async () => {
    chatStore.sessionList[0].isCheck = true
    const wrapper = mountComponent()

    await getToolbarButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    await wrapper.find('button[aria-label="common.remove"]').trigger('click')

    expect(chatStore.updateSession).toHaveBeenCalledWith('!target:example.com', { isCheck: false })
  })

  it('uses action feedback for forward selection warning and success', async () => {
    const warningWrapper = mountComponent()

    await getToolbarButtons(warningWrapper)[0]!.trigger('click')
    await flushPromises()
    await getButtonByText(warningWrapper, 'message.multi_choose.send_button').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.select_session_hint', 'warning')

    chatStore.sessionList[0].isCheck = true
    const successWrapper = mountComponent()

    await getToolbarButtons(successWrapper)[0]!.trigger('click')
    await flushPromises()
    await getButtonByText(successWrapper, 'message.multi_choose.send_button').trigger('click')
    await flushPromises()

    expect(forwardRoomMessagesMock).toHaveBeenCalledWith('!source:example.com', ['msg-1'], ['!target:example.com'])
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.forward_success', 'success')
    expect(resetMultiChooseStateMock).toHaveBeenCalled()
  })

  it('uses action feedback for forward failure', async () => {
    chatStore.sessionList[0].isCheck = true
    forwardRoomMessagesMock.mockRejectedValueOnce(new Error('forward failed'))
    const wrapper = mountComponent()

    await getToolbarButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    await getButtonByText(wrapper, 'message.multi_choose.send_button').trigger('click')
    await flushPromises()

    expect(loggerErrorMock).toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('forward failed', 'error')
  })

  it('shows specific reason when all forwards fail with service error (D-21)', async () => {
    chatStore.sessionList[0].isCheck = true
    const reason = '无法转发加密消息到未加密房间：这会泄露明文内容。请先为目标房间开启加密。'
    forwardRoomMessagesMock.mockResolvedValueOnce([{ roomId: '!target:example.com', success: false, error: reason }])
    const wrapper = mountComponent()

    await getToolbarButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    await getButtonByText(wrapper, 'message.multi_choose.send_button').trigger('click')
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith(reason, 'error')
  })

  it('copies selected message text to clipboard and exits multi-select', async () => {
    const wrapper = mountComponent()
    // 复制按钮位于 save_to_pc 之后（索引 3）
    await getToolbarButtons(wrapper)[3]!.trigger('click')
    await flushPromises()

    expect(clipboardWriteTextMock).toHaveBeenCalledWith('Alice: hello')
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.copy_success', 'success')
    expect(chatStore.clearMsgCheck).toHaveBeenCalled()
    expect(chatStore.setMsgMultiChoose).toHaveBeenCalledWith(false)
  })

  it('shows warning when copying with no selection', async () => {
    chatStore.chatMessageList = []
    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { handleCopy: () => Promise<void> }).handleCopy()
    await flushPromises()

    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.select_copy_prompt', 'warning')
  })

  it('shows warning and skips dialog when saving to PC with no selection', async () => {
    chatStore.chatMessageList = []
    const wrapper = mountComponent()

    await (wrapper.vm as unknown as { handleSaveToPc: () => Promise<void> }).handleSaveToPc()
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.select_messages_first', 'warning')
    expect(saveDialogMock).not.toHaveBeenCalled()
    expect(writeTextFileMock).not.toHaveBeenCalled()
  })

  it('writes markdown file with sender, timestamp and content when saving as .md', async () => {
    const sendTime = 1700000000000
    chatStore.chatMessageList = [
      {
        isCheck: true,
        message: {
          id: 'msg-1',
          roomId: '!source:example.com',
          sendTime,
          type: MsgEnum.TEXT,
          body: { content: 'hello' }
        },
        fromUser: { uid: '@alice:example.com', username: 'Alice' }
      }
    ]
    saveDialogMock.mockResolvedValue('/path/messages-export.md')
    writeTextFileMock.mockResolvedValue(undefined)

    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleSaveToPc: () => Promise<void> }).handleSaveToPc()
    await flushPromises()

    const expectedTimestamp = dayjs(sendTime).format('YYYY-MM-DD HH:mm:ss')
    const expectedContent = `## Alice\n${expectedTimestamp}\n\nhello\n\n---\n`
    expect(saveDialogMock).toHaveBeenCalledWith({
      defaultPath: expect.stringMatching(/^messages-\d+\.md$/),
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] }
      ]
    })
    expect(writeTextFileMock).toHaveBeenCalledWith('/path/messages-export.md', expectedContent)
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.save_success', 'success')
  })

  it('writes txt file when saving as .txt', async () => {
    const sendTime = 1700000000000
    chatStore.chatMessageList = [
      {
        isCheck: true,
        message: {
          id: 'msg-1',
          roomId: '!source:example.com',
          sendTime,
          type: MsgEnum.TEXT,
          body: { content: 'hello' }
        },
        fromUser: { uid: '@alice:example.com', username: 'Alice' }
      }
    ]
    saveDialogMock.mockResolvedValue('/path/messages-export.txt')
    writeTextFileMock.mockResolvedValue(undefined)

    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleSaveToPc: () => Promise<void> }).handleSaveToPc()
    await flushPromises()

    const expectedTimestamp = dayjs(sendTime).format('YYYY-MM-DD HH:mm:ss')
    const expectedContent = `[${expectedTimestamp}] Alice: hello\n`
    expect(writeTextFileMock).toHaveBeenCalledWith('/path/messages-export.txt', expectedContent)
    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.save_success', 'success')
  })

  it('does not write file when user cancels save dialog', async () => {
    saveDialogMock.mockResolvedValue(null)

    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleSaveToPc: () => Promise<void> }).handleSaveToPc()
    await flushPromises()

    expect(writeTextFileMock).not.toHaveBeenCalled()
    expect(showFeedbackMock).not.toHaveBeenCalled()
  })

  it('shows error feedback when writeTextFile fails', async () => {
    saveDialogMock.mockResolvedValue('/path/messages-export.md')
    writeTextFileMock.mockRejectedValue(new Error('disk full'))

    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleSaveToPc: () => Promise<void> }).handleSaveToPc()
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('message.multi_choose.save_failed', 'error')
  })
})
