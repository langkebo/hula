/**
 * Matrix 在线状态服务类型定义
 */

/**
 * 在线状态类型
 */
export type PresenceState = 'online' | 'offline' | 'unavailable'

/**
 * 在线状态信息
 */
export interface PresenceInfo {
  user_id: string
  presence: PresenceState
  status_msg?: string | null | undefined
  last_active_ago?: number | undefined
  currently_active?: boolean | undefined
  /** 用户不存在（服务端返回 M_NOT_FOUND，已被删除/停用），用于联系人列表过滤幽灵账号 */
  notFound?: boolean
}

/**
 * 在线状态列表响应
 */
export interface PresenceListResponse {
  presences: PresenceInfo[]
}
