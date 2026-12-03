import { BURN_LEDGER_LIMIT, BURN_LEDGER_STORAGE_PREFIX, BURNED_MESSAGES_STORAGE_KEY } from '@/utils/storageKeys'

export type BurnLedgerState = 'pending' | 'purged'

export interface BurnLedgerEntry {
  eventId: string
  roomId: string
  senderId: string
  /** 焚毁 TTL（ms）。发送方在 track 时写入，收件方在 markBurnRead 时写入 */
  ttlMs: number
  /**
   * 绝对焚毁时间（ms）。
   * - 收件方：`markBurnRead` 返回的 `will_delete_at`，写入时即已知；
   * - 发送方：发送时写 0（尚无人阅读），收到 `BURN_MESSAGE_READ` 后改写为 `readAt + ttlMs`；
   * - 0 表示「尚无死亡时刻」，`getDueBurns` 会跳过，不会被误焚毁。
   */
  deleteAt: number
  state: BurnLedgerState
  mediaUrls: string[]
  updatedAt: number
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const cache = new Map<string, Map<string, BurnLedgerEntry>>()

export function resetBurnLedgerCache(): void {
  cache.clear()
}

function keyOf(userId: string): string {
  return `${BURN_LEDGER_STORAGE_PREFIX}${userId}`
}

function parse(raw: string | null): BurnLedgerEntry[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is BurnLedgerEntry =>
        !!e &&
        typeof e === 'object' &&
        typeof (e as BurnLedgerEntry).eventId === 'string' &&
        typeof (e as BurnLedgerEntry).deleteAt === 'number'
    )
  } catch {
    return []
  }
}

function ensureMigrated(userId: string, storage: StorageLike, ledger: Map<string, BurnLedgerEntry>): void {
  const raw = storage.getItem(BURNED_MESSAGES_STORAGE_KEY)
  if (!raw) return
  let ids: unknown
  try {
    ids = JSON.parse(raw)
  } catch {
    return
  }
  if (!Array.isArray(ids)) return
  for (const id of ids) {
    if (typeof id !== 'string' || !id || ledger.has(id)) continue
    ledger.set(id, {
      eventId: id,
      roomId: '',
      senderId: '',
      ttlMs: 0,
      deleteAt: 0,
      state: 'purged',
      mediaUrls: [],
      updatedAt: Date.now()
    })
  }
  persist(userId, storage, ledger)
  // 迁移后清空旧键，避免下次再导一遍；旧键本身也不再被任何代码读取。
  storage.removeItem(BURNED_MESSAGES_STORAGE_KEY)
}

function persist(userId: string, storage: StorageLike, ledger: Map<string, BurnLedgerEntry>): void {
  const entries = [...ledger.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, BURN_LEDGER_LIMIT)
  ledger.clear()
  for (const e of entries) ledger.set(e.eventId, e)
  try {
    storage.setItem(keyOf(userId), JSON.stringify(entries))
  } catch {
    // 配额满：内存仍生效，下次启动可能丢，但不阻断焚毁流程。
  }
}

export function loadBurnLedger(userId: string, storage: StorageLike = localStorage): Map<string, BurnLedgerEntry> {
  const cached = cache.get(userId)
  if (cached) return cached
  const ledger = new Map(parse(storage.getItem(keyOf(userId))).map((e) => [e.eventId, e]))
  ensureMigrated(userId, storage, ledger)
  cache.set(userId, ledger)
  return ledger
}

export function upsertBurnEntry(userId: string, entry: BurnLedgerEntry, storage: StorageLike = localStorage): void {
  const ledger = loadBurnLedger(userId, storage)
  const existing = ledger.get(entry.eventId)
  // 已清理的条目不因后续 pending 写入而复活（本地估算晚于 redaction 到达时常见）。
  if (existing?.state === 'purged') return
  // 服务端下发的正数 deleteAt 是权威值，禁止被缺失/为 0 的本地估算覆盖。
  if (existing && existing.deleteAt > 0 && entry.deleteAt <= 0) return
  ledger.set(entry.eventId, { ...entry, updatedAt: Date.now() })
  persist(userId, storage, ledger)
}

export function markBurnPurged(userId: string, eventId: string, storage: StorageLike = localStorage): void {
  const ledger = loadBurnLedger(userId, storage)
  const entry = ledger.get(eventId)
  if (!entry || entry.state === 'purged') return
  ledger.set(eventId, { ...entry, state: 'purged', updatedAt: Date.now() })
  persist(userId, storage, ledger)
}

export function getBurnEntry(
  userId: string,
  eventId: string,
  storage: StorageLike = localStorage
): BurnLedgerEntry | undefined {
  return loadBurnLedger(userId, storage).get(eventId)
}

export function getDueBurns(userId: string, now: number, storage: StorageLike = localStorage): BurnLedgerEntry[] {
  const due: BurnLedgerEntry[] = []
  for (const entry of loadBurnLedger(userId, storage).values()) {
    if (entry.state === 'pending' && entry.deleteAt > 0 && entry.deleteAt <= now) due.push(entry)
  }
  return due.sort((a, b) => a.deleteAt - b.deleteAt)
}

export function removeBurnEntry(userId: string, eventId: string, storage: StorageLike = localStorage): void {
  const ledger = loadBurnLedger(userId, storage)
  if (!ledger.delete(eventId)) return
  persist(userId, storage, ledger)
}
