import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'

/**
 * K-38：房间隐私门禁必须与服务端阅后即焚准入同口径（互为好友，而非 dm_room_id），
 * 并在私密标记 / 加密 / 成员变化后自动重算，不能一直沿用进入房间时的旧结论。
 */

const state = vi.hoisted(() => ({
  roomId: '!room:test',
  peer: '@peer:test' as string | null,
  memberCount: 2,
  privacy: { is_private: true } as { is_private: boolean } | null,
  encrypted: true,
  mutual: true,
  stateHandler: null as ((event: unknown) => void) | null,
  getRoomPrivacy: vi.fn(),
  isRoomEncrypted: vi.fn(),
  getAntiScreenshot: vi.fn(),
  isMutualFriend: vi.fn()
}))

vi.mock('@/services/matrix/sdk', () => ({
  RoomStateEvent: { Events: 'RoomState.events' }
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getUserId: () => '@me:test',
    getClient: () => ({
      getRoom: () => ({ getJoinedMemberCount: () => state.memberCount }),
      on: (_event: string, handler: (event: unknown) => void) => {
        state.stateHandler = handler
      },
      off: () => undefined
    })
  }
}))

vi.mock('@/services/matrix/crypto/MatrixCryptoService', () => ({
  matrixCryptoService: {
    isRoomEncrypted: (...args: unknown[]) => state.isRoomEncrypted(...args)
  }
}))

vi.mock('@/services/matrix/friends/MatrixFriendService', () => ({
  matrixFriendService: {
    isMutualFriend: (...args: unknown[]) => state.isMutualFriend(...args)
  }
}))

vi.mock('@/services/matrix/privateChat/privateRoomRegistry', () => ({
  isPrivateRoom: () => true,
  syncPrivateRoomProjection: vi.fn()
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomActionFacade: { setRoomPrivacy: vi.fn() },
  matrixRoomReadFacade: {
    getRoomPrivacy: (...args: unknown[]) => state.getRoomPrivacy(...args),
    getAntiScreenshot: (...args: unknown[]) => state.getAntiScreenshot(...args)
  }
}))

vi.mock('@/services/matrix/room/roomTypeUtils', () => ({
  findDmCounterpart: () => state.peer
}))

const { useRoomPrivacy } = await import('../useRoomPrivacy')

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('useRoomPrivacy（K-38 准入状态）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    state.peer = '@peer:test'
    state.memberCount = 2
    state.privacy = { is_private: true }
    state.encrypted = true
    state.mutual = true
    state.stateHandler = null
    state.getRoomPrivacy = vi.fn(async () => state.privacy)
    state.isRoomEncrypted = vi.fn(async () => state.encrypted)
    state.getAntiScreenshot = vi.fn(async () => ({ enabled: false }))
    state.isMutualFriend = vi.fn(async () => state.mutual)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('用互为好友（are_friends）判定，而不是好友记录的 dm_room_id', async () => {
    const scope = effectScope()
    const privacy = scope.run(() => useRoomPrivacy(state.roomId))!
    await flush()

    expect(state.isMutualFriend).toHaveBeenCalledWith('@peer:test')
    expect(privacy.isMutualFriend.value).toBe(true)
    scope.stop()
  })

  it('房间私密 / 加密 / 成员状态事件到达后自动重算', async () => {
    const scope = effectScope()
    const privacy = scope.run(() => useRoomPrivacy(state.roomId))!
    await flush()
    const callsAfterMount = state.getRoomPrivacy.mock.calls.length

    state.mutual = false
    state.stateHandler?.({ getRoomId: () => state.roomId, getType: () => 'com.hula.privacy' })
    await vi.advanceTimersByTimeAsync(320)
    await flush()

    expect(state.getRoomPrivacy.mock.calls.length).toBeGreaterThan(callsAfterMount)
    expect(privacy.isMutualFriend.value).toBe(false)
    scope.stop()
  })

  it('无关事件与其它房间的状态事件不触发重算', async () => {
    const scope = effectScope()
    scope.run(() => useRoomPrivacy(state.roomId))
    await flush()
    const callsAfterMount = state.getRoomPrivacy.mock.calls.length

    state.stateHandler?.({ getRoomId: () => state.roomId, getType: () => 'm.room.topic' })
    state.stateHandler?.({ getRoomId: () => '!other:test', getType: () => 'com.hula.privacy' })
    await vi.advanceTimersByTimeAsync(320)
    await flush()

    expect(state.getRoomPrivacy.mock.calls.length).toBe(callsAfterMount)
    scope.stop()
  })

  it('应用回到前台时重算一次，覆盖跨窗口/移动端恢复场景', async () => {
    const scope = effectScope()
    scope.run(() => useRoomPrivacy(state.roomId))
    await flush()
    const callsAfterMount = state.getRoomPrivacy.mock.calls.length

    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(320)
    await nextTick()
    await flush()

    expect(state.getRoomPrivacy.mock.calls.length).toBeGreaterThan(callsAfterMount)
    scope.stop()
  })
})
