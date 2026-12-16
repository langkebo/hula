import type { IPublicRoomsChunkRoom, MatrixClient } from '@/services/matrix/sdk'
import { resolveFederationPeer } from '@/utils/userIdentity'

export interface RoomSearchResult {
  roomId: string
  roomName: string
  avatarUrl?: string | undefined
  topic?: string | undefined
  memberCount: number
  isJoined: boolean
  isDirect: boolean
  isFederated?: boolean | undefined
}

export interface PublicRoomsPage {
  rooms: RoomSearchResult[]
  nextBatch: string | null
}

export interface SearchPublicRoomsOptions {
  server?: string
  since?: string
  limit?: number
}

/** 通过 SDK client.publicRooms 拉取公开房间目录的一页结果。 */
export async function fetchPublicRoomsPage(
  client: MatrixClient,
  query: string,
  options?: SearchPublicRoomsOptions
): Promise<PublicRoomsPage> {
  const searchTerm = query.trim()
  const response = await client.publicRooms({
    ...(options?.server !== undefined ? { server: options.server } : {}),
    ...(options?.since !== undefined && options.since.length > 0 ? { since: options.since } : {}),
    ...(options?.limit !== undefined ? { limit: options.limit } : {}),
    ...(searchTerm.length > 0 ? { filter: { generic_search_term: searchTerm } } : {})
  })
  const myUserId = client.getUserId() ?? ''
  const rooms = (response.chunk || []).map((room: IPublicRoomsChunkRoom) => ({
    roomId: room.room_id,
    roomName: room.name || room.room_id,
    avatarUrl: room.avatar_url,
    topic: room.topic,
    memberCount: room.num_joined_members ?? 0,
    isJoined: false,
    isDirect: false,
    isFederated: resolveFederationPeer(room.room_id, myUserId).isRemote
  }))
  return { rooms, nextBatch: response.next_batch ?? null }
}
