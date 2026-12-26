import { resolveUploadMimeTypeFromFile } from '@/utils/FileType'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MatrixProfile')

import type { Ref } from 'vue'
import { ref } from 'vue'
import type { IContent, MatrixClient, Room, RoomMember } from '@/services/matrix/sdk'
import { BaseMatrixService } from '../BaseMatrixService'
import { safeGet } from '../MatrixRequestHelper'
import { PREFIX_UNSTABLE } from '../paths/prefixes'
import { Direction, EventType, MatrixEvent } from '../sdk'

/** MSC4133 扩展资料中本项目会展示/编辑的已知字段。 */
const EXTENDED_PROFILE_FIELDS = [
  'sex',
  'resume',
  'region',
  'birthday',
  'displayBirthdayTag',
  'displayAge',
  'displayConstellation'
] as const

interface MatrixProfile {
  userId: string
  displayname?: string | undefined
  avatarUrl?: string | undefined
}

/** MSC4204 profile_updates 扩展中的单个用户资料载荷。 */
export interface ProfileUpdatePayload {
  displayname?: string | null
  avatar_url?: string | null
  updated_ts?: number
}

/** MSC4204 profile_updates 扩展响应载荷；值为 null 表示 LEFT_ROOM。 */
export interface ProfileUpdatesPayload {
  users?: Record<string, ProfileUpdatePayload | null>
}

/** 本地已知的最新用户资料，用于抵消 sliding sync required_state 对成员状态的回写。 */
interface ProfileOverrideSnapshot {
  displayName: string
  avatarUrl: string | undefined
}

/** 扩展资料中允许出现的嵌套对象值（MSC4133 自定义字段内容不定）。 */
type ExtendedProfileObject = { [key: string]: unknown }

interface MatrixExtendedProfile {
  sex?: number
  resume?: string
  region?: string
  birthday?: string
  displayBirthdayTag?: boolean
  displayAge?: boolean
  displayConstellation?: boolean
  [key: string]: string | number | boolean | null | undefined | ExtendedProfileObject | Array<unknown>
}

export class ExtendedProfileUnsupportedError extends Error {
  code = 'EXTENDED_PROFILE_UNSUPPORTED'

  constructor(message = 'Extended profile is not supported by the server') {
    super(message)
    this.name = 'ExtendedProfileUnsupportedError'
  }
}

interface UploadContentResponse {
  content_uri: string
}

class MatrixProfileService extends BaseMatrixService {
  /**
   * 单次刷新最多查询的成员数，避免大群轮询把资料接口打爆。
   */
  private static readonly MAX_PROFILE_REFRESH_MEMBERS = 20
  /** 头像刷新降频周期：每 N 次轮询按成员轮转刷新一次头像，避免与昵称刷新叠加触发服务端 rc_profile 限流。 */
  private static readonly AVATAR_REFRESH_EVERY_CYCLES = 24
  /** 多成员资料轮询的请求间隔：串行错开同轮请求，避免瞬时超出 rc_profile burst。 */
  private static readonly PROFILE_REQUEST_SPACING_MS = 250
  private static readonly waitProfileRequestSpacing = () =>
    new Promise<void>((resolve) => setTimeout(resolve, MatrixProfileService.PROFILE_REQUEST_SPACING_MS))
  private profileRefreshCycles = new Map<string, number>()
  private profileUpdateListeners = new Set<(roomIds: string[]) => void>()
  /**
   * 最近一次获知的服务端资料（按用户去重）。
   * sliding sync 的 required_state 会在后续同步中把本地合成的 m.room.member 覆盖回旧值，
   * 因此不能只拿 member.rawDisplayName 作为“当前资料”比较基线，否则反转昵称会被误判为无变化。
   */
  private profileOverrides = new Map<string, ProfileOverrideSnapshot>()

  /**
   * 订阅 MSC4204 profile_updates 扩展推送后实际发生变化的房间列表。
   * 返回取消订阅函数；由 UI 层订阅后刷新群成员 store，避免服务层直接依赖 Pinia。
   */
  onProfileUpdates(listener: (roomIds: string[]) => void): () => void {
    this.profileUpdateListeners.add(listener)
    return () => {
      this.profileUpdateListeners.delete(listener)
    }
  }

  private isUnsupportedExtendedProfileError(err: unknown): boolean {
    const httpStatus = (err as { httpStatus?: number })?.httpStatus
    const errcode = (err as { errcode?: string })?.errcode
    const message = String(err)
    return (
      errcode === 'M_UNRECOGNIZED' ||
      message.includes('M_UNRECOGNIZED') ||
      message.includes('Unrecognized request') ||
      httpStatus === 501
    )
  }

  private isMissingExtendedProfileError(err: unknown): boolean {
    const httpStatus = (err as { httpStatus?: number })?.httpStatus
    const errcode = (err as { errcode?: string })?.errcode
    return httpStatus === 404 || errcode === 'M_NOT_FOUND' || String(err).includes('404')
  }

  /**
   * 注入 Matrix 客户端并完成服务初始化。
   * 仅作为回退客户端使用，真正的客户端由基类优先解析。
   */
  initialize(client: MatrixClient): void {
    this.setFallbackClient(client)
    this.profileRefreshCycles.clear()
    this.profileOverrides.clear()
    logger.info('服务已初始化')
  }

  /**
   * 获取指定用户的基础资料（昵称 + 头像）。
   * 用户或资料不存在（404 / M_NOT_FOUND）属常见情况，降级为 warn 后仍原样抛错。
   */
  async getProfile(userId: string): Promise<MatrixProfile> {
    try {
      const client = this.getClient()
      const profile = await client.getProfileInfo(userId)
      return {
        userId,
        displayname: profile.displayname,
        avatarUrl: profile.avatar_url
      }
    } catch (err: unknown) {
      // 13.4.3: 降级处理 404 (M_NOT_FOUND)，这在 Matrix 中是常见现象（例如用户未设置资料或用户不存在）
      if ((err as { httpStatus?: number })?.httpStatus === 404 || String(err).includes('404')) {
        logger.warn(`用户资料不存在: ${userId}`)
      } else {
        logger.error(`获取资料失败: ${userId}, ${err}`)
      }
      throw err
    }
  }

  /**
   * 获取用户昵称，失败时返回 undefined 而不抛出。
   */
  async getDisplayName(userId: string): Promise<string | undefined> {
    try {
      const profile = await this.getProfile(userId)
      return profile.displayname
    } catch (err) {
      logger.warn(`获取昵称失败: ${userId}, ${err}`)
      return undefined
    }
  }

  /**
   * 获取用户头像 URL，失败时返回 undefined 而不抛出。
   */
  async getAvatarUrl(userId: string): Promise<string | undefined> {
    try {
      const profile = await this.getProfile(userId)
      return profile.avatarUrl
    } catch (err) {
      logger.warn(`获取头像失败: ${userId}, ${err}`)
      return undefined
    }
  }

  /**
   * 设置当前账号的显示名称。
   * `AbortError` 视为主动中止，仅记录 warn；其余错误记录 error 后抛出。
   */
  async setDisplayName(displayName: string): Promise<void> {
    try {
      const client = this.getClient()
      await client.setDisplayName(displayName)
      logger.info(`设置显示名称成功: ${displayName}`)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        logger.warn('设置显示名称被中止')
      } else {
        logger.error(`设置显示名称失败: ${err}`)
      }
      throw err
    }
  }

  /**
   * 设置当前账号的头像 URL（需为已上传的 mxc:// URI）。
   */
  async setAvatarUrl(avatarUrl: string): Promise<void> {
    try {
      const client = this.getClient()
      await client.setAvatarUrl(avatarUrl)
      logger.info(`设置头像成功: ${avatarUrl}`)
    } catch (err) {
      logger.error(`设置头像失败: ${err}`)
      throw err
    }
  }

  /**
   * 获取用户扩展资料（个性签名、地区、生日等自定义字段）。
   * 服务器未实现该接口或资料不存在时统一返回空对象，不抛出。
   *
   * 部分服务端（如当前 synapse-rust）在 v3 `GET /profile/{userId}` 只返回标准字段，
   * 扩展字段仍存放在 MSC4133 整包文档端点中；此时回退读取该文档并与基础响应合并。
   */
  async getExtendedProfile(userId: string): Promise<MatrixExtendedProfile> {
    try {
      const client = this.getClient()
      const profileManager = client.getProfileManager()
      const response = await profileManager.getExtendedProfile(userId)
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        return {}
      }
      const baseProfile = response as MatrixExtendedProfile
      if (this.hasKnownExtendedProfileField(baseProfile)) {
        return baseProfile
      }
      const extendedDocument = await this.fetchExtendedProfileDocument(userId)
      if (!extendedDocument) {
        return baseProfile
      }
      return { ...extendedDocument, ...baseProfile }
    } catch (err) {
      if (this.isUnsupportedExtendedProfileError(err)) {
        logger.info(`服务器不支持扩展资料接口，返回空对象: ${userId}`)
        return {}
      }
      if (this.isMissingExtendedProfileError(err)) {
        logger.info(`扩展资料不存在，返回空对象: ${userId}`)
        return {}
      }
      logger.error(`获取扩展资料失败: ${userId}, ${err}`)
      throw err
    }
  }

  private hasKnownExtendedProfileField(profile: MatrixExtendedProfile): boolean {
    return EXTENDED_PROFILE_FIELDS.some((field) => profile[field] !== undefined)
  }

  /**
   * 读取 MSC4133 整包扩展资料文档（稳定版 v3 profile 未合并扩展字段时的兜底）。
   * 端点不可用或返回异常时返回 null，由调用方保留基础资料响应。
   * 路径需配 unstable 前缀，避免被默认 v3 前缀二次拼接。
   */
  private async fetchExtendedProfileDocument(userId: string): Promise<MatrixExtendedProfile | null> {
    try {
      const response = await safeGet<unknown>(`/uk.tcpip.msc4133/profile/${encodeURIComponent(userId)}`, undefined, {
        prefix: PREFIX_UNSTABLE
      })
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        return null
      }
      return response as MatrixExtendedProfile
    } catch (err) {
      if (this.isUnsupportedExtendedProfileError(err) || this.isMissingExtendedProfileError(err)) {
        logger.info(`扩展资料整包端点不可用，保留基础资料响应: ${userId}`)
        return null
      }
      logger.warn(`读取扩展资料整包端点失败，保留基础资料响应: ${userId}, ${err}`)
      return null
    }
  }

  /**
   * 设置目标用户的单个扩展资料字段。
   * 服务器不支持该接口时抛出 ExtendedProfileUnsupportedError，供上层降级。
   */
  async setExtendedProfileField(userId: string, keyName: string, value: unknown): Promise<void> {
    try {
      const client = this.getClient()
      const profileManager = client.getProfileManager()
      await profileManager.setExtendedProfilePropertyForUser(userId, keyName, value)
      logger.info(`设置扩展资料字段成功: ${userId}/${keyName}`)
    } catch (err) {
      if (this.isUnsupportedExtendedProfileError(err)) {
        throw new ExtendedProfileUnsupportedError()
      }
      logger.error(`设置扩展资料字段失败: ${userId}/${keyName}, ${err}`)
      throw err
    }
  }

  /**
   * 删除目标用户的单个扩展资料字段。
   * 字段本就不存在时视为成功（幂等）；服务器不支持时抛 ExtendedProfileUnsupportedError。
   */
  async deleteExtendedProfileField(userId: string, keyName: string): Promise<void> {
    try {
      const client = this.getClient()
      const profileManager = client.getProfileManager()
      await profileManager.deleteExtendedProfilePropertyForUser(userId, keyName)
      logger.info(`删除扩展资料字段成功: ${userId}/${keyName}`)
    } catch (err) {
      if (this.isUnsupportedExtendedProfileError(err)) {
        throw new ExtendedProfileUnsupportedError()
      }
      if (this.isMissingExtendedProfileError(err)) {
        logger.info(`扩展资料字段不存在，跳过删除: ${userId}/${keyName}`)
        return
      }
      logger.error(`删除扩展资料字段失败: ${userId}/${keyName}, ${err}`)
      throw err
    }
  }

  /**
   * 批量更新当前账号的扩展资料。
   * 值为 undefined/null/空串的字段走删除，其余走写入，最后回读并返回最新资料。
   */
  async updateOwnExtendedProfile(fields: Partial<MatrixExtendedProfile>): Promise<MatrixExtendedProfile> {
    const client = this.getClient()
    const userId = client.getUserId()
    if (!userId) {
      throw new Error(this.t('matrix_error.account.cannot_get_user_id'))
    }

    const entries = Object.entries(fields)
    await Promise.all(
      entries.map(async ([key, value]) => {
        if (value === undefined || value === null || value === '') {
          await this.deleteExtendedProfileField(userId, key)
          return
        }
        await this.setExtendedProfileField(userId, key, value)
      })
    )

    return await this.getExtendedProfile(userId)
  }

  /**
   * 上传头像文件并立即设置为当前账号头像。
   * 返回上传得到的 mxc:// content URI。
   */
  async uploadAndSetAvatar(file: Blob | File): Promise<string> {
    try {
      const client = this.getClient()
      const mimetype = await resolveUploadMimeTypeFromFile(file, file instanceof File ? file.name : '')
      const response = (await client.uploadContent(file, {
        type: mimetype,
        rawResponse: false
      })) as UploadContentResponse

      await client.setAvatarUrl(response.content_uri)
      logger.info('上传头像成功')
      return response.content_uri
    } catch (err) {
      logger.error(`上传头像失败: ${err}`)
      throw err
    }
  }

  /**
   * 刷新房间内其他已加入成员的昵称与头像（A5 客户端兜底）。
   *
   * 服务端限制 N-5：修改 profile 后不会向房间补发 m.room.member，SDK 房间成员资料会长期停在旧值。
   * 这里复用 SDK ProfileManager 强制刷新资料，仅在字段确实变化时合成一条本地 m.room.member
   * 状态事件交给 `RoomState.setStateEvents` 更新成员，不自建 HTTP 请求或平行状态机。
   *
   * 服务端 `rc_profile` 令牌桶仅 1 req/s、burst 5（按调用者计），若每轮同时请求全部成员的
   * 昵称+头像，4s 轮询多成员时会瞬时超 burst 并触发 429 重试风暴，反而让昵称同步拖到 10s 以上。
   * 因此昵称每轮刷新，头像改为按成员错峰：每轮最多只刷新一个成员的头像
   * （cycle 依次轮转成员下标，间隔 `AVATAR_REFRESH_EVERY_CYCLES` 轮）。
   *
   * @returns 实际发生变化的成员数；client 未就绪、房间不存在或成员数超过上限时返回 0。
   */
  async refreshRoomMemberProfiles(roomId: string): Promise<number> {
    if (!roomId) return 0

    let client: MatrixClient
    try {
      client = this.getClient()
    } catch {
      return 0
    }
    const room = client.getRoom(roomId)
    if (!room) return 0

    const myUserId = client.getUserId()
    const others = room.getJoinedMembers().filter((member) => member.userId !== myUserId)
    if (!others.length || others.length > MatrixProfileService.MAX_PROFILE_REFRESH_MEMBERS) return 0

    const cycle = (this.profileRefreshCycles.get(roomId) ?? 0) + 1
    if (this.profileRefreshCycles.size > 100) this.profileRefreshCycles.clear()
    this.profileRefreshCycles.set(roomId, cycle)
    const avatarMemberIndex = (cycle - 1) % MatrixProfileService.AVATAR_REFRESH_EVERY_CYCLES

    const profileManager = client.getProfileManager()
    let changedCount = 0

    let requestCount = 0
    for (const [index, member] of others.entries()) {
      try {
        if (requestCount > 0) await MatrixProfileService.waitProfileRequestSpacing()
        const displayName = await profileManager.getDisplayName(member.userId, true, {
          throwOnError: false
        })
        requestCount++
        const shouldRefreshAvatar = index === avatarMemberIndex
        const override = this.profileOverrides.get(member.userId)
        const currentDisplayName = override?.displayName ?? member.rawDisplayName
        const currentAvatarUrl = override ? override.avatarUrl : member.getMxcAvatarUrl() || undefined
        let fetchedAvatarUrl: string | undefined
        if (shouldRefreshAvatar) {
          await MatrixProfileService.waitProfileRequestSpacing()
          requestCount++
          const avatarUrl = await profileManager.getAvatarUrl(member.userId, true, {
            throwOnError: false
          })
          fetchedAvatarUrl = avatarUrl ?? undefined
        }
        const nextDisplayName = displayName ?? currentDisplayName
        const nextAvatarUrl = shouldRefreshAvatar ? fetchedAvatarUrl : currentAvatarUrl
        const profileChanged = nextDisplayName !== currentDisplayName || nextAvatarUrl !== currentAvatarUrl
        if (!profileChanged) {
          this.applyMemberProfileState(room, member, currentDisplayName, currentAvatarUrl)
          continue
        }
        this.profileOverrides.set(member.userId, {
          displayName: nextDisplayName,
          avatarUrl: nextAvatarUrl
        })
        this.applyMemberProfileState(room, member, nextDisplayName, nextAvatarUrl, true)
        changedCount++
        logger.info(`[MatrixProfile] 已按最新资料刷新房间成员: ${roomId}/${member.userId}`)
      } catch (err) {
        logger.warn(`[MatrixProfile] 刷新房间成员资料失败: ${roomId}/${member.userId}`, err)
      }
    }

    return changedCount
  }

  /**
   * 消费 MSC4204 `profile_updates` 滑动同步扩展推送：把用户级资料更新写回共享房间的成员状态。
   *
   * 不自建 HTTP 请求：直接复用本地合成 `m.room.member` 状态事件的既有路径，
   * `null`（LEFT_ROOM）不修改房间成员关系，只由其自身缓存淘汰策略处理。
   *
   * @returns 实际发生成员资料变化的房间 ID 列表（去重）
   */
  applyProfileUpdates(updates: Record<string, ProfileUpdatePayload | null>): string[] {
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch {
      return []
    }

    const rooms = typeof client.getRooms === 'function' ? client.getRooms() : []
    if (rooms.length === 0) return []

    const changedRoomIds = new Set<string>()
    for (const [userId, profile] of Object.entries(updates)) {
      if (!profile) {
        this.profileOverrides.delete(userId)
        continue
      }
      const nextDisplayName = profile.displayname ?? ''
      const nextAvatarUrl = profile.avatar_url ?? undefined
      const previous = this.profileOverrides.get(userId)
      for (const room of rooms) {
        const member = room.getMember?.(userId)
        if (member?.membership !== 'join') continue
        const previousDisplayName = previous ? previous.displayName : member.rawDisplayName
        const previousAvatarUrl = previous ? previous.avatarUrl : member.getMxcAvatarUrl() || undefined
        const profileChanged = previousDisplayName !== nextDisplayName || previousAvatarUrl !== nextAvatarUrl
        if (!profileChanged) {
          // SDK 的成员状态可能已被下一次 sync 的 required_state 覆盖回旧值：
          // 静默补写本地状态，不重复通知 UI。
          this.applyMemberProfileState(room, member, nextDisplayName, nextAvatarUrl)
          continue
        }
        this.applyMemberProfileState(room, member, nextDisplayName, nextAvatarUrl, true)
        changedRoomIds.add(room.roomId)
        logger.info(`[MatrixProfile] 已按 profile_updates 扩展刷新房间成员: ${room.roomId}/${userId}`)
      }
      this.profileOverrides.set(userId, {
        displayName: nextDisplayName,
        avatarUrl: nextAvatarUrl
      })
    }

    const result = [...changedRoomIds]
    if (result.length > 0) {
      for (const listener of this.profileUpdateListeners) {
        try {
          listener(result)
        } catch (err) {
          logger.warn('[MatrixProfile] profile_updates 订阅回调失败', err)
        }
      }
    }
    return result
  }

  /**
   * 同步完成后重新把本地已知的最新资料写回成员状态事件。
   * sliding sync 会在后续响应中下发房间 required_state（含全部 m.room.member），
   * 把扩展/轮询合成的成员状态覆盖回服务端原始事件；这里在同步完成点补写以避免 UI 与状态脱节。
   *
   * @returns 实际补写状态的成员次数
   */
  reapplyProfileOverrides(): number {
    if (this.profileOverrides.size === 0) return 0
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch {
      return 0
    }
    const rooms = typeof client.getRooms === 'function' ? client.getRooms() : []
    if (rooms.length === 0) return 0

    let applied = 0
    for (const [userId, snapshot] of this.profileOverrides) {
      for (const room of rooms) {
        const member = room.getMember?.(userId)
        if (member?.membership !== 'join') continue
        if (this.applyMemberProfileState(room, member, snapshot.displayName, snapshot.avatarUrl)) {
          applied++
        }
      }
    }
    return applied
  }

  /** 将最新昵称/头像写回成员状态事件；无变化返回 false。 */
  private applyMemberProfileState(
    room: Room,
    member: RoomMember,
    nextDisplayName: string,
    nextAvatarUrl?: string,
    force = false
  ): boolean {
    const currentAvatarUrl = member.getMxcAvatarUrl() || undefined
    if (!force && nextDisplayName === member.rawDisplayName && nextAvatarUrl === currentAvatarUrl) {
      return false
    }

    const existingContent: IContent = member.events.member?.getContent() ?? {}
    const nextContent: IContent = {
      ...existingContent,
      membership: existingContent.membership || member.membership || 'join',
      displayname: nextDisplayName
    }
    if (nextAvatarUrl) {
      nextContent.avatar_url = nextAvatarUrl
    } else {
      delete nextContent.avatar_url
    }

    const refreshEvent = new MatrixEvent({
      type: EventType.RoomMember,
      room_id: room.roomId,
      state_key: member.userId,
      sender: member.userId,
      event_id: `$local-profile-refresh-${member.userId}-${Date.now()}`,
      origin_server_ts: Date.now(),
      content: nextContent
    })
    room.getLiveTimeline().getState(Direction.Forward)?.setStateEvents([refreshEvent])
    return true
  }
}

export const profileService = new MatrixProfileService()

interface UseProfileResult {
  profile: Ref<MatrixProfile | null>
  isLoading: Ref<boolean>
  error: Ref<string | null>
  getProfile: (userId: string) => Promise<MatrixProfile>
  setDisplayName: (displayName: string) => Promise<void>
  setAvatarUrl: (avatarUrl: string) => Promise<void>
  uploadAvatar: (file: Blob | File) => Promise<string>
}

/**
 * 资料编辑组合式函数。
 * 在 profileService 之上维护 loading / error 状态，并在写入成功后同步本地 profile 缓存。
 */
export function useProfile(): UseProfileResult {
  const profile = ref<MatrixProfile | null>(null)
  const isLoading = ref(false)
  const errorMessage = ref<string | null>(null)

  const runWithLoading = async <T>(operation: () => Promise<T>): Promise<T> => {
    isLoading.value = true
    errorMessage.value = null
    try {
      return await operation()
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : '操作失败'
      throw err
    } finally {
      isLoading.value = false
    }
  }

  const getProfile = async (userId: string): Promise<MatrixProfile> => {
    return await runWithLoading(async () => {
      const result = await profileService.getProfile(userId)
      profile.value = result
      return result
    })
  }

  const setDisplayName = async (displayName: string): Promise<void> => {
    await runWithLoading(async () => {
      await profileService.setDisplayName(displayName)
      if (profile.value) {
        profile.value = {
          ...profile.value,
          displayname: displayName
        }
      }
    })
  }

  const setAvatarUrl = async (avatarUrl: string): Promise<void> => {
    await runWithLoading(async () => {
      await profileService.setAvatarUrl(avatarUrl)
      if (profile.value) {
        profile.value = {
          ...profile.value,
          avatarUrl
        }
      }
    })
  }

  const uploadAvatar = async (file: Blob | File): Promise<string> => {
    return await runWithLoading(async () => {
      const avatarUrl = await profileService.uploadAndSetAvatar(file)
      if (profile.value) {
        profile.value = {
          ...profile.value,
          avatarUrl
        }
      }
      return avatarUrl
    })
  }

  return {
    profile,
    isLoading,
    error: errorMessage,
    getProfile,
    setDisplayName,
    setAvatarUrl,
    uploadAvatar
  }
}
