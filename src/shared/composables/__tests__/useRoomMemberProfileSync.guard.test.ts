import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const readSource = (relativePath: string) => readFileSync(resolve(__dirname, relativePath), 'utf-8')

describe('useRoomMemberProfileSync 挂载归属', () => {
  it('由 ChatMain 统一挂载，MobileChatMain 不得重复调用导致 profile 双倍轮询触发 429', () => {
    const mobileChatMain = readSource('../../../mobile/views/chat-room/MobileChatMain.vue')
    const chatMain = readSource('../../../components/rightBox/chatBox/ChatMain.vue')

    expect(mobileChatMain).not.toContain('useRoomMemberProfileSync')
    expect(chatMain).toContain('useRoomMemberProfileSync()')
  })
})
