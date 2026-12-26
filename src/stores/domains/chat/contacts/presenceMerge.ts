import type { MatrixContact } from './types'

/**
 * 合并好友快照时**保留本地已同步的在线状态**。
 *
 * 为什么需要：好友接口返回的是静态快照，且其中的 `online/presence` 不可靠。
 * 若直接用快照覆盖本地联系人，会把已在线的好友刷回离线；更糟的是后续 presence
 * 同步只在「联系人 id 集合变化」时重跑，于是这些好友会一直显示离线。
 *
 * 从 `contacts/list.ts` 抽出：该文件有 400 行硬限，且这里是**纯函数**，
 * 单独放便于测试（不在 store 闭包里）。
 */
const PRESENCE_FIELDS = ['activeStatus', 'lastOptTime', 'presence', 'statusMessage'] as const

export function mergeContactPreservingPresence(existing: MatrixContact, next: MatrixContact): MatrixContact {
  const merged: MatrixContact = { ...existing, ...next }
  for (const field of PRESENCE_FIELDS) {
    // 逐字段回填：不能整体保留 existing，否则快照里真正更新的资料会被吞掉
    Object.assign(merged, { [field]: existing[field] })
  }
  return merged
}

/**
 * 好友快照（syncState.friends）合并：保留本地在线态、收藏态与 DM 房间映射。
 *
 * 收藏态来自 account data（`m.special_friends`），好友列表接口不携带；
 * 若不保留，一次 sync 重建就会把收藏好友刷回 normal（刷新/冷启动后反弹）。
 * 服务端明确 blocked 时以 blocked 为准。
 */
export function mergeSyncedFriendContact(existing: MatrixContact | undefined, next: MatrixContact): MatrixContact {
  if (!existing) return next
  const merged = mergeContactPreservingPresence(existing, next)
  if (next.friendStatus !== 'blocked' && existing.friendStatus === 'favorite') {
    merged.friendStatus = 'favorite'
  }
  if (!next.directRoomId && existing.directRoomId) {
    merged.directRoomId = existing.directRoomId
  }
  return merged
}

/** DM-only 联系人（仅有会话、不是好友）；收藏标记不会让它被 sync 重建误删。 */
export function isDmOnlyContact(contact: MatrixContact): boolean {
  return contact.isDmOnly === true || contact.friendStatus === undefined
}

/**
 * 全量列表合并：按 userId 匹配上一次的本地联系人，保留其在线状态。
 *
 * 新出现的联系人直接用快照；消失的（已被删除）自然不进入结果。
 * 同一 userId 在 next 中重复出现时只保留一条：好友接口可能返回重复记录，
 * 且调用方会把好友与 DM 联系人并集后传入，否则联系人列表会出现重复行。
 */
export function mergeContactListPreservingPresence(previous: MatrixContact[], next: MatrixContact[]): MatrixContact[] {
  const previousMap = new Map(previous.map((contact) => [contact.userId, contact]))
  const merged = new Map<string, MatrixContact>()
  for (const contact of next) {
    const existing = previousMap.get(contact.userId)
    merged.set(contact.userId, existing ? mergeContactPreservingPresence(existing, contact) : contact)
  }
  return [...merged.values()]
}
