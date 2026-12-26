import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  IN_APP_NOTICE_DURATION_MS,
  IN_APP_NOTICE_MAX,
  useInAppMessageNoticeStore
} from '@/stores/domains/chat/inAppMessageNotice'

describe('inAppMessageNotice store (G4 / D-08)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('push 写入提示条并在到期后自动移除', () => {
    const store = useInAppMessageNoticeStore()
    const notice = store.push({
      roomId: '!room:test',
      messageId: '$m1',
      roomName: '测试群',
      senderName: '张三',
      preview: '你好',
      mention: true
    })
    expect(notice?.id).toBe('!room:test:$m1')
    expect(store.notices).toHaveLength(1)
    expect(store.notices[0].mention).toBe(true)

    vi.advanceTimersByTime(IN_APP_NOTICE_DURATION_MS - 1)
    expect(store.notices).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(store.notices).toHaveLength(0)
  })

  it('同一条消息重复 push 只保留一条', () => {
    const store = useInAppMessageNoticeStore()
    store.push({ roomId: '!room:test', messageId: '$m1', senderName: 'a', preview: 'x' })
    store.push({ roomId: '!room:test', messageId: '$m1', senderName: 'a', preview: 'x' })
    expect(store.notices).toHaveLength(1)
  })

  it('超出上限时淘汰最旧提示条', () => {
    const store = useInAppMessageNoticeStore()
    for (let i = 0; i < IN_APP_NOTICE_MAX + 2; i += 1) {
      store.push({ roomId: '!room:test', messageId: `$m${i}`, senderName: 'a', preview: 'x' })
    }
    expect(store.notices).toHaveLength(IN_APP_NOTICE_MAX)
    expect(store.notices[0].messageId).toBe(`$m${IN_APP_NOTICE_MAX - 1}`)
  })

  it('dismiss 立即移除并清掉定时器', () => {
    const store = useInAppMessageNoticeStore()
    store.push({ roomId: '!room:test', messageId: '$m1', senderName: 'a', preview: 'x' })
    store.dismiss('!room:test:$m1')
    expect(store.notices).toHaveLength(0)
    vi.advanceTimersByTime(IN_APP_NOTICE_DURATION_MS)
    expect(store.notices).toHaveLength(0)
  })

  it('缺少 roomId 或 messageId 时不写入', () => {
    const store = useInAppMessageNoticeStore()
    expect(store.push({ roomId: '', messageId: '$m1', senderName: 'a', preview: 'x' })).toBeNull()
    expect(store.push({ roomId: '!room:test', messageId: '', senderName: 'a', preview: 'x' })).toBeNull()
    expect(store.notices).toHaveLength(0)
  })
})
