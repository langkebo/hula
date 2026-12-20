/**
 * 登录后 bootstrap 的纯映射辅助。
 *
 * 从 `SessionBootstrapService.ts` 拆出，保持服务文件聚焦于初始化流程。
 */

import { MsgEnum, SexEnum } from '@/enums'
import type { RoomInfo, UserInfoType } from '@/services/types'
import type { MessageType } from '@/types/message'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { isDesktop } from '@/utils/PlatformConstants'
import { toLocalpart } from '@/utils/userIdentity'
import type { SearchEventDoc, SearchRoomDoc } from '@/workers/matrixWorkerTypes'

export interface BootstrapAccountInput {
  uid: string
  displayName: string
  account?: string | undefined
  avatar?: string | undefined
  client?: UserInfoType['client'] | undefined
  isGuest?: boolean | undefined
  homeserverUrl: string | null | undefined
  identityServerUrl: string | undefined
}

/** 构造登录后写入 user store 的账号信息。 */
export function buildBootstrapAccount(input: BootstrapAccountInput): UserInfoType {
  return {
    uid: input.uid,
    name: input.displayName,
    account: toLocalpart(input.account || input.uid),
    email: '',
    avatar: AvatarUtils.getAvatarUrl(input.avatar),
    modifyNameChance: -1,
    sex: SexEnum.MAN,
    userStateId: '',
    avatarUpdateTime: 0,
    client: input.client || (isDesktop() ? 'PC' : 'MOBILE'),
    resume: '',
    ...(input.isGuest ? { isGuest: true } : {}),
    ...(input.homeserverUrl ? { homeserverUrl: input.homeserverUrl } : {}),
    ...(input.identityServerUrl ? { identityServerUrl: input.identityServerUrl } : {})
  }
}

/** 将房间列表映射为 Worker 搜索索引文档。 */
export function buildSearchRoomDocs(
  allRooms: RoomInfo[],
  resolveJoinedMemberCount: (roomInfo: RoomInfo) => number | undefined
): SearchRoomDoc[] {
  return allRooms.map((roomInfo: RoomInfo) => {
    const avatarUrl = roomInfo.avatarUrl || undefined
    const memberCount = roomInfo.detail?.joinedCount || resolveJoinedMemberCount(roomInfo) || undefined
    return {
      roomId: roomInfo.roomId,
      name: roomInfo.name,
      ...(avatarUrl !== undefined ? { avatarUrl } : {}),
      ...(memberCount !== undefined ? { memberCount } : {})
    }
  })
}

/** 从房间消息中提取纯文本事件，映射为 Worker 搜索索引文档。 */
export function buildSearchEventDocs(
  allRooms: RoomInfo[],
  getMessages: (roomId: string) => MessageType[] | undefined
): SearchEventDoc[] {
  const searchEventDocs: SearchEventDoc[] = []
  for (const roomInfo of allRooms) {
    const roomMessages = getMessages(roomInfo.roomId) || []
    const roomEvents = roomMessages
      .filter((msg: MessageType) => msg.message.type === MsgEnum.TEXT && typeof msg.message.body === 'string')
      .map((msg: MessageType) => ({
        eventId: msg.message.id,
        roomId: msg.message.roomId,
        sender: msg.fromUser?.uid ?? '',
        timestamp: msg.message.sendTime,
        msgtype: 'm.text',
        body: msg.message.body as typeof msg.message.body & string
      }))
    searchEventDocs.push(...roomEvents)
  }
  return searchEventDocs
}
