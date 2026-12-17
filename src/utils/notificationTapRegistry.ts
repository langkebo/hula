import { createLogger } from '@/utils/Logger'

const logger = createLogger('NotificationTapRegistry')

/**
 * 系统通知 ID → 会话 ID 映射（K-46）。
 *
 * Android 通知插件点击回调的载荷里 `notification` 恒为 null（`sourceJson` 未下发），
 * `extra.roomId` 丢失；但原生 Intent 上的 `NotificationId` 始终可靠携带。
 * 发送通知时按 roomId 派生确定性 int32 ID 并登记映射，点击后即可用通知 ID 反查房间。
 * 映射持久化到 localStorage，覆盖「通知点击拉起被系统回收进程」的冷启动场景。
 */
const REGISTRY_STORAGE_KEY = 'tjg:notification-room-registry'
const MAX_REGISTRY_ENTRIES = 200

interface NotificationRoomEntry {
  id: number
  roomId: string
}

const memoryRegistry = new Map<number, string>()

/** 由 roomId 派生确定性的正 int32 通知 ID（FNV-1a 32bit）。 */
export function computeNotificationId(roomId: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < roomId.length; i += 1) {
    hash ^= roomId.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  // 限定在 int32 正数范围，避免与 Android 端 Int.MIN_VALUE 哨兵冲突
  const positive = hash & 0x7fffffff
  return positive === 0 ? 1 : positive
}

function readStoredEntries(): NotificationRoomEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(REGISTRY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is NotificationRoomEntry =>
        Boolean(entry) &&
        typeof (entry as NotificationRoomEntry).id === 'number' &&
        typeof (entry as NotificationRoomEntry).roomId === 'string'
    )
  } catch (err) {
    logger.warn('读取通知房间映射失败:', err)
    return []
  }
}

function writeStoredEntries(entries: NotificationRoomEntry[]): void {
  try {
    globalThis.localStorage?.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(entries))
  } catch (err) {
    logger.warn('写入通知房间映射失败:', err)
  }
}

/** 登记 roomId 对应的通知 ID 并持久化，返回可用于系统通知的 id。 */
export function registerNotificationRoom(roomId: string): number {
  const notificationId = computeNotificationId(roomId)
  memoryRegistry.set(notificationId, roomId)

  const entries = readStoredEntries().filter((entry) => entry.id !== notificationId)
  entries.push({ id: notificationId, roomId })
  writeStoredEntries(entries.slice(-MAX_REGISTRY_ENTRIES))
  return notificationId
}

/** 按通知 ID 反查会话 ID，未登记时返回 null。 */
export function resolveNotificationRoomId(notificationId: number): string | null {
  if (!Number.isInteger(notificationId)) return null
  const fromMemory = memoryRegistry.get(notificationId)
  if (fromMemory) return fromMemory

  const entry = readStoredEntries().find((item) => item.id === notificationId)
  if (!entry || entry.roomId.length === 0) return null
  memoryRegistry.set(notificationId, entry.roomId)
  return entry.roomId
}
