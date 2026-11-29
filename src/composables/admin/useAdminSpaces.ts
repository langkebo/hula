import { type Ref, ref } from 'vue'
import { adminService } from '@/services/matrix/admin'

export interface SpaceInfo {
  spaceId: string
  name?: string | undefined
  creator?: string | undefined
  memberCount?: number | undefined
  roomCount?: number | undefined
  createdAt?: number | undefined
  [key: string]: unknown
}

interface SpaceDetail {
  name?: string
  topic?: string
  creator?: string
  visibility?: string
  joinRule?: string
  memberCount?: number | undefined
  [key: string]: unknown
}

interface SpaceStats {
  joinedMembers?: number | undefined
  joinedLocalMembers?: number | undefined
  rooms?: number | undefined
  [key: string]: unknown
}

interface UseAdminSpacesResult {
  spaces: Ref<SpaceInfo[]>
  spacesLoading: Ref<boolean>
  selectedSpace: Ref<SpaceDetail | null>
  selectedSpaceId: Ref<string | null>
  spaceUsers: Ref<Array<Record<string, unknown>>>
  spaceRooms: Ref<Array<Record<string, unknown>>>
  spaceStats: Ref<SpaceStats | null>
  detailLoading: Ref<boolean>

  loadSpaces: () => Promise<void>
  selectSpace: (spaceId: string) => Promise<void>
  deleteSpace: (spaceId: string) => Promise<boolean>
  clearSelection: () => void
}

export function useAdminSpaces(): UseAdminSpacesResult {
  const spaces = ref<SpaceInfo[]>([])
  const spacesLoading = ref(false)

  const selectedSpace = ref<SpaceDetail | null>(null)
  const selectedSpaceId = ref<string | null>(null)
  const spaceUsers = ref<Array<Record<string, unknown>>>([])
  const spaceRooms = ref<Array<Record<string, unknown>>>([])
  const spaceStats = ref<SpaceStats | null>(null)
  const detailLoading = ref(false)

  async function loadSpaces() {
    spacesLoading.value = true
    try {
      const result = await adminService.adminGetSpaces()
      const base = (result.spaces ?? []).map((s) => {
        const raw = s as Record<string, unknown>
        return {
          spaceId: (raw.room_id as string) ?? (raw.space_id as string) ?? '',
          name: raw.name as string | undefined,
          creator: raw.creator as string | undefined,
          memberCount: (raw.joined_members as number | undefined) ?? (raw.member_count as number | undefined),
          roomCount: raw.room_count as number | undefined,
          createdAt: (raw.created_ts as number | undefined) ?? (raw.created_at as number | undefined),
          ...raw
        }
      })
      // 列表接口只返回 space_id/room_id/name/topic/creator/created_ts，不含成员数与房间数；
      // 之前的 member_count/room_count 恒为 undefined，表格因此一直显示 `-`。
      // 这里按空间补拉统计（服务端 getSpaceStats 提供 member_count / child_room_count）。
      spaces.value = await Promise.all(
        base.map(async (space) => {
          if (!space.spaceId) return space
          const stats = await adminService.getSpaceStats(space.spaceId)
          const rawStats = stats as Record<string, unknown> | null
          const memberCount = rawStats?.member_count
          const roomCount = rawStats?.child_room_count
          return {
            ...space,
            memberCount: typeof memberCount === 'number' ? memberCount : space.memberCount,
            roomCount: typeof roomCount === 'number' ? roomCount : space.roomCount
          }
        })
      )
    } finally {
      spacesLoading.value = false
    }
  }

  async function selectSpace(spaceId: string) {
    selectedSpaceId.value = spaceId
    detailLoading.value = true
    try {
      const [detail, users, rooms, stats] = await Promise.all([
        adminService.getSpaceDetails(spaceId),
        adminService.getSpaceUsers(spaceId),
        adminService.getSpaceRooms(spaceId),
        adminService.getSpaceStats(spaceId)
      ])
      const rawStats = stats as Record<string, unknown> | null
      const memberCount = typeof rawStats?.member_count === 'number' ? rawStats.member_count : undefined
      const detailView = detail as SpaceDetail | null
      selectedSpace.value = detailView ? { ...detailView, memberCount: detailView.memberCount ?? memberCount } : null
      spaceUsers.value = users
      spaceRooms.value = rooms
      // 统计接口字段是 snake_case（member_count / child_room_count）；
      // joined_local_members 服务端未提供，保持 undefined 让 UI 显示 `-` 而非伪造 0。
      spaceStats.value = rawStats
        ? {
            joinedMembers: memberCount,
            joinedLocalMembers:
              typeof rawStats.joined_local_members === 'number' ? rawStats.joined_local_members : undefined,
            rooms: typeof rawStats.child_room_count === 'number' ? rawStats.child_room_count : undefined
          }
        : null
    } finally {
      detailLoading.value = false
    }
  }

  async function deleteSpace(spaceId: string): Promise<boolean> {
    await adminService.adminDeleteSpace(spaceId)
    await loadSpaces()
    if (selectedSpaceId.value === spaceId) {
      clearSelection()
    }
    return true
  }

  function clearSelection() {
    selectedSpace.value = null
    selectedSpaceId.value = null
    spaceUsers.value = []
    spaceRooms.value = []
    spaceStats.value = null
  }

  return {
    spaces,
    spacesLoading,
    selectedSpace,
    selectedSpaceId,
    spaceUsers,
    spaceRooms,
    spaceStats,
    detailLoading,
    loadSpaces,
    selectSpace,
    deleteSpace,
    clearSelection
  }
}
