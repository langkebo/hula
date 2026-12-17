import { describe, expect, it, vi } from 'vitest'
import type { RoomInfo } from '@/services/types'
import { applyTimelinePreview } from '../roomSyncBeacon'

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({
    t: (key: string) => (key === 'room_preview.media.decrypt_failed' ? '[无法解密的消息]' : key)
  })
}))

describe('applyTimelinePreview UTD 预览', () => {
  it('m.bad.encrypted 占位正文替换为本地化解密失败提示', () => {
    const room = {} as RoomInfo
    applyTimelinePreview(room, {
      type: 'm.room.encrypted',
      content: {
        msgtype: 'm.bad.encrypted',
        body: '** Unable to decrypt: The sender may have muted this session - utd-beacon'
      },
      origin_server_ts: 1700000000000
    })

    expect(room.lastMessage).toBe('[无法解密的消息]')
    expect(room.lastMessageTime).toBe(1700000000000)
  })
})
