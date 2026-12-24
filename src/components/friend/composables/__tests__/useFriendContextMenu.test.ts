import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { CallTypeEnum, OnlineEnum, RoomTypeEnum } from '@/enums'
import type { MatrixContact } from '@/stores/domains/chat/contacts'

const {
  contactStoreMock,
  showFeedbackMock,
  addSpecialFriendMock,
  getFriendDmRoomMock,
  createFriendDmRoomMock,
  getRoomMock,
  openMsgSessionByRoomIdMock,
  contextMenuShowMock,
  openMsgSessionMock,
  startRtcCallMock
} = vi.hoisted(() => ({
  contactStoreMock: {
    contactsList: [] as MatrixContact[],
    isLoading: false,
    requestFriendsList: [] as Array<Record<string, unknown>>,
    incomingRequestsCount: 0,
    lastFriendError: null as { message: string } | null,
    startDirectRoom: vi.fn().mockResolvedValue('@new-room:example.com'),
    removeFromContacts: vi.fn().mockResolvedValue(undefined),
    setFriendStatus: vi.fn().mockResolvedValue(undefined),
    setFriendNote: vi.fn().mockResolvedValue(undefined),
    setFriendDisplayName: vi.fn().mockResolvedValue(undefined)
  },
  showFeedbackMock: vi.fn(),
  addSpecialFriendMock: vi.fn(),
  getFriendDmRoomMock: vi.fn(),
  createFriendDmRoomMock: vi.fn(),
  getRoomMock: vi.fn(),
  openMsgSessionByRoomIdMock: vi.fn(),
  contextMenuShowMock: vi.fn(),
  openMsgSessionMock: vi.fn().mockResolvedValue(undefined),
  startRtcCallMock: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/stores/domains/chat/contacts', () => ({
  useContactStore: () => contactStoreMock
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: showFeedbackMock
  })
}))

vi.mock('@/services/matrix/friends/MatrixFriendService', () => ({
  matrixFriendService: {
    getFriendDmRoom: getFriendDmRoomMock,
    createFriendDmRoom: createFriendDmRoomMock
  }
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getRoom: getRoomMock,
    getClient: () => null
  }
}))

vi.mock('@/services/matrix/friends/MatrixSpecialFriendService', () => ({
  matrixSpecialFriendService: {
    addSpecialFriend: addSpecialFriendMock
  }
}))

vi.mock('@/composables/chat/openMsgSession', () => ({
  openMsgSessionByRoomId: openMsgSessionByRoomIdMock,
  openMsgSession: openMsgSessionMock
}))

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({ startRtcCall: startRtcCallMock })
}))

import { useFriendContextMenu } from '../useFriendContextMenu'

const makeFriend = (overrides: Partial<MatrixContact> = {}): MatrixContact => ({
  userId: '@alice:example.com',
  displayName: 'Alice',
  avatarUrl: null,
  account: 'alice',
  activeStatus: OnlineEnum.ONLINE,
  remark: '',
  lastOptTime: 0,
  hideMyPosts: false,
  hideTheirPosts: false,
  friendStatus: 'normal',
  ...overrides
})

const setupMenu = (options: { onCreateDm?: (friend: MatrixContact) => void } = {}) => {
  const contextMenuRef = ref<{ show: (event: MouseEvent) => void } | undefined>({
    show: contextMenuShowMock
  })
  const menu = useFriendContextMenu({ contextMenuRef, ...options })
  return { menu, contextMenuRef }
}

describe('useFriendContextMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getFriendDmRoomMock.mockResolvedValue({ room_id: '', exists: false })
    getRoomMock.mockReturnValue(null)
    contactStoreMock.startDirectRoom.mockResolvedValue('@new-room:example.com')
    // 默认：服务端端点不可用 → 各用例覆盖的是「回落」路径
    createFriendDmRoomMock.mockResolvedValue(null)
  })

  describe('contextMenuItems', () => {
    it('returns expected menu items with i18n labels', () => {
      const { menu } = setupMenu()
      const labels = menu.contextMenuItems.value.map((item) => item.label)

      expect(labels).toContain('friend.context.send_message')
      expect(labels).toContain('friend.context.voice_call')
      expect(labels).toContain('friend.context.video_call')
      // 「加密聊天」假私密入口已移除：私密是「新建私聊」对话框里的创建前开关
      expect(labels).not.toContain('friend.context.encrypted_chat')
      expect(labels).toContain('friend.context.secret_chat')
      expect(labels).toContain('friend.context.set_note')
      expect(labels).toContain('friend.context.set_display_name')
      expect(labels).toContain('friend.context.set_favorite')
      expect(labels).toContain('friend.context.set_normal')
      expect(labels).toContain('friend.context.set_blocked')
      expect(labels).toContain('friend.context.remove')
      // 3 dividers
      expect(labels.filter((l) => l === 'divider')).toHaveLength(3)
    })
  })

  describe('handleContextMenu', () => {
    it('prevents default, sets selectedFriend, and shows the menu', () => {
      const { menu } = setupMenu()
      const event = { preventDefault: vi.fn() } as unknown as MouseEvent
      const friend = makeFriend()

      menu.handleContextMenu(event, friend)

      expect(event.preventDefault).toHaveBeenCalled()
      expect(menu.selectedFriend.value?.userId).toBe(friend.userId)
      expect(contextMenuShowMock).toHaveBeenCalledWith(event)
    })
  })

  describe('performSendMessage', () => {
    it('opens existing DM room when getFriendDmRoom returns a room_id and current user is joined', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '@existing-dm:example.com', exists: true })
      getRoomMock.mockReturnValue({ getMyMembership: () => 'join' })
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.performSendMessage(friend)

      expect(getFriendDmRoomMock).toHaveBeenCalledWith(friend.userId)
      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@existing-dm:example.com')
      expect(contactStoreMock.startDirectRoom).not.toHaveBeenCalled()
    })

    it('falls back to startDirectRoom when the backend room is not a joined room', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '@stale-dm:example.com', exists: true })
      getRoomMock.mockReturnValue({ getMyMembership: () => 'leave' })
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.performSendMessage(friend)

      expect(getFriendDmRoomMock).toHaveBeenCalledWith(friend.userId)
      expect(openMsgSessionByRoomIdMock).not.toHaveBeenCalledWith('@stale-dm:example.com')
      expect(contactStoreMock.startDirectRoom).toHaveBeenCalledWith(friend.userId, false)
      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@new-room:example.com')
    })

    it('falls back to startDirectRoom when the backend room is not locally synced', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '@unsynced-dm:example.com', exists: true })
      getRoomMock.mockReturnValue(null)
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.performSendMessage(friend)

      expect(contactStoreMock.startDirectRoom).toHaveBeenCalledWith(friend.userId, false)
      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@new-room:example.com')
    })

    // B-2：服务端端点可用时必须优先走服务端 —— 只有它会让服务端写
    // m.room.encryption（B-1）与 Megolm 轮换参数（B-6）。
    it('creates the DM through the server endpoint and opens it', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '', exists: false })
      createFriendDmRoomMock.mockResolvedValue('@server-dm:example.com')
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.performSendMessage(friend)

      // 普通「发消息」不是私密会话：必须显式 false
      // （createPrivateDm 的默认参数是 true，漏传就会误打私密标记）
      expect(createFriendDmRoomMock).toHaveBeenCalledWith(friend.userId, { isPrivate: false })
      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@server-dm:example.com')
      expect(contactStoreMock.startDirectRoom).not.toHaveBeenCalled()
    })

    // 服务端返回了房间但本地尚未 joined（邀请态）：仍应打开它，由打开流程完成 join。
    it('opens a server-created room even when it is not joined locally yet', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '', exists: false })
      getRoomMock.mockReturnValue(null)
      createFriendDmRoomMock.mockResolvedValue('@pending-dm:example.com')
      const { menu } = setupMenu()

      await menu.performSendMessage(makeFriend())

      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@pending-dm:example.com')
      expect(contactStoreMock.startDirectRoom).not.toHaveBeenCalled()
    })

    it('creates a new DM room when no existing room_id', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '', exists: false })
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.performSendMessage(friend)

      expect(getFriendDmRoomMock).toHaveBeenCalledWith(friend.userId)
      expect(contactStoreMock.startDirectRoom).toHaveBeenCalledWith(friend.userId, false)
      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@new-room:example.com')
    })
  })

  describe('performRemoveFriend', () => {
    it('calls removeFromContacts with the userId', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend({ userId: '@bob:example.com' })

      await menu.performRemoveFriend(friend)

      expect(contactStoreMock.removeFromContacts).toHaveBeenCalledWith('@bob:example.com')
    })
  })

  describe('handleSendMessage / handleRemoveFriend', () => {
    it('handleSendMessage initiates the DM room flow (delegates to performSendMessage)', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '', exists: false })
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.handleSendMessage(friend)

      expect(getFriendDmRoomMock).toHaveBeenCalledWith(friend.userId)
      expect(contactStoreMock.startDirectRoom).toHaveBeenCalledWith(friend.userId, false)
    })

    it('handleRemoveFriend calls removeFromContacts (delegates to performRemoveFriend)', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend({ userId: '@carol:example.com' })

      await menu.handleRemoveFriend(friend)

      expect(contactStoreMock.removeFromContacts).toHaveBeenCalledWith('@carol:example.com')
    })
  })

  describe('handleSetSecretFriend', () => {
    it('shows success feedback on success', async () => {
      addSpecialFriendMock.mockResolvedValue(undefined)
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.handleSetSecretFriend(friend)

      expect(addSpecialFriendMock).toHaveBeenCalledWith(friend.userId)
      expect(showFeedbackMock).toHaveBeenCalledWith('friend.secret_chat.success', 'success')
    })

    it('shows error feedback on failure', async () => {
      addSpecialFriendMock.mockRejectedValue(new Error('secret friend failed'))
      const { menu } = setupMenu()
      const friend = makeFriend()

      await menu.handleSetSecretFriend(friend)

      expect(showFeedbackMock).toHaveBeenCalledWith('Error: secret friend failed', 'error')
    })
  })

  describe('handleContextMenuSelect', () => {
    it('returns early when no friend is selected', async () => {
      const { menu } = setupMenu()
      // selectedFriend is null initially
      await menu.handleContextMenuSelect({ label: 'friend.context.send_message' })
      expect(getFriendDmRoomMock).not.toHaveBeenCalled()
    })

    it('dispatches send_message to performSendMessage', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.send_message' })

      expect(getFriendDmRoomMock).toHaveBeenCalledWith(friend.userId)
      // selectedFriend is cleared after dispatch
      expect(menu.selectedFriend.value).toBeNull()
    })

    it('dispatches remove to performRemoveFriend', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.remove' })

      expect(contactStoreMock.removeFromContacts).toHaveBeenCalledWith(friend.userId)
      expect(menu.selectedFriend.value).toBeNull()
    })

    it('dispatches set_favorite to setFriendStatus("favorite")', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.set_favorite' })

      expect(contactStoreMock.setFriendStatus).toHaveBeenCalledWith(friend.userId, 'favorite')
    })

    it('dispatches set_normal to setFriendStatus("accepted")', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.set_normal' })

      expect(contactStoreMock.setFriendStatus).toHaveBeenCalledWith(friend.userId, 'accepted')
    })

    it('dispatches set_blocked to setFriendStatus("blocked")', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.set_blocked' })

      expect(contactStoreMock.setFriendStatus).toHaveBeenCalledWith(friend.userId, 'blocked')
    })

    it('已屏蔽好友菜单显示解除屏蔽并派发 setFriendStatus("accepted")', async () => {
      const { menu } = setupMenu()
      const friend = { ...makeFriend(), friendStatus: 'blocked' as const }
      menu.selectedFriend.value = friend

      const labels = menu.contextMenuItems.value.map((item) => item.label)
      expect(labels).toContain('friend.context.unblock')
      expect(labels).not.toContain('friend.context.set_blocked')

      await menu.handleContextMenuSelect({ label: 'friend.context.unblock' })

      expect(contactStoreMock.setFriendStatus).toHaveBeenCalledWith(friend.userId, 'accepted')
    })

    it('opens the create-dm dialog instead of creating a room when no joined DM exists', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '', exists: false })
      const onCreateDm = vi.fn()
      const { menu } = setupMenu({ onCreateDm })
      const friend = makeFriend()

      await menu.performSendMessage(friend)

      // 加密与私密统一在「新建私聊」对话框里创建前确认
      expect(onCreateDm).toHaveBeenCalledWith(friend)
      expect(createFriendDmRoomMock).not.toHaveBeenCalled()
      expect(contactStoreMock.startDirectRoom).not.toHaveBeenCalled()
    })

    it('still opens an existing joined DM directly even when onCreateDm is provided', async () => {
      getFriendDmRoomMock.mockResolvedValue({ room_id: '@existing-dm:example.com', exists: true })
      getRoomMock.mockReturnValue({ getMyMembership: () => 'join' })
      const onCreateDm = vi.fn()
      const { menu } = setupMenu({ onCreateDm })

      await menu.performSendMessage(makeFriend())

      expect(openMsgSessionByRoomIdMock).toHaveBeenCalledWith('@existing-dm:example.com')
      expect(onCreateDm).not.toHaveBeenCalled()
    })

    it('dispatches voice_call to open session then startRtcCall(AUDIO)', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.voice_call' })

      expect(openMsgSessionMock).toHaveBeenCalledWith(friend.userId, RoomTypeEnum.SINGLE)
      expect(startRtcCallMock).toHaveBeenCalledWith(CallTypeEnum.AUDIO)
    })

    it('dispatches video_call to open session then startRtcCall(VIDEO)', async () => {
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.video_call' })

      expect(openMsgSessionMock).toHaveBeenCalledWith(friend.userId, RoomTypeEnum.SINGLE)
      expect(startRtcCallMock).toHaveBeenCalledWith(CallTypeEnum.VIDEO)
    })

    it('dispatches secret_chat to handleSetSecretFriend', async () => {
      addSpecialFriendMock.mockResolvedValue(undefined)
      const { menu } = setupMenu()
      const friend = makeFriend()
      menu.selectedFriend.value = friend

      await menu.handleContextMenuSelect({ label: 'friend.context.secret_chat' })

      expect(addSpecialFriendMock).toHaveBeenCalledWith(friend.userId)
      expect(showFeedbackMock).toHaveBeenCalledWith('friend.secret_chat.success', 'success')
    })
  })
})
