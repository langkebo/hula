import { RoomTypeEnum } from '@/enums'
import { useContactStore } from '@/stores/domains/chat/contacts'
import { resolveDmIdentityKey, toLocalpart } from '@/utils/userIdentity'
import type { SessionItem } from './session'

/**
 * DM 会话身份回填（根治同人 DM 重复）：m.direct 未注册 / 成员未就绪时，SINGLE 会话
 * 缺 detailId/account，下游去重键退化成 roomId ⇒ 同人多条。所有增量写入（addSession）
 * 进 store 前用好友列表的 directRoomId（服务端真源）反查身份，UI 层 dmSeen 去重
 * 不再依赖实时 Room 成员兜底。
 *
 * @param session 待写入的会话对象，命中好友关系时原地补齐 detailId / account
 */
export const backfillDmIdentityFromContacts = (session: SessionItem): void => {
  if (session.type !== RoomTypeEnum.SINGLE || resolveDmIdentityKey(session)) return
  try {
    const contactStore = useContactStore()
    const contact = contactStore.contactsList.find((c) => c.directRoomId === session.roomId)
    if (contact?.userId) {
      session.detailId = contact.userId
      session.account = toLocalpart(contact.userId)
    }
  } catch {
    // contacts store 未就绪时静默跳过，UI 层成员兜底仍可用
  }
}
