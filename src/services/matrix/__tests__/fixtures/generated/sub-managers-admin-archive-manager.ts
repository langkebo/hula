// ⚠️ 由 scripts/gen-fixtures-from-sdk.mjs 生成，请勿手改。
// 结构真值来自 SDK 的 .d.ts；`satisfies` 保证与 SDK 类型不漂移。
import type * as T from 'matrix-js-sdk/admin'

/** `sub-managers/admin-archive-manager` 的 `ArchiveStatus` */
export const ArchiveStatusFixture = {
  enabled: false,
  dry_run: false,
  backend: 'x',
  http_trigger_enabled: false,
  manifest_counts: {
    exporting: 0,
    exported: 0,
    deleting: 0,
    deleted: 0,
    failed: 0
  },
  pending_manifests: 0,
  lag_seconds: 0,
  failed_manifests: 0
} satisfies T.ArchiveStatus

/** `sub-managers/admin-archive-manager` 的 `ArchiveManifestCounts` */
export const ArchiveManifestCountsFixture = {
  exporting: 0,
  exported: 0,
  deleting: 0,
  deleted: 0,
  failed: 0
} satisfies T.ArchiveManifestCounts

/** `sub-managers/admin-archive-manager` 的 `ArchiveManifest` */
export const ArchiveManifestFixture = {
  id: 0,
  room_id: 'x',
  cutoff_ts: 0,
  object_key: 'x',
  format: 'x',
  row_count: 0,
  bytes: 0,
  checksum: 'x',
  status: 'x',
  started_ts: 0,
  completed_ts: 0,
  error_message: 'x'
} satisfies T.ArchiveManifest

/** `sub-managers/admin-archive-manager` 的 `ArchiveManifestPage` */
export const ArchiveManifestPageFixture = {
  manifests: [],
  total: 0,
  next_batch: 'x'
} satisfies T.ArchiveManifestPage

/** `sub-managers/admin-archive-manager` 的 `ArchiveManifestListOptions` */
export const ArchiveManifestListOptionsFixture = {} satisfies T.ArchiveManifestListOptions

/** `sub-managers/admin-archive-manager` 的 `ArchiveRunResult` */
export const ArchiveRunResultFixture = {
  started: false,
  dry_run: false,
  processed_rooms: 0,
  exported_rows: 0,
  exported_bytes: 0,
  deleted_rows: 0,
  failed_rooms: 0
} satisfies T.ArchiveRunResult
