import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/matrix/admin', () => ({
  adminService: {
    adminGetSpaces: vi.fn(),
    adminDeleteSpace: vi.fn(),
    getSpaceDetails: vi.fn(),
    getSpaceUsers: vi.fn(),
    getSpaceRooms: vi.fn(),
    getSpaceStats: vi.fn()
  }
}))

import { adminService } from '@/services/matrix/admin'
import { useAdminSpaces } from '../useAdminSpaces'

describe('useAdminSpaces', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loadSpaces 用统计接口补齐成员数与房间数', async () => {
    vi.mocked(adminService.adminGetSpaces).mockResolvedValue({
      spaces: [{ room_id: '!space:server', name: 'Space', creator: '@admin:server', created_ts: 1 }]
    } as never)
    vi.mocked(adminService.getSpaceStats).mockResolvedValue({ member_count: 3, child_room_count: 2 } as never)

    const state = useAdminSpaces()
    await state.loadSpaces()

    expect(state.spaces.value[0]).toMatchObject({ spaceId: '!space:server', memberCount: 3, roomCount: 2 })
    expect(adminService.getSpaceStats).toHaveBeenCalledWith('!space:server')
  })

  it('统计缺失时保持 undefined 而不是伪造为 0', async () => {
    vi.mocked(adminService.adminGetSpaces).mockResolvedValue({
      spaces: [{ room_id: '!space:server', name: 'Space' }]
    } as never)
    vi.mocked(adminService.getSpaceStats).mockResolvedValue(null)

    const state = useAdminSpaces()
    await state.loadSpaces()

    expect(state.spaces.value[0].memberCount).toBeUndefined()
    expect(state.spaces.value[0].roomCount).toBeUndefined()
  })

  it('selectSpace 将 snake_case 统计映射为视图字段', async () => {
    vi.mocked(adminService.getSpaceDetails).mockResolvedValue({ name: 'Space' } as never)
    vi.mocked(adminService.getSpaceUsers).mockResolvedValue([{ user_id: '@a:server' }] as never)
    vi.mocked(adminService.getSpaceRooms).mockResolvedValue([{ room_id: '!r:server' }] as never)
    vi.mocked(adminService.getSpaceStats).mockResolvedValue({ member_count: 5, child_room_count: 4 } as never)

    const state = useAdminSpaces()
    await state.selectSpace('!space:server')

    expect(state.selectedSpace.value).toMatchObject({ name: 'Space', memberCount: 5 })
    expect(state.spaceUsers.value).toEqual([{ user_id: '@a:server' }])
    expect(state.spaceRooms.value).toEqual([{ room_id: '!r:server' }])
    expect(state.spaceStats.value).toEqual({
      joinedMembers: 5,
      joinedLocalMembers: undefined,
      rooms: 4
    })
  })
})
