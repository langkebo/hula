import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PENDING_BURN_READ_LIMIT, PENDING_BURN_READS_STORAGE_KEY } from '@/utils/storageKeys'
import {
  clearPendingBurnRead,
  getPendingBurnRead,
  recordPendingBurnRead,
  resetPendingBurnReadCache
} from '../pendingBurnReads'

function createStorage(initial?: string) {
  const store = new Map<string, string>()
  if (initial !== undefined) store.set(PENDING_BURN_READS_STORAGE_KEY, initial)
  return {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value)
    }),
    read: () => store.get(PENDING_BURN_READS_STORAGE_KEY)
  }
}

describe('pendingBurnReads', () => {
  beforeEach(() => {
    resetPendingBurnReadCache()
  })

  it('记录并读取回执时间，清除后不可再读', () => {
    const storage = createStorage()

    recordPendingBurnRead('$e1', 1700000000000, storage)
    expect(getPendingBurnRead('$e1', storage)).toBe(1700000000000)

    clearPendingBurnRead('$e1', storage)
    expect(getPendingBurnRead('$e1', storage)).toBeNull()
  })

  it('回执时间落盘，模块缓存重置后（重载）仍可恢复', () => {
    const storage = createStorage()
    recordPendingBurnRead('$e1', 1700000000000, storage)

    resetPendingBurnReadCache()

    expect(getPendingBurnRead('$e1', storage)).toBe(1700000000000)
  })

  it('容量超限时丢弃最早写入的条目', () => {
    const storage = createStorage()
    for (let i = 0; i < PENDING_BURN_READ_LIMIT + 5; i += 1) {
      recordPendingBurnRead(`$e${i}`, 1700000000000 + i, storage)
    }

    expect(getPendingBurnRead('$e0', storage)).toBeNull()
    expect(getPendingBurnRead('$e4', storage)).toBeNull()
    expect(getPendingBurnRead(`$e${PENDING_BURN_READ_LIMIT + 4}`, storage)).toBe(
      1700000000000 + PENDING_BURN_READ_LIMIT + 4
    )
  })

  it('忽略非法入参', () => {
    const storage = createStorage()

    recordPendingBurnRead('', 1700000000000, storage)
    recordPendingBurnRead('$e1', Number.NaN, storage)
    recordPendingBurnRead('$e1', -1, storage)

    expect(storage.setItem).not.toHaveBeenCalled()
    expect(getPendingBurnRead('$e1', storage)).toBeNull()
  })

  it('存储内容损坏时退化为空登记而不是抛错', () => {
    const storage = createStorage('{not-json')

    expect(getPendingBurnRead('$e1', storage)).toBeNull()
  })

  it('存储被禁用（getItem/setItem 抛错）时不影响调用方，本次会话内存仍生效', () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new Error('SecurityError')
      }),
      setItem: vi.fn(() => {
        throw new Error('SecurityError')
      })
    }

    expect(() => recordPendingBurnRead('$e1', 1700000000000, storage)).not.toThrow()
    expect(getPendingBurnRead('$e1', storage)).toBe(1700000000000)
    expect(() => clearPendingBurnRead('$e1', storage)).not.toThrow()
    expect(getPendingBurnRead('$e1', storage)).toBeNull()
  })
})
