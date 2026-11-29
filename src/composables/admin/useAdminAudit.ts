import { type Ref, ref } from 'vue'
import { adminService } from '@/services/matrix/admin'
import { unknownToObject } from '@/utils/typeGuard'

export interface AuditEntryView {
  id: string
  type: string
  user_id: string
  target?: string
  timestamp: number
  details?: Record<string, unknown>
}

interface UseAdminAuditResult {
  logs: Ref<AuditEntryView[]>
  loading: Ref<boolean>
  selected: Ref<AuditEntryView | null>
  loadingDetail: Ref<boolean>

  loadLogs: (filters?: { userId?: string; type?: string; limit?: number; from?: string }) => Promise<void>
  loadDetail: (eventId: string) => Promise<AuditEntryView | null>
  clearSelected: () => void
}

const readString = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * wire 的 `created_ts` 是毫秒时间戳；缺失时返回 0，由视图渲染为 `-`，避免 `Invalid Date`。
 */
const readTimestamp = (entry: Record<string, unknown>): number => {
  const value = entry.created_ts
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * 后端审计事件（`event_id` / `actor_id` / `action` / `resource_*` / `created_ts`）
 * 转成视图别名（`id` / `user_id` / `type` / `target` / `timestamp`）。
 */
export function toAuditEntryView(raw: unknown): AuditEntryView | null {
  const entry = unknownToObject<Record<string, unknown>>(raw)
  if (!entry) return null
  const details = unknownToObject<Record<string, unknown>>(entry.details)
  return {
    id: readString(entry.event_id) || readString(entry.request_id),
    type: readString(entry.action) || readString(entry.resource_type),
    user_id: readString(entry.actor_id),
    target: readString(entry.resource_id) || readString(entry.resource_type),
    timestamp: readTimestamp(entry),
    ...(details ? { details } : {})
  }
}

/**
 * Admin audit composable.
 *
 * Owns state + orchestration for the audit log surface. Delegates to
 * `adminService.getAuditLog` / `getAuditEvent` (both SDK-backed after
 * Phase B Batch 5). The view treats backend event shapes as `AuditEntryView`
 * — if backend field names diverge they surface directly on each row.
 */
export function useAdminAudit(): UseAdminAuditResult {
  const logs = ref<AuditEntryView[]>([])
  const loading = ref(false)
  const selected = ref<AuditEntryView | null>(null)
  const loadingDetail = ref(false)

  async function loadLogs(filters?: { userId?: string; type?: string; limit?: number; from?: string }) {
    loading.value = true
    try {
      const result = await adminService.getAuditLog(filters?.limit ?? 50, filters?.from, filters?.userId, filters?.type)
      logs.value = (result?.logs ?? [])
        .map((log) => toAuditEntryView(log))
        .filter((log): log is AuditEntryView => log !== null)
    } finally {
      loading.value = false
    }
  }

  async function loadDetail(eventId: string) {
    loadingDetail.value = true
    try {
      const result = await adminService.getAuditEvent(eventId)
      selected.value = toAuditEntryView(result)
      return selected.value
    } finally {
      loadingDetail.value = false
    }
  }

  function clearSelected() {
    selected.value = null
  }

  return {
    logs,
    loading,
    selected,
    loadingDetail,
    loadLogs,
    loadDetail,
    clearSelected
  }
}
