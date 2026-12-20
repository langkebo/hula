/**
 * 会话未读账本的纯函数与写入口，供 `useSessionUnreadStore` 复用。
 *
 * 账本结构与不变量见 `UnreadLedgerEntry` 注释；这里不持有任何 store 状态，
 * 所有读写都通过入参 `cache` 完成。
 */

/**
 * 单个会话的未读账本条目。
 *
 * - `count`：本机未读数（界面真值）。
 * - `updatedAt`：本条账本的写入时间（**本机** `Date.now()`，epoch ms）。用于判定「账本写入之后
 *   房间是否又来了新消息」：`activeTime > updatedAt` 说明服务端列表里的最后一条消息比账本还新。
 *   注意 `activeTime` 来自服务端（事件时间），与 `updatedAt` 是不同时钟。本机时钟**超前**会让
 *   `updatedAt` 偏大，`activeTime <= updatedAt` 更容易成立，判定因此更偏向收敛（更激进）：若确有
 *   一条本机还没记账的新消息、而它的服务端事件时间仍低于被抬高的 `updatedAt`，更小的服务端计数
 *   就可能把这条真实未读一起抹掉。本机时钟**滞后**则相反，判定偏保守（不误删未读，但可能不收敛）。
 * - `settledServerCount`：服务端 `unread_count` 中已经被本机结算（读过 / 已看到）的部分。
 * - `observedServerCount`：最近一次与服务端快照对账时看到的服务端 `unread_count`。用来判定账本
 *   里的 `count` 是否包含「服务端尚未确认的本机增量」（`count > observedServerCount`）：服务端
 *   快照直接写出的账本（`count` 等于当时的服务端计数）在别的设备读完后可以立即收敛，不必依赖
 *   `activeTime` / `updatedAt` 这种跨时钟比较（见 `apply` 情况 3b）。
 *
 * **不变量**：同步状态下 `服务端 unread_count === settledServerCount + count`（`observedServerCount`
 * 就是对账那一刻等式左侧的服务端观测值）。
 * 下面三条规则共同维护它，任何一处改动都要保持自洽：
 * 1. 本机读掉未读（`markRead`）→ `settledServerCount += readCount` 且 `count = 0`；
 * 2. 服务端快照对账（`apply` 的情况 1 / 3a）→ 用水位吸收服务端当前计数；
 * 3. 有新消息的情况 2 → 按 `resolveOpenRoomLedger`（当前打开的会话）或 `resolveCase2Ledger`
 *    （其余会话）重算两者；这是水位唯一的失效与重算点。
 *
 * 语义裁决：关闭「发送已读回执」的含义是「不让同房间成员看到我读到哪」，**不是**
 * 「每台设备各维护一套未读」。关闭回执时服务端 `unread_count` 不会因本机已读而减少
 * （不发 `m.read`），所以服务端累计值 = 已读部分 + 真实未读；`settledServerCount` 就是
 * 把已读部分减掉的水位，本机真实未读 = 服务端累计 - 已结算水位。没有它，冷启动/会话列表
 * 重建就只能拿服务端累计当未读（把已读的算回来），或把离线期间新增的消息丢掉。
 */
export interface UnreadLedgerEntry {
  count: number
  updatedAt: number
  settledServerCount?: number | undefined
  observedServerCount?: number | undefined
}

export type UnreadCache = Record<string, UnreadLedgerEntry>

/**
 * 对传入的未读数做兜底处理，避免出现负数或 NaN。
 *
 * @param count 原始未读数
 * @returns 规整后的非负整数
 */
export const sanitizeCount = (count?: number) => {
  if (typeof count !== 'number' || Number.isNaN(count)) {
    return 0
  }
  return Math.max(0, Math.floor(count))
}

/**
 * 把水合进来的历史条目规整成账本条目。
 *
 * `291ce9c6`（`persist: true`）曾把整个 store 写进 localStorage，当时 cacheStore 的条目是
 * 裸数字；`41e6b056` 才收窄成只持久化 lastReadActiveTimeStore，但升级用户的 localStorage 里
 * 可能还残留那种结构。裸数字没有写入时间，`updatedAt` 按 0 处理：`activeTime > 0` 会被判成
 * 「账本之后有新消息」，于是退回保守的 Math.max 语义，不会误删未读。无法识别的条目直接丢弃。
 *
 * @param raw 待规整的原始条目
 * @returns 规整后的账本条目，无法识别时返回 undefined
 */
export const normalizeEntry = (raw: unknown): UnreadLedgerEntry | undefined => {
  if (typeof raw === 'number') {
    return { count: sanitizeCount(raw), updatedAt: 0 }
  }
  if (!raw || typeof raw !== 'object') {
    return undefined
  }
  const entry = raw as Partial<UnreadLedgerEntry>
  if (typeof entry.count !== 'number') {
    return undefined
  }
  return {
    count: sanitizeCount(entry.count),
    updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
    settledServerCount:
      typeof entry.settledServerCount === 'number' ? sanitizeCount(entry.settledServerCount) : undefined,
    observedServerCount:
      typeof entry.observedServerCount === 'number' ? sanitizeCount(entry.observedServerCount) : undefined
  }
}

/**
 * 本机产生的未读变化写入账本：刷新时间戳，保留已结算水位与服务端观测值。
 *
 * @param cache 账号维度的未读账本缓存
 * @param roomId 会话 ID
 * @param count 本机未读数
 */
export const writeLocalEntry = (cache: UnreadCache, roomId: string, count: number) => {
  const existing = normalizeEntry(cache[roomId])
  cache[roomId] = {
    count: sanitizeCount(count),
    updatedAt: Date.now(),
    settledServerCount: existing?.settledServerCount,
    observedServerCount: existing?.observedServerCount
  }
}

/**
 * 服务端快照对账后的账本写入：刷新计数、已结算水位与服务端观测值，保留账本的写入时间。
 * 保留 `updatedAt` 是关键：它标记的是「本机最后一次记账」，对账本身不产生新消息。
 *
 * @param cache 账号维度的未读账本缓存
 * @param roomId 会话 ID
 * @param count 对账后的本机未读数
 * @param settledServerCount 已结算的服务端水位
 * @param observedServerCount 本次观测到的服务端未读数（缺省时保留旧值）
 */
export const writeReconciledEntry = (
  cache: UnreadCache,
  roomId: string,
  count: number,
  settledServerCount: number,
  observedServerCount?: number
) => {
  const existing = normalizeEntry(cache[roomId])
  cache[roomId] = {
    count: sanitizeCount(count),
    updatedAt: existing?.updatedAt || Date.now(),
    settledServerCount: sanitizeCount(settledServerCount),
    observedServerCount:
      observedServerCount === undefined ? existing?.observedServerCount : sanitizeCount(observedServerCount)
  }
}

/**
 * `settledServerCount` 的失效与重算规则（不变量：同步状态下
 * `服务端 unread_count === settledServerCount + count`）。
 *
 * case 2（有 lastRead、activeTime 前进 = 有新消息）在「回执关 + 有账本」时的折算，也是
 * 水位唯一的失效点。返回值同时用于 UI 更新与账本写回，保证两者不会分叉。
 *
 * - **正常**：`count = max(entry.count, currentUnread - settled)`。减法项覆盖「关闭期间到达、
 *   账本还没记」的服务端增量，`entry.count` 覆盖「本机已记账、服务端快照还没跟上」的增量，
 *   取 max 避免重复计数。
 * - **失效**：`currentUnread < settled` 说明服务端那一轮计数已经被别的设备读完归零后重新累计，
 *   旧水位比服务端累计还大，做减法会把真实未读抹成 0（并写坏水位）。此时整体重算：
 *   `count = max(entry.count, currentUnread)`，水位按新的 `count` 重新起算。
 * - **无水位**（旧账本，`settled === undefined`）：退回账本计数，并用当前服务端快照起一个水位。
 *
 * @param entry 账本条目
 * @param currentUnread 服务端当前未读数
 * @returns 重算后的本机未读数与已结算水位
 */
export const resolveCase2Ledger = (
  entry: UnreadLedgerEntry,
  currentUnread: number
): { count: number; settledServerCount: number } => {
  const settled = entry.settledServerCount
  const count =
    settled === undefined
      ? entry.count
      : currentUnread < settled
        ? Math.max(entry.count, currentUnread)
        : Math.max(entry.count, currentUnread - settled)
  return { count, settledServerCount: Math.max(0, currentUnread - count) }
}

/**
 * 房间正开着时到达的消息已被本机看到：界面计数不变，但服务端累计值不能折算成未读。
 *
 * messageMutations 对当前打开的房间不增加界面未读（消息已经在视图里），关闭已读回执时
 * 服务端 unread_count 却仍会 +1；如果照常做 `服务端累计 − 水位`，已经看到的这条会被
 * 重新算成未读（角标凭空弹回）。此时账本计数才是该房间可见性的真值：直接采信 `entry.count`，
 * 并把水位对齐到服务端快照，供房间关闭后的增量折算使用。
 *
 * 采用「对账时按当前打开房间判定」而不是「每条消息把水位 +1」，是因为冷启动 SDK 会重放
 * 最近的 timeline 事件（messageMap 为空，pushMsg 的幂等检查挡不住），逐条推进水位会推过头；
 * 而对账只采信真实服务端快照，水位永远有界。
 *
 * @param entry 账本条目
 * @param currentUnread 服务端当前未读数
 * @returns 以账本计数为准的对账结果
 */
export const resolveOpenRoomLedger = (entry: UnreadLedgerEntry, currentUnread: number) => ({
  count: entry.count,
  settledServerCount: Math.max(0, currentUnread - entry.count)
})
