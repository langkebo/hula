import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'
import type { BurnLedgerEntry } from '@/utils/burnLedger'
import { resetBurnLedgerCache, upsertBurnEntry } from '@/utils/burnLedger'
import { type BurnPurgePorts, BurnPurgeService, purgeIfBurnTarget, purgeLocalDeadline } from '../BurnPurgeService'

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: { emit: vi.fn(), on: vi.fn(), off: vi.fn() }
}))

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
    markPurged: vi.fn(() => void order.push('mark')),
    markPurgeAttempt: vi.fn(() => 1),
    settleConsumed: vi.fn(),
    ...overrides
  }
  return { ports, order }
}

describe('BurnPurgeService', () => {
  it('按固定顺序清理并标记账本', async () => {
    const { ports, order } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [entry('$1'), entry('$2')], 'local-deadline')

    expect(order).toEqual(['memory', 'db', 'search', 'media', 'mark', 'mark'])
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$1', '$2'], '!r:test')
    expect(ports.markPurged).toHaveBeenCalledWith('@me:test', '$1')
  })

  it('结算已消费的他人消息未读，排除自己发送的消息', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)
    const own: BurnLedgerEntry = { ...entry('$own'), senderId: '@me:test' }

    await service.purge('@me:test', [entry('$1'), entry('$2'), own], 'manual')

    expect(ports.settleConsumed).toHaveBeenCalledTimes(1)
    expect(ports.settleConsumed).toHaveBeenCalledWith('@me:test', '!r:test', 2)
  })

  it('去重并忽略空输入', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [], 'manual')
    expect(ports.removeFromMemory).not.toHaveBeenCalled()

    await service.purge('@me:test', [entry('$1'), entry('$1')], 'manual')
    expect(ports.removeFromMemory).toHaveBeenCalledWith([entry('$1')])
  })

  it('跨房间删除内存消息时携带各自 roomId', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [entry('$1', '!a:test'), entry('$2', '!b:test')], 'local-deadline')

    expect(ports.removeFromMemory).toHaveBeenCalledWith([entry('$1', '!a:test'), entry('$2', '!b:test')])
  })

  it('清理后逐房间通知刷新会话预览', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [entry('$1', '!a:test'), entry('$2', '!b:test')], 'local-deadline')

    // 焚毁的若是末条消息，预览必须回退到上一条，否则会话列表仍展示已焚毁内容。
    expect(useMitt.emit).toHaveBeenCalledWith(MittEnum.UPDATE_SESSION_LAST_MSG, { roomId: '!a:test' })
    expect(useMitt.emit).toHaveBeenCalledWith(MittEnum.UPDATE_SESSION_LAST_MSG, { roomId: '!b:test' })
  })

  it('SQLite 删除失败时保留 pending 并记录重试，不写 purged', async () => {
    const { ports } = makePorts({ deleteLocalRows: vi.fn(async () => Promise.reject(new Error('db down'))) })
    const service = new BurnPurgeService(ports)

    await expect(service.purge('@me:test', [entry('$1')], 'local-deadline')).resolves.toBe(false)
    expect(ports.redactSearch).toHaveBeenCalledWith(['$1'])
    expect(ports.markPurged).not.toHaveBeenCalled()
    expect(ports.markPurgeAttempt).toHaveBeenCalledWith('@me:test', '$1')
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

describe('purgeIfBurnTarget', () => {
  beforeEach(() => {
    resetBurnLedgerCache()
    localStorage.clear()
  })

  it('账本命中时清理并返回 true', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)
    upsertBurnEntry('@a:test', entry('$e1', '!r:test'))

    await expect(purgeIfBurnTarget('@a:test', '$e1', '!r:test', 'server-redaction', service)).resolves.toBe(true)
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$e1'], '!r:test')
    expect(ports.markPurged).toHaveBeenCalledWith('@a:test', '$e1')
  })

  it('账本无记录时返回 false，不触碰本地数据', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await expect(purgeIfBurnTarget('@a:test', '$unknown', '!r:test', 'server-redaction', service)).resolves.toBe(false)
    expect(ports.removeFromMemory).not.toHaveBeenCalled()
    expect(ports.deleteLocalRows).not.toHaveBeenCalled()
  })

  it('账本 roomId 为空时回落到入参 roomId', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)
    upsertBurnEntry('@a:test', entry('$e2', ''))

    await purgeIfBurnTarget('@a:test', '$e2', '!fallback:test', 'server-redaction', service)

    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$e2'], '!fallback:test')
  })
})

describe('purgeLocalDeadline', () => {
  beforeEach(() => {
    resetBurnLedgerCache()
    localStorage.clear()
  })

  it('账本缺失时仍按消息元数据清理持久层，不留 SQLite/搜索残留', async () => {
    const { ports, order } = makePorts()
    const service = new BurnPurgeService(ports)

    await purgeLocalDeadline('@a:test', '$e9', '!r:test', [], service)

    expect(order).toEqual(['memory', 'db', 'search', 'media', 'mark'])
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$e9'], '!r:test')
    expect(ports.redactSearch).toHaveBeenCalledWith(['$e9'])
    expect(ports.markPurged).toHaveBeenCalledWith('@a:test', '$e9')
  })

  it('账本缺失时使用消息体解析出的媒体 URL，避免媒体缓存残留', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await purgeLocalDeadline('@a:test', '$e9', '!r:test', ['mxc://x/9'], service)

    expect(ports.purgeMedia).toHaveBeenCalledWith(['mxc://x/9'])
  })

  it('账本命中时沿用账本媒体 URL，避免媒体缓存残留', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)
    upsertBurnEntry('@a:test', entry('$e3', '!r:test', ['mxc://x/1']))

    await purgeLocalDeadline('@a:test', '$e3', '!r:test', [], service)

    expect(ports.purgeMedia).toHaveBeenCalledWith(['mxc://x/1'])
  })

  it('缺少 userId 或 roomId 时不触碰本地数据', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await purgeLocalDeadline('', '$e9', '!r:test', [], service)
    await purgeLocalDeadline('@a:test', '$e9', '', [], service)

    expect(ports.removeFromMemory).not.toHaveBeenCalled()
  })
})
