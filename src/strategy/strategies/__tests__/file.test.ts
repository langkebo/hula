import { writeFile } from '@tauri-apps/plugin-fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MsgEnum } from '@/enums'
import type { MessageType } from '@/stores/domains/chat/chat/message'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { FileMessageStrategyImpl } from '../file'

vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 'AppData', AppCache: 'AppCache' },
  readFile: vi.fn(),
  writeFile: vi.fn()
}))

vi.mock('@/composables/common/useUpload', () => ({
  useUpload: () => ({
    getUploadAndDownloadUrl: vi.fn(),
    doUpload: vi.fn(),
    progress: { value: 0 },
    onChange: vi.fn()
  }),
  UploadProviderEnum: { DEFAULT: 'default' }
}))

vi.mock('@/composables/common/useCommon', () => ({
  parseInnerText: vi.fn()
}))

vi.mock('@/utils/Formatting', () => ({
  getMimeTypeFromExtension: vi.fn((name: string) => {
    if (name.endsWith('.pdf')) return 'application/pdf'
    if (name.endsWith('.txt')) return 'text/plain'
    return ''
  })
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: vi.fn(() => false)
}))

vi.mock('@/utils/PlatformConstants', () => ({
  isMobile: () => false
}))

describe('FileMessageStrategyImpl', () => {
  const strategy = new FileMessageStrategyImpl()

  const makeReply = (id: string, content: string, username: string): MessageType =>
    ({
      message: { id, body: { content } },
      fromUser: { username }
    }) as MessageType

  it('uses MsgEnum.FILE as msgType', () => {
    expect(strategy.msgType).toBe(MsgEnum.FILE)
  })

  describe('buildMessageBody', () => {
    it('mirrors file fields with empty url placeholder', () => {
      const body = strategy.buildMessageBody(
        {
          type: MsgEnum.FILE,
          path: '/tmp/doc.pdf',
          fileName: 'doc.pdf',
          size: 1024,
          mimeType: 'application/pdf',
          reply: { content: 'r', key: 'rk' }
        },
        null
      )
      expect(body.url).toBe('')
      expect(body.path).toBe('/tmp/doc.pdf')
      expect(body.fileName).toBe('doc.pdf')
      expect(body.size).toBe(1024)
      expect(body.mimeType).toBe('application/pdf')
      expect(body.mimetype).toBe('application/pdf')
      expect(body.replyMsgId).toBe('rk')
      expect(body.reply).toBeUndefined()
    })

    it('uses undefined replyMsgId when no reply', () => {
      const body = strategy.buildMessageBody(
        {
          type: MsgEnum.FILE,
          path: 'p',
          fileName: 'n',
          size: 0,
          mimeType: 'm'
        },
        null
      )
      expect(body.replyMsgId).toBeUndefined()
    })

    it('propagates full reply object', () => {
      const reply = makeReply('evt-1', 'parent', 'alice')
      const body = strategy.buildMessageBody(
        {
          type: MsgEnum.FILE,
          path: 'p',
          fileName: 'n',
          size: 0,
          mimeType: 'm'
        },
        reply
      )
      expect(body.reply).toEqual({
        body: 'parent',
        id: 'evt-1',
        username: 'alice',
        type: MsgEnum.FILE
      })
    })
  })

  describe('getMsg', () => {
    beforeEach(() => {
      vi.mocked(hasTauriRuntime).mockReturnValue(false)
      vi.mocked(writeFile).mockReset()
    })

    it('Tauri 环境落盘成功时返回临时文件路径供 path 版上传使用', async () => {
      vi.mocked(hasTauriRuntime).mockReturnValue(true)
      vi.mocked(writeFile).mockResolvedValue(undefined)
      const file = new File(['x'], 'doc.pdf', { type: 'application/pdf' })
      const msg = await strategy.getMsg('', null, [file])
      expect(writeFile).toHaveBeenCalledTimes(1)
      expect(msg.path).toMatch(/^temp-file-\d+-doc\.pdf$/)
    })

    it('落盘被 plugin-fs 作用域拒绝时退回空 path 走 blob 直传而不是抛错', async () => {
      vi.mocked(hasTauriRuntime).mockReturnValue(true)
      vi.mocked(writeFile).mockRejectedValue(new Error('forbidden path: /data/user/0/com.tjg.app/temp-file-1-doc.pdf'))
      const file = new File(['x'], 'doc.pdf', { type: 'application/pdf' })
      const msg = await strategy.getMsg('', null, [file])
      expect(msg.path).toBe('')
      expect(msg.fileName).toBe('doc.pdf')
    })

    it('keeps the explicit File.type when present', async () => {
      const file = new File(['x'], 'doc.pdf', { type: 'application/x-custom' })
      const msg = await strategy.getMsg('', null, [file])
      expect(msg.mimeType).toBe('application/x-custom')
      expect(msg.fileName).toBe('doc.pdf')
      expect(msg.path).toBe('')
    })

    it('falls back to the extension when File.type is empty', async () => {
      const file = new File(['x'], 'notes.txt', { type: '' })
      const msg = await strategy.getMsg('', null, [file])
      expect(msg.mimeType).toBe('text/plain')
    })

    it('falls back to application/octet-stream when type and extension are both unknown', async () => {
      const file = new File(['x'], 'blob.bin', { type: '' })
      const msg = await strategy.getMsg('', null, [file])
      expect(msg.mimeType).toBe('application/octet-stream')
    })
  })

  it('getAllowedActions inherits base strategy (no copy for FILE)', () => {
    const actions = strategy.getAllowedActions?.({ isMe: false, canModerate: false, isPinned: false }) ?? []
    expect(actions).toContain('reply')
    expect(actions).toContain('forward')
    expect(actions).toContain('mark')
    expect(actions).not.toContain('copy')
  })
})
