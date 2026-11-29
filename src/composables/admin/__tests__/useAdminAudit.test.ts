import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAdminAudit } from '../useAdminAudit'

vi.mock('@/services/matrix/admin', () => ({
  adminService: {
    getAuditLog: vi.fn().mockResolvedValue({ logs: [] }),
    getAuditEvent: vi.fn().mockResolvedValue(null)
  }
}))

import { adminService } from '@/services/matrix/admin'
import { makeAuditLogEntry, makeAuditLogPage } from './fixtures/admin'

describe('useAdminAudit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loadLogs populates logs with default limit', async () => {
    vi.mocked(adminService.getAuditLog).mockResolvedValueOnce(
      makeAuditLogPage([
        // view 层别名（id/type/user_id/timestamp）为现存失真，wire 字段保持真实
        makeAuditLogEntry({ id: '1', type: 'admin', user_id: '@a:s', timestamp: 1 }),
        makeAuditLogEntry({ id: '2', type: 'auth', user_id: '@b:s', timestamp: 2, created_ts: 2 })
      ])
    )
    const c = useAdminAudit()
    await c.loadLogs()
    expect(c.logs.value).toHaveLength(2)
    expect(adminService.getAuditLog).toHaveBeenCalledWith(50, undefined, undefined, undefined)
  })

  it('loadLogs forwards filters', async () => {
    const c = useAdminAudit()
    await c.loadLogs({ userId: '@u:s', type: 'login', limit: 25, from: '100' })
    expect(adminService.getAuditLog).toHaveBeenCalledWith(25, '100', '@u:s', 'login')
  })

  it('loadLogs maps wire audit entries to view aliases', async () => {
    vi.mocked(adminService.getAuditLog).mockResolvedValueOnce(
      makeAuditLogPage([
        makeAuditLogEntry({
          event_id: '$e1',
          actor_id: '@admin:s',
          action: 'admin.get',
          resource_type: 'user',
          resource_id: '@target:s',
          created_ts: 1764403443000,
          details: { ip: '10.0.0.1' }
        })
      ])
    )
    const c = useAdminAudit()
    await c.loadLogs()
    const row = c.logs.value[0]
    expect(row?.id).toBe('$e1')
    expect(row?.type).toBe('admin.get')
    expect(row?.user_id).toBe('@admin:s')
    expect(row?.target).toBe('@target:s')
    expect(row?.timestamp).toBe(1764403443000)
    expect(row?.details).toEqual({ ip: '10.0.0.1' })
  })

  it('loadDetail maps wire audit entry to view aliases', async () => {
    vi.mocked(adminService.getAuditEvent).mockResolvedValueOnce(
      makeAuditLogEntry({
        event_id: '$e2',
        actor_id: '@op:s',
        action: 'room.create',
        resource_type: 'room',
        resource_id: '!r:s',
        created_ts: 1764403500000
      })
    )
    const c = useAdminAudit()
    const r = await c.loadDetail('$e2')
    expect(r).toMatchObject({
      id: '$e2',
      type: 'room.create',
      user_id: '@op:s',
      target: '!r:s',
      timestamp: 1764403500000
    })
  })

  it('loading flag toggles around loadLogs', async () => {
    const c = useAdminAudit()
    const p = c.loadLogs()
    expect(c.loading.value).toBe(true)
    await p
    expect(c.loading.value).toBe(false)
  })

  it('loadDetail populates selected', async () => {
    vi.mocked(adminService.getAuditEvent).mockResolvedValueOnce(
      makeAuditLogEntry({
        event_id: '$e1',
        id: '$e1',
        type: 'admin',
        actor_id: '@x:s',
        user_id: '@x:s',
        created_ts: 100,
        timestamp: 100
      })
    )
    const c = useAdminAudit()
    const r = await c.loadDetail('$e1')
    expect(r?.id).toBe('$e1')
    expect(c.selected.value?.id).toBe('$e1')
    expect(adminService.getAuditEvent).toHaveBeenCalledWith('$e1')
  })

  it('loadingDetail flag toggles around loadDetail', async () => {
    const c = useAdminAudit()
    const p = c.loadDetail('$x')
    expect(c.loadingDetail.value).toBe(true)
    await p
    expect(c.loadingDetail.value).toBe(false)
  })

  it('clearSelected resets selected', () => {
    const c = useAdminAudit()
    c.selected.value = { id: 'x', type: 't', user_id: '', timestamp: 0 }
    c.clearSelected()
    expect(c.selected.value).toBeNull()
  })
})
