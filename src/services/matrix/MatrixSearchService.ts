import { DEFAULT_SEARCH_LIMIT } from '@/common/constants'
import { useI18nGlobal } from '@/services/i18n'
import type { IContent, MatrixClient, Room } from '@/services/matrix/sdk'
import type { SearchEventContext } from '@/types/matrix-api'
import { createLogger } from '@/utils/Logger'
import type { SearchMessageHit } from '@/workers/matrixWorkerTypes'
import { matrixClientService } from './MatrixClientService'
import { matrixWorkerHost } from './MatrixWorkerHost'
import { isPrivateRoom } from './privateChat/privateRoomRegistry'
import {
  fetchPublicRoomsPage,
  type PublicRoomsPage,
  type RoomSearchResult,
  type SearchPublicRoomsOptions
} from './publicRoomsDirectory'

export type { PublicRoomsPage, RoomSearchResult, SearchPublicRoomsOptions } from './publicRoomsDirectory'

const logger = createLogger('MatrixSearchService')

export interface UserSearchResult {
  userId: string
  displayName?: string | undefined
  avatarUrl?: string | undefined
}

export interface SearchResult {
  roomId: string
  eventId: string
  sender: string
  content: IContent
  timestamp: number
  roomName?: string | undefined
  context?: SearchEventContext | undefined
}

interface MatrixSearchEventResult {
  result: {
    room_id: string
    event_id: string
    sender: string
    content: IContent
    origin_server_ts: number
  }
  context?: {
    profile_info?: Record<string, { displayname?: string }>
    events_before?: unknown[]
    events_after?: unknown[]
  }
}

interface MatrixSearchResponse {
  search_categories?: {
    room_events?: {
      results?: MatrixSearchEventResult[]
      count?: number
      highlights?: string[]
    }
  }
}

type SearchSource = 'remote' | 'local' | 'hybrid'

interface SearchMessagesOptions {
  roomId?: string
  limit?: number
  beforeLimit?: number
  afterLimit?: number
  source?: SearchSource
}

/**
 * SearchManager 实例类型。
 *
 * 注：`matrix-js-sdk/search` 子路径在 package.json exports 中未导出，
 * 但 MatrixClient.getSearchManager() 已在 matrix-client-extensions.d.ts 中声明，
 * 这里通过 MatrixClient 访问器返回类型派生，保持与其他 Manager 一致的类型模式。
 */
type SearchManagerInstance = ReturnType<NonNullable<MatrixClient['getSearchManager']>>

interface ServerRoomSearchResult {
  room_id: string
  name?: string
  avatar_url?: string
  num_joined_members?: number
}

class MatrixSearchService {
  private getSearchMgr(): SearchManagerInstance {
    const client = matrixClientService.getClient()
    if (!client) {
      throw new Error(useI18nGlobal().t('matrix_error.common.client_not_initialized'))
    }
    const fn = (client as { getSearchManager?: () => SearchManagerInstance }).getSearchManager
    if (typeof fn !== 'function') {
      throw new Error('MatrixClient.getSearchManager is not available; SDK 未初始化')
    }
    return fn.call(client)
  }

  private async searchMessagesRemote(query: string, options?: SearchMessagesOptions): Promise<SearchResult[]> {
    const response = await this.getSearchMgr().searchMessageText({
      term: query,
      ...(options?.roomId !== undefined ? { room_id: options.roomId } : {}),
      limit: options?.limit || 20,
      before_limit: options?.beforeLimit || 3,
      after_limit: options?.afterLimit || 3,
      order_by_recency: true,
      include_state: true
    })
    return this.parseSearchResults(response as MatrixSearchResponse)
  }

  private mapWorkerMessageResults(results: SearchMessageHit[]): SearchResult[] {
    return results.map((result) => ({
      roomId: result.roomId,
      eventId: result.eventId,
      sender: result.sender,
      content: {
        body: result.preview,
        msgtype: 'm.text'
      },
      timestamp: result.timestamp,
      roomName: this.resolveMessageRoomName(result.roomId)
    }))
  }

  /** 消息搜索结果的房间标题：优先房间名，其次单聊对端昵称，最后回退 roomId。无名称的 DM 房间直接用 roomId 作为标题会让用户看到裸 Matrix ID。 */
  private resolveMessageRoomName(roomId: string, fallbackName?: string): string {
    const client = matrixClientService.getClient()
    const room = client?.getRoom(roomId)
    const roomName = room?.name?.trim()
    if (roomName) {
      return roomName
    }

    const fallback = fallbackName?.trim()
    if (fallback && fallback !== roomId) {
      return fallback
    }

    try {
      const me = client?.getUserId()
      const others = room?.getJoinedMembers?.().filter((member) => member.userId !== me) ?? []
      if (others.length === 1) {
        return others[0].name || others[0].rawDisplayName || roomId
      }
    } catch {
      // 房间成员解析失败时保持 roomId 回退，不阻断搜索结果展示
    }

    return roomId
  }

  /**
   * D-05：兜底扫描房间时间线里的明文事件。
   * 加密房间服务端索引不到明文，冷启动时 Worker 索引也可能尚未覆盖历史，
   * 此时直接匹配当前已解密的时间线事件，避免「明明看得到消息却搜不到」。
   */
  private searchRoomTimeline(roomId: string, query: string, limit: number): SearchResult[] {
    const room = matrixClientService.getClient()?.getRoom(roomId)
    const timeline = room?.getLiveTimeline?.()
    if (!timeline || typeof timeline.getEvents !== 'function') return []
    const keyword = query.trim().toLowerCase()
    if (!keyword) return []
    const results: SearchResult[] = []
    const seen = new Set<string>()
    for (const event of timeline.getEvents()) {
      if (event.getType() !== 'm.room.message' || event.isRedacted?.() === true) continue
      const content = event.getContent()
      if (content?.msgtype !== 'm.text' && content?.msgtype !== 'm.emote' && content?.msgtype !== 'm.notice') {
        continue
      }
      const body = typeof content.body === 'string' ? content.body : ''
      const eventId = event.getId()
      const sender = event.getSender()
      if (!body.toLowerCase().includes(keyword) || !eventId || !sender || seen.has(eventId)) continue
      seen.add(eventId)
      results.push({ roomId, eventId, sender, content, timestamp: event.getTs() })
    }
    results.sort((a, b) => b.timestamp - a.timestamp)
    if (results.length > 0) {
      logger.info(`[MatrixSearch] 房间时间线兜底搜索命中: room=${roomId} query="${query}" 命中 ${results.length} 条`)
    }
    return results.slice(0, limit)
  }

  private async searchMessagesLocal(query: string, options?: SearchMessagesOptions): Promise<SearchResult[]> {
    if (!matrixWorkerHost.isStarted) {
      return []
    }

    const response = await matrixWorkerHost.querySearchIndex({
      term: query,
      scope: 'messages',
      ...(options?.roomId !== undefined ? { roomId: options.roomId } : {}),
      limit: options?.limit || 20,
      offset: 0
    })

    return this.mapWorkerMessageResults(response.messages || [])
  }

  private toUserSearchResults(
    results: Array<{ user_id: string; display_name?: string; avatar_url?: string }>
  ): UserSearchResult[] {
    return results.map((user) => ({
      userId: user.user_id,
      displayName: user.display_name,
      avatarUrl: user.avatar_url
    }))
  }

  /**
   * 全局/跨房间搜索必须排除私密房间（F6）：私密房内容只能在解锁后的房间内可见，
   * 不能被全局搜索、消息搜索或房间搜索旁路暴露。
   */
  private excludePrivateRooms<T extends { roomId: string }>(results: T[]): T[] {
    return results.filter((item) => !isPrivateRoom(item.roomId))
  }

  /** 搜索消息，按 `options.source` 选择数据来源： `local` 仅本地索引；`hybrid` 先本地、不足 limit 时回退远程；默认 `remote` 走服务端搜索。失败时记录日志并抛出异常。 */
  async searchMessages(query: string, options?: SearchMessagesOptions): Promise<SearchResult[]> {
    const source = options?.source || 'remote'
    // 指定 roomId 属于房间内搜索：调用方已在房间内（且私密房需先解锁），不做全局隐藏。
    const isScopedRoomSearch = Boolean(options?.roomId)

    try {
      if (source === 'local') {
        const localResults = await this.searchMessagesLocal(query, options)
        logger.info(`[MatrixSearch] 本地搜索完成: "${query}" 找到 ${localResults.length} 条结果`)
        return isScopedRoomSearch ? localResults : this.excludePrivateRooms(localResults)
      }

      if (source === 'hybrid') {
        const localResults = await this.searchMessagesLocal(query, options)
        const visibleLocal = isScopedRoomSearch ? localResults : this.excludePrivateRooms(localResults)
        const limit = options?.limit || 20
        if (visibleLocal.length >= limit) {
          logger.info(`[MatrixSearch] 混合搜索命中本地索引: "${query}" 找到 ${visibleLocal.length} 条结果`)
          return visibleLocal
        }

        const remoteResults = await this.searchMessagesRemote(query, options)
        const visibleRemote = isScopedRoomSearch ? remoteResults : this.excludePrivateRooms(remoteResults)
        logger.info(`[MatrixSearch] 混合搜索回退远程: "${query}" 找到 ${visibleRemote.length} 条结果`)
        return visibleRemote
      }

      const results = await this.searchMessagesRemote(query, options)
      const visible = isScopedRoomSearch ? results : this.excludePrivateRooms(results)

      logger.info(`[MatrixSearch] 远程搜索完成: "${query}" 找到 ${visible.length} 条结果`)
      return visible
    } catch (err) {
      logger.error(`[MatrixSearch] 搜索失败: ${err}`)
      throw err
    }
  }

  private parseSearchResults(response: MatrixSearchResponse): SearchResult[] {
    const results: SearchResult[] = []
    const roomEvents = response.search_categories?.room_events

    if (!roomEvents?.results) return results

    for (const result of roomEvents.results) {
      const event = result.result
      const context = result.context

      results.push({
        roomId: event.room_id,
        eventId: event.event_id,
        sender: event.sender,
        content: event.content,
        timestamp: event.origin_server_ts,
        roomName: this.resolveMessageRoomName(event.room_id, context?.profile_info?.[event.room_id]?.displayname),
        context: context
          ? {
              eventsBefore: (context.events_before || []) as SearchEventContext['eventsBefore'],
              eventsAfter: (context.events_after || []) as SearchEventContext['eventsAfter']
            }
          : undefined
      })
    }

    return results
  }

  /** 在指定房间内搜索历史消息，返回结果、总数与高亮关键词。用于房间内 F2 搜索面板：结果供跳转到对应消息位置。 */
  async searchRoomMessages(
    roomId: string,
    query: string
  ): Promise<{ results: SearchResult[]; count: number; highlights: string[] }> {
    if (!query.trim()) {
      return { results: [], count: 0, highlights: [] }
    }

    // 客户端初始化校验由 getSearchMgr() 完成
    // 调用 getSearchMgr() 仅用于在 query.trim() 通过后提前抛错
    if (!matrixClientService.getClient()) {
      throw new Error(useI18nGlobal().t('matrix_error.common.client_not_initialized'))
    }

    // 加密房间的服务端搜索索引不到明文内容（K-71），先查本地 Worker 索引；
    // 本地没有命中再回退远程，兼容未开启加密索引或本地索引尚未就绪的场景。
    try {
      const localResults = await this.searchMessagesLocal(query, { roomId, limit: DEFAULT_SEARCH_LIMIT })
      if (localResults.length > 0) {
        logger.info(`[MatrixSearch] 房间内本地搜索完成: room=${roomId} query="${query}" 找到 ${localResults.length} 条`)
        return {
          results: localResults,
          count: localResults.length,
          highlights: [query.trim()]
        }
      }
    } catch (err) {
      logger.warn(`[MatrixSearch] 房间内本地搜索失败，回退远程: ${err}`)
    }

    const timelineResults = this.searchRoomTimeline(roomId, query, DEFAULT_SEARCH_LIMIT)
    if (timelineResults.length > 0) {
      return { results: timelineResults, count: timelineResults.length, highlights: [query.trim()] }
    }

    try {
      const response = await this.getSearchMgr().searchMessageText({
        term: query,
        room_id: roomId,
        limit: DEFAULT_SEARCH_LIMIT,
        order_by_recency: true
      })

      const typed = response as MatrixSearchResponse
      const results = this.parseSearchResults(typed)
      const roomEvents = typed.search_categories?.room_events

      logger.info(`[MatrixSearch] 房间内搜索完成: room=${roomId} query="${query}" 找到 ${results.length} 条`)

      return {
        results,
        count: roomEvents?.count ?? results.length,
        highlights: roomEvents?.highlights ?? []
      }
    } catch (err) {
      logger.error(`[MatrixSearch] 房间内搜索失败: ${err}`)
      throw err
    }
  }

  /** 搜索用户：优先调用 `search_recipients`（按可见性过滤并附带在线态），端点缺失或无结果时回退用户目录搜索；遇到 401/403 认证类错误返回空数组。 */
  async searchUsers(query: string, limit: number = 10): Promise<UserSearchResult[]> {
    if (!matrixClientService.getClient()) {
      throw new Error(useI18nGlobal().t('matrix_error.common.client_not_initialized'))
    }

    try {
      const manager = this.getSearchMgr()

      // search_recipients：按可见性过滤并附带在线态，优先用于邀请/选人场景；
      // 端点缺失或无结果时回退到用户目录搜索，保持原有搜索行为。
      if (typeof manager.searchRecipients === 'function') {
        try {
          const recipientResponse = await manager.searchRecipients({ term: query, limit })
          const recipientResults = this.toUserSearchResults(
            (recipientResponse.results ?? []) as Array<{ user_id: string; display_name?: string; avatar_url?: string }>
          )
          if (recipientResults.length > 0) {
            logger.info(`[MatrixSearch] 收件人搜索完成: "${query}" 找到 ${recipientResults.length} 个用户`)
            return recipientResults
          }
        } catch (err) {
          logger.warn(`[MatrixSearch] search_recipients 不可用，回退用户目录: ${err}`)
        }
      }

      const response = await manager.searchUserDirectory({
        term: query,
        limit
      })

      const results = this.toUserSearchResults(response.results || [])

      logger.info(`[MatrixSearch] 用户搜索完成: "${query}" 找到 ${results.length} 个用户`)
      return results
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      if (
        errMsg.includes('M_UNAUTHORIZED') ||
        errMsg.includes('401') ||
        errMsg.includes('M_FORBIDDEN') ||
        errMsg.includes('403')
      ) {
        logger.info(`[MatrixSearch] 用户搜索需要认证 (${errMsg.includes('403') ? '403' : '401'})`)
        return []
      }
      logger.error(`[MatrixSearch] 用户搜索失败: ${err}`)
      throw err
    }
  }

  /** 搜索房间：空查询或客户端未初始化时返回空数组；优先调用服务端 `roomManager.searchRooms`，失败时回退到本地房间名/房间 ID 过滤。 */
  async searchRooms(query: string): Promise<RoomSearchResult[]> {
    const client = matrixClientService.getClient()
    if (!client) return []

    const term = query.trim()
    if (!term) return []

    try {
      // 服务端 search_rooms：与 Element 一致走 roomManager，避免本地 includes 漏搜未加载房间
      const response = await client.getRoomManager().searchRooms(term, 20)
      const results = this.excludePrivateRooms(
        this.toServerRoomSearchResults(client, (response.results || []) as ServerRoomSearchResult[])
      )
      logger.info(`[MatrixSearch] 搜索房间成功: "${term}" 找到 ${results.length} 个房间`)
      return results
    } catch (error) {
      logger.warn(`[MatrixSearch] 服务端房间搜索失败，回退本地过滤: ${error}`)
      return this.excludePrivateRooms(this.searchRoomsLocally(client, term))
    }
  }

  private searchRoomsLocally(client: MatrixClient, query: string): RoomSearchResult[] {
    const lowerQuery = query.toLowerCase()

    return client
      .getRooms()
      .filter((room) => {
        const roomName = room.name?.toLowerCase() || ''
        const roomId = room.roomId.toLowerCase()
        return roomName.includes(lowerQuery) || roomId.includes(lowerQuery)
      })
      .map((room) => this.toRoomSearchResult(room, client.getUserId() || ''))
      .sort((a, b) => a.roomName.localeCompare(b.roomName))
  }

  private toServerRoomSearchResults(client: MatrixClient, rooms: ServerRoomSearchResult[]): RoomSearchResult[] {
    const myUserId = client.getUserId() || ''
    return rooms
      .map((item) => {
        const localRoom = client.getRoom(item.room_id)
        if (localRoom) {
          return {
            ...this.toRoomSearchResult(localRoom, myUserId),
            roomName: localRoom.name || item.name || item.room_id,
            avatarUrl: localRoom.getMxcAvatarUrl() || item.avatar_url || undefined,
            memberCount: localRoom.getJoinedMemberCount() || item.num_joined_members || 0
          }
        }

        return {
          roomId: item.room_id,
          roomName: item.name || item.room_id,
          avatarUrl: item.avatar_url || undefined,
          memberCount: item.num_joined_members || 0,
          isJoined: true,
          isDirect: false
        }
      })
      .sort((a, b) => a.roomName.localeCompare(b.roomName))
  }

  private toRoomSearchResult(room: Room, myUserId: string): RoomSearchResult {
    const member = room.getMember(myUserId)
    const isSpaceRoom = typeof room.isSpaceRoom === 'function' ? (room.isSpaceRoom() as boolean) : false
    const dmInviter = (room as Room & { getDMInviter?: () => string | undefined }).getDMInviter?.()
    return {
      roomId: room.roomId,
      roomName: room.name || room.roomId,
      avatarUrl: room.getMxcAvatarUrl() || undefined,
      memberCount: room.getJoinedMemberCount(),
      isJoined: member?.membership === 'join',
      // 与 MatrixRoomStoreAdapter 一致的 DM 判定：优先用 dmInviter，回退到成员数
      isDirect: isSpaceRoom ? false : dmInviter !== undefined || room.getJoinedMembers().length <= 2
    }
  }

  /** 分页搜索公开房间目录。SearchManager 无等价方法，保留 client.publicRooms。空查询时不传 filter，用于浏览公共目录首页。 */
  async searchPublicRoomsPage(query: string, options?: SearchPublicRoomsOptions): Promise<PublicRoomsPage> {
    const client = matrixClientService.getClient()
    if (!client) {
      throw new Error(useI18nGlobal().t('matrix_error.common.client_not_initialized'))
    }

    try {
      const page = await fetchPublicRoomsPage(client, query, options)
      logger.info(`[MatrixSearch] 搜索公开房间成功: "${query.trim()}" 找到 ${page.rooms.length} 个房间`)
      return page
    } catch (err) {
      logger.error(`[MatrixSearch] 搜索公开房间失败: ${err}`)
      throw err
    }
  }

  /** 搜索公开房间目录（单页结果，兼容既有调用方）。 */
  async searchPublicRooms(query: string, server?: string): Promise<RoomSearchResult[]> {
    const page = await this.searchPublicRoomsPage(query, server !== undefined ? { server } : undefined)
    return page.rooms
  }
}

export const matrixSearchService = new MatrixSearchService()
