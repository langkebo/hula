import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

/**
 * K-50：冷启动直达 `/mobile/chatRoom/chatMain/:roomId` 深链时，窗口 client 与初始 sync
 * 尚未就绪，不能因为会话语料还没加载就立刻判定房间不存在并重定向到消息列表。
 */

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getSessionList: vi.fn(),
  switchSession: vi.fn(),
  ensureSessionReady: vi.fn(),
  waitSyncPrepared: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  showFeedback: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn()
}))

const session = {
  roomId: '!room:matrix.test',
  name: 'P1-C1-群聊',
  type: 2
}

const globalStore = {
  currentSession: ref<typeof session | null>(null),
  currentSessionRoomId: '!room:matrix.test'
}

const chatStore = {
  get sessionList() {
    return this._sessionList
  },
  _sessionList: [] as (typeof session)[],
  getSession: mocks.getSession,
  getSessionList: mocks.getSessionList,
  getLastMessageByRoomId: vi.fn(() => undefined),
  markSessionRead: vi.fn(),
  setMsgMultiChoose: vi.fn(),
  clearMsgCheck: vi.fn(),
  isMsgMultiChoose: false
}

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('pinia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pinia')>()
  const { toRef } = await import('vue')
  return {
    ...actual,
    storeToRefs: (store: Record<string, unknown>) => ({
      currentSession: toRef(store, 'currentSession')
    })
  }
})
vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: mocks.showFeedback })
}))
vi.mock('@/composables/common/useMitt', () => ({
  useMitt: { on: vi.fn(), off: vi.fn(), emit: vi.fn() }
}))
vi.mock('@/composables/common/useWindowSessionReady', () => ({
  useWindowSessionReady: () => ({ ensureSessionReady: mocks.ensureSessionReady })
}))
vi.mock('@/composables/encryption/useRoomEncryptionStatus', () => ({
  useRoomEncryptionStatus: () => ({ warnings: ref([]) })
}))
vi.mock('@/composables/useBurnEligibility', () => ({
  useBurnEligibility: () => ({ eligible: ref(false) })
}))
vi.mock('@/router', () => ({
  default: { replace: mocks.replace, push: mocks.push, currentRoute: { value: { name: 'mobileChatMain' } } }
}))
vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: { getUserId: () => '@me:matrix.test' }
}))
vi.mock('@/services/matrix/auth/SessionOrchestrator', () => ({
  sessionOrchestrator: { waitSyncPrepared: mocks.waitSyncPrepared }
}))
vi.mock('@/shared/composables/useChatSession', () => ({
  useChatSession: () => ({ switchSession: mocks.switchSession })
}))
vi.mock('@/stores/domains/chat/chat', () => ({ useChatStore: () => chatStore }))
vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({ userInfo: { uid: '@me:matrix.test' } })
}))
vi.mock('@/stores/domains/widget/global', () => ({ useGlobalStore: () => globalStore }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ warn: mocks.loggerWarn, info: mocks.loggerInfo, debug: vi.fn(), error: vi.fn() })
}))

const stub = vi.hoisted(() => ({ template: '<div><slot /></div>' }))
vi.mock('#/components/chat-room/MobileBatchToolbar.vue', () => ({ default: stub }))
vi.mock('#/components/chat-room/PrivateModeConfirmDialog.vue', () => ({ default: stub }))
vi.mock('#/components/message/MobileOutboxBar.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/chat-room/LocationShare.vue', () => ({ default: stub }))
vi.mock('#/views/chat-room/MobileForwardDialog.vue', () => ({ default: stub }))
vi.mock('@/components/encryption/RoomEncryptionBanner.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/components/rightBox/chatBox/ChatMain.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/mobile/components/chat-room/AutoFixHeightPage.vue', () => ({ default: stub }))
vi.mock('@/mobile/components/chat-room/HeaderBar.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/mobile/components/chat-room/FooterBar.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/mobile/components/message/MobileReactionPicker.vue', () => ({ default: { template: '<div />' } }))

import MobileChatMain from '../MobileChatMain.vue'

describe('MobileChatMain 路由选房 · K-50', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    chatStore._sessionList = []
    globalStore.currentSession.value = null
    mocks.getSession.mockReturnValue(undefined)
    mocks.getSessionList.mockResolvedValue(undefined)
    mocks.switchSession.mockResolvedValue(undefined)
    mocks.ensureSessionReady.mockResolvedValue('ready')
    mocks.waitSyncPrepared.mockResolvedValue(undefined)
  })

  it('冷启动直达深链：等待窗口会话与初始 sync 就绪并刷新列表后再进入房间，不误跳消息列表', async () => {
    let readyDeferred: ((state: string) => void) | undefined
    mocks.ensureSessionReady.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          readyDeferred = resolve
        })
    )
    mocks.getSessionList.mockImplementation(async () => {
      chatStore._sessionList = [session]
    })
    mocks.getSession.mockImplementation((roomId: string) =>
      roomId === session.roomId ? chatStore._sessionList.find((item) => item.roomId === roomId) : undefined
    )

    const wrapper = mount(MobileChatMain, {
      props: { roomId: session.roomId },
      global: {
        stubs: {
          AutoFixHeightPage: stub,
          HeaderBar: { template: '<div />' },
          ChatMain: { template: '<div />' },
          MobileOutboxBar: { template: '<div />' },
          RoomEncryptionBanner: { template: '<div />' },
          MobileBatchToolbar: stub,
          FooterBar: { template: '<div />' },
          MobileReactionPicker: { template: '<div />' },
          LocationShare: stub,
          MobileForwardDialog: stub,
          PrivateModeConfirmDialog: stub
        },
        directives: { clickable: {} }
      }
    })

    // 冷启动阶段：client/sync 尚未就绪，此时不应判定房间不存在
    await flushPromises()
    expect(mocks.ensureSessionReady).toHaveBeenCalledTimes(1)
    expect(mocks.replace).not.toHaveBeenCalled()

    readyDeferred?.('ready')
    await flushPromises()

    expect(mocks.waitSyncPrepared).toHaveBeenCalledWith(10_000)
    expect(mocks.getSessionList).toHaveBeenCalledWith(true)
    expect(mocks.switchSession).toHaveBeenCalledWith(session)
    expect(localStorage.getItem('tjg-mobile-last-chat-room')).toBe(session.roomId)
    expect(mocks.replace).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('会话已在 store 中时直接进入，不触发会话恢复流程', async () => {
    chatStore._sessionList = [session]
    mocks.getSession.mockReturnValue(session)

    const wrapper = mount(MobileChatMain, {
      props: { roomId: session.roomId },
      global: {
        stubs: {
          AutoFixHeightPage: stub,
          HeaderBar: { template: '<div />' },
          ChatMain: { template: '<div />' },
          MobileOutboxBar: { template: '<div />' },
          RoomEncryptionBanner: { template: '<div />' },
          MobileBatchToolbar: stub,
          FooterBar: { template: '<div />' },
          MobileReactionPicker: { template: '<div />' },
          LocationShare: stub,
          MobileForwardDialog: stub,
          PrivateModeConfirmDialog: stub
        },
        directives: { clickable: {} }
      }
    })

    await flushPromises()
    expect(mocks.switchSession).toHaveBeenCalledWith(session)
    expect(mocks.ensureSessionReady).not.toHaveBeenCalled()
    expect(localStorage.getItem('tjg-mobile-last-chat-room')).toBe(session.roomId)
    expect(mocks.replace).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('房间不存在回落消息列表时清除冷启动会话记忆', async () => {
    localStorage.setItem('tjg-mobile-last-chat-room', '!stale:matrix.test')
    mocks.ensureSessionReady.mockResolvedValue('not-ready')
    mocks.getSession.mockReturnValue(undefined)

    const wrapper = mount(MobileChatMain, {
      props: { roomId: '!stale:matrix.test' },
      global: {
        stubs: {
          AutoFixHeightPage: stub,
          HeaderBar: { template: '<div />' },
          ChatMain: { template: '<div />' },
          MobileOutboxBar: { template: '<div />' },
          RoomEncryptionBanner: { template: '<div />' },
          MobileBatchToolbar: stub,
          FooterBar: { template: '<div />' },
          MobileReactionPicker: { template: '<div />' },
          LocationShare: stub,
          MobileForwardDialog: stub,
          PrivateModeConfirmDialog: stub
        },
        directives: { clickable: {} }
      }
    })

    await flushPromises()
    expect(mocks.replace).toHaveBeenCalledWith('/mobile/message')
    expect(localStorage.getItem('tjg-mobile-last-chat-room')).toBeNull()
    wrapper.unmount()
  })
})
