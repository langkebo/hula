import { describe, expect, it, vi } from 'vitest'
import type { BurnLedgerEntry } from '@/utils/burnLedger'
import { type BurnPurgePorts, BurnPurgeService } from '../BurnPurgeService'

const entry = (eventId: string, roomId = '!r:test', mediaUrls: string[] = []): BurnLedgerEntry => ({
  eventId,
  roomId,
  senderId: '@peer:test',
  ttlMs: 0,
  deleteAt: 1,
  state: 'pending',
  mediaUrls,
  updatedAt: 1
})

function makePorts(overrides: Partial<BurnPurgePorts> = {}) {
  const order: string[] = []
  const ports: BurnPurgePorts = {
    removeFromMemory: vi.fn(() => void order.push('memory')),
    deleteLocalRows: vi.fn(async () => void order.push('db')),
    redactSearch: vi.fn(async () => void order.push('search')),
    purgeMedia: vi.fn(async () => void order.push('media')),
    removeNotifications: vi.fn(() => void order.push('notify')),
    markPurged: vi.fn(() => void order.push('mark')),
    ...overrides
  }
  return { ports, order }
}

describe('BurnPurgeService', () => {
  it('按固定顺序清理并标记账本', async () => {
    const { ports, order } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [entry('$1'), entry('$2')], 'local-deadline')

    expect(order).toEqual(['memory', 'db', 'search', 'media', 'notify', 'mark', 'mark'])
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$1', '$2'], '!r:test')
    expect(ports.markPurged).toHaveBeenCalledWith('@me:test', '$1')
  })

  it('去重并忽略空输入', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [], 'manual')
    expect(ports.removeFromMemory).not.toHaveBeenCalled()

    await service.purge('@me:test', [entry('$1'), entry('$1')], 'manual')
    expect(ports.removeFromMemory).toHaveBeenCalledWith(['$1'])
  })

  it('SQLite 删除失败不阻断后续清理与账本标记', async () => {
    const { ports } = makePorts({ deleteLocalRows: vi.fn(async () => Promise.reject(new Error('db down'))) })
    const service = new BurnPurgeService(ports)

    await expect(service.purge('@me:test', [entry('$1')], 'local-deadline')).resolves.toBeUndefined()
    expect(ports.redactSearch).toHaveBeenCalledWith(['$1'])
    expect(ports.markPurged).toHaveBeenCalledWith('@me:test', '$1')
  })

  it('按房间分组删除，媒体 URL 去重后一次提交', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge(
      '@me:test',
      [entry('$1', '!a:test', ['mxc://x/1', 'mxc://x/2']), entry('$2', '!b:test', ['mxc://x/2'])],
      'local-deadline'
    )

    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$1'], '!a:test')
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$2'], '!b:test')
    expect(ports.purgeMedia).toHaveBeenCalledWith(['mxc://x/1', 'mxc://x/2'])
  })
})
