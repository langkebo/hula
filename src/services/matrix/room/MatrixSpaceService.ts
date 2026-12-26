import { SPACE_SEARCH_LIMIT } from '@/common/constants'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixClientService } from '../MatrixClientService'
import type {
  SpaceChild as SdkSpaceChild,
  SpaceManager as SdkSpaceManager,
  SpaceMember as SdkSpaceMember
} from '../sdk-compat'
import { matrixRoomActionFacade, matrixRoomMemberFacade } from './RoomFacade'
import {
  extractViaServers,
  getSpaceChildIds,
  getSpaceChildrenFromRoom,
  normalizeSpaceTreePathItems,
  roomToSpaceInfo,
  sdkSpaceToSpaceInfo,
  toSdkVisibility
} from './spaceHelpers'
import { createSpaceQueries } from './spaceQueries'
// 本地作用域需要这些类型做返回标注与断言；上面那块 export type 只是对外重导出，
// 不会把名字引进来，所以这里单独 import 一次。
// 注意只列本地真正用到的：SpaceHierarchyRoomEntry 仅出现在重导出块里，不能加，
// 否则 TS6133。
import type { SpaceHierarchyPage, SpaceInfo, SpaceMemberDetail, SpaceMemberRole, SpaceOptions } from './spaceTypes'
import { SPACE_ROLE_POWER_LEVELS } from './spaceTypes'

export type {
  SpaceHierarchyPage,
  SpaceHierarchyRoomEntry,
  SpaceInfo,
  SpaceMemberDetail,
  SpaceOptions
} from './spaceTypes'

const logger = createLogger('MatrixSpaceService')

export type { SpaceMember } from '../sdk-compat'

/** Matrix Space 服务：Space CRUD / 成员 / 子房间 / 层级。纯函数在 `spaceHelpers`，查询工厂在 `spaceQueries`。 */
class SpaceService extends BaseMatrixService {
  private getSpaceManager(): SdkSpaceManager {
    return this.getClient().getSpaceManager()
  }

  /** 清理 SpaceManager 查询/层级缓存，确保写操作后再次读取不会命中旧列表；manager 不可用时静默跳过。 */
  private clearSpaceQueryCache(): void {
    try {
      const manager = this.getSpaceManager()
      if (typeof manager.clearCache === 'function') {
        manager.clearCache()
        return
      }
      manager.query?.clearCache?.()
    } catch {
      /* manager 不可用：无缓存可清 */
    }
  }

  private queries = createSpaceQueries(
    () => this.getClient(),
    () => this.getSpaceManager()
  )

  // ── Space CRUD ──
  /** 创建 Space（m.space 房间）并在后端空间注册表登记；返回新建空间信息，失败时抛出异常。 */
  async createSpace(options: SpaceOptions): Promise<SpaceInfo | null> {
    const client = this.getClient()
    try {
      const userId = client.getUserId()
      if (!userId) {
        throw new Error('用户未登录，无法创建 Space')
      }

      const { room_id } = await client.createRoom({
        name: options.name,
        ...(options.topic !== undefined ? { topic: options.topic } : {}),
        ...(options.visibility !== undefined ? { visibility: options.visibility } : {}),
        // ⚠️ 必须用 `creation_content.type`（MSC1772）；`room_types` 会被 SDK 原样发出 → 400 M_BAD_JSON。
        creation_content: { type: 'm.space' },
        ...(options.ignoreDuplicateName !== undefined ? { ignore_duplicate_name: options.ignoreDuplicateName } : {}),
        initial_state: [
          ...(options.avatarUrl ? [{ type: 'm.room.avatar', state_key: '', content: { url: options.avatarUrl } }] : [])
        ]
      })
      logger.info(`[Space] Space 已创建: ${room_id}`)
      // 主动创建的私有空间不会由服务端自动推入目录，必须显式订阅并等待房间进入 store，
      // 否则随后的空间详情页读不到房间状态，子房间/邀请/空间设置入口会全部缺失。
      matrixClientService.subscribeRoomForSync(room_id)
      await matrixClientService.waitForRoomAvailable(room_id).catch(() => null)
      // ⚠️ 建 m.space 房时后端**已自动登记**进空间注册表；再无条件 createSpace 会插第二条
      // （同 room_id、不同 space_id）⇒ 列表出现重复卡片。故先查后登记。
      // 以真实 Matrix 房间 ID 作为空间标识：后端注册表返回的 space_id 是别名（!space_...），
      // 没有对应的 Matrix 房间状态，按它调用 /state /children 会 404 并导致子房间挂载到伪空间。
      const spaceId = room_id
      try {
        const manager = this.getSpaceManager()
        const existing = (await manager.query.getUserSpaces(true)).find((s) => s.room_id === room_id)
        if (!existing?.space_id) {
          await manager.lifecycle.createSpace({
            room_id,
            name: options.name,
            ...(options.topic !== undefined ? { topic: options.topic } : {}),
            ...(options.avatarUrl !== undefined ? { avatar_url: options.avatarUrl } : {}),
            ...(options.joinRule !== undefined
              ? { join_rule: options.joinRule }
              : {
                  join_rule: options.visibility === 'public' ? 'public' : 'invite'
                }),
            visibility: options.visibility === 'public' ? 'public' : 'private'
          })
          logger.info(`[Space] Space 已注册到后端: ${room_id}`)
        }
      } catch (mgrErr) {
        logger.info(`[Space] SpaceManager 注册失败（非致命）: ${mgrErr}`)
      }
      // 新空间已创建/登记：清理查询与层级缓存，后续列表/详情读取直接看到新空间
      this.clearSpaceQueryCache()
      return {
        spaceId,
        name: options.name,
        topic: options.topic,
        avatarUrl: options.avatarUrl,
        memberCount: 1,
        childCount: 0
      }
    } catch (err) {
      logger.error(`[Space] 创建 Space 失败: ${err}`)
      throw err
    }
  }

  /** 获取 Space 信息；SpaceManager 失败时回退到本地房间数据，均不可用返回 null。 */
  async getSpace(spaceId: string): Promise<SpaceInfo | null> {
    try {
      const space = await this.getSpaceManager().lifecycle.getSpace(spaceId)
      const client = this.getClient()
      const room = client.getRoom(spaceId) ?? client.getRoom(space.room_id) ?? undefined
      const info = sdkSpaceToSpaceInfo(space, room)
      // 成员/子房间计数以 vendor 空间成员表统计为准（目录加入只写 vendor 成员表，房间 joined 成员会偏少）
      try {
        const stats = await this.getSpaceManager().query.getSpaceStats(spaceId)
        info.memberCount = stats.memberCount
        info.childCount = stats.childCount
      } catch {
        /* Stats unavailable */
      }
      return info
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      if (!errMsg.includes('M_NOT_FOUND') && !errMsg.includes('404')) {
        logger.error(`[Space] SpaceManager 获取 Space 失败: ${err}`)
      }
      try {
        const room = this.getClient().getRoom(spaceId)
        return room ? roomToSpaceInfo(room, getSpaceChildIds) : null
      } catch (fallbackErr) {
        logger.error(`[Space] 回退获取 Space 失败: ${fallbackErr}`)
        return null
      }
    }
  }

  /** 更新 Space 的名称、主题、头像、加入规则等属性；SpaceManager 失败时回退到客户端房间设置调用。 */
  async updateSpace(spaceId: string, options: Partial<SpaceOptions>): Promise<void> {
    // Visibility 枚举值（"public"/"private"）与 SDK UpdateSpaceOptions.visibility 的
    // 字符串字面量精确一致，这里显式映射避免类型歧义。
    const visibility = toSdkVisibility(options.visibility)

    try {
      await this.getSpaceManager().lifecycle.updateSpace(spaceId, {
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.topic !== undefined ? { topic: options.topic } : {}),
        ...(options.avatarUrl !== undefined ? { avatar_url: options.avatarUrl } : {}),
        ...(options.joinRule !== undefined ? { join_rule: options.joinRule } : {}),
        ...(visibility !== undefined ? { visibility } : {}),
        ...(options.isPublic !== undefined ? { is_public: options.isPublic } : {})
      })
      // vendor 接口只更新空间侧表，不会写底层房间状态；同步 m.room.name / m.room.topic，
      // 避免公开目录与 Matrix 房间状态出现旧名称/旧简介。
      if (options.name !== undefined || options.topic !== undefined) {
        try {
          const client = this.getClient()
          if (options.name !== undefined) await client.setRoomName(spaceId, options.name)
          if (options.topic !== undefined) await client.setRoomTopic(spaceId, options.topic)
        } catch (stateErr) {
          logger.warn(`[Space] Space 已更新但同步房间状态失败: ${spaceId}: ${stateErr}`)
        }
      }
      this.clearSpaceQueryCache()
      logger.info(`[Space] Space 已更新: ${spaceId}`)
    } catch (err) {
      logger.info(`[Space] SpaceManager 更新失败，回退到客户端调用: ${err}`)
      try {
        const client = this.getClient()
        if (options.name) await client.setRoomName(spaceId, options.name)
        if (options.topic !== undefined) await client.setRoomTopic(spaceId, options.topic)
        // SDK 真实归属是 `getRoomSettingsManager().setRoomAvatar(roomId, mxcUrl)`
        // （SDK 的 JSDoc 原文即此用法）；MatrixClient 本体没有 setRoomAvatar。
        if (options.avatarUrl) await client.getRoomSettingsManager().setRoomAvatar(spaceId, options.avatarUrl)
        this.clearSpaceQueryCache()
        logger.info(`[Space] Space 已更新（回退）: ${spaceId}`)
      } catch (fallbackErr) {
        logger.error(`[Space] 更新 Space 失败: ${fallbackErr}`)
        throw fallbackErr
      }
    }
  }

  /** 删除 Space；SpaceManager 失败时回退为离开对应房间。 */
  async deleteSpace(spaceId: string): Promise<void> {
    try {
      await this.getSpaceManager().lifecycle.deleteSpace(spaceId)
      this.clearSpaceQueryCache()
      logger.info(`[Space] Space 已删除: ${spaceId}`)
    } catch (err) {
      logger.info(`[Space] SpaceManager 删除失败，回退到离开房间: ${err}`)
      try {
        await this.getClient().leave(spaceId)
        this.clearSpaceQueryCache()
        logger.info(`[Space] Space 已删除（回退）: ${spaceId}`)
      } catch (fallbackErr) {
        logger.error(`[Space] 删除 Space 失败: ${fallbackErr}`)
        throw fallbackErr
      }
    }
  }

  // ── Space membership ──
  /** 获取 Space 成员列表；SpaceManager 失败时回退到本地房间成员，仍失败返回空数组。 */
  async getSpaceMembers(spaceId: string): Promise<SdkSpaceMember[]> {
    try {
      return await this.getSpaceManager().member.getSpaceMembers(spaceId)
    } catch (err) {
      logger.error(`[Space] SpaceManager 获取成员失败，回退: ${err}`)
      try {
        const room = this.getClient().getRoom(spaceId)
        if (room) return room.getJoinedMembers().map((m) => ({ space_id: spaceId, user_id: m.userId }))
        // SDK 真实归属是 `getMembershipManager().getRoomMembers(roomId)`；MatrixClient 本体没有该方法。
        return this.getClient()
          .getMembershipManager()
          .getRoomMembers(spaceId)
          .map((m) => ({ space_id: spaceId, user_id: m.userId }))
      } catch (fallbackErr) {
        logger.error(`[Space] 回退获取成员也失败: ${fallbackErr}`)
        return []
      }
    }
  }

  /** 邀请用户加入 Space；SpaceManager 失败时回退到客户端 invite 调用。 */
  async inviteToSpace(spaceId: string, userId: string): Promise<void> {
    try {
      await this.getSpaceManager().member.inviteToSpace(spaceId, userId)
      logger.info(`[Space] 邀请用户到 Space 成功: ${userId} -> ${spaceId}`)
    } catch (err) {
      logger.info(`[Space] SpaceManager 邀请失败，回退到客户端调用: ${err}`)
      try {
        await this.getClient().invite(spaceId, userId)
        logger.info(`[Space] 邀请用户到 Space 成功（回退）: ${userId} -> ${spaceId}`)
      } catch (fallbackErr) {
        logger.error(`[Space] 邀请用户到 Space 失败: ${fallbackErr}`)
        throw fallbackErr
      }
    }
  }

  /** 空间成员展示数据：昵称 / 头像 / power level / 是否创建者 */
  async getSpaceMemberDetails(spaceId: string): Promise<SpaceMemberDetail[]> {
    const client = this.getClient()
    const members = await this.getSpaceMembers(spaceId)
    const room = client.getRoom(spaceId)
    const creator = room?.getCreator?.() ?? null
    const selfId = client.getUserId() ?? ''
    return members.map(({ user_id }) => {
      const member = room?.getMember(user_id) ?? null
      const mxcAvatar = member?.getMxcAvatarUrl?.()
      const avatarUrl = (mxcAvatar ? client.mxcUrlToHttp(mxcAvatar, 96, 96, 'scale') : null) ?? mxcAvatar
      return {
        userId: user_id,
        displayName: member?.rawDisplayName || member?.name || user_id,
        ...(avatarUrl ? { avatarUrl } : {}),
        powerLevel: member?.powerLevel ?? 0,
        isCreator: creator === user_id,
        isSelf: selfId === user_id
      }
    })
  }

  /** 当前用户（或指定用户）在空间中的 power level；PL >= 50 视为可管理成员 */
  async getSpaceMemberPowerLevel(spaceId: string, userId?: string): Promise<number> {
    const client = this.getClient()
    const target = userId ?? client.getUserId() ?? ''
    const member = target ? client.getRoom(spaceId)?.getMember(target) : null
    if (member) return member.powerLevel
    const levels = await matrixRoomActionFacade.getPowerLevels(spaceId)
    const users = (levels.users as Record<string, number> | undefined) ?? {}
    if (target && typeof users[target] === 'number') return users[target]
    return typeof levels.users_default === 'number' ? levels.users_default : 0
  }

  /** 将成员移出空间（kick） */
  async removeFromSpace(spaceId: string, userId: string): Promise<void> {
    await matrixRoomActionFacade.kickUser(spaceId, userId)
    logger.info(`[Space] 已移除空间成员: ${userId} <- ${spaceId}`)
  }

  /** 更新空间成员角色（admin=100 / moderator=50 / member=0） */
  async setSpaceMemberRole(spaceId: string, userId: string, role: SpaceMemberRole): Promise<void> {
    const powerLevel = SPACE_ROLE_POWER_LEVELS[role]
    await matrixRoomMemberFacade.setMemberPowerLevel(spaceId, userId, powerLevel)
    logger.info(`[Space] 已更新空间成员角色: ${userId} -> ${role}(${powerLevel}) @ ${spaceId}`)
  }

  /** 加入 Space（未传 viaServers 时从 spaceId 自动提取），临时错误自动重试，最终回退到客户端 joinRoom；仅限邀请或联邦失败时抛出友好错误。 */
  async joinSpace(spaceId: string, viaServers?: string[]): Promise<void> {
    // 自动获取 viaServers（如果未提供）
    if (!viaServers || viaServers.length === 0) {
      viaServers = extractViaServers(spaceId)
    }

    let lastError: Error | null = null
    const maxRetries = 2

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await this.getSpaceManager().member.joinSpace(spaceId)
        // SDK joinSpace 只清理成员缓存，不清理 query 的用户空间列表缓存；
        // 不清缓存会导致目录加入成功后空间列表仍看不到新空间。
        this.clearSpaceQueryCache()
        logger.info(`[Space] 加入 Space 成功: ${spaceId} (尝试 ${attempt + 1})`)
        return
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        const errMsg = lastError.message

        // 403 错误：需要邀请，不重试
        if (errMsg.includes('403') || errMsg.includes('invite-only')) {
          throw new Error('该空间仅限邀请加入，请联系空间管理员获取邀请')
        }

        // 临时性错误：重试
        if (attempt < maxRetries) {
          logger.info(`[Space] 加入 Space 失败，${attempt + 1}/${maxRetries} 重试: ${err}`)
          await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)))
        }
      }
    }

    // 所有重试失败，尝试回退到客户端调用
    logger.info(`[Space] SpaceManager 加入失败，回退到客户端调用: ${lastError}`)
    try {
      await this.getClient().joinRoom(spaceId, { viaServers })
      // 回退路径绕过了 SpaceManager，不会自动清缓存：手动清理，避免空间列表看不到新加入的空间
      this.clearSpaceQueryCache()
      logger.info(`[Space] 加入 Space 成功（回退）: ${spaceId}`)
    } catch (fallbackErr) {
      const fallbackErrMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)

      // 400 错误：联邦连接问题
      if (fallbackErrMsg.includes('400') || fallbackErrMsg.includes('make_join')) {
        throw new Error('无法连接到远程服务器，请稍后重试或检查网络连接')
      }

      logger.error(`[Space] 加入 Space 失败: ${fallbackErr}`)
      throw fallbackErr
    }
  }

  /** 申请加入 knock 空间（joinRule = knock，成员需管理员审批后入群） */
  async knockSpace(spaceId: string, reason?: string): Promise<void> {
    const viaServers = extractViaServers(spaceId)
    await matrixRoomActionFacade.knockRoom(spaceId, reason, viaServers.length > 0 ? viaServers : undefined)
    logger.info(`[Space] 申请加入 Space 成功: ${spaceId}`)
  }

  /** 离开 Space；SpaceManager 失败时回退到客户端 leave 调用。 */
  async leaveSpace(spaceId: string): Promise<void> {
    try {
      await this.getSpaceManager().member.leaveSpace(spaceId)
      this.clearSpaceQueryCache()
      logger.info(`[Space] 离开 Space 成功: ${spaceId}`)
    } catch (err) {
      logger.info(`[Space] SpaceManager 离开失败，回退到客户端调用: ${err}`)
      try {
        await this.getClient().leave(spaceId)
        this.clearSpaceQueryCache()
        logger.info(`[Space] 离开 Space 成功（回退）: ${spaceId}`)
      } catch (fallbackErr) {
        logger.error(`[Space] 离开 Space 失败: ${fallbackErr}`)
        throw fallbackErr
      }
    }
  }

  // ── Space children ──
  /** 获取 Space 的子房间条目列表；SpaceManager 失败时回退解析本地 m.space.child 状态，仍失败返回空数组。 */
  async getSpaceChildren(spaceId: string): Promise<SdkSpaceChild[]> {
    try {
      return await this.getSpaceManager().child.getSpaceChildren(spaceId)
    } catch (err) {
      logger.error(`[Space] SpaceManager 获取子房间失败，回退: ${err}`)
      try {
        const room = this.getClient().getRoom(spaceId)
        return room ? getSpaceChildrenFromRoom(room, spaceId) : []
      } catch (fallbackErr) {
        logger.error(`[Space] 回退获取子房间也失败: ${fallbackErr}`)
        return []
      }
    }
  }

  /** 从 Space 移除子房间；SpaceManager 失败时回退为发送空的 m.space.child 状态事件。 */
  async removeChild(spaceId: string, roomId: string): Promise<void> {
    try {
      await this.getSpaceManager().child.removeChild(spaceId, roomId)
      this.clearSpaceQueryCache()
      logger.info(`[Space] 子房间已移除: ${roomId} 从 ${spaceId}`)
    } catch (err) {
      logger.info(`[Space] SpaceManager 移除子房间失败，回退到状态事件: ${err}`)
      try {
        await this.getClient().sendStateEvent(spaceId, 'm.space.child', {}, roomId)
        this.clearSpaceQueryCache()
        logger.info(`[Space] 子房间已移除（回退）: ${roomId} 从 ${spaceId}`)
      } catch (fallbackErr) {
        logger.error(`[Space] 移除子房间失败: ${fallbackErr}`)
        throw fallbackErr
      }
    }
  }

  async addChildToSpace(
    spaceId: string,
    roomId: string,
    options?: { via?: string[]; suggested?: boolean; order?: string }
  ): Promise<void> {
    const via = options?.via || []
    const suggested = options?.suggested || false
    const order = options?.order
    const content = { via, suggested, ...(order === undefined ? {} : { order }) }
    const client = this.getClient()
    try {
      await this.getSpaceManager().child.addChild(spaceId, {
        room_id: roomId,
        via_servers: via,
        suggested,
        ...(order === undefined ? {} : { order })
      })
      // manager 走 vendor 端点，后端可能返回 200 却未写入 m.space.child，
      // 因此以服务端 state 校验为准，缺失时回退到标准状态写入。
      if (await this.hasSpaceChildState(spaceId, roomId)) {
        this.clearSpaceQueryCache()
        logger.info(`[Space] 子房间已添加: ${roomId} 到 ${spaceId}`)
        return
      }
      logger.info(`[Space] SpaceManager 添加子房间未写入服务端状态，回退到状态事件: ${roomId} 到 ${spaceId}`)
    } catch (err) {
      logger.info(`[Space] SpaceManager 添加子房间失败，回退到状态事件: ${err}`)
    }
    try {
      await client.sendStateEvent(spaceId, 'm.space.child', content, roomId)
      this.clearSpaceQueryCache()
      logger.info(`[Space] 子房间已添加（回退）: ${roomId} 到 ${spaceId}`)
    } catch (fallbackErr) {
      logger.error(`[Space] 添加子房间失败: ${fallbackErr}`)
      throw fallbackErr
    }
  }

  /** 校验服务端是否存在有效的 m.space.child 状态（空对象表示已移除）。 */
  private async hasSpaceChildState(spaceId: string, roomId: string): Promise<boolean> {
    try {
      const state = await this.getClient().getStateEvent(spaceId, 'm.space.child', roomId)
      return Boolean(state) && Object.keys(state).length > 0
    } catch {
      return false
    }
  }

  /** 切换子房间的 suggested 标记，保留既有 via / order。 */
  async setChildSuggested(spaceId: string, roomId: string, suggested: boolean): Promise<void> {
    const child = (await this.getSpaceChildren(spaceId)).find((c) => c.room_id === roomId)
    await this.addChildToSpace(spaceId, roomId, {
      via: child?.via_servers ?? [],
      suggested,
      ...(child?.order === undefined ? {} : { order: child.order })
    })
  }

  // ── Space queries（委托 spaceQueries）──
  /** 获取包含指定房间的上级 Space 列表（委托 spaceQueries 查询）。 */
  async getRoomParentSpaces(roomId: string): Promise<SpaceInfo[]> {
    return this.queries.getRoomParentSpaces(roomId)
  }

  async searchSpaces(
    query: string,
    limit = SPACE_SEARCH_LIMIT,
    options?: { throwOnError?: boolean }
  ): Promise<SpaceInfo[]> {
    return this.queries.searchSpaces(query, limit, options)
  }

  /** 获取当前用户已加入的 Space 列表（委托 spaceQueries 查询）。 */
  async getUserSpaces(): Promise<SpaceInfo[]> {
    return this.queries.getUserSpaces()
  }

  /** 获取当前用户的 Space 列表（等价于 getUserSpaces）。 */
  async getSpaces(): Promise<SpaceInfo[]> {
    return this.getUserSpaces()
  }

  /** 获取公开 Space 列表；limit 控制返回数量，options.throwOnError 控制失败时是否抛错。 */
  async getPublicSpaces(limit: number = 50, options?: { throwOnError?: boolean }): Promise<SpaceInfo[]> {
    return this.queries.getPublicSpaces(limit, options)
  }

  // ── Space rooms ──
  /** 空间下的房间列表：不要用 child.getSpaceRooms()（后端只回 ID 列表会被归一化为空 roomId），改走 children（有 room_id）+ 本地房间名兜底。 */
  async getSpaceRooms(spaceId: string): Promise<Array<{ roomId: string; name: string; avatarUrl?: string }>> {
    const client = this.getClient()
    const toRow = (roomId: string) => {
      const room = client.getRoom(roomId)
      const avatarUrl = room?.getMxcAvatarUrl?.() || undefined
      return { roomId, name: room?.name || roomId, ...(avatarUrl ? { avatarUrl } : {}) }
    }
    try {
      const children = await this.getSpaceManager().child.getSpaceChildren(spaceId)
      return children
        .map((c) => c.room_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        .map(toRow)
    } catch (err) {
      logger.error(`[Space] SpaceManager 获取 Space 房间列表失败，回退: ${err}`)
      try {
        const room = client.getRoom(spaceId)
        return room ? getSpaceChildIds(room).map(toRow) : []
      } catch (fallbackErr) {
        logger.error(`[Space] 回退获取 Space 房间列表也失败: ${fallbackErr}`)
        return []
      }
    }
  }

  // ── Space hierarchy ──
  /** 获取空间层级（`maxDepth` 透传为后端 `max_depth`）；失败时降级为 `{ rooms: [] }`。 */
  async getSpaceHierarchy(spaceId: string, options?: { maxDepth?: number }): Promise<SpaceHierarchyPage> {
    try {
      // 后端 HierarchyQuery 只声明 max_depth 且 deny_unknown_fields，传 limit/from/suggested_only 会直接 400
      return (await this.getSpaceManager().hierarchy.getSpaceHierarchyPage(spaceId, {
        ...(options?.maxDepth !== undefined ? { max_depth: options.maxDepth } : {})
      })) as SpaceHierarchyPage
    } catch (err) {
      logger.error(`[Space] 获取空间层级失败: ${spaceId}, ${err}`)
      return { rooms: [] }
    }
  }

  /** 获取 Space 的层级树路径（从根到当前空间）；失败时返回空数组。 */
  async getSpaceTreePath(spaceId: string): Promise<Array<{ space_id: string; name: string }>> {
    try {
      const result = (await this.getSpaceManager().hierarchy.getSpaceTreePath(spaceId)) as {
        path?: Array<{ space_id: string; name: string }>
      }
      return normalizeSpaceTreePathItems(result.path ?? [])
    } catch (err) {
      logger.error(`[Space] 获取空间树路径失败: ${spaceId}, ${err}`)
      return []
    }
  }
}

export const matrixSpaceService = new SpaceService()
