/**
 * 「清空聊天记录」的本地历史水位。
 *
 * 清空聊天记录只清本端数据，服务端事件仍在；重新进入会话或重新 sync/backfill
 * 会把旧消息再次拉回。本模块把每个房间的清空时间点落到 `localStorage`，
 * 消息列表按 `sendTime <= clearedAt` 过滤，保证重同步后旧历史不回灌，
 * 而清空之后产生的新消息（sendTime > clearedAt）照常展示。
 *
 * 语义边界：
 * - 它不是服务端删除，对端/服务端历史保持不变；
 * - 只影响本端可见性，清空本地存储或换设备后不再生效。
 */
import { CLEARED_ROOM_HISTORY_STORAGE_KEY } from '@/utils/storageKeys'

type ReadableStorage = Pick<Storage, 'getItem'>
type WritableStorage = Pick<Storage, 'setItem'>

/** 进程内缓存，避免消息列表 computed 反复同步读 localStorage。 */
let cached: Record<string, number> | null = null

/** 仅供测试：清掉模块级缓存，避免用例之间互相污染。 */
export function resetClearedRoomHistoryCache(): void {
  cached = null
}

function parse(raw: string | null): Record<string, number> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, number> = {}
    for (const [roomId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof roomId === 'string' && roomId.length > 0 && typeof value === 'number' && Number.isFinite(value)) {
        result[roomId] = value
      }
    }
    return result
  } catch {
    return {}
  }
}

function load(storage: ReadableStorage = localStorage): Record<string, number> {
  if (cached) return cached
  try {
    cached = parse(storage.getItem(CLEARED_ROOM_HISTORY_STORAGE_KEY))
  } catch {
    cached = {}
  }
  return cached
}

function persist(storage: WritableStorage): void {
  try {
    storage.setItem(CLEARED_ROOM_HISTORY_STORAGE_KEY, JSON.stringify(cached ?? {}))
  } catch {
    // 配额满/被禁用：内存里仍然生效（本次会话有效），不阻断调用方。
  }
}

/** 读取房间的清空水位（毫秒时间戳），未清空过返回 0。 */
export function getRoomHistoryClearedAt(roomId: string, storage: ReadableStorage = localStorage): number {
  if (!roomId) return 0
  return load(storage)[roomId] ?? 0
}

/** 该消息是否早于（或等于）房间的本地清空水位（应被隐藏）。 */
export function isMessageClearedByHistory(
  roomId: string,
  sendTime: number,
  storage: ReadableStorage = localStorage
): boolean {
  if (!roomId || !sendTime || sendTime <= 0) return false
  const clearedAt = getRoomHistoryClearedAt(roomId, storage)
  return clearedAt > 0 && sendTime <= clearedAt
}

/** 记录房间清空水位；只会把水位向前推进（单调递增），避免时钟回拨导致失效。 */
export function markRoomHistoryCleared(
  roomId: string,
  clearedAt: number = Date.now(),
  storage: ReadableStorage & WritableStorage = localStorage
): number {
  if (!roomId || !Number.isFinite(clearedAt) || clearedAt <= 0) return 0
  const marks = load(storage)
  const next = Math.max(marks[roomId] ?? 0, Math.floor(clearedAt))
  if (marks[roomId] === next) return next
  marks[roomId] = next
  persist(storage)
  return next
}

/** 清除所有房间的清空水位（用于「清除本地缓存」这类显式操作）。 */
export function clearRoomHistoryMarks(storage: WritableStorage = localStorage): void {
  cached = {}
  try {
    storage.setItem(CLEARED_ROOM_HISTORY_STORAGE_KEY, '{}')
  } catch {
    // 同 markRoomHistoryCleared：清理失败不阻断调用方。
  }
}
