/**
 * 阅后即焚：发送端「待处理已读回执」的本地登记。
 *
 * 背景：接收方阅读后，服务端经 Sliding Sync 把 m.read 回执广播回来，发送端收到
 * `BURN_MESSAGE_READ` 才开始倒计时。若回执到达时该房间的消息尚未加载（本端从未
 * 打开过该房间），`updateMsg` 找不到目标，倒计时就永远不会启动，消息也就永不焚毁。
 *
 * 本模块补上这段「回执先到、消息后到」的记忆：把 eventId → readAt 落到 localStorage，
 * 消息首次渲染时由 `BurnMessage` 按回执时间补算剩余时长。
 *
 * 语义边界：
 * - 只记录 readAt，不改变服务端状态；
 * - 消息真正焚毁后由 `BurnMessage` 清除对应条目，避免无界增长；
 * - 容量上限 {@link PENDING_BURN_READ_LIMIT}，超出时丢弃最早写入的条目。
 */
import { PENDING_BURN_READ_LIMIT, PENDING_BURN_READS_STORAGE_KEY } from '@/utils/storageKeys'

type ReadableStorage = Pick<Storage, 'getItem'>
type WritableStorage = Pick<Storage, 'setItem'>

type PendingReadEntry = { id: string; readAt: number }

/** 进程内缓存（Map 保持插入顺序，便于按写入先后裁剪）。 */
let cached: Map<string, number> | null = null

/** 仅供测试：清掉模块级缓存，避免用例之间互相污染。 */
export function resetPendingBurnReadCache(): void {
  cached = null
}

function isValidEntry(value: unknown): value is PendingReadEntry {
  if (!value || typeof value !== 'object') return false
  const { id, readAt } = value as PendingReadEntry
  return typeof id === 'string' && id.length > 0 && Number.isFinite(readAt) && readAt > 0
}

function parse(raw: string | null): Map<string, number> {
  if (!raw) return new Map()
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? new Map(parsed.filter(isValidEntry).map((entry) => [entry.id, entry.readAt]))
      : new Map()
  } catch {
    // 坏数据（手工改过、半截写入）退化成「没有登记」，不应阻断消息渲染。
    return new Map()
  }
}

function loadPendingReads(storage: ReadableStorage): Map<string, number> {
  if (cached) return cached
  try {
    cached = parse(storage.getItem(PENDING_BURN_READS_STORAGE_KEY))
  } catch {
    // 隐私模式 / 禁用存储时 getItem 会抛，视作空登记。
    cached = new Map()
  }
  return cached
}

function persist(storage: WritableStorage, entries: Map<string, number>): void {
  // 先裁剪内存再落盘，保证两边同一份内容。
  while (entries.size > PENDING_BURN_READ_LIMIT) {
    const oldest = entries.keys().next()
    if (oldest.done) break
    entries.delete(oldest.value)
  }
  try {
    const payload: PendingReadEntry[] = [...entries].map(([id, readAt]) => ({ id, readAt }))
    storage.setItem(PENDING_BURN_READS_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // 配额满/被禁用：内存里仍然生效（本次会话有效）。
  }
}

/** 记下某个事件已收到已读回执的时间（幂等，重复写同一条覆盖 readAt）。 */
export function recordPendingBurnRead(
  eventId: string,
  readAt: number,
  storage: ReadableStorage & WritableStorage = localStorage
): void {
  if (!eventId || !Number.isFinite(readAt) || readAt <= 0) return
  const entries = loadPendingReads(storage)
  entries.set(eventId, readAt)
  persist(storage, entries)
}

/** 读取回执时间；没有登记返回 null。 */
export function getPendingBurnRead(eventId: string, storage: ReadableStorage = localStorage): number | null {
  if (!eventId) return null
  return loadPendingReads(storage).get(eventId) ?? null
}

/** 消息焚毁后清除登记。 */
export function clearPendingBurnRead(eventId: string, storage: ReadableStorage & WritableStorage = localStorage): void {
  if (!eventId) return
  const entries = loadPendingReads(storage)
  if (!entries.delete(eventId)) return
  persist(storage, entries)
}
