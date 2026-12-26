import type { Room, RoomMember } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'

const logger = createLogger('RoomQueryService')

export interface GroupSearchResult {
  account: string
  name: string
  avatar?: string | undefined
  deleteStatus?: boolean
  extJson?: string
  roomId: string
}

class MatrixRoomQueryService extends BaseMatrixService {
  /** 按名称或房间 ID 关键字搜索本地群组 */
  async searchGroup(keyword: string): Promise<GroupSearchResult[]> {
    try {
      const normalizedKeyword = keyword.trim()
      if (!normalizedKeyword) return []

      const client = this.getClient()
      const rooms = client.getRooms()
      const lowerKeyword = normalizedKeyword.toLowerCase()
      const results = rooms
        .filter((room) => {
          const name = room.name?.toLowerCase() ?? ''
          const roomId = room.roomId?.toLowerCase() ?? ''
          return name.includes(lowerKeyword) || roomId.includes(lowerKeyword)
        })
        .map((room) => ({
          account: room.roomId,
          name: room.name || room.roomId,
          avatar: room.getMxcAvatarUrl?.() ?? undefined,
          roomId: room.roomId
        }))

      if (results.length === 0) {
        logger.warn(`搜索群组未找到匹配: ${normalizedKeyword}`)
      } else {
        logger.info(`搜索群组成功: ${normalizedKeyword}, ${results.length} 条`)
      }
      return results
    } catch (err) {
      logger.error(`搜索群组失败: ${err}`)
      return []
    }
  }

  /** 获取客户端缓存的全部房间 */
  async getRooms(): Promise<Room[]> {
    try {
      const client =
        this.getProvider().getClient() ?? (await this.getProvider().waitForClientReady({ timeoutMs: 10000 }))
      return client.getRooms()
    } catch (err) {
      logger.error(`[MatrixRoom] 获取房间列表失败: ${err}`)
      throw err
    }
  }

  /** 按房间 ID 获取房间，按参数决定缺失时是否抛错 */
  async getRoom(roomId: string): Promise<Room>
  /** 按房间 ID 获取房间；`throwOnError` 为 true 且房间不存在时抛出异常。 */
  async getRoom(roomId: string, throwOnError: true): Promise<Room>
  /** 按房间 ID 获取房间；`throwOnError` 为 false 且房间不存在时返回 null。 */
  async getRoom(roomId: string, throwOnError: false): Promise<Room | null>
  /** 按房间 ID 获取房间；`throwOnError` 为 false 时房间不存在返回 null。 */
  async getRoom(roomId: string, throwOnError = true): Promise<Room | null> {
    try {
      const room = this.getClient().getRoom(roomId) ?? null
      if (room || !throwOnError) {
        return room
      }

      throw new Error(`房间不存在: ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixRoom] 获取房间失败: ${err}`)
      throw err
    }
  }

  /** 获取房间的已加入成员列表 */
  async getMembers(roomId: string): Promise<RoomMember[]> {
    try {
      const room = await this.getRoom(roomId)
      return room.getJoinedMembers()
    } catch (err) {
      logger.error(`[MatrixRoom] 获取房间成员失败: ${err}`)
      throw err
    }
  }

  /** 获取房间已加入成员数（走 SDK 缓存，不额外发起网络请求） */
  async getJoinedMemberCount(roomId: string): Promise<number> {
    try {
      const room = await this.getRoom(roomId)
      return room.getJoinedMemberCount()
    } catch (err) {
      logger.error(`[MatrixRoom] 获取房间成员数失败: ${err}`)
      throw err
    }
  }
}

export const matrixRoomQueryService = new MatrixRoomQueryService()
