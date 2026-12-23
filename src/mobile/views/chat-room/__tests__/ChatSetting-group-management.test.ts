import { createTestingPinia } from '@pinia/testing'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { groupStoreMock, announcementStoreMock, avatarMock, feedbackMock, state } = vi.hoisted(() => ({
  groupStoreMock: {
    isAdminOrLord: vi.fn(() => false),
    isCurrentLord: vi.fn(() => false),
    isAdmin: vi.fn(() => false),
    loadGroupInfo: vi.fn(),
    loadRoomMembers: vi.fn(),
    getUserListByRoomId: vi.fn(() => []),
    getUserInfo: vi.fn(),
    setRoomAvatar: vi.fn(),
    exitGroup: vi.fn()
  },
  announcementStoreMock: {
    announError: false,
    getGroupAnnouncementList: vi.fn()
  },
  avatarMock: {
    openAvatarCropper: vi.fn(),
    onSuccess: null as null | ((mxc: string) => Promise<void> | void)
  },
  feedbackMock: vi.fn(),
  state: { canManage: false }
}))

vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => groupStoreMock
}))

vi.mock('@/stores/domains/chat/announcement', () => ({
  useAnnouncementStore: () => announcementStoreMock
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: feedbackMock })
}))

vi.mock('@/composables/user/useAvatarUpload', async () => {
  const { ref } = await import('vue')
  return {
    useAvatarUpload: (options: { onSuccess?: (mxc: string) => Promise<void> | void }) => {
      avatarMock.onSuccess = options.onSuccess ?? null
      return {
        localImageUrl: ref(''),
        showCropper: ref(false),
        openAvatarCropper: avatarMock.openAvatarCropper,
        handleFileChange: vi.fn(),
        handleCrop: vi.fn()
      }
    }
  }
})

vi.mock('@/services/matrix/MatrixEventService', () => ({
  matrixEventService: { on: vi.fn(), off: vi.fn(), emit: vi.fn(), convertEventToMessage: vi.fn() }
}))

vi.mock('matrix-js-sdk', () => ({
  Direction: { Forward: 'f', Backward: 'b' },
  EventType: { Message: 'm.room.message' },
  PushRuleKind: {},
  Visibility: {},
  ClientEvent: {},
  RoomEvent: {},
  RoomStateEvent: {}
}))

vi.mock('@/composables/room/useRoomUpgradeFlow', () => ({
  useRoomUpgradeFlow: () => ({
    currentVersion: { value: '10' },
    availableVersions: { value: [] },
    targetVersion: { value: null },
    loading: { value: false },
    upgrading: { value: false },
    errorMessage: { value: null },
    canUpgrade: { value: false },
    hasVersions: { value: false },
    newerVersions: { value: [] },
    load: vi.fn(),
    upgrade: vi.fn(),
    resolveTargetVersion: vi.fn()
  })
}))

vi.mock('#/views/chat-room/MobileRoomUpgradeDialog.vue', () => ({
  default: { name: 'MobileRoomUpgradeDialog', template: '<div />', props: ['visible', 'roomId', 'canUpgrade'] }
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: { getCurrent: () => ({ label: 'home' }) }
}))

vi.mock('@tauri-apps/plugin-log', () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }))

vi.mock('@/router', () => ({ default: { currentRoute: { value: { name: '/message' } }, push: vi.fn() } }))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

import ChatSetting from '@/mobile/views/chat-room/ChatSetting.vue'

const mountOptions = () => ({
  global: {
    plugins: [
      createTestingPinia({
        createSpy: vi.fn,
        initialState: {
          global: { currentSessionRoomId: 'room-1' },
          session: {
            sessionList: [{ roomId: 'room-1', name: 'Test Group', type: 1, unreadCount: 0, activeTime: 0 }]
          }
        }
      })
    ],
    stubs: {
      AutoFixHeightPage: { template: '<div><slot name="header" /><slot name="container" /></div>' },
      HeaderBar: true,
      ChatSettingMemberSection: true,
      ChatSettingToggles: true,
      ChatSettingRoomInfo: {
        props: ['canEdit'],
        template: '<div data-testid="room-info" :data-can-edit="String(canEdit)" />'
      },
      'van-cell-group': true,
      'van-cell': true,
      'van-field': true,
      'van-switch': true,
      'van-button': true,
      'van-tag': true,
      'van-dialog': true,
      'van-loading': true,
      'van-popup': true,
      AvatarCropper: true
    }
  }
})

describe('ChatSetting 群管理入口与群头像', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.canManage = false
    groupStoreMock.isAdminOrLord.mockImplementation(() => state.canManage)
    groupStoreMock.loadGroupInfo.mockResolvedValue({ name: 'Test Group', avatar: 'mxc://old' })
    groupStoreMock.loadRoomMembers.mockResolvedValue(undefined)
    groupStoreMock.setRoomAvatar.mockResolvedValue(true)
    announcementStoreMock.announError = false
    announcementStoreMock.getGroupAnnouncementList.mockResolvedValue({ records: [], total: 0 })
  })

  it('非管理员点击群头像不打开选择器并提示无权限，资料不可编辑', async () => {
    const wrapper = mount(ChatSetting, mountOptions())
    await flushPromises()

    expect(wrapper.find('[data-testid="room-info"]').attributes('data-can-edit')).toBe('false')
    await wrapper.find('[data-testid="chat-setting-group-avatar"]').trigger('click')
    expect(avatarMock.openAvatarCropper).not.toHaveBeenCalled()
    expect(feedbackMock).toHaveBeenCalledWith('mobile_chat_setting.group_manage_no_permission', 'warning')
  })

  it('管理员上传群头像成功后立即调用 setRoomAvatar 并提示成功', async () => {
    state.canManage = true
    const wrapper = mount(ChatSetting, mountOptions())
    await flushPromises()

    expect(wrapper.find('[data-testid="room-info"]').attributes('data-can-edit')).toBe('true')
    await wrapper.find('[data-testid="chat-setting-group-avatar"]').trigger('click')
    expect(avatarMock.openAvatarCropper).toHaveBeenCalled()

    await avatarMock.onSuccess!('mxc://new')
    await flushPromises()
    expect(groupStoreMock.setRoomAvatar).toHaveBeenCalledWith('room-1', 'mxc://new')
    expect(feedbackMock).toHaveBeenCalledWith('mobile_chat_setting.group_avatar_updated', 'success')
  })

  it('群头像保存失败时提示失败', async () => {
    state.canManage = true
    groupStoreMock.setRoomAvatar.mockResolvedValue(false)
    mount(ChatSetting, mountOptions())
    await flushPromises()

    await avatarMock.onSuccess!('mxc://new')
    await flushPromises()
    expect(feedbackMock).toHaveBeenCalledWith('mobile_chat_setting.setting_failed', 'error')
  })
})
