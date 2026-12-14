import type { MatrixClient } from '@/services/matrix/sdk'

type BurnAfterReadManagerInstance = ReturnType<MatrixClient['getBurnAfterReadManager']>

/** SDK `getBurnSettings()` 的响应（契约 DTO `BurnSettings`）。 */
export type BurnSettingsResponse = Awaited<ReturnType<BurnAfterReadManagerInstance['getBurnSettings']>>

/**
 * 线上可能出现的响应形状：旧部署不返回 `scope`，服务层兜底为 `per_user`。
 */
export type BurnSettingsWire = Omit<BurnSettingsResponse, 'scope'> & {
  scope?: BurnSettingsResponse['scope']
}

export function makeBurnSettingsResponse(overrides: Partial<BurnSettingsWire> = {}): BurnSettingsWire {
  return {
    enabled: true,
    burn_after_ms: 60_000,
    ...overrides
  }
}

/** SDK `markBurnRead()` 的响应（契约 DTO `MarkBurnReadResponse`）。 */
export type MarkBurnReadResponse = Awaited<ReturnType<BurnAfterReadManagerInstance['markBurnRead']>>

/** 线上/旧后端可能缺失 `delete_ts`、`will_delete_at`（S18 归一化场景）。 */
export type MarkBurnReadWire = Pick<MarkBurnReadResponse, 'success'> & {
  delete_ts?: number | undefined
  will_delete_at?: number | undefined
}

export function makeMarkBurnReadResponse(overrides: Partial<MarkBurnReadWire> = {}): MarkBurnReadWire {
  return {
    success: true,
    delete_ts: 60_000,
    will_delete_at: 60_000,
    ...overrides
  }
}
