/**
 * 「仅本地删除」消息的本地黑名单。
 *
 * 仅本地删除只清本端内存记录（`deleteMsg`），不向服务端发 redact；
 * 重进会话或重新 sync 时，同一事件会被重新拉回并复活。
 * 本模块把被删除的事件 ID 落到 `localStorage`，消息列表与末条消息查询据此过滤，
 * 让「重载后不再出现」成立。
 *
 * 语义边界：
 * - 它不是服务端删除，对端/服务端事件保持不变；
 * - 只影响本端可见性，清空本地存储或换设备后不再生效。
 */
import { LOCAL_DELETED_MESSAGE_LIMIT, LOCAL_DELETED_MESSAGES_STORAGE_KEY } from '@/utils/storageKeys'

type ReadableStorage = Pick<Storage, 'getItem'>
type WritableStorage = Pick<Storage, 'setItem'>

/** 进程内缓存，避免消息列表 computed 反复同步读 localStorage。 */
let cached: Set<string> | null = null

/** 仅供测试：清掉模块级缓存，避免用例之间互相污染。 */
export function resetLocallyDeletedCache(): void {
  cached = null
}

function parse(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
  } catch {
    return []
  }
}

/** 读出全部已本地删除的事件 ID（带进程内缓存）。 */
export function loadLocallyDeletedEventIds(storage: ReadableStorage = localStorage): Set<string> {
  if (cached) return cached
  try {
    cached = new Set(parse(storage.getItem(LOCAL_DELETED_MESSAGES_STORAGE_KEY)))
  } catch {
    cached = new Set()
  }
  return cached
}

/** 该事件是否已被本端「仅本地删除」。 */
export function isEventLocallyDeleted(eventId: string, storage: ReadableStorage = localStorage): boolean {
  if (!eventId) return false
  return loadLocallyDeletedEventIds(storage).has(eventId)
}

/** 记下一个已本地删除的事件（幂等，超限时丢弃最早写入条目）。 */
export function markEventLocallyDeleted(
  eventId: string,
  storage: ReadableStorage & WritableStorage = localStorage
): void {
  if (!eventId) return
  const ids = loadLocallyDeletedEventIds(storage)
  if (ids.has(eventId)) return

  ids.add(eventId)

  while (ids.size > LOCAL_DELETED_MESSAGE_LIMIT) {
    const oldest = ids.values().next()
    if (oldest.done) break
    ids.delete(oldest.value)
  }

  try {
    storage.setItem(LOCAL_DELETED_MESSAGES_STORAGE_KEY, JSON.stringify([...ids]))
  } catch {
    // 配额满/被禁用：内存里仍然生效（本次会话有效），不阻断调用方。
  }
}

/** 清空黑名单（用于「清除本地缓存」这类显式操作）。 */
export function clearLocallyDeletedEventIds(storage: WritableStorage = localStorage): void {
  cached = new Set()
  try {
    storage.setItem(LOCAL_DELETED_MESSAGES_STORAGE_KEY, '[]')
  } catch {
    // 同 markEventLocallyDeleted：清理失败不阻断调用方。
  }
}
