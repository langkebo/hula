/**
 * Matrix 用户目录服务
 *
 * 提供用户搜索和目录功能
 */

import { DIRECTORY_SEARCH_LIMIT } from '@/common/constants'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MatrixUserDirectory')

import type { MatrixClient } from '@/services/matrix/sdk'
import { BaseMatrixService } from '../BaseMatrixService'

/**
 * 用户目录搜索结果
 */
export interface UserDirectorySearchResult {
  /** 用户 ID */
  userId: string
  /** 显示名 */
  displayName?: string | undefined
  /** 头像 URL */
  avatarUrl?: string | undefined
}

interface MatrixDirectoryUser {
  user_id: string
  display_name?: string
  avatar_url?: string
}

/** synapse-rust `search_recipients` 返回项（比目录搜索多在线态字段） */
interface MatrixRecipientUser extends MatrixDirectoryUser {
  online?: boolean
  presence?: string
}

/**
 * 用户目录服务
 */
class UserDirectoryService extends BaseMatrixService {
  /**
   * 初始化服务
   */
  initialize(client: MatrixClient): void {
    this.setFallbackClient(client)
    logger.info('[UserDirectory] 服务已初始化')
  }

  /**
   * 搜索可发起会话的用户（`search_recipients`）。
   *
   * 相比用户目录搜索，服务端会按可见性过滤并附带在线态；端点不可用或无结果时
   * 回退到目录搜索，保证通讯录/邀请选人始终有结果。
   */
  async searchRecipients(query: string, limit = DIRECTORY_SEARCH_LIMIT): Promise<UserDirectorySearchResult[]> {
    const client = this.getClient()
    const term = query.trim()
    if (!term) return []

    try {
      const manager = client.getSearchManager?.()
      if (manager) {
        const response = await manager.searchRecipients({ term, limit })
        const users = this.toRecipientResults((response.results ?? []) as MatrixRecipientUser[])
        if (users.length > 0) return users
        logger.info('[UserDirectory] search_recipients 无结果，回退目录搜索')
      }
    } catch (err) {
      logger.warn(`[UserDirectory] search_recipients 不可用，回退目录搜索: ${err}`)
    }

    return this.searchUsers(term, limit)
  }

  private toRecipientResults(users: MatrixRecipientUser[]): UserDirectorySearchResult[] {
    return users
      .filter((user) => Boolean(user?.user_id))
      .map((user) => ({
        userId: user.user_id,
        displayName: user.display_name,
        avatarUrl: user.avatar_url
      }))
  }

  /**
   * 搜索用户
   */
  async searchUsers(query: string, limit = DIRECTORY_SEARCH_LIMIT): Promise<UserDirectorySearchResult[]> {
    const client = this.getClient()
    try {
      const result = await client.searchUserDirectory({
        term: query,
        limit
      })

      return (result.results || []).map((user: MatrixDirectoryUser) => ({
        userId: user.user_id,
        displayName: user.display_name,
        avatarUrl: user.avatar_url
      }))
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      if (
        errMsg.includes('M_UNAUTHORIZED') ||
        errMsg.includes('401') ||
        errMsg.includes('M_FORBIDDEN') ||
        errMsg.includes('403')
      ) {
        logger.info(`[UserDirectory] 用户搜索需要认证 (${errMsg.includes('403') ? '403' : '401'})`)
        return []
      }
      logger.error(`[UserDirectory] 搜索用户失败: ${err}`)
      throw err
    }
  }

  /**
   * 获取用户目录
   */
  async getUserDirectory(): Promise<UserDirectorySearchResult[]> {
    this.getClient()

    try {
      // Matrix API 不提供直接获取整个目录的方法
      // 这里返回空数组，需要通过搜索获取
      return []
    } catch (err) {
      logger.error(`[UserDirectory] 获取目录失败: ${err}`)
      return []
    }
  }

  /**
   * 检查用户是否可搜索
   */
  async isSearchable(userId: string): Promise<boolean> {
    try {
      const client = this.getClient()
      const profile = await client.getProfileInfo(userId)
      return !!profile
    } catch (err) {
      // R-15: log silent catch in isSearchable
      logger.warn('isSearchable failed:', err)
      return false
    }
  }

  async listUserDirectory(
    limit: number = 20,
    from?: string
  ): Promise<{
    users: UserDirectorySearchResult[]
    next_batch?: string | undefined
  }> {
    const client = this.getClient()
    try {
      const result = await client.getUserDirectoryManager().listUserDirectoryPaginated(limit, from)
      const users = (result.users ?? []).map((u) => ({
        userId: u.user_id,
        displayName: u.display_name,
        avatarUrl: u.avatar_url
      }))
      return { users, next_batch: result.next_batch }
    } catch (err) {
      logger.error(`[UserDirectory] 获取用户目录列表失败: ${err}`)
      return { users: [] }
    }
  }

  /**
   * 获取用户目录中某个用户的资料（昵称 + 头像）。
   * 查询失败或用户不存在时返回 null。
   */
  async getUserDirectoryProfile(userId: string): Promise<UserDirectorySearchResult | null> {
    const client = this.getClient()
    try {
      const result = await client.getUserDirectoryManager().getProfile(userId)
      return {
        userId,
        displayName: result.displayname,
        avatarUrl: result.avatar_url
      }
    } catch (err) {
      logger.error(`[UserDirectory] 获取目录资料失败: ${err}`)
      return null
    }
  }
}

/**
 * 单例实例
 */
export const userDirectoryService = new UserDirectoryService()
