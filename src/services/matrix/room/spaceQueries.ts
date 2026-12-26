/**
 * Space 服务 — 查询操作模块。
 *
 * 从 MatrixSpaceService 抽离，包含父空间查询、搜索、用户空间列表、公开空间列表。
 * 采用工厂模式，接收 getClient/getSpaceManager 依赖。
 */

import { SPACE_SEARCH_LIMIT } from '@/common/constants'
import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'
import type { IPublicRoomsChunkRoom, MatrixClient, Room } from '../sdk'
import type { Space as SdkSpace, SpaceManager as SdkSpaceManager } from '../sdk-compat'
import type { SpaceInfo } from './MatrixSpaceService'
import {
  getSpaceChildIds,
  normalizeSpaceJoinRule,
  normalizeSpaceTreePathItems,
  roomToSpaceInfo,
  sdkSpaceToSpaceInfo
} from './spaceHelpers'

const logger = createLogger('SpaceQueries')

/** 冷启动等待客户端/管理器扩展就绪的上限 */
const SPACE_CLIENT_READY_TIMEOUT_MS = 3000
/** 单次空间查询的上限 */
const SPACE_QUERY_TIMEOUT_MS = 3000

/** 客户端尚未就绪（冷启动等待超时） */
export class SpaceClientNotReadyError extends Error {
  constructor(cause?: unknown) {
    super('空间服务尚未就绪，请重试')
    this.name = 'SpaceClientNotReadyError'
    this.cause = cause
  }
}

/** 空间查询超时（与「确实没有空间」区分，便于 UI 展示重试） */
export class SpaceQueryTimeoutError extends Error {
  constructor() {
    super('空间数据加载超时，请重试')
    this.name = 'SpaceQueryTimeoutError'
  }
}

function withQueryTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SpaceQueryTimeoutError()), SPACE_QUERY_TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function resolveSpaceRoom(client: MatrixClient | undefined, space: SdkSpace): Room | undefined {
  try {
    const roomId = space.room_id || space.space_id
    return roomId ? (client?.getRoom?.(roomId) ?? undefined) : undefined
  } catch {
    return undefined
  }
}

/** 优先用 vendor 空间统计（getSpaceStats）作为成员/子房间计数，失败时回退本地房间 */
async function enrichSpaceInfos(
  manager: SdkSpaceManager,
  spaces: SdkSpace[],
  client: MatrixClient | undefined
): Promise<SpaceInfo[]> {
  return Promise.all(
    spaces.map(async (space) => {
      const room = resolveSpaceRoom(client, space)
      if (typeof manager.query.getSpaceStats !== 'function') {
        return sdkSpaceToSpaceInfo(space, room)
      }
      try {
        const stats = await manager.query.getSpaceStats(space.space_id)
        return sdkSpaceToSpaceInfo(space, room, {
          memberCount: stats.memberCount,
          childCount: stats.childCount
        })
      } catch {
        return sdkSpaceToSpaceInfo(space, room)
      }
    })
  )
}

/** 创建空间查询实例
 */
export function createSpaceQueries(getClient: () => MatrixClient, getSpaceManager: () => SdkSpaceManager) {
  const safeGetClient = (): MatrixClient | undefined => {
    try {
      return getClient()
    } catch {
      return undefined
    }
  }

  /** 冷启动直达空间页时等待客户端/管理器扩展就绪，避免未就绪直接查询得到「空空间」 */
  async function ensureReadyClient(): Promise<MatrixClient> {
    const immediate = safeGetClient()
    if (
      immediate &&
      typeof (immediate as { whenManagerExtensionsReady?: unknown }).whenManagerExtensionsReady !== 'function'
    ) {
      return immediate
    }
    const waiter = matrixClientService.waitForClientReady
    if (typeof waiter !== 'function') {
      if (immediate) return immediate
      throw new SpaceClientNotReadyError()
    }
    try {
      return await waiter.call(matrixClientService, { timeoutMs: SPACE_CLIENT_READY_TIMEOUT_MS })
    } catch (err) {
      if (immediate) return immediate
      throw new SpaceClientNotReadyError(err)
    }
  }

  return {
    /** 获取房间父空间列表
     */
    async getRoomParentSpaces(roomId: string): Promise<SpaceInfo[]> {
      try {
        const manager = getSpaceManager()
        const spaces = await manager.query.getRoomParentSpaces(roomId)
        return await enrichSpaceInfos(manager, spaces, safeGetClient())
      } catch (err) {
        logger.error(`[Space] 获取父空间失败: ${err}`)
        return []
      }
    },

    /** 搜索空间
     *
     * 默认吞掉错误返回空列表（保持既有行为）；`throwOnError` 供需要区分「无结果」与
     * 「请求失败」的 UI 使用。
     */
    async searchSpaces(
      query: string,
      limit = SPACE_SEARCH_LIMIT,
      options?: { throwOnError?: boolean }
    ): Promise<SpaceInfo[]> {
      if (!query.trim()) return []
      try {
        const manager = getSpaceManager()
        const spaces = await manager.query.searchSpaces(query, limit)
        return await enrichSpaceInfos(manager, spaces, safeGetClient())
      } catch (err) {
        logger.error(`[Space] 搜索空间失败: ${err}`)
        if (options?.throwOnError) throw err
        return []
      }
    },

    /** 获取用户空间列表
     *
     * 冷启动先等待客户端/管理器扩展就绪（上限 3s），查询上限 3s；
     * 失败/超时且本地无可用空间缓存时抛出错误，供 UI 展示重试而不是误显示「暂无空间」。
     */
    async getUserSpaces(): Promise<SpaceInfo[]> {
      const client = await ensureReadyClient()
      try {
        const manager = getSpaceManager()
        const spaces = await withQueryTimeout(manager.query.getUserSpaces())
        return await enrichSpaceInfos(manager, spaces, client)
      } catch (err) {
        logger.error(`[Space] SpaceManager 获取用户 Spaces 失败，回退: ${err}`)
        const fallbackClients: Array<MatrixClient | undefined> = [client]
        try {
          const serviceClient = matrixClientService.getClient()
          if (serviceClient && serviceClient !== client) fallbackClients.push(serviceClient)
        } catch {
          /* ignore */
        }
        for (const fallbackClient of fallbackClients) {
          try {
            const rooms = fallbackClient?.getRooms?.() ?? []
            const fallback = rooms
              .filter((room: Room) => room.isSpaceRoom())
              .map((room: Room) => roomToSpaceInfo(room, getSpaceChildIds))
            if (fallback.length > 0) return fallback
          } catch (fallbackErr) {
            logger.error(`[Space] 回退获取用户 Spaces 也失败: ${fallbackErr}`)
          }
        }
        throw err instanceof Error ? err : new Error(String(err))
      }
    },

    /** 获取公开空间列表
     *
     * 默认吞掉错误返回空列表（保持既有行为）；`throwOnError` 供需要区分「无结果」与
     * 「请求失败」的 UI 使用（主路径与回退路径均失败时抛出回退错误）。
     */
    async getPublicSpaces(limit: number = 50, options?: { throwOnError?: boolean }): Promise<SpaceInfo[]> {
      try {
        const manager = getSpaceManager()
        const response = await manager.query.getPublicSpaces({ limit })
        const rawList = response.spaces ?? response.chunk ?? response.rooms ?? []
        return await enrichSpaceInfos(manager, rawList, safeGetClient())
      } catch (err) {
        logger.error(`[Space] SpaceManager 获取公开空间失败，回退: ${err}`)
        try {
          const client = getClient()
          const result = await client.publicRooms({ limit, filter: { room_types: ['m.space'] } })
          return (result.chunk ?? []).map((room: IPublicRoomsChunkRoom) => ({
            spaceId: room.room_id,
            name: room.name || '',
            topic: room.topic || undefined,
            avatarUrl: room.avatar_url || undefined,
            memberCount: room.num_joined_members ?? 0,
            childCount: 0,
            joinRule: normalizeSpaceJoinRule((room as { join_rule?: string }).join_rule)
          }))
        } catch (fallbackErr) {
          logger.error(`[Space] 回退获取公开空间也失败: ${fallbackErr}`)
          if (options?.throwOnError) throw fallbackErr
          return []
        }
      }
    },

    normalizeSpaceTreePathItems
  }
}
