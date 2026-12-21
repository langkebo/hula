import type { PublicRoomsPage, RoomSearchResult } from '@/services/matrix/MatrixSearchService'

export function makePublicRoomsPage(rooms: RoomSearchResult[], nextBatch: string | null = null): PublicRoomsPage {
  return { rooms, nextBatch }
}
