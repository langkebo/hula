import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getRoomPrivacy: vi.fn(),
  setRoomPrivacy: vi.fn(),
  getUserId: vi.fn(),
  warn: vi.fn(),
  info: vi.fn()
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomReadFacade: { getRoomPrivacy: mocks.getRoomPrivacy },
  matrixRoomActionFacade: { setRoomPrivacy: mocks.setRoomPrivacy }
}))
vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: { getUserId: mocks.getUserId, getClient: () => null }
}))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: mocks.info, warn: mocks.warn, error: vi.fn(), debug: vi.fn() })
}))

import {
  ensureRoomNormalForDirectChat,
  isPrivateRoom,
  restoreRoomToNormal,
  syncPrivateRoomProjection
} from '../privateRoomRegistry'

const ROOM = '!dm:example.com'
const USER = '@u:test'

describe('restoreRoomToNormal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mocks.getUserId.mockReturnValue(USER)
    syncPrivateRoomProjection(ROOM, true)
    mocks.getRoomPrivacy.mockResolvedValue({ is_private: true })
    mocks.setRoomPrivacy.mockResolvedValue(undefined)
  })

  it('服务端标记为私密：写回 false 并清除本地投影', async () => {
    await expect(restoreRoomToNormal(ROOM)).resolves.toBe(true)

    expect(mocks.getRoomPrivacy).toHaveBeenCalledWith(ROOM)
    expect(mocks.setRoomPrivacy).toHaveBeenCalledWith(ROOM, false)
    expect(isPrivateRoom(ROOM)).toBe(false)
  })

  it('服务端已是非私密：不写服务端，仅同步本地投影', async () => {
    mocks.getRoomPrivacy.mockResolvedValue({ is_private: false })

    await expect(restoreRoomToNormal(ROOM)).resolves.toBe(false)

    expect(mocks.setRoomPrivacy).not.toHaveBeenCalled()
    expect(isPrivateRoom(ROOM)).toBe(false)
  })

  it('服务端状态不可读（null）且本地投影为私密：仍清除服务端标记', async () => {
    mocks.getRoomPrivacy.mockResolvedValue(null)

    await expect(restoreRoomToNormal(ROOM)).resolves.toBe(true)

    expect(mocks.setRoomPrivacy).toHaveBeenCalledWith(ROOM, false)
    expect(isPrivateRoom(ROOM)).toBe(false)
  })

  it('服务端状态不可读（null）且本地为非私密：不做任何服务端写入', async () => {
    syncPrivateRoomProjection(ROOM, false)
    mocks.getRoomPrivacy.mockResolvedValue(null)

    await expect(restoreRoomToNormal(ROOM)).resolves.toBe(false)

    expect(mocks.setRoomPrivacy).not.toHaveBeenCalled()
  })

  it('服务端写入失败时抛错且不清理本地投影（保持状态一致）', async () => {
    mocks.setRoomPrivacy.mockRejectedValue(new Error('network'))

    await expect(restoreRoomToNormal(ROOM)).rejects.toThrow('network')
    expect(isPrivateRoom(ROOM)).toBe(true)
  })
})

describe('ensureRoomNormalForDirectChat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mocks.getUserId.mockReturnValue(USER)
    syncPrivateRoomProjection(ROOM, true)
    mocks.getRoomPrivacy.mockResolvedValue({ is_private: true })
    mocks.setRoomPrivacy.mockResolvedValue(undefined)
  })

  it('清除失败时吞掉异常并记录告警，不阻断打开普通会话', async () => {
    mocks.setRoomPrivacy.mockRejectedValue(new Error('forbidden'))

    await expect(ensureRoomNormalForDirectChat(ROOM)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })
})
