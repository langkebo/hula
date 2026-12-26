import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearRoomHistoryMarks,
  getRoomHistoryClearedAt,
  isMessageClearedByHistory,
  markRoomHistoryCleared,
  resetClearedRoomHistoryCache
} from '@/utils/clearedRoomHistory'
import { CLEARED_ROOM_HISTORY_STORAGE_KEY } from '@/utils/storageKeys'

/** 最小 Storage 替身：只实现 getItem/setItem，用来注入而不是碰真实 localStorage。 */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    raw: data
  }
}

describe('clearedRoomHistory', () => {
  beforeEach(() => resetClearedRoomHistoryCache())

  it('未清空的房间不隐藏任何消息', () => {
    const storage = memoryStorage()
    expect(getRoomHistoryClearedAt('!room', storage)).toBe(0)
    expect(isMessageClearedByHistory('!room', 1000, storage)).toBe(false)
  })

  it('标记后隐藏水位及之前的消息，保留之后的新消息', () => {
    const storage = memoryStorage()
    markRoomHistoryCleared('!room', 5000, storage)
    expect(isMessageClearedByHistory('!room', 4000, storage)).toBe(true)
    expect(isMessageClearedByHistory('!room', 5000, storage)).toBe(true)
    expect(isMessageClearedByHistory('!room', 5001, storage)).toBe(false)
  })

  it('水位按房间隔离', () => {
    const storage = memoryStorage()
    markRoomHistoryCleared('!a', 5000, storage)
    expect(isMessageClearedByHistory('!a', 4000, storage)).toBe(true)
    expect(isMessageClearedByHistory('!b', 4000, storage)).toBe(false)
  })

  it('水位单调递增，时钟回拨不会让旧历史复活', () => {
    const storage = memoryStorage()
    markRoomHistoryCleared('!room', 8000, storage)
    const next = markRoomHistoryCleared('!room', 3000, storage)
    expect(next).toBe(8000)
    expect(getRoomHistoryClearedAt('!room', storage)).toBe(8000)
  })

  it('落盘后可被新进程读出（模拟重载/冷启动）', () => {
    const storage = memoryStorage()
    markRoomHistoryCleared('!room', 7000, storage)
    resetClearedRoomHistoryCache()
    expect(getRoomHistoryClearedAt('!room', storage)).toBe(7000)
  })

  it('坏数据退化为空对象而不是抛错', () => {
    const storage = memoryStorage({ [CLEARED_ROOM_HISTORY_STORAGE_KEY]: '{not json' })
    expect(getRoomHistoryClearedAt('!room', storage)).toBe(0)
  })

  it('存储写入失败时内存仍生效', () => {
    const storage = memoryStorage()
    const throwing = {
      getItem: storage.getItem,
      setItem: () => {
        throw new Error('QuotaExceededError')
      }
    }
    expect(() => markRoomHistoryCleared('!room', 6000, throwing)).not.toThrow()
    expect(isMessageClearedByHistory('!room', 6000, storage)).toBe(true)
  })

  it('空房间或非法水位不写入', () => {
    const storage = memoryStorage()
    expect(markRoomHistoryCleared('', 6000, storage)).toBe(0)
    expect(markRoomHistoryCleared('!room', 0, storage)).toBe(0)
    markRoomHistoryCleared('!room', Number.NaN, storage)
    expect(getRoomHistoryClearedAt('!room', storage)).toBe(0)
  })

  it('清除后不再隐藏', () => {
    const storage = memoryStorage()
    markRoomHistoryCleared('!room', 5000, storage)
    clearRoomHistoryMarks(storage)
    expect(isMessageClearedByHistory('!room', 4000, storage)).toBe(false)
  })

  it('缺失 sendTime 的消息不会被误隐藏', () => {
    const storage = memoryStorage()
    markRoomHistoryCleared('!room', 5000, storage)
    expect(isMessageClearedByHistory('!room', 0, storage)).toBe(false)
  })
})
