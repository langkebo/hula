/**
 * Sliding Sync 网络预设与回执归一化辅助。
 *
 * 从 `MatrixSyncManager.ts` 拆出，保持服务文件聚焦于连接生命周期。
 */

/**
 * Network type detected via Network Information API.
 * Falls back to 'wifi' when the API is unavailable (desktop/Tauri).
 */
export type NetworkType = 'wifi' | '4g' | '3g' | 'slow-2g'

/** 滑窗参数预设：房间范围端点 / 每房间 timeline 条数 / 长轮询超时（ms）。 */
export interface SlidingSyncPreset {
  roomRangeEnd: number
  timelineLimit: number
  pollTimeout: number
}

/** 按网络质量分四档：Wi-Fi/4G 放大范围换首屏速度，3G/2G 压小负载换取响应。 */
export const SLIDING_SYNC_PRESETS: Record<NetworkType, SlidingSyncPreset> = {
  wifi: { roomRangeEnd: 49, timelineLimit: 10, pollTimeout: 30000 },
  '4g': { roomRangeEnd: 29, timelineLimit: 5, pollTimeout: 25000 },
  '3g': { roomRangeEnd: 19, timelineLimit: 3, pollTimeout: 20000 },
  'slow-2g': { roomRangeEnd: 9, timelineLimit: 1, pollTimeout: 15000 }
}

/** Sliding Sync 回执扩展是服务端/多版本混用的动态对象，键名不固定。 */
interface DynamicRecord {
  [key: string]: unknown
}

function isPlainRecord(value: unknown): value is DynamicRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 归一化 Sliding Sync `extensions.receipts.rooms` 的形状差异。
 *
 * matrix-js-sdk `ExtensionReceipts.onResponse` 把每个房间值直接作为 `m.receipt`
 * 事件交给 `processEphemeralEvents`，要求 `IMinimalEvent` 形状：
 * `{ type: 'm.receipt', content: { <eventId>: { <receiptType>: { <userId>: { ts } } } } }`。
 * synapse-rust `get_receipts_for_rooms` 返回的却是转置后的裸表：
 * `{ <receiptType>: { <eventId>: { <userId>: { ts, data } } } }`。
 * 不归一化时 `event.getType()` 为 undefined，SDK 静默丢弃回执，导致在线期间
 * `Room.receipt` 不触发、焚毁消息收不到已读信号。
 *
 * 已是 SDK 形状的条目保持不动；无法识别的形状跳过，避免误包装。
 */
export function normalizeSlidingSyncReceiptsExtension(resp: unknown): void {
  if (!isPlainRecord(resp)) return
  if (!isPlainRecord(resp.extensions)) return
  if (!isPlainRecord(resp.extensions.receipts)) return
  const rooms = resp.extensions.receipts.rooms
  if (!isPlainRecord(rooms)) return

  for (const [roomId, entry] of Object.entries(rooms)) {
    const normalized = normalizeReceiptRoomEntry(entry)
    if (normalized) {
      rooms[roomId] = normalized
    }
  }
}

function normalizeReceiptRoomEntry(entry: unknown): DynamicRecord | null {
  if (!isPlainRecord(entry)) return null
  if (typeof entry.type === 'string') return null

  const keys = Object.keys(entry)
  if (keys.length === 0) return null

  // 服务端形状：{ <receiptType>: { <eventId>: { <userId>: { ts, data } } } }
  if (keys.every((key) => !key.startsWith('$'))) {
    const content: DynamicRecord = {}
    for (const [receiptType, events] of Object.entries(entry)) {
      if (!isPlainRecord(events)) continue
      for (const [eventId, users] of Object.entries(events)) {
        if (!isPlainRecord(users)) continue
        const eventContent = (content[eventId] ??= {}) as DynamicRecord
        const typeContent = (eventContent[receiptType] ??= {}) as DynamicRecord
        for (const [userId, meta] of Object.entries(users)) {
          if (!isPlainRecord(meta)) continue
          const { data, ...rest } = meta
          // 保留 data 中的附加字段（如 thread_id），ts 以顶层字段为准
          typeContent[userId] = isPlainRecord(data) ? { ...data, ...rest } : rest
        }
      }
    }
    return Object.keys(content).length > 0 ? { type: 'm.receipt', content } : null
  }

  // 已接近标准 content（{ <eventId>: { <receiptType>: ... } }），只缺 type 包装
  if (keys.every((key) => key.startsWith('$'))) {
    return { type: 'm.receipt', content: entry }
  }

  return null
}

/**
 * 归一化 Sliding Sync `extensions.typing.rooms` 的形状差异。
 *
 * matrix-js-sdk `ExtensionTyping.onResponse` 把每个房间值直接作为 `m.typing`
 * 事件交给 `processEphemeralEvents`，要求 `IMinimalEvent` 形状：
 * `{ type: 'm.typing', content: { user_ids: [...] } }`。
 * synapse-rust 返回的是裸对象 `{ user_ids: [...] }`，缺少 `type`/`content`，
 * SDK 会按未知类型丢弃，导致「对方正在输入」提示永不显示。
 */
export function normalizeSlidingSyncTypingExtension(resp: unknown): void {
  if (!isPlainRecord(resp)) return
  if (!isPlainRecord(resp.extensions)) return
  if (!isPlainRecord(resp.extensions.typing)) return
  const rooms = resp.extensions.typing.rooms
  if (!isPlainRecord(rooms)) return

  for (const [roomId, entry] of Object.entries(rooms)) {
    const normalized = normalizeTypingRoomEntry(entry)
    if (normalized) {
      rooms[roomId] = normalized
    }
  }
}

function normalizeTypingRoomEntry(entry: unknown): DynamicRecord | null {
  if (!isPlainRecord(entry)) return null
  if (entry.type === 'm.typing' && isPlainRecord(entry.content)) return null

  if (Array.isArray(entry.user_ids)) {
    return { type: 'm.typing', content: { user_ids: entry.user_ids } }
  }
  if (isPlainRecord(entry.content) && Array.isArray(entry.content.user_ids)) {
    return { type: 'm.typing', content: { user_ids: entry.content.user_ids } }
  }
  return null
}

/**
 * 用 Network Information API 探测网络类型；API 缺失或 effectiveType 未知时按 'wifi' 处理
 * （桌面 Firefox/Safari 与部分 Tauri 构建都没有该 API）。
 */
export function detectNetworkType(): NetworkType {
  const conn = (navigator as { connection?: { effectiveType?: string } }).connection
  if (!conn?.effectiveType) return 'wifi'
  const type = conn.effectiveType
  if (type === '4g') return '4g'
  if (type === '3g') return '3g'
  if (type === 'slow-2g') return 'slow-2g'
  return 'wifi' // 'wifi' or unknown → use full preset
}
