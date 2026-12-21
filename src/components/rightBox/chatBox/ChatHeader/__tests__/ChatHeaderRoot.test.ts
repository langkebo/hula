import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CallTypeEnum, OnlineEnum, RoomTypeEnum } from '@/enums'
import { matrixRoomQueryFacade } from '@/services/matrix/room/RoomFacade'
import { useSessionStore } from '@/stores/domains/chat/chat'
import { type MatrixRoomMember, useGroupStore } from '@/stores/domains/chat/group'
import { useGlobalStore } from '@/stores/domains/widget/global'
import ChatHeaderRoot from '../ChatHeaderRoot.vue'

const { startRtcCallMock } = vi.hoisted(() => ({
  startRtcCallMock: vi.fn().mockResolvedValue(undefined)
}))

/**
 * `ChatHeaderRoot.vue` 在 setup 里 `useDialog()`，而 naive-ui 的 `useDialog`
 * 要求祖先链上存在 `<n-dialog-provider>`，否则抛
 * `[naive/use-dialog]: No outer <n-dialog-provider /> founded`。
 * 本用例只关心通话按钮接线，不适合为了一个 dialog 去搭整棵 provider 树，
 * 故按仓库既有惯例（见 `CreateRoomPane.test.ts` / `AccountSettings.test.ts`）
 * 局部替换 `useDialog`，其余 naive-ui 导出保持真实。
 */
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  return {
    ...actual,
    useDialog: () => ({
      warning: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      success: vi.fn(),
      create: vi.fn()
    })
  }
})

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({
    startRtcCall: startRtcCallMock
  })
}))

describe('ChatHeaderRoot 通话按钮接线 (#5)', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    vi.clearAllMocks()
    pinia = createPinia()
    setActivePinia(pinia)
    useGlobalStore(pinia).currentSessionRoomId = '!room:example.com'
  })

  const mountComponent = () =>
    mount(ChatHeaderRoot, {
      global: {
        plugins: [pinia],
        stubs: {
          ChatHeaderInfo: true,
          ChatHeaderToolbar: true,
          ChatHeaderSidebar: true,
          'n-modal': true
        }
      }
    })

  it('语音通话按钮接 startRtcCall(AUDIO)', async () => {
    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleStartVoiceCall: () => Promise<void> }).handleStartVoiceCall()

    expect(startRtcCallMock).toHaveBeenCalledTimes(1)
    expect(startRtcCallMock).toHaveBeenCalledWith(CallTypeEnum.AUDIO)
  })

  it('视频通话按钮接 startRtcCall(VIDEO)', async () => {
    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleStartVideoCall: () => Promise<void> }).handleStartVideoCall()

    expect(startRtcCallMock).toHaveBeenCalledTimes(1)
    expect(startRtcCallMock).toHaveBeenCalledWith(CallTypeEnum.VIDEO)
  })

  it('缺少会话房间时静默返回，不发起通话', async () => {
    useGlobalStore(pinia).currentSessionRoomId = ''

    const wrapper = mountComponent()
    await (wrapper.vm as unknown as { handleStartVideoCall: () => Promise<void> }).handleStartVideoCall()

    expect(startRtcCallMock).not.toHaveBeenCalled()
  })

  it('成员总数读取失败时不落成 0，回落到已加载成员列表长度', async () => {
    const makeMember = (userId: string): MatrixRoomMember => ({
      userId,
      displayName: userId,
      avatarUrl: null,
      membership: 'join',
      powerLevel: 0,
      isModerator: false,
      isCreator: false,
      name: userId,
      uid: userId,
      account: userId,
      avatar: '',
      activeStatus: OnlineEnum.OFFLINE,
      roleId: 0,
      lastOptTime: 0
    })
    const groupStore = useGroupStore(pinia)
    groupStore.membersMap['!room:example.com'] = [makeMember('@alice:example.com'), makeMember('@bob:example.com')]

    const getCountSpy = vi
      .spyOn(matrixRoomQueryFacade, 'getJoinedMemberCount')
      .mockRejectedValueOnce(new Error('server error'))

    const wrapper = mountComponent()
    await flushPromises()

    expect(getCountSpy).toHaveBeenCalledWith('!room:example.com')
    const vm = wrapper.vm as unknown as { joinedMemberCount: number | null; memberCount: number }
    expect(vm.joinedMemberCount).toBeNull()
    expect(vm.memberCount).toBe(2)
  })
})

describe('ChatHeaderRoot 用户级验证盾 userId 透传', () => {
  let pinia: ReturnType<typeof createPinia>

  const ChatHeaderInfoStub = {
    name: 'ChatHeaderInfo',
    props: ['userId'],
    template: '<div class="header-info-stub" :data-user-id="userId"></div>'
  }

  beforeEach(() => {
    vi.clearAllMocks()
    pinia = createPinia()
    setActivePinia(pinia)
    useGlobalStore(pinia).currentSessionRoomId = '!room:example.com'
  })

  const mountComponent = () =>
    mount(ChatHeaderRoot, {
      global: {
        plugins: [pinia],
        stubs: {
          ChatHeaderInfo: ChatHeaderInfoStub,
          ChatHeaderToolbar: true,
          ChatHeaderSidebar: true,
          'n-modal': true
        }
      }
    })

  it('单聊时把对端 detailId 作为 userId 传给头部信息', () => {
    useSessionStore(pinia).sessionList = [
      {
        roomId: '!room:example.com',
        name: 'Alice',
        type: RoomTypeEnum.SINGLE,
        unreadCount: 0,
        activeTime: 0,
        detailId: '@alice:example.com'
      }
    ]

    const wrapper = mountComponent()
    const stub = wrapper.find('.header-info-stub')
    expect(stub.exists()).toBe(true)
    expect(stub.attributes('data-user-id')).toBe('@alice:example.com')
  })

  it('群聊时不传 userId，避免查询用户级验证状态', () => {
    useSessionStore(pinia).sessionList = [
      {
        roomId: '!room:example.com',
        name: 'Test Group',
        type: RoomTypeEnum.GROUP,
        unreadCount: 0,
        activeTime: 0,
        detailId: '@alice:example.com'
      }
    ]

    const wrapper = mountComponent()
    expect(wrapper.find('.header-info-stub').attributes('data-user-id')).toBeUndefined()
  })
})
