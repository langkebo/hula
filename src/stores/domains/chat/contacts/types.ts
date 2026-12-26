/**
 * Contacts Store 类型定义
 */
import type { OnlineEnum } from '@/enums'
import type { FriendStatus } from '@/services/matrix/friends/MatrixFriendService'

export interface MatrixContact {
  userId: string
  displayName: string | null
  avatarUrl: string | null
  presence?: string | undefined
  statusMessage?: string | undefined
  directRoomId?: string | undefined
  account: string
  activeStatus: OnlineEnum
  remark: string
  lastOptTime: number
  hideMyPosts: boolean
  hideTheirPosts: boolean
  friendStatus?: FriendStatus | undefined
  /** 仅有 DM 会话、不是好友（loadContacts/sync 重建时显式保留，避免被误删） */
  isDmOnly?: boolean | undefined
  since?: number | undefined
  note?: string | undefined
}

export interface ContactInvite {
  roomId: string
  fromUserId: string
  fromDisplayName: string | null
  timestamp: number
  isGroup: boolean
}

export interface FriendRequestItem {
  userId?: string | undefined
  displayName?: string | undefined
  avatarUrl?: string | undefined
  message?: string | undefined
  timestamp?: number | undefined
  direction?: 'incoming' | 'outgoing' | undefined
  type?: string | number
  roomId?: string
  applyId: string
  state?: number
  applyType?: string | 'group' | 'friend'
  markAsRead?: boolean
  senderId?: string
  operateId?: string
  content?: string
  status?: number
  receiverId?: string
  eventType?: number
  isRead?: boolean
  createTime?: number
}

export type FriendListErrorState = {
  message: string
  source: 'initialize' | 'contacts'
}
