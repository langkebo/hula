/**
 * 浏览器存储键的唯一定义源（src 与 e2e 共用）。
 *
 * 背景（F-8）：应用从 hula 更名为 tjg 后，`e2e/support/*` 仍写 `hula:e2e:*` 与
 * `hula-homeserver-url`，而 src 读的是 `tjg:*` / `tjg-homeserver-url`。结果是
 * e2e 播下的 `mock-auth` / `platform` 标记**从未生效**（`shouldBypassAuthForE2E()`
 * 恒 false、`detectAppPlatform()` 恒走 UA 兜底），用例靠登录页与宽松断言「假绿」。
 *
 * 约束：
 * 1. 本模块必须保持**零依赖**（纯常量），因为 `e2e/support/*` 会以相对路径直接
 *    import 它（Playwright 用 esbuild 转译，不能把 `@tauri-apps/*` 之类拉进浏览器上下文）；
 * 2. 新增存储键一律在此声明，禁止在 e2e / scripts 里写字面量（静态守卫见
 *    `src/utils/__tests__/storageKeys.test.ts`）。
 */

/** E2E 开关类标记（`AppHarness` / `platformDetection` 消费）。 */
export const E2E_STORAGE_KEYS = {
  /** 全局 E2E 模式开关，跳过 driver.js 引导层。 */
  enabled: 'tjg:e2e:enabled',
  /** 旁路鉴权（仅 DEV），用于 mock 会话的 UI 用例。 */
  mockAuth: 'tjg:e2e:mock-auth',
  /** 强制平台标记，绕开 `getOsType()` 在纯浏览器里抛错的问题。 */
  platform: 'tjg:e2e:platform'
} as const

/** 用户配置的 homeserver 地址（未登录态）。 */
export const MATRIX_HOMESERVER_STORAGE_KEY = 'tjg-homeserver-url'
/** 用户配置的 identity server 地址（未登录态）。 */
export const MATRIX_IDENTITY_SERVER_STORAGE_KEY = 'tjg-identity-server-url'
/** 当前会话实际使用的 homeserver 地址。 */
export const MATRIX_SESSION_HOMESERVER_STORAGE_KEY = 'tjg-session-homeserver-url'
/** 当前会话实际使用的 identity server 地址。 */
export const MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY = 'tjg-session-identity-server-url'
/**
 * 「允许浏览器 at-rest 凭证回退」开关（`matrixClientPlatform` 消费）。
 *
 * 真机默认关闭：凭证只由 Rust 保管。仅有伪造 `__TAURI_INTERNALS__` 却读不到
 * token 的场景（浏览器 e2e shim / 无真实命令的宿主 WebView）需显式置 1。
 */
export const WEB_SESSION_FALLBACK_STORAGE_KEY = 'tjg:session:web-fallback'

/** 离线消息队列的持久化键（`OfflineQueueService` 与 e2e 断网用例共用）。 */
export const OFFLINE_QUEUE_STORAGE_KEY = 'tjg-offline-queue'
/**
 * 已焚毁消息的事件 ID 黑名单（JSON 数组，最多保留 {@link BURNED_MESSAGE_LIMIT} 条）。
 *
 * 阅后即焚在服务端是 per-user 时间登记，不做 redact；客户端原本也没有持久化
 * 「哪些已经烧掉了」，所以重进会话/重新 sync 后到期消息会复活。
 * 这个键就是补上那份记忆，让「重载后不再出现」成立。
 */
export const BURNED_MESSAGES_STORAGE_KEY = 'tjg:burned-messages'
/** 黑名单容量上限；超出时丢弃最早写入的条目（按数组顺序）。 */
export const BURNED_MESSAGE_LIMIT = 1000

/**
 * 「仅本地删除」事件 ID 黑名单（JSON 数组，最多保留 {@link LOCAL_DELETED_MESSAGE_LIMIT} 条）。
 *
 * 仅本地删除只清本端内存记录，服务端事件仍在；重进会话/重新 sync 后会被重新拉回。
 * 这份持久化黑名单保证重启后仍不显示被删除的消息。
 */
export const LOCAL_DELETED_MESSAGES_STORAGE_KEY = 'tjg:local-deleted-messages'
/** 仅本地删除黑名单容量上限；超出时丢弃最早写入的条目（按数组顺序）。 */
export const LOCAL_DELETED_MESSAGE_LIMIT = 1000

/**
 * 清空聊天记录的本地历史水位（JSON 对象：roomId -> 毫秒时间戳）。
 *
 * 清空聊天记录只清本端存储，服务端历史仍在；重新进入会话或重新 sync/backfill 时
 * 旧消息会被重新拉回。水位记录「该房间在该时间点及之前的历史已被清空」，
 * 消息列表按 `sendTime <= 水位` 过滤，保证重同步不回灌。
 */
export const CLEARED_ROOM_HISTORY_STORAGE_KEY = 'tjg:cleared-room-history'

/**
 * 发送端「已收到对端已读回执」的时间登记（JSON 数组，最多保留 {@link PENDING_BURN_READ_LIMIT} 条）。
 *
 * 回执到达时对应消息可能尚未加载（该房间从未打开过），内存里找不到目标就无法启动倒计时。
 * 把 readAt 落盘，消息首次渲染时按回执时间补算，避免「先收到回执、后加载房间」的消息永不焚毁。
 */
export const PENDING_BURN_READS_STORAGE_KEY = 'tjg:burn-pending-reads'
/** 已读回执登记容量上限；超出时丢弃最早写入的条目（按数组顺序）。 */
export const PENDING_BURN_READ_LIMIT = 500

/** 阅后即焚到期账本的前缀，实际键为 `${前缀}<userId>`。 */
export const BURN_LEDGER_STORAGE_PREFIX = 'tjg:burn-ledger:'
/** 单用户账本条目上限；超出按 `updatedAt` 淘汰最旧。 */
export const BURN_LEDGER_LIMIT = 2000

/** 搜索索引 IndexedDB 库名（`searchIndexDb` 与 e2e 校验用例共用）。 */
export const SEARCH_INDEX_DB_NAME = 'tjg-worker-cache'

/** 本模块声明的所有键（守卫用：e2e 里出现的 tjg 字面量必须命中本集合）。 */
export const ALL_STORAGE_KEYS: readonly string[] = [
  ...Object.values(E2E_STORAGE_KEYS),
  MATRIX_HOMESERVER_STORAGE_KEY,
  MATRIX_IDENTITY_SERVER_STORAGE_KEY,
  MATRIX_SESSION_HOMESERVER_STORAGE_KEY,
  MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY,
  WEB_SESSION_FALLBACK_STORAGE_KEY,
  OFFLINE_QUEUE_STORAGE_KEY,
  BURNED_MESSAGES_STORAGE_KEY,
  LOCAL_DELETED_MESSAGES_STORAGE_KEY,
  CLEARED_ROOM_HISTORY_STORAGE_KEY,
  PENDING_BURN_READS_STORAGE_KEY,
  BURN_LEDGER_STORAGE_PREFIX,
  SEARCH_INDEX_DB_NAME
]
