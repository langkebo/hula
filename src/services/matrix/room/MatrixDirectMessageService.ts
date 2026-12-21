import type {
  CreateDmOptions,
  DirectMessageManager,
  DmPartnerResponse,
  DmRoomInfo,
  IDirectRoomsMap,
  Room
} from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixClientService } from '../MatrixClientService'
import { loadDmPrivacyPreferences, resolveDmEncryption } from '../user/dmPrivacyPreferences'
import { DmRoomsCache } from './dmRoomsCache'
import { matrixRoomActionFacade } from './RoomFacade'

const logger = createLogger('MatrixDirectMessageService')

export type { DmRoomInfo }

class MatrixDirectMessageService extends BaseMatrixService {
  private dmManager: DirectMessageManager | null = null
  private observedClient: ReturnType<typeof matrixClientService.getClient> | null = null
  private dmRoomsCache = new DmRoomsCache()

  private getManager(): DirectMessageManager | null {
    const client = matrixClientService.getClient()
    if (!client) {
      return null
    }

    if (this.observedClient !== client || !this.dmManager) {
      this.observedClient = client
      this.dmManager = client.getDirectMessageManager()
      this.dmRoomsCache.clear()
    }

    return this.dmManager
  }

  private requireManager(): DirectMessageManager {
    const manager = this.getManager()
    if (!manager) {
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }
    return manager
  }

  /** 初始化私聊服务：绑定当前客户端与 DirectMessageManager 并刷新私聊缓存；客户端或管理器未就绪时静默返回。 */
  async initialize(): Promise<void> {
    try {
      const client = matrixClientService.getClient()
      if (!client) {
        // 客户端未就绪是暂时状态，不需要 ERROR 日志
        return
      }

      this.observedClient = client
      this.dmManager = client.getDirectMessageManager()
      if (!this.dmManager) {
        // DirectMessageManager 未注册是暂时状态（扩展可能还在加载）
        return
      }

      await this.refreshCache()
    } catch (err) {
      logger.error(`[MatrixDM] 初始化失败: ${err}`)
      throw err
    }
  }

  private async refreshCache(): Promise<void> {
    this.dmRoomsCache.clear()
    const dmRooms = await this.getDMRooms()
    for (const roomInfo of dmRooms) {
      const partnerId = roomInfo.invitees?.[0] || ''
      if (partnerId) {
        const existing = this.dmRoomsCache.get(partnerId) || []
        existing.push(roomInfo)
        this.dmRoomsCache.set(partnerId, existing)
      }
    }
  }

  /** 创建与指定用户的私聊房间（默认不加密），刷新缓存并返回房间 ID；失败时抛出异常。 */
  async createDm(userId: string, options?: Partial<CreateDmOptions>): Promise<string> {
    const manager = this.requireManager()

    try {
      const opts = options ?? { userIds: [userId] }
      // 确保 userIds 存在
      if (!opts.userIds) {
        opts.userIds = [userId]
      }
      const roomId = await manager.creation.createDm(opts as CreateDmOptions)
      await this.refreshCache()
      logger.info(`[MatrixDM] 创建私聊房间成功: ${roomId} -> ${userId}`)
      return roomId
    } catch (err) {
      logger.error(`[MatrixDM] 创建私聊房间失败: ${err}`)
      throw err
    }
  }

  /** 创建一个已启用加密的私聊房间；名称中的 Trusted 仅表示房间开启 E2EE，不代表对端设备已验证，设备可信仍须由 SAS 流程单独建立。 */
  async createTrustedDm(userId: string): Promise<string> {
    const manager = this.requireManager()
    try {
      const roomId = await manager.creation.createDm({ userIds: [userId], isEncrypted: true })
      await this.refreshCache()
      logger.info(`[MatrixDM] 创建加密私聊房间成功: ${roomId} -> ${userId}`)
      return roomId
    } catch (err) {
      logger.error(`[MatrixDM] 创建加密私聊房间失败: ${err}`)
      throw err
    }
  }

  /** 获取所有私聊房间信息列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDMRooms(): Promise<DmRoomInfo[]>
  /** 获取所有私聊房间信息列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDMRooms(throwOnError: boolean): Promise<DmRoomInfo[]>
  /** 获取所有私聊房间信息列表；`throwOnError` 为 true 时失败抛出异常。 */
  async getDMRooms(throwOnError: true): Promise<DmRoomInfo[]>
  /** 获取所有私聊房间信息列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDMRooms(throwOnError: false): Promise<DmRoomInfo[]>
  /** 获取所有私聊房间信息列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDMRooms(throwOnError = true): Promise<DmRoomInfo[]> {
    const manager = this.getManager()
    if (!manager) {
      if (!throwOnError) {
        return []
      }
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }
    try {
      return await manager.list.getDMRooms()
    } catch (err) {
      logger.error(`[MatrixDM] 获取DM房间列表失败: ${err}`)
      if (throwOnError) throw err
      return []
    }
  }

  /** 获取与指定用户的私聊房间 ID；不存在或失败且 `throwOnError` 为 false 时返回 null。 */
  async getDmForUser(userId: string): Promise<string | null>
  /** 获取与指定用户的私聊房间 ID；不存在或失败且 `throwOnError` 为 false 时返回 null。 */
  async getDmForUser(userId: string, throwOnError: boolean): Promise<string | null>
  /** 获取与指定用户的私聊房间 ID；`throwOnError` 为 true 时失败抛出异常。 */
  async getDmForUser(userId: string, throwOnError: true): Promise<string | null>
  /** 获取与指定用户的私聊房间 ID；`throwOnError` 为 false 时失败返回 null。 */
  async getDmForUser(userId: string, throwOnError: false): Promise<string | null>
  /** 获取与指定用户的私聊房间 ID；不存在或失败且 `throwOnError` 为 false 时返回 null。 */
  async getDmForUser(userId: string, throwOnError = true): Promise<string | null> {
    const manager = this.getManager()
    if (!manager) {
      if (!throwOnError) {
        return null
      }
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }
    try {
      return manager.list.getDmForUser(userId) ?? null
    } catch (err) {
      logger.error(`[MatrixDM] 获取用户DM房间失败: ${userId} ${err}`)
      if (throwOnError) throw err
      return null
    }
  }

  /** 判断房间是否 DM：与后端 GET /rooms/{roomId}/dm 一致，只看 m.direct；SDK 的「2 人房即 DM」启发式默认关闭，兜底结果不能用于私密会话等安全判断。 */
  async checkRoomIsDm(roomId: string): Promise<boolean> {
    const roomInfo = await this.getDmRoomInfo(roomId)
    return !!roomInfo
  }

  /** 将房间标记为指定用户的私聊（写入 m.direct）并刷新缓存。 */
  async setDmRoom(roomId: string, userId: string): Promise<void> {
    const manager = this.requireManager()

    try {
      await manager.creation.setDmRoom(roomId, userId)
      await this.refreshCache()
      logger.info(`[MatrixDM] 设置房间为私聊: ${roomId} -> ${userId}`)
    } catch (err) {
      logger.error(`[MatrixDM] 设置房间为私聊失败: ${err}`)
      throw err
    }
  }

  /** 将房间从指定用户的私聊列表中移除（删除 m.direct 记录）并刷新缓存。 */
  async removeDmRoom(roomId: string, userId: string): Promise<void> {
    const manager = this.requireManager()

    try {
      await manager.creation.removeDmRoom(roomId, userId)
      await this.refreshCache()
      logger.info(`[MatrixDM] 从私聊列表移除房间: ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixDM] 从私聊列表移除房间失败: ${err}`)
      throw err
    }
  }

  /** 获取私聊房间的对端用户 ID（优先取邀请对象，否则取邀请者）；非私聊房间返回 null。 */
  async getDmPartner(roomId: string): Promise<string | null> {
    const roomInfo = await this.getDmRoomInfo(roomId)
    return roomInfo?.invitees?.[0] ?? roomInfo?.inviter ?? null
  }

  /** 获取指定房间的私聊信息；管理器未就绪且 `throwOnError` 为 false 时返回 null。 */
  async getDmRoomInfo(roomId: string): Promise<DmRoomInfo | null>
  /** 获取指定房间的私聊信息；管理器未就绪且 `throwOnError` 为 false 时返回 null。 */
  async getDmRoomInfo(roomId: string, throwOnError: boolean): Promise<DmRoomInfo | null>
  /** 获取指定房间的私聊信息；管理器未就绪且 `throwOnError` 为 true 时抛出异常。 */
  async getDmRoomInfo(roomId: string, throwOnError: true): Promise<DmRoomInfo | null>
  /** 获取指定房间的私聊信息；管理器未就绪且 `throwOnError` 为 false 时返回 null。 */
  async getDmRoomInfo(roomId: string, throwOnError: false): Promise<DmRoomInfo | null>
  /** 获取指定房间的私聊信息；管理器未就绪且 `throwOnError` 为 false 时返回 null。 */
  async getDmRoomInfo(roomId: string, throwOnError = true): Promise<DmRoomInfo | null> {
    const manager = this.getManager()
    if (!manager) {
      if (!throwOnError) {
        return null
      }
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }
    return manager.list.getDmRoomInfo(roomId)
  }

  /** 获取全部私聊房间信息列表（委托 getDMRooms）；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomInfos(): Promise<DmRoomInfo[]>
  /** 获取全部私聊房间信息列表（委托 getDMRooms）；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomInfos(throwOnError: boolean): Promise<DmRoomInfo[]>
  /** 获取全部私聊房间信息列表（委托 getDMRooms）；`throwOnError` 为 true 时失败抛出异常。 */
  async getDmRoomInfos(throwOnError: true): Promise<DmRoomInfo[]>
  /** 获取全部私聊房间信息列表（委托 getDMRooms）；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomInfos(throwOnError: false): Promise<DmRoomInfo[]>
  /** 获取全部私聊房间信息列表（委托 getDMRooms）；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomInfos(throwOnError = true): Promise<DmRoomInfo[]> {
    return this.getDMRooms(throwOnError)
  }

  /** 批量获取指定用户对应的私聊 Room 对象列表；throwOnError 默认为 true，为 false 时失败返回空数组。 */
  async getDmRoomsByUserIds(userIds: string[]): Promise<Room[]>
  /** 批量获取指定用户对应的私聊 Room 对象列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomsByUserIds(userIds: string[], throwOnError: boolean): Promise<Room[]>
  /** 批量获取指定用户对应的私聊 Room 对象列表；`throwOnError` 为 true 时失败抛出异常。 */
  async getDmRoomsByUserIds(userIds: string[], throwOnError: true): Promise<Room[]>
  /** 批量获取指定用户对应的私聊 Room 对象列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomsByUserIds(userIds: string[], throwOnError: false): Promise<Room[]>
  /** 批量获取指定用户对应的私聊 Room 对象列表；`throwOnError` 为 false 时失败返回空数组。 */
  async getDmRoomsByUserIds(userIds: string[], throwOnError = true): Promise<Room[]> {
    const manager = this.getManager()
    if (!manager) {
      if (!throwOnError) {
        return []
      }
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }
    const client = matrixClientService.getClient()
    if (!client) {
      if (!throwOnError) {
        return []
      }
      throw new Error(this.t('matrix_error.common.client_not_initialized'))
    }

    try {
      const userDmMap = await manager.list.getDirectRoomsByUser()
      const rooms: Room[] = []

      for (const userId of userIds) {
        const roomIds = userDmMap[userId] || []
        for (const roomId of roomIds) {
          const room = client.getRoom(roomId)
          if (room) {
            rooms.push(room)
          }
        }
      }
      return rooms
    } catch (err) {
      logger.error(`[MatrixDM] 批量获取DM房间失败: ${err}`)
      if (throwOnError) throw err
      return []
    }
  }

  /** 从服务器拉取 m.direct 的 user→roomIds 映射，失败时记录日志并抛出异常。 */
  async getDirectRoomsFromServer(): Promise<IDirectRoomsMap> {
    try {
      return await this.requireManager().list.getDirectRoomsFromServer()
    } catch (err) {
      logger.error(`[MatrixDM] 从服务器获取DM房间失败: ${err}`)
      throw err
    }
  }

  /** 更新房间的直连用户列表（m.direct）并刷新缓存。 */
  async updateDirectRoom(roomId: string, userIds: string[]): Promise<void> {
    try {
      await this.requireManager().creation.updateDirectRoom(roomId, userIds)
      await this.refreshCache()
    } catch (err) {
      logger.error(`[MatrixDM] 更新DM房间失败: ${roomId} ${err}`)
      throw err
    }
  }

  /** 向服务器确认指定房间是否为私聊房间；管理器未就绪且 `throwOnError` 为 false 时返回 false。 */
  async isDmRoomFromServer(roomId: string, throwOnError = true): Promise<boolean> {
    const manager = this.getManager()
    if (!manager) {
      if (!throwOnError) {
        return false
      }
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }

    return manager.list.isDmRoomFromServer(roomId, throwOnError)
  }

  /** 从服务器获取指定房间的私聊对端信息；管理器未就绪且 `throwOnError` 为 false 时返回 null。 */
  async getDmPartnerFromServer(roomId: string, throwOnError = true): Promise<DmPartnerResponse | null> {
    const manager = this.getManager()
    if (!manager) {
      if (!throwOnError) {
        return null
      }
      throw new Error(this.t('matrix_error.room.direct_message_manager_not_initialized'))
    }

    return manager.list.getDmPartnerFromServer(roomId, throwOnError)
  }

  /** 按房间 ID 获取 Room 对象，不存在或客户端未就绪时返回 null。 */
  async getDmRoom(roomId: string): Promise<Room | null> {
    const client = matrixClientService.getClient()
    return client?.getRoom(roomId) ?? null
  }

  /** 从内存缓存读取指定用户的私聊房间信息列表。 */
  getCachedDmRooms(userId: string): DmRoomInfo[] {
    return this.dmRoomsCache.getByUser(userId)
  }

  /** 按房间 ID 从内存缓存读取私聊信息，未命中返回 null。 */
  getCachedDmRoomInfoByRoomId(roomId: string): DmRoomInfo | null {
    return this.dmRoomsCache.getByRoomId(roomId)
  }

  /** 获取内存缓存中全部私聊房间的快照（userId → 私聊信息列表）。 */
  getAllCachedDmRooms(): Map<string, DmRoomInfo[]> {
    return this.dmRoomsCache.snapshot()
  }

  /** 取得或创建与某人的私聊房间；encrypted 省略时落到本机「新私聊默认加密」偏好而不是硬编码 false。 */
  async getOrCreateDmRoom(userId: string, encrypted?: boolean): Promise<string> {
    try {
      const existingRoomId = await this.getDmForUser(userId)
      if (existingRoomId && (await this.ensureDmRoomJoined(existingRoomId))) {
        logger.info(`[MatrixDM] 使用现有私聊房间: ${existingRoomId}`)
        return existingRoomId
      }

      const shouldEncrypt = resolveDmEncryption(encrypted, loadDmPrivacyPreferences())

      if (shouldEncrypt) {
        return this.createTrustedDm(userId)
      }
      return this.createDm(userId)
    } catch (err) {
      logger.error(`[MatrixDM] 获取或创建DM房间失败: ${userId} ${err}`)
      throw err
    }
  }

  /** 确保被复用的 DM 房间当前用户可发送消息：m.direct 可能残留仅邀请未接受的房间，返回 false 表示不可复用，调用方应新建 DM。 */
  async ensureDmRoomJoined(roomId: string): Promise<boolean> {
    const client = matrixClientService.getClient()
    const membership = client?.getRoom(roomId)?.getMyMembership?.()

    if (membership === 'invite') {
      try {
        await matrixRoomActionFacade.joinRoom(roomId)
        logger.info(`[MatrixDM] 已接受私聊房间邀请: ${roomId}`)
        return true
      } catch (err) {
        logger.error(`[MatrixDM] 接受私聊房间邀请失败: ${roomId} ${err}`)
        return false
      }
    }

    // join / 尚未同步到本地（undefined）沿用旧行为；leave / ban 不可复用
    return membership !== 'leave' && membership !== 'ban'
  }

  /** 获取私聊房间列表并按最后消息时间倒序排序。 */
  async getDmRoomList(): Promise<DmRoomInfo[]> {
    const roomInfos = await this.getDMRooms()
    return roomInfos.sort((a, b) => {
      const aTime = a.lastMessage?.timestamp ?? 0
      const bTime = b.lastMessage?.timestamp ?? 0
      return bTime - aTime
    })
  }

  /** 获取存在未读消息的私聊房间列表。 */
  async getUnreadDmRooms(): Promise<DmRoomInfo[]> {
    const roomInfos = await this.getDMRooms()
    return roomInfos.filter((room) => (room.unreadCount ?? 0) > 0)
  }

  /** 统计全部私聊房间的未读消息总数。 */
  async getTotalUnreadCount(): Promise<number> {
    return (await this.getDMRooms()).reduce((sum, room) => sum + (room.unreadCount ?? 0), 0)
  }

  /** 停止服务：清空 DirectMessageManager 引用与私聊缓存。 */
  stop(): void {
    this.dmManager = null
    this.observedClient = null
    this.dmRoomsCache.clear()
    logger.info('[MatrixDM] DirectMessageService 已停止')
  }
}

export const matrixDirectMessageService = new MatrixDirectMessageService()
