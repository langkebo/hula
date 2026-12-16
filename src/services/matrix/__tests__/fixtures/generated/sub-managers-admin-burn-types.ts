// ⚠️ 由 scripts/gen-fixtures-from-sdk.mjs 生成，请勿手改。
// 结构真值来自 SDK 的 .d.ts；`satisfies` 保证与 SDK 类型不漂移。
import type * as T from 'matrix-js-sdk/admin'

/** `sub-managers/admin-burn-types` 的 `BurnDeadLetterQuery` */
export const BurnDeadLetterQueryFixture = {} satisfies T.BurnDeadLetterQuery

/** `sub-managers/admin-burn-types` 的 `BurnDeadLetterRow` */
export const BurnDeadLetterRowFixture = {
  id: 0,
  user_id: 'x',
  room_id: 'x',
  event_id: 'x',
  created_ts: 0,
  delete_ts: 0,
  retry_count: 0,
  last_error: 'x'
} satisfies T.BurnDeadLetterRow

/** `sub-managers/admin-burn-types` 的 `BurnMediaDeadLetterQuery` */
export const BurnMediaDeadLetterQueryFixture = {} satisfies T.BurnMediaDeadLetterQuery

/** `sub-managers/admin-burn-types` 的 `BurnMediaDeadLetterRow` */
export const BurnMediaDeadLetterRowFixture = {
  event_id: 'x',
  room_id: 'x',
  user_id: 'x',
  created_at: 0
} satisfies T.BurnMediaDeadLetterRow
