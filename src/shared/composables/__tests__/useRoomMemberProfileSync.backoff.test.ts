import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

const mocks = vi.hoisted(() => ({
  refreshRoomMemberProfiles: vi.fn(async (_roomId: string) => 0),
  getGroupUserList: vi.fn(async (_roomId: string, _force?: boolean) => true),
  currentSessionRoomId: '!room:test' as string | undefined
}))

let profileUpdatesListener: ((roomIds: string[]) => void) | null = null

vi.mock('@/services/matrix/user/MatrixProfileService', () => ({
  profileService: {
    refreshRoomMemberProfiles: mocks.refreshRoomMemberProfiles,
    onProfileUpdates: (listener: (roomIds: string[]) => void) => {
      profileUpdatesListener = listener
      return vi.fn()
    }
  }
}))
vi.mock('@/stores/domains/chat/group', () => ({
  useGroupStore: () => ({ getGroupUserList: mocks.getGroupUserList })
}))
vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => mocks
}))
vi.mock('@/utils/appForegroundState', () => ({ isAppBackgrounded: () => false }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn() })
}))

import {
  DEFAULT_SYNC_INTERVAL_MS,
  EXTENSION_BACKOFF_INTERVAL_MS,
  useRoomMemberProfileSync
} from '../useRoomMemberProfileSync'

describe('useRoomMemberProfileSync O-2 轮询退避', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.refreshRoomMemberProfiles.mockClear()
    mocks.getGroupUserList.mockClear()
    mocks.currentSessionRoomId = '!room:test'
    profileUpdatesListener = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('未收到 profile_updates 扩展推送时保持 4s 兜底轮询', async () => {
    const scope = effectScope()
    scope.run(() => useRoomMemberProfileSync())
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(DEFAULT_SYNC_INTERVAL_MS)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(DEFAULT_SYNC_INTERVAL_MS)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(3)
    scope.stop()
  })

  it('当前房间收到扩展推送后刷新群成员，并把兜底轮询降频到 30s', async () => {
    const scope = effectScope()
    scope.run(() => useRoomMemberProfileSync())
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(1)

    profileUpdatesListener?.(['!room:test'])
    expect(mocks.getGroupUserList).toHaveBeenCalledWith('!room:test', true)

    // 原本 4s 的定时器被重排为 30s
    await vi.advanceTimersByTimeAsync(DEFAULT_SYNC_INTERVAL_MS)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(EXTENSION_BACKOFF_INTERVAL_MS - DEFAULT_SYNC_INTERVAL_MS)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(EXTENSION_BACKOFF_INTERVAL_MS)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(3)
    scope.stop()
  })

  it('其他房间的扩展推送不影响当前房间的轮询间隔', async () => {
    const scope = effectScope()
    scope.run(() => useRoomMemberProfileSync())
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(1)

    profileUpdatesListener?.(['!other:test'])
    expect(mocks.getGroupUserList).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(DEFAULT_SYNC_INTERVAL_MS)
    expect(mocks.refreshRoomMemberProfiles).toHaveBeenCalledTimes(2)
    scope.stop()
  })
})
