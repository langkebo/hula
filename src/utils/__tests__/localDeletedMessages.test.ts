import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearLocallyDeletedEventIds,
  isEventLocallyDeleted,
  loadLocallyDeletedEventIds,
  markEventLocallyDeleted,
  resetLocallyDeletedCache
} from '@/utils/localDeletedMessages'
import { LOCAL_DELETED_MESSAGE_LIMIT, LOCAL_DELETED_MESSAGES_STORAGE_KEY } from '@/utils/storageKeys'

/** 最小 Storage 替身：只实现 getItem/setItem，用来注入而不是碰真实 localStorage。 */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    raw: data
  }
}

describe('localDeletedMessages', () => {
  beforeEach(() => resetLocallyDeletedCache())

  it('标记后能查到，且未标记的查不到', () => {
    const storage = memoryStorage()
    expect(isEventLocallyDeleted('$a', storage)).toBe(false)
    markEventLocallyDeleted('$a', storage)
    expect(isEventLocallyDeleted('$a', storage)).toBe(true)
    expect(isEventLocallyDeleted('$b', storage)).toBe(false)
  })

  it('重复标记是幂等的，不会写重复项', () => {
    const storage = memoryStorage()
    markEventLocallyDeleted('$a', storage)
    markEventLocallyDeleted('$a', storage)
    const persisted = JSON.parse(storage.raw.get(LOCAL_DELETED_MESSAGES_STORAGE_KEY) ?? '[]')
    expect(persisted).toEqual(['$a'])
  })

  it('落盘后可被新进程读出（模拟重载/冷启动）', () => {
    const storage = memoryStorage()
    markEventLocallyDeleted('$a', storage)
    // 清缓存 = 模拟重开应用
    resetLocallyDeletedCache()
    expect(isEventLocallyDeleted('$a', storage)).toBe(true)
  })

  it('超出容量上限时保留最近的条目', () => {
    const storage = memoryStorage()
    for (let i = 0; i < LOCAL_DELETED_MESSAGE_LIMIT + 5; i += 1) {
      markEventLocallyDeleted(`$e${i}`, storage)
    }
    const ids = loadLocallyDeletedEventIds(storage)
    expect(ids.size).toBe(LOCAL_DELETED_MESSAGE_LIMIT)
    expect(ids.has('$e0')).toBe(false)
    expect(ids.has(`$e${LOCAL_DELETED_MESSAGE_LIMIT + 4}`)).toBe(true)
  })

  it('坏数据退化为空集合而不是抛错', () => {
    const storage = memoryStorage({ [LOCAL_DELETED_MESSAGES_STORAGE_KEY]: '{not json' })
    expect(loadLocallyDeletedEventIds(storage).size).toBe(0)
  })

  it('存储写入失败时内存仍生效', () => {
    const storage = memoryStorage()
    const throwing = {
      getItem: storage.getItem,
      setItem: () => {
        throw new Error('QuotaExceededError')
      }
    }
    expect(() => markEventLocallyDeleted('$a', throwing)).not.toThrow()
    expect(isEventLocallyDeleted('$a', storage)).toBe(true)
  })

  it('空 ID 不写入', () => {
    const storage = memoryStorage()
    markEventLocallyDeleted('', storage)
    expect(loadLocallyDeletedEventIds(storage).size).toBe(0)
  })

  it('清空后查不到', () => {
    const storage = memoryStorage()
    markEventLocallyDeleted('$a', storage)
    clearLocallyDeletedEventIds(storage)
    expect(isEventLocallyDeleted('$a', storage)).toBe(false)
  })
})
