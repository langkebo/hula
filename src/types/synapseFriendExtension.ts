/**
 * synapse-rust 好友关系扩展类型定义
 */

/**
 * 好友条目（synapse-rust 好友扩展返回的 REST 形状）
 */
export interface SynapseFriendInfo {
  user_id: string
  display_name?: string
  displayname?: string
  username?: string
  avatar_url?: string
  since: number
  status?: string
  presence?: string
  online?: boolean
  last_active?: number
  last_active_ts?: number
  note?: string
  dm_room_id?: string
  is_private?: boolean
}

/** 好友请求条目。REST 实测形状：`{user_id, message, timestamp, status}`（按对端视角建模）。 */
export interface SynapseFriendRequest {
  /** 对端用户 ID（incoming = 发起人；outgoing = 接收人） */
  user_id?: string
  message?: string
  /** 毫秒时间戳（REST 字段名） */
  timestamp?: number
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'declined'
  /** @deprecated 旧形状：请求序号（REST 不再返回） */
  request_id?: number | string
  /** @deprecated 旧形状：发起人（改用 `user_id`） */
  requester?: string
  /** @deprecated 旧形状：接收人（改用 `user_id`） */
  recipient?: string
  /** @deprecated 旧形状：改用 `timestamp` */
  created_ts?: number
}

/**
 * 待处理好友请求列表
 */
export interface SynapsePendingRequests {
  incoming: SynapseFriendRequest[]
  outgoing: SynapseFriendRequest[]
}

/**
 * 好友搜索结果条目
 */
export interface SynapseFriendSearchResult {
  user_id: string
  username?: string
  displayname?: string
  avatar_url?: string
  presence?: string
  online?: boolean
  last_active_ts?: number
  last_seen_ts?: number
  created_ts?: number
  match_score?: number
  match_type?: string
}

/**
 * 好友关系检查结果
 */
export interface SynapseCheckFriendshipResult {
  are_friends: boolean
}
