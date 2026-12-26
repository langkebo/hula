import type { MatrixClient } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeProfileInfo, makeUploadResponse } from '@/services/matrix/user/__tests__/fixtures/profile'

const { safeGetMock } = vi.hoisted(() => ({
  safeGetMock: vi.fn()
}))

vi.mock('../../MatrixRequestHelper', () => ({
  safeGet: safeGetMock
}))

import { ExtendedProfileUnsupportedError, profileService, useProfile } from '../MatrixProfileService'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

import { matrixClientService } from '../../MatrixClientService'

const mockProfileManager = {
  getProfileInfo: vi.fn(),
  getDisplayName: vi.fn(),
  getAvatarUrl: vi.fn(),
  getExtendedProfile: vi.fn(),
  setExtendedProfilePropertyForUser: vi.fn(),
  deleteExtendedProfilePropertyForUser: vi.fn(),
  doesServerSupportExtendedProfiles: vi.fn()
}

const mockSetStateEvents = vi.fn()
const mockRoom = {
  roomId: '!room:matrix.org',
  getJoinedMembers: vi.fn(),
  getMember: vi.fn(),
  getLiveTimeline: () => ({
    getState: () => ({ setStateEvents: mockSetStateEvents })
  })
}

const mockClient = {
  getProfileInfo: vi.fn(),
  setDisplayName: vi.fn(),
  setAvatarUrl: vi.fn(),
  uploadContent: vi.fn(),
  getUserId: vi.fn(() => '@self:matrix.org'),
  getProfileManager: vi.fn(() => mockProfileManager),
  getRoom: vi.fn(() => mockRoom),
  getRooms: vi.fn(() => [mockRoom])
}

describe('ProfileService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  describe('initialize', () => {
    it('should set client', async () => {
      mockClient.getProfileInfo.mockResolvedValueOnce(makeProfileInfo({ displayname: 'Set Client User' }))

      profileService.initialize(mockClient as unknown as MatrixClient)

      // initialize 后 provider 无 client 时，服务应回退到显式使用的 client
      await expect(profileService.getProfile('@set:matrix.org')).resolves.toMatchObject({
        userId: '@set:matrix.org',
        displayname: 'Set Client User'
      })
    })
  })

  describe('getProfile', () => {
    it('should throw error when client is not initialized', async () => {
      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      await expect(service.getProfile('@user:matrix.org')).rejects.toThrow('客户端未初始化')
    })

    it('should return user profile', async () => {
      const profile = makeProfileInfo()
      mockClient.getProfileInfo.mockResolvedValueOnce(profile)

      profileService.initialize(mockClient as unknown as MatrixClient)
      const result = await profileService.getProfile('@user:matrix.org')

      expect(result).toEqual({
        userId: '@user:matrix.org',
        displayname: profile.displayname,
        avatarUrl: profile.avatar_url
      })
    })

    it('should fallback to matrixClientService client when explicit initialize is skipped', async () => {
      mockClient.getProfileInfo.mockResolvedValueOnce(
        makeProfileInfo({ displayname: 'Fallback User', avatar_url: 'mxc://matrix.org/fallback' })
      )
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      const result = await service.getProfile('@fallback:matrix.org')

      expect(result).toEqual({
        userId: '@fallback:matrix.org',
        displayname: 'Fallback User',
        avatarUrl: 'mxc://matrix.org/fallback'
      })
    })

    it('should refresh cached client when matrixClientService returns a new client', async () => {
      const oldClient = {
        getProfileInfo: vi.fn().mockResolvedValue({
          displayname: 'Old User',
          avatar_url: 'mxc://matrix.org/old'
        })
      }
      const newClient = {
        getProfileInfo: vi.fn().mockResolvedValue({
          displayname: 'New User',
          avatar_url: 'mxc://matrix.org/new'
        })
      }
      vi.mocked(matrixClientService.getClient).mockReturnValue(newClient as unknown as MatrixClient)

      profileService.initialize(oldClient as unknown as MatrixClient)
      const result = await profileService.getProfile('@switch:matrix.org')

      expect(oldClient.getProfileInfo).not.toHaveBeenCalled()
      expect(newClient.getProfileInfo).toHaveBeenCalled()
      expect(result.displayname).toBe('New User')
    })

    it('should throw on getProfile error', async () => {
      mockClient.getProfileInfo.mockRejectedValueOnce(new Error('User not found'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.getProfile('@unknown:matrix.org')).rejects.toThrow('User not found')
    })
  })

  describe('getDisplayName', () => {
    it('should return undefined when client is not initialized', async () => {
      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      await expect(service.getDisplayName('@user:matrix.org')).resolves.toBeUndefined()
    })

    it('should return display name', async () => {
      mockClient.getProfileInfo.mockResolvedValueOnce(makeProfileInfo({ displayname: 'Test User' }))

      profileService.initialize(mockClient as unknown as MatrixClient)
      const result = await profileService.getDisplayName('@user:matrix.org')

      expect(result).toBe('Test User')
    })

    it('should return undefined on error', async () => {
      mockClient.getProfileInfo.mockRejectedValueOnce(new Error('Network error'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      const result = await profileService.getDisplayName('@user:matrix.org')
      expect(result).toBeUndefined()
    })
  })

  describe('getAvatarUrl', () => {
    it('should return undefined when client is not initialized', async () => {
      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      await expect(service.getAvatarUrl('@user:matrix.org')).resolves.toBeUndefined()
    })

    it('should return avatar url', async () => {
      mockClient.getProfileInfo.mockResolvedValueOnce(makeProfileInfo({ avatar_url: 'mxc://matrix.org/avatar123' }))

      profileService.initialize(mockClient as unknown as MatrixClient)
      const result = await profileService.getAvatarUrl('@user:matrix.org')

      expect(result).toBe('mxc://matrix.org/avatar123')
    })

    it('should return undefined on error', async () => {
      mockClient.getProfileInfo.mockRejectedValueOnce(new Error('Network error'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      const result = await profileService.getAvatarUrl('@user:matrix.org')
      expect(result).toBeUndefined()
    })
  })

  describe('setDisplayName', () => {
    it('should throw error when client is not initialized', async () => {
      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      await expect(service.setDisplayName('New Name')).rejects.toThrow('客户端未初始化')
    })

    it('should set display name successfully', async () => {
      mockClient.setDisplayName.mockResolvedValueOnce(undefined)
      profileService.initialize(mockClient as unknown as MatrixClient)

      await profileService.setDisplayName('New Name')
      expect(mockClient.setDisplayName).toHaveBeenCalledWith('New Name')
    })

    it('should throw on setDisplayName error', async () => {
      mockClient.setDisplayName.mockRejectedValueOnce(new Error('Permission denied'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.setDisplayName('New Name')).rejects.toThrow('Permission denied')
    })
  })

  describe('setAvatarUrl', () => {
    it('should throw error when client is not initialized', async () => {
      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      await expect(service.setAvatarUrl('mxc://matrix.org/new')).rejects.toThrow('客户端未初始化')
    })

    it('should set avatar url successfully', async () => {
      mockClient.setAvatarUrl.mockResolvedValueOnce(undefined)
      profileService.initialize(mockClient as unknown as MatrixClient)

      await profileService.setAvatarUrl('mxc://matrix.org/new')
      expect(mockClient.setAvatarUrl).toHaveBeenCalledWith('mxc://matrix.org/new')
    })

    it('should throw on setAvatarUrl error', async () => {
      mockClient.setAvatarUrl.mockRejectedValueOnce(new Error('Invalid URL'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.setAvatarUrl('mxc://matrix.org/new')).rejects.toThrow('Invalid URL')
    })
  })

  describe('extended profile', () => {
    it('should return empty object when extended profile does not exist', async () => {
      const err = new Error('M_NOT_FOUND') as Error & { httpStatus: number }
      err.httpStatus = 404
      mockProfileManager.getExtendedProfile.mockRejectedValue(err)
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.getExtendedProfile('@user:matrix.org')).resolves.toEqual({})
    })

    it('should return extended profile payload', async () => {
      mockProfileManager.getExtendedProfile.mockResolvedValue({ resume: 'Hello world', sex: 2, region: 'Shanghai' })
      profileService.initialize(mockClient as unknown as MatrixClient)

      const result = await profileService.getExtendedProfile('@user:matrix.org')
      expect(result).toEqual({ resume: 'Hello world', sex: 2, region: 'Shanghai' })
      expect(mockProfileManager.getExtendedProfile).toHaveBeenCalledWith('@user:matrix.org')
      expect(safeGetMock).not.toHaveBeenCalled()
    })

    it('should fall back to MSC4133 document endpoint with unstable prefix when profile only has standard fields', async () => {
      mockProfileManager.getExtendedProfile.mockResolvedValue({
        user_id: '@user:matrix.org',
        displayname: 'User'
      })
      safeGetMock.mockResolvedValue({ resume: '跨端简介', sex: 1 })
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.getExtendedProfile('@user:matrix.org')).resolves.toEqual({
        user_id: '@user:matrix.org',
        displayname: 'User',
        resume: '跨端简介',
        sex: 1
      })
      expect(safeGetMock).toHaveBeenCalledWith('/uk.tcpip.msc4133/profile/%40user%3Amatrix.org', undefined, {
        prefix: '/_matrix/client/unstable'
      })
    })

    it('should keep base profile response when MSC4133 document endpoint is unavailable', async () => {
      mockProfileManager.getExtendedProfile.mockResolvedValue({ user_id: '@user:matrix.org' })
      safeGetMock.mockRejectedValue(new Error('M_UNRECOGNIZED'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.getExtendedProfile('@user:matrix.org')).resolves.toEqual({
        user_id: '@user:matrix.org'
      })
    })

    it('should update own extended profile fields', async () => {
      mockProfileManager.setExtendedProfilePropertyForUser.mockResolvedValue(undefined)
      mockProfileManager.getExtendedProfile.mockResolvedValue({ resume: 'Updated bio', sex: 1 })
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.updateOwnExtendedProfile({ resume: 'Updated bio', sex: 1 })).resolves.toEqual({
        resume: 'Updated bio',
        sex: 1
      })
      expect(mockProfileManager.setExtendedProfilePropertyForUser).toHaveBeenCalledWith(
        '@self:matrix.org',
        'resume',
        'Updated bio'
      )
      expect(mockProfileManager.setExtendedProfilePropertyForUser).toHaveBeenCalledWith('@self:matrix.org', 'sex', 1)
    })

    it('should treat unrecognized extended profile reads as unsupported and return empty object', async () => {
      mockProfileManager.getExtendedProfile.mockRejectedValue(new Error('M_UNRECOGNIZED'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.getExtendedProfile('@user:matrix.org')).resolves.toEqual({})
    })

    it('should throw ExtendedProfileUnsupportedError on unsupported extended profile writes', async () => {
      mockProfileManager.setExtendedProfilePropertyForUser.mockRejectedValue(new Error('M_UNRECOGNIZED'))
      profileService.initialize(mockClient as unknown as MatrixClient)

      await expect(profileService.updateOwnExtendedProfile({ resume: 'unsupported' })).rejects.toBeInstanceOf(
        ExtendedProfileUnsupportedError
      )
    })
  })

  describe('uploadAndSetAvatar', () => {
    it('should throw error when client is not initialized', async () => {
      const service = new (profileService.constructor as unknown as new () => typeof profileService)()
      const file = new File(['content'], 'avatar.png', { type: 'image/png' })
      await expect(service.uploadAndSetAvatar(file)).rejects.toThrow('客户端未初始化')
    })

    it('should upload and set avatar successfully', async () => {
      const upload = makeUploadResponse()
      mockClient.uploadContent.mockResolvedValueOnce(upload)
      mockClient.setAvatarUrl.mockResolvedValueOnce(undefined)
      profileService.initialize(mockClient as unknown as MatrixClient)

      const file = new File(['content'], 'avatar.png', { type: 'image/png' })
      const result = await profileService.uploadAndSetAvatar(file)

      expect(result).toBe(upload.content_uri)
      expect(mockClient.uploadContent).toHaveBeenCalledWith(file, {
        type: 'image/png',
        rawResponse: false
      })
      expect(mockClient.setAvatarUrl).toHaveBeenCalledWith(upload.content_uri)
    })

    it('无声明类型时按文件头推断，不再一律落成 octet-stream', async () => {
      mockClient.uploadContent.mockResolvedValueOnce(
        makeUploadResponse({ content_uri: 'mxc://matrix.org/uploaded456' })
      )
      mockClient.setAvatarUrl.mockResolvedValueOnce(undefined)
      profileService.initialize(mockClient as unknown as MatrixClient)

      const blob = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])])
      await profileService.uploadAndSetAvatar(blob)

      expect(mockClient.uploadContent).toHaveBeenCalledWith(blob, { type: 'image/png', rawResponse: false })
    })

    it('无声明类型时按文件名扩展名推断', async () => {
      mockClient.uploadContent.mockResolvedValueOnce(
        makeUploadResponse({ content_uri: 'mxc://matrix.org/uploaded789' })
      )
      mockClient.setAvatarUrl.mockResolvedValueOnce(undefined)
      profileService.initialize(mockClient as unknown as MatrixClient)

      const file = new File(['content'], 'avatar.webp')
      await profileService.uploadAndSetAvatar(file)

      expect(mockClient.uploadContent).toHaveBeenCalledWith(file, { type: 'image/webp', rawResponse: false })
    })
  })
})

describe('refreshRoomMemberProfiles', () => {
  const makeMember = (
    userId: string,
    displayName: string,
    avatarUrl: string | null,
    content: Record<string, unknown> = { membership: 'join', displayname: displayName }
  ) => ({
    userId,
    rawDisplayName: displayName,
    membership: 'join',
    getMxcAvatarUrl: () => avatarUrl,
    events: { member: { getContent: () => content } }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    mockClient.getRoom.mockReturnValue(mockRoom)
    mockRoom.getJoinedMembers.mockReturnValue([])
    profileService.initialize(mockClient as unknown as MatrixClient)
  })

  it('服务端资料变更时合成 m.room.member 状态事件并保留原 membership', async () => {
    mockRoom.getJoinedMembers.mockReturnValue([
      makeMember('@self:matrix.org', '我', null),
      makeMember('@peer:matrix.org', '旧昵称', 'mxc://matrix.org/old', {
        membership: 'join',
        displayname: '旧昵称',
        custom_field: 'keep-me'
      })
    ])
    mockProfileManager.getDisplayName.mockResolvedValue('新昵称')
    mockProfileManager.getAvatarUrl.mockResolvedValue('mxc://matrix.org/new')

    const changed = await profileService.refreshRoomMemberProfiles('!room:matrix.org')

    expect(changed).toBe(1)
    expect(mockProfileManager.getDisplayName).toHaveBeenCalledWith('@peer:matrix.org', true, { throwOnError: false })
    expect(mockSetStateEvents).toHaveBeenCalledTimes(1)
    const events = mockSetStateEvents.mock.calls[0][0]
    expect(events).toHaveLength(1)
    expect(events[0].getType()).toBe('m.room.member')
    expect(events[0].getStateKey()).toBe('@peer:matrix.org')
    expect(events[0].getContent()).toMatchObject({
      membership: 'join',
      displayname: '新昵称',
      avatar_url: 'mxc://matrix.org/new',
      custom_field: 'keep-me'
    })
  })

  it('资料未变化时不写状态事件并返回 0', async () => {
    mockRoom.getJoinedMembers.mockReturnValue([makeMember('@peer:matrix.org', '同昵称', 'mxc://matrix.org/same')])
    mockProfileManager.getDisplayName.mockResolvedValue('同昵称')
    mockProfileManager.getAvatarUrl.mockResolvedValue('mxc://matrix.org/same')

    const changed = await profileService.refreshRoomMemberProfiles('!room:matrix.org')

    expect(changed).toBe(0)
    expect(mockSetStateEvents).not.toHaveBeenCalled()
  })

  it('昵称每轮刷新、头像降频，避免与昵称叠加触发服务端 rc_profile 限流', async () => {
    mockRoom.getJoinedMembers.mockReturnValue([makeMember('@peer:matrix.org', '旧昵称', 'mxc://matrix.org/old')])
    mockProfileManager.getDisplayName.mockResolvedValue('新昵称')
    mockProfileManager.getAvatarUrl.mockResolvedValue('mxc://matrix.org/new')
    mockProfileManager.getDisplayName.mockClear()
    mockProfileManager.getAvatarUrl.mockClear()

    for (let i = 0; i < 25; i++) {
      await profileService.refreshRoomMemberProfiles('!throttle:matrix.org')
    }

    expect(mockProfileManager.getDisplayName).toHaveBeenCalledTimes(25)
    expect(mockProfileManager.getAvatarUrl).toHaveBeenCalledTimes(2)
  })

  it('多成员房间每轮最多刷新一个成员头像且串行请求，避免瞬时超出 rc_profile burst', async () => {
    mockRoom.getJoinedMembers.mockReturnValue([
      makeMember('@peer1:matrix.org', '旧昵称1', 'mxc://matrix.org/1'),
      makeMember('@peer2:matrix.org', '旧昵称2', 'mxc://matrix.org/2'),
      makeMember('@peer3:matrix.org', '旧昵称3', 'mxc://matrix.org/3')
    ])
    const callOrder: string[] = []
    mockProfileManager.getDisplayName.mockImplementation(async (userId: string) => {
      callOrder.push(`display:${userId}`)
      return '新昵称'
    })
    mockProfileManager.getAvatarUrl.mockImplementation(async (userId: string) => {
      callOrder.push(`avatar:${userId}`)
      return 'mxc://matrix.org/new'
    })

    await profileService.refreshRoomMemberProfiles('!multi-throttle:matrix.org')

    expect(mockProfileManager.getDisplayName).toHaveBeenCalledTimes(3)
    expect(mockProfileManager.getAvatarUrl).toHaveBeenCalledTimes(1)
    expect(mockProfileManager.getAvatarUrl).toHaveBeenCalledWith('@peer1:matrix.org', true, expect.anything())
    expect(callOrder).toEqual([
      'display:@peer1:matrix.org',
      'avatar:@peer1:matrix.org',
      'display:@peer2:matrix.org',
      'display:@peer3:matrix.org'
    ])
  })

  it('超过成员上限或 client 不可用时直接返回 0', async () => {
    const manyMembers = Array.from({ length: 21 }, (_, i) => makeMember(`@u${i}:matrix.org`, `用户${i}`, null))
    mockRoom.getJoinedMembers.mockReturnValue(manyMembers)

    await expect(profileService.refreshRoomMemberProfiles('!big:matrix.org')).resolves.toBe(0)
    expect(mockProfileManager.getDisplayName).not.toHaveBeenCalled()

    profileService.initialize(null as unknown as MatrixClient)
    await expect(profileService.refreshRoomMemberProfiles('!room:matrix.org')).resolves.toBe(0)
  })
})

describe('applyProfileUpdates (MSC4204 profile_updates)', () => {
  const makeMember = (userId: string, displayName: string, avatarUrl: string | null, membership = 'join') => ({
    userId,
    rawDisplayName: displayName,
    membership,
    getMxcAvatarUrl: () => avatarUrl,
    events: { member: { getContent: () => ({ membership, displayname: displayName }) } }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    mockClient.getRooms.mockReturnValue([mockRoom])
    mockRoom.getMember.mockReturnValue(null)
    profileService.initialize(mockClient as unknown as MatrixClient)
  })

  it('按扩展推送写回共享房间成员资料并通知订阅者', () => {
    const joined = makeMember('@peer:matrix.org', '旧昵称', 'mxc://matrix.org/old')
    const left = makeMember('@gone:matrix.org', '旧成员', null, 'leave')
    mockRoom.getMember.mockImplementation((userId: string) => {
      if (userId === '@peer:matrix.org') return joined
      if (userId === '@gone:matrix.org') return left
      return null
    })
    const listener = vi.fn()
    const unsubscribe = profileService.onProfileUpdates(listener)

    const changed = profileService.applyProfileUpdates({
      '@peer:matrix.org': { displayname: '扩展新昵称', avatar_url: 'mxc://matrix.org/new', updated_ts: 100 },
      '@gone:matrix.org': { displayname: '不应写入', avatar_url: null, updated_ts: 101 },
      '@left:matrix.org': null
    })

    expect(changed).toEqual(['!room:matrix.org'])
    expect(listener).toHaveBeenCalledWith(['!room:matrix.org'])
    expect(mockSetStateEvents).toHaveBeenCalledTimes(1)
    const events = mockSetStateEvents.mock.calls[0][0]
    expect(events[0].getType()).toBe('m.room.member')
    expect(events[0].getStateKey()).toBe('@peer:matrix.org')
    expect(events[0].getContent()).toMatchObject({
      membership: 'join',
      displayname: '扩展新昵称',
      avatar_url: 'mxc://matrix.org/new'
    })

    // 同一资料重复推送不再合成事件或通知订阅者（模拟本地成员状态已更新）
    joined.rawDisplayName = '扩展新昵称'
    joined.getMxcAvatarUrl = () => 'mxc://matrix.org/new'
    expect(
      profileService.applyProfileUpdates({
        '@peer:matrix.org': { displayname: '扩展新昵称', avatar_url: 'mxc://matrix.org/new' }
      })
    ).toEqual([])
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('SDK 成员状态被下一次 sync 覆盖回旧值后，仍能识别同一推送并支持昵称反转', () => {
    const joined = makeMember('@peer:matrix.org', '旧昵称', 'mxc://matrix.org/old')
    mockRoom.getMember.mockReturnValue(joined)
    const listener = vi.fn()
    const unsubscribe = profileService.onProfileUpdates(listener)

    // 1) 首次扩展推送新昵称
    expect(
      profileService.applyProfileUpdates({
        '@peer:matrix.org': { displayname: '新昵称', avatar_url: 'mxc://matrix.org/old' }
      })
    ).toEqual(['!room:matrix.org'])
    expect(listener).toHaveBeenCalledTimes(1)
    expect(mockSetStateEvents).toHaveBeenCalledTimes(1)
    mockSetStateEvents.mockClear()

    // 2) 模拟后续 sync 的 required_state 把 SDK 成员状态覆盖回旧值（joined 保持旧昵称）
    //    再次收到相同新昵称推送：不重复通知 UI，但补写本地状态事件
    expect(
      profileService.applyProfileUpdates({
        '@peer:matrix.org': { displayname: '新昵称', avatar_url: 'mxc://matrix.org/old' }
      })
    ).toEqual([])
    expect(listener).toHaveBeenCalledTimes(1)
    expect(mockSetStateEvents).toHaveBeenCalledTimes(1)
    expect(mockSetStateEvents.mock.calls[0][0][0].getContent().displayname).toBe('新昵称')
    mockSetStateEvents.mockClear()

    // 3) 服务端恢复旧昵称：即使 SDK raw 已是旧昵称，也必须识别为变化并通知 UI 反转
    expect(
      profileService.applyProfileUpdates({
        '@peer:matrix.org': { displayname: '旧昵称', avatar_url: 'mxc://matrix.org/old' }
      })
    ).toEqual(['!room:matrix.org'])
    expect(listener).toHaveBeenCalledTimes(2)
    expect(mockSetStateEvents.mock.calls[0][0][0].getContent().displayname).toBe('旧昵称')
    unsubscribe()
  })

  it('同步完成后 reapplyProfileOverrides 补写被 required_state 覆盖的成员资料', () => {
    const joined = makeMember('@peer:matrix.org', '旧昵称', 'mxc://matrix.org/old')
    mockRoom.getMember.mockReturnValue(joined)
    mockClient.getRooms.mockReturnValue([mockRoom])

    profileService.applyProfileUpdates({
      '@peer:matrix.org': { displayname: '新昵称', avatar_url: 'mxc://matrix.org/new' }
    })
    mockSetStateEvents.mockClear()

    // SDK 成员状态仍为旧值（被 sync 覆盖），reapply 应补写一次
    expect(profileService.reapplyProfileOverrides()).toBe(1)
    expect(mockSetStateEvents).toHaveBeenCalledTimes(1)
    expect(mockSetStateEvents.mock.calls[0][0][0].getContent()).toMatchObject({
      displayname: '新昵称',
      avatar_url: 'mxc://matrix.org/new'
    })

    // 成员状态已同步为最新资料时无需再写
    joined.rawDisplayName = '新昵称'
    joined.getMxcAvatarUrl = () => 'mxc://matrix.org/new'
    expect(profileService.reapplyProfileOverrides()).toBe(0)
  })
})

describe('useProfile composable', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockClient.getProfileInfo.mockResolvedValue(makeProfileInfo())
    mockClient.setDisplayName.mockResolvedValue(undefined)
    mockClient.setAvatarUrl.mockResolvedValue(undefined)
    mockClient.uploadContent.mockResolvedValue(makeUploadResponse())
    profileService.initialize(mockClient as unknown as MatrixClient)
  })

  it('should initialize with null profile', () => {
    const { profile, isLoading, error } = useProfile()

    expect(profile.value).toBeNull()
    expect(isLoading.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('should get profile', async () => {
    const { profile, isLoading, error, getProfile } = useProfile()

    await getProfile('@user:matrix.org')

    expect(profile.value).toEqual({
      userId: '@user:matrix.org',
      displayname: 'Test User',
      avatarUrl: 'mxc://matrix.org/avatar123'
    })
    expect(isLoading.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('should set display name', async () => {
    const { setDisplayName, getProfile } = useProfile()

    await getProfile('@user:matrix.org')
    await setDisplayName('Updated Name')

    expect(mockClient.setDisplayName).toHaveBeenCalledWith('Updated Name')
  })

  it('should set avatar url', async () => {
    const { setAvatarUrl, getProfile } = useProfile()

    await getProfile('@user:matrix.org')
    await setAvatarUrl('mxc://matrix.org/new')

    expect(mockClient.setAvatarUrl).toHaveBeenCalledWith('mxc://matrix.org/new')
  })

  it('should upload avatar', async () => {
    const { uploadAvatar, getProfile } = useProfile()

    await getProfile('@user:matrix.org')
    const file = new File(['content'], 'avatar.png', { type: 'image/png' })
    const url = await uploadAvatar(file)

    expect(url).toBe('mxc://matrix.org/uploaded123')
  })
})
