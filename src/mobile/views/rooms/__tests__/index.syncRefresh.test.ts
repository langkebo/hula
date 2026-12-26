import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import RoomsPage from '../index.vue'

/**
 * 移动端房间列表：同步层把新房间（例如新收到的邀请）写入 room store 后，
 * 页面必须自动重新拉取并展示，而不是停留在挂载时的旧快照。
 *
 * 回归背景：房间页是 keep-alive 页面，挂载后不再重跑 fetchRooms，
 * 新邀请虽然已进入 SDK / room store，但列表 DOM 一直不更新。
 */

const { getRoomsMock, roomStoreState } = vi.hoisted(() => ({
  getRoomsMock: vi.fn(),
  roomStoreState: {
    addRoom: (_roomId: string) => {},
    reset: () => {}
  }
}))

vi.mock('@/stores/domains/chat/room', async () => {
  const { computed: computedFn, reactive, shallowRef: shallowRefFn } = await import('vue')
  const rooms = shallowRefFn<Map<string, { roomId: string }>>(new Map())
  roomStoreState.addRoom = (roomId: string) => {
    const next = new Map(rooms.value)
    next.set(roomId, { roomId })
    rooms.value = next
  }
  roomStoreState.reset = () => {
    rooms.value = new Map()
  }
  const store = reactive({
    roomList: computedFn(() => Array.from(rooms.value.values()))
  })
  return {
    useRoomStore: () => store
  }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}))

vi.mock('vant', () => ({
  showConfirmDialog: vi.fn(),
  showToast: vi.fn()
}))

vi.mock('@/mobile/composables/useMobileErrorText', () => ({
  useMobileErrorText: () => ({ resolve: (error: unknown) => String(error) })
}))

vi.mock('@/composables/common/useWindowSessionReady', () => ({
  useWindowSessionReady: () => ({ ensureSessionReady: vi.fn().mockResolvedValue('ready') })
}))

vi.mock('@/services/matrix/MatrixSearchService', () => ({
  matrixSearchService: { searchPublicRooms: vi.fn().mockResolvedValue([]) }
}))

vi.mock('@/services/matrix/room/CreationService', () => ({
  matrixRoomCreationService: { createRoom: vi.fn().mockResolvedValue(undefined) }
}))

vi.mock('@/services/matrix/room/MembershipService', () => ({
  matrixRoomMembershipService: {
    joinRoom: vi.fn().mockResolvedValue(undefined),
    leaveRoom: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomQueryFacade: {
    getRooms: getRoomsMock
  }
}))

vi.mock('@/stores/domains/chat/chat/session', () => ({
  useSessionStore: () => ({ sessionList: [], sessionMap: {} })
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({ isMe: () => false })
}))

function createFakeRoom(roomId: string, name: string, membership = 'join') {
  return {
    roomId,
    name,
    getJoinedMembers: () => [],
    getMxcAvatarUrl: () => '',
    getJoinedMemberCount: () => 2,
    getJoinRule: () => 'invite',
    currentState: { getStateEvents: () => null },
    getCreator: () => '@owner:matrix.test',
    getMyMembership: () => membership
  }
}

const SmartVirtualListStub = defineComponent({
  name: 'SmartVirtualList',
  props: { items: { type: Array, default: () => [] } },
  template: `<div class="stub-room-list"><div v-for="item in items" :key="item.roomId" class="stub-room-item">{{ item.roomId }}|{{ item.name }}</div></div>`
})

const PassThroughStateStub = defineComponent({
  name: 'MobileAsyncState',
  props: ['state', 'errorText', 'emptyText', 'testId', 'minHeight'],
  emits: ['retry'],
  template: '<div class="stub-async-state"><slot /><slot name="empty" /></div>'
})

let mountedWrappers: Array<{ unmount: () => void }> = []

const mountPage = () => {
  const wrapper = mount(RoomsPage, {
    global: {
      stubs: {
        NavBar: true,
        RoomListCard: true,
        MobileAsyncState: PassThroughStateStub,
        SmartVirtualList: SmartVirtualListStub,
        'van-icon': true,
        'van-search': true,
        'van-pull-refresh': { template: '<div class="stub-pull-refresh"><slot /></div>' },
        'van-empty': true,
        'van-button': true,
        'van-action-sheet': true,
        'van-dialog': true,
        'van-field': true,
        'van-loading': true
      }
    }
  })
  mountedWrappers.push(wrapper)
  return wrapper
}

describe('移动端房间列表自动刷新', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    roomStoreState.reset()
  })

  afterEach(() => {
    for (const wrapper of mountedWrappers) {
      wrapper.unmount()
    }
    mountedWrappers = []
  })

  it('room store 新增房间后自动重新拉取并展示新邀请', async () => {
    const joinedRoom = createFakeRoom('!joined:matrix.test', '已加入房间', 'join')
    const inviteRoom = createFakeRoom('!invite:matrix.test', '新收到的邀请', 'invite')
    getRoomsMock.mockResolvedValueOnce([joinedRoom]).mockResolvedValue([joinedRoom, inviteRoom])

    const wrapper = mountPage()
    await flushPromises()

    expect(getRoomsMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.stub-room-list').text()).not.toContain('!invite:matrix.test')

    roomStoreState.addRoom('!invite:matrix.test')

    await vi.waitFor(() => {
      expect(getRoomsMock).toHaveBeenCalledTimes(2)
    })
    await flushPromises()

    expect(wrapper.find('.stub-room-list').text()).toContain('!invite:matrix.test|新收到的邀请')
  })

  it('room store 房间集合未变化时不重复请求', async () => {
    const joinedRoom = createFakeRoom('!joined:matrix.test', '已加入房间', 'join')
    getRoomsMock.mockResolvedValue([joinedRoom])
    // 模拟挂载前 store 已有该房间：后续重复写入同一房间 ID 不改变集合签名
    roomStoreState.addRoom('!joined:matrix.test')

    const wrapper = mountPage()
    await flushPromises()
    expect(getRoomsMock).toHaveBeenCalledTimes(1)

    // 重复写入同一个房间 ID：集合签名不变，不应触发额外请求
    roomStoreState.addRoom('!joined:matrix.test')
    await new Promise((resolve) => setTimeout(resolve, 350))

    expect(getRoomsMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
