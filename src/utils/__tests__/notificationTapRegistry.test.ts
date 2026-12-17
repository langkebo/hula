import { beforeEach, describe, expect, it } from 'vitest'
import { computeNotificationId, registerNotificationRoom, resolveNotificationRoomId } from '../notificationTapRegistry'

describe('notificationTapRegistry（K-46）', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('由 roomId 派生确定性的正 int32 通知 ID', () => {
    const first = computeNotificationId('!room:example.com')
    const second = computeNotificationId('!room:example.com')

    expect(first).toBe(second)
    expect(Number.isInteger(first)).toBe(true)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThanOrEqual(0x7fffffff)
  })

  it('不同房间派生不同通知 ID', () => {
    expect(computeNotificationId('!a:example.com')).not.toBe(computeNotificationId('!b:example.com'))
  })

  it('登记后可按通知 ID 反查会话并持久化到 localStorage', () => {
    const notificationId = registerNotificationRoom('!room:example.com')

    expect(resolveNotificationRoomId(notificationId)).toBe('!room:example.com')
    const persisted = JSON.parse(localStorage.getItem('tjg:notification-room-registry') ?? '[]') as Array<{
      id: number
      roomId: string
    }>
    expect(persisted).toContainEqual({ id: notificationId, roomId: '!room:example.com' })
  })

  it('未登记或非法通知 ID 返回 null', () => {
    expect(resolveNotificationRoomId(123456)).toBeNull()
    expect(resolveNotificationRoomId(Number.NaN)).toBeNull()
    expect(resolveNotificationRoomId(1.5)).toBeNull()
  })
})
