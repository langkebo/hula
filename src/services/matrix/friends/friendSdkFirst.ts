import { createLogger } from '@/utils/Logger'
import { unknownToObject } from '@/utils/typeGuard'
import { type SynapseDmInfo, synapseDmExtensionService } from '../extensions/SynapseDmExtensionService'
import { synapseFriendExtensionService } from '../extensions/SynapseFriendExtensionService'
import { matrixFriendSync } from './MatrixFriendSync'

const logger = createLogger('MatrixFriendService')

const FRIEND_LIST_PAGE_SIZE = 200

export interface FriendSearchApiItem {
  user_id: string
  display_name?: string | undefined
  avatar_url?: string | undefined
}

function toSearchApiItem(r: { user_id: string; displayname?: string; avatar_url?: string }): FriendSearchApiItem {
  return {
    user_id: r.user_id,
    display_name: (unknownToObject(r)?.display_name as string | undefined) ?? r.displayname,
    avatar_url: r.avatar_url
  }
}

/** 读取好友 DM 房间：优先 SDK FriendManager，缺失或失败时降级 REST。 */
export async function getFriendDmRoomSdkFirst(userId: string): Promise<SynapseDmInfo> {
  const manager = await matrixFriendSync.ensureFriendManager(false)
  if (manager && typeof manager.getFriendDm === 'function') {
    try {
      const result = await manager.getFriendDm(userId)
      const roomId = result?.room_id ?? null
      const info: SynapseDmInfo = { room_id: roomId || null, exists: Boolean(roomId) }
      logger.info(`[MatrixFriend] 获取好友 DM 房间（SDK）: userId=${userId}, roomId=${info.room_id || '(none)'}`)
      return info
    } catch (sdkErr) {
      logger.warn(`[MatrixFriend] FriendManager 获取 DM 房间失败，回退 REST: ${sdkErr}`)
    }
  }
  const result = await synapseDmExtensionService.getDmRoom(userId)
  logger.info(`[MatrixFriend] 获取好友 DM 房间: userId=${userId}, roomId=${result.room_id || '(none)'}`)
  return result
}

/** 创建（或复用）好友 DM 房间：优先 SDK FriendManager，缺失或失败时降级 REST。 */
export async function createFriendDmRoomSdkFirst(userId: string, isPrivate: boolean): Promise<string | null> {
  const manager = await matrixFriendSync.ensureFriendManager(false)
  if (manager && typeof manager.createFriendDm === 'function') {
    try {
      const result = await manager.createFriendDm(userId, { isPrivate })
      if (!result?.room_id) {
        logger.warn(`[MatrixFriend] SDK 未返回 DM 房间: userId=${userId}, isPrivate=${isPrivate}`)
        return null
      }
      logger.info(`[MatrixFriend] SDK 创建 DM 房间: userId=${userId}, isPrivate=${isPrivate}, roomId=${result.room_id}`)
      return result.room_id
    } catch (sdkErr) {
      logger.warn(`[MatrixFriend] FriendManager 创建 DM 房间失败，回退 REST: ${sdkErr}`)
    }
  }
  const result = await synapseDmExtensionService.createPrivateDm(userId, isPrivate)
  if (!result.room_id) {
    logger.warn(`[MatrixFriend] 服务端未返回 DM 房间: userId=${userId}, isPrivate=${isPrivate}`)
    return null
  }
  logger.info(`[MatrixFriend] 服务端创建 DM 房间: userId=${userId}, isPrivate=${isPrivate}, roomId=${result.room_id}`)
  return result.room_id
}

/** 搜索好友：优先 SDK FriendManager，缺失或失败时降级 REST；空白查询直接返回空数组。 */
export async function searchFriendsSdkFirst(
  query: string,
  options?: { mode?: 'fuzzy' | 'exact'; limit?: number }
): Promise<FriendSearchApiItem[]> {
  const trimmed = query.trim()
  if (!trimmed) return []
  const manager = await matrixFriendSync.ensureFriendManager(false)
  if (manager && typeof manager.searchFriendsAdvanced === 'function') {
    try {
      const response = await manager.searchFriendsAdvanced({
        q: trimmed,
        mode: options?.mode ?? 'fuzzy',
        limit: options?.limit ?? 20
      })
      return (response?.results ?? []).map(toSearchApiItem)
    } catch (sdkErr) {
      logger.warn(`[MatrixFriend] FriendManager 搜索好友失败，回退 REST: ${sdkErr}`)
    }
  }
  const results = await synapseFriendExtensionService.searchFriends(query, options)
  return results.map(toSearchApiItem)
}

/** 读取一页好友：优先 SDK FriendManager，缺失或失败时降级 REST；游标原地打转时终止分页。 */
export async function loadFriendsPageSdkFirst(
  from?: string
): Promise<{ friends: Array<{ user_id: string }>; nextBatch: string | null }> {
  const manager = await matrixFriendSync.ensureFriendManager(false)
  if (manager && typeof manager.getFriendsPage === 'function') {
    try {
      const page = await manager.getFriendsPage({ limit: FRIEND_LIST_PAGE_SIZE, ...(from ? { from } : {}) })
      const friends = Array.isArray(page?.friends) ? page.friends : []
      const rawNext = page?.nextBatch ?? null
      return { friends, nextBatch: rawNext && rawNext !== from ? rawNext : null }
    } catch (sdkErr) {
      logger.warn(`[MatrixFriend] FriendManager 获取好友页失败，回退 REST: ${sdkErr}`)
    }
  }
  return synapseFriendExtensionService.getFriendsPage(from)
}
