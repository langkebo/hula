import type { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MsgEnum } from '@/enums'
import { resetBurnLedgerCache, upsertBurnEntry } from '@/utils/burnLedger'
import { matrixEventService } from '../MatrixEventService'
import { matrixRoomQueryService } from '../room/QueryService'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('@/services/offline/OfflineQueueService', () => ({
  offlineQueueService: {
    enqueue: vi.fn()
  }
}))

import { offlineQueueService } from '@/services/offline/OfflineQueueService'
import { matrixClientService } from '../MatrixClientService'

describe('MatrixEventService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBurnLedgerCache()
    localStorage.clear()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    vi.spyOn(matrixRoomQueryService, 'getRoom').mockResolvedValue(null)
  })

  afterEach(() => {
    vi.resetAllMocks()
    resetBurnLedgerCache()
    localStorage.clear()
  })

  describe('sendTextMessage', () => {
    it('should throw error when client is not initialized', async () => {
      await expect(matrixEventService.sendTextMessage('!room:id', 'Hello World')).rejects.toThrow('客户端未初始化')
    })

    it('should send text message with formatted body when html is provided', async () => {
      const mockClient = {
        sendEvent: vi.fn().mockResolvedValue({ event_id: '$text' })
      }
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      const result = await matrixEventService.sendTextMessage('!room:id', 'Hello World', '<b>Hello World</b>')

      expect(mockClient.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
        msgtype: 'm.text',
        body: 'Hello World',
        format: 'org.matrix.custom.html',
        formatted_body: '<b>Hello World</b>'
      })
      expect(result).toBe('$text')
    })
  })

  describe('sendImageMessage', () => {
    it('should throw error when client is not initialized', async () => {
      await expect(matrixEventService.sendImageMessage('!room:id', 'mxc://matrix.org/image')).rejects.toThrow(
        '客户端未初始化'
      )
    })

    it('should upload local file before sending image message', async () => {
      const file = new File(['image'], 'demo.png', { type: 'image/png' })
      const mockClient = {
        uploadContent: vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/uploaded-image' }),
        sendEvent: vi.fn().mockResolvedValue({ event_id: '$image' })
      }
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      const result = await matrixEventService.sendImageMessage('!room:id', file, undefined, 'custom.png')

      expect(mockClient.uploadContent).toHaveBeenCalledWith(file, { type: 'image/png' })
      expect(mockClient.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
        msgtype: 'm.image',
        body: 'custom.png',
        info: {
          size: file.size,
          mimetype: 'image/png'
        },
        url: 'mxc://matrix.org/uploaded-image'
      })
      expect(result).toBe('$image')
    })
  })

  describe('sendFileMessage', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixEventService.sendFileMessage('!room:id', new File([], 'f.txt'))).rejects.toThrow(
        '客户端未初始化'
      )
    })

    it('should upload local file before sending file message', async () => {
      const file = new File(['content'], 'demo.txt', { type: 'text/plain' })
      const mockClient = {
        uploadContent: vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/uploaded-file' }),
        sendEvent: vi.fn().mockResolvedValue({ event_id: '$file' })
      }
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      const result = await matrixEventService.sendFileMessage('!room:id', file)

      expect(mockClient.uploadContent).toHaveBeenCalledWith(file, { type: 'text/plain' })
      expect(mockClient.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
        msgtype: 'm.file',
        body: 'demo.txt',
        info: {
          size: file.size,
          mimetype: 'text/plain'
        },
        url: 'mxc://matrix.org/uploaded-file'
      })
      expect(result).toBe('$file')
    })
  })

  describe('sendVideoMessage', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixEventService.sendVideoMessage('!room:id', new File([], 'v.mp4'))).rejects.toThrow(
        '客户端未初始化'
      )
    })
  })

  describe('sendAudioMessage', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixEventService.sendAudioMessage('!room:id', new File([], 'a.mp3'))).rejects.toThrow(
        '客户端未初始化'
      )
    })

    it('should upload local file before sending audio message', async () => {
      const file = new File(['audio'], 'demo.ogg', { type: 'audio/ogg' })
      const mockClient = {
        uploadContent: vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/uploaded-audio' }),
        sendEvent: vi.fn().mockResolvedValue({ event_id: '$audio' })
      }
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      const result = await matrixEventService.sendAudioMessage('!room:id', file)

      expect(mockClient.uploadContent).toHaveBeenCalledWith(file, { type: 'audio/ogg' })
      expect(mockClient.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
        msgtype: 'm.audio',
        body: 'demo.ogg',
        info: {
          size: file.size,
          mimetype: 'audio/ogg'
        },
        url: 'mxc://matrix.org/uploaded-audio'
      })
      expect(result).toBe('$audio')
    })
  })

  describe('redactEvent', () => {
    it('should throw error when client is not initialized', async () => {
      await expect(matrixEventService.redactEvent('!room:id', '$event:id')).rejects.toThrow('客户端未初始化')
    })
  })

  describe('sendEvent', () => {
    it('should throw error when client is not initialized', async () => {
      await expect(matrixEventService.sendEvent('!room:id', 'm.room.message', { body: 'test' })).rejects.toThrow(
        '客户端未初始化'
      )
    })

    it('should enqueue event when offline', async () => {
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      vi.mocked(offlineQueueService.enqueue).mockReturnValue('q-5')

      const result = await matrixEventService.sendEvent('!room:id', 'm.room.message', { body: 'hello' })

      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('message', '!room:id', {
        roomId: '!room:id',
        eventType: 'm.room.message',
        content: { body: 'hello' }
      })
      expect(result).toBe('local-q-5')

      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    })
  })

  describe('convertEventToMessage', () => {
    const makeEvent = (
      type: string,
      content: Record<string, unknown>,
      redacted = false,
      wireEncrypted = false
    ): MatrixEvent =>
      ({
        getId: () => '$evt',
        getSender: () => '@alice:e',
        getType: () => type,
        getContent: () => content,
        getTs: () => 1700000000000,
        isRedacted: () => redacted,
        isEncrypted: () => wireEncrypted
      }) as unknown as MatrixEvent

    const makeRoom = (): Room =>
      ({
        roomId: '!room:e',
        getMember: () => ({ name: 'Alice', getMxcAvatarUrl: () => 'mxc://a' })
      }) as unknown as Room

    it('maps m.location into a LocationBody', () => {
      const msg = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', {
          msgtype: 'm.location',
          body: '位置',
          geo_uri: 'geo:39.9042,116.4074',
          'm.location': { uri: 'geo:39.9042,116.4074', description: '北京' },
          'm.ts': 1700000000000
        }),
        makeRoom()
      )

      expect(msg?.message.type).toBe(MsgEnum.LOCATION)
      expect(msg?.message.body).toEqual({
        latitude: '39.9042',
        longitude: '116.4074',
        address: '北京',
        precision: '',
        timestamp: '1700000000000'
      })
    })

    it('maps m.beacon_info into a BeaconBody', () => {
      const msg = matrixEventService.convertEventToMessage(
        makeEvent('m.beacon_info', {
          description: '实时',
          timeout: 3600000,
          live: true,
          'm.ts': 1700000000000
        }),
        makeRoom()
      )

      expect(msg?.message.type).toBe(MsgEnum.BEACON)
      expect(msg?.message.body).toMatchObject({
        description: '实时',
        timeout: 3600000,
        isLive: true,
        lastUpdateTs: 1700000000000
      })
    })

    it('no longer maps m.beacon position updates into a BEACON bubble (Blocker 3)', () => {
      const content = {
        'm.location': { uri: 'geo:39.9,116.4' },
        'm.ts': 1700000001000
      }
      const msg = matrixEventService.convertEventToMessage(makeEvent('m.beacon', content), makeRoom())

      expect(msg?.message.type).toBe(MsgEnum.TEXT)
      // m.beacon 位置更新（无 body 文本）应归一化为空 TextBody，而非透传原始 content
      expect(msg?.message.body).toEqual({ content: '' })
    })

    it('maps unstable beacon event names into a BeaconBody', () => {
      const msg = matrixEventService.convertEventToMessage(
        makeEvent('org.matrix.msc3672.beacon_info', { timeout: 1000 }),
        makeRoom()
      )

      expect(msg?.message.type).toBe(MsgEnum.BEACON)
      expect(msg?.message.body).toMatchObject({ timeout: 1000 })
    })

    it('maps m.text into a TextBody (not raw content passthrough)', () => {
      const content = { msgtype: 'm.text', body: 'hello' }
      const msg = matrixEventService.convertEventToMessage(makeEvent('m.room.message', content), makeRoom())

      expect(msg?.message.type).toBe(MsgEnum.TEXT)
      expect(msg?.message.body).toEqual({ content: 'hello' })
    })

    it('fills threadId from m.relates_to when the event is a threaded reply', () => {
      const msg = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', {
          msgtype: 'm.text',
          body: 'thread reply',
          'm.relates_to': { rel_type: 'm.thread', event_id: '$root' }
        }),
        makeRoom()
      )

      expect(msg?.message.body.threadId).toBe('$root')
    })

    it('leaves threadId undefined for a plain message and for a non-thread relation', () => {
      const plain = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', { msgtype: 'm.text', body: 'plain' }),
        makeRoom()
      )
      expect(plain?.message.body.threadId).toBeUndefined()

      const reply = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', {
          msgtype: 'm.text',
          body: 'reply',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$parent' } }
        }),
        makeRoom()
      )
      expect(reply?.message.body.threadId).toBeUndefined()
    })

    it('prefers event.threadRootId over content relation (edited thread reply loses m.relates_to)', () => {
      // 编辑后 getContent() 只返回 m.new_content，relation 已丢失；threadRootId 仍可解析线程根。
      const event = {
        ...makeEvent('m.room.message', { msgtype: 'm.text', body: 'edited' }),
        threadRootId: '$root'
      } as unknown as MatrixEvent

      const msg = matrixEventService.convertEventToMessage(event, makeRoom())

      expect(msg?.message.body.threadId).toBe('$root')
    })

    it('merges an edit event (m.replace) back into the original message instead of adding a bubble', () => {
      const msg = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', {
          msgtype: 'm.text',
          body: '* edited',
          'm.new_content': { msgtype: 'm.text', body: 'edited' },
          'm.relates_to': { rel_type: 'm.replace', event_id: '$original' }
        }),
        makeRoom()
      )

      expect(msg?.message.id).toBe('$original')
      expect(msg?.clientKey).toBe('$original')
      expect(msg?.message.body).toEqual({ content: 'edited' })
    })

    it('fills body.reply from m.relates_to.m.in_reply_to (receiving side)', () => {
      const targetEvent = {
        getContent: () => ({ msgtype: 'm.text', body: 'original' }),
        getSender: () => '@bob:e',
        isRedacted: () => false
      } as unknown as MatrixEvent
      const room = {
        roomId: '!room:e',
        getMember: (userId: string) => (userId === '@bob:e' ? { name: 'Bob' } : null),
        findEventById: (eventId: string) => (eventId === '$parent' ? targetEvent : null)
      } as unknown as Room

      const msg = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', {
          msgtype: 'm.text',
          body: 'reply',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$parent' } }
        }),
        room
      )

      expect(msg?.message.body.reply).toEqual({
        id: '$parent',
        roomId: '!room:e',
        body: 'original',
        uid: '@bob:e',
        username: 'Bob'
      })
    })

    it('degrades safely when the reply target is missing or redacted', () => {
      const makeReplyEvent = (targetId: string) =>
        makeEvent('m.room.message', {
          msgtype: 'm.text',
          body: 'reply',
          'm.relates_to': { 'm.in_reply_to': { event_id: targetId } }
        })

      const roomWithoutTarget = {
        roomId: '!room:e',
        getMember: () => null,
        findEventById: () => null
      } as unknown as Room

      const missing = matrixEventService.convertEventToMessage(makeReplyEvent('$gone'), roomWithoutTarget)
      expect(missing?.message.body.reply).toEqual({ id: '$gone', roomId: '!room:e' })

      const redactedTarget = {
        getContent: () => ({}),
        getSender: () => '@bob:e',
        isRedacted: () => true
      } as unknown as MatrixEvent
      const roomWithRedacted = {
        roomId: '!room:e',
        getMember: () => ({ name: 'Bob' }),
        findEventById: () => redactedTarget
      } as unknown as Room

      const redacted = matrixEventService.convertEventToMessage(makeReplyEvent('$redacted'), roomWithRedacted)
      expect(redacted?.message.body.reply).toEqual({
        id: '$redacted',
        roomId: '!room:e',
        uid: '@bob:e',
        username: 'Bob'
      })
    })

    it('marks body.hasEncryption for encrypted events (trust gate depends on it)', () => {
      const encryptedType = matrixEventService.convertEventToMessage(
        makeEvent('m.room.encrypted', { msgtype: 'm.text', body: 'secret' }),
        makeRoom()
      )
      expect(encryptedType?.message.body.hasEncryption).toBe(true)

      // 已解密事件：getType() 已是明文类型，只能靠 isEncrypted() 识别
      const decrypted = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', { msgtype: 'm.text', body: 'secret' }, false, true),
        makeRoom()
      )
      expect(decrypted?.message.body.hasEncryption).toBe(true)
    })

    it('leaves hasEncryption unset for plaintext messages (no false red-lock)', () => {
      const msg = matrixEventService.convertEventToMessage(
        makeEvent('m.room.message', { msgtype: 'm.text', body: 'plain' }),
        makeRoom()
      )

      expect(msg?.message.body.hasEncryption).toBeUndefined()
    })

    it('maps a redacted event into a RECALL message with empty body (no stale or blank TEXT bubble)', () => {
      const msg = matrixEventService.convertEventToMessage(makeEvent('m.room.message', {}, true), makeRoom())

      expect(msg?.message.type).toBe(MsgEnum.RECALL)
      expect(msg?.message.body).toEqual({})
    })
  })

  describe('getPagedRoomMessages', () => {
    const makeMessageEvent = (id: string, opts: { redacted?: boolean } = {}): MatrixEvent =>
      ({
        getId: () => id,
        getSender: () => '@alice:e',
        getType: () => 'm.room.message',
        getContent: () => (opts.redacted ? {} : { msgtype: 'm.text', body: `body-${id}` }),
        getTs: () => 1700000000000,
        isRedacted: () => opts.redacted === true
      }) as unknown as MatrixEvent

    const makeRoom = (
      events: MatrixEvent[],
      opts: { getEvents?: ReturnType<typeof vi.fn>; getPaginationToken?: ReturnType<typeof vi.fn> } = {}
    ): Room =>
      ({
        roomId: '!room:e',
        getLiveTimeline: () => ({
          getEvents: opts.getEvents ?? (() => events),
          getPaginationToken: opts.getPaginationToken ?? (() => null)
        }),
        getMember: () => ({ name: 'Alice', getMxcAvatarUrl: () => 'mxc://a' }),
        fetchRoomThreads: vi.fn(() => Promise.resolve())
      }) as unknown as Room

    it('翻页失败必须抛出（不能伪装成「没有更多」并清空游标）', async () => {
      const events = Array.from({ length: 50 }, (_, i) => makeMessageEvent(`event-${i + 1}`))
      const room = makeRoom(events)
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        supportsThreads: () => false,
        paginateEventTimeline: vi.fn(async () => {
          throw new Error('M_UNKNOWN: /messages 500')
        })
      } as never)

      // 旧实现这里会 resolve 成 { messages: [], isLast: true, cursor: '' }，
      // 上层据此认为「已到底」⇒ 无错误提示、游标被抹掉、再也翻不回历史。
      await expect(matrixEventService.getPagedRoomMessages('!room:e', 20, 'cursor-old')).rejects.toThrow('M_UNKNOWN')
    })

    it('初始补齐失败但 live 窗口已有消息时不抛（先让用户看到，不整屏报错）', async () => {
      const events = [makeMessageEvent('event-1')]
      const room = makeRoom(events)
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        supportsThreads: () => false,
        paginateEventTimeline: vi.fn(async () => {
          throw new Error('scrollback boom')
        })
      } as never)

      const result = await matrixEventService.getPagedRoomMessages('!room:e', 50, '')
      expect(result.messages).toHaveLength(1)
      expect(result.cursor).toBe('event-1')
    })

    it('初始加载返回整个 live 窗口；loadMore 用 /messages 反向分页取更早历史直到 isLast', async () => {
      let events = Array.from({ length: 50 }, (_, i) => makeMessageEvent(`event-${i + 1}`))
      const getEvents = vi.fn(() => events)
      const room = makeRoom([], { getEvents })
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)

      // loadMore 用 /messages 反向分页，前置 20 条更早事件（初始加载时不会被调用）
      const paginate = vi.fn(async (_timeline: unknown, _opts: { backwards: boolean; limit: number }) => {
        const older = Array.from({ length: 20 }, (_, i) => makeMessageEvent(`older-${i + 1}`))
        events = [...older, ...events]
        return true // hasMore
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        supportsThreads: () => false,
        paginateEventTimeline: paginate
      } as unknown as MatrixClient)

      // 初始：live 窗口 50 >= pageSize 20，不触发 scrollback，返回全部；cursor=最旧
      const first = await matrixEventService.getPagedRoomMessages('!room:e', 20, '')
      expect(first.messages.length).toBe(50)
      expect(first.messages[0].message.id).toBe('event-1')
      expect(first.isLast).toBe(false)

      // loadMore：/messages 反向分页，仅返回新增的更早事件
      const second = await matrixEventService.getPagedRoomMessages('!room:e', 20, first.cursor)
      expect(paginate).toHaveBeenCalledTimes(1)
      expect(paginate.mock.calls[0][1]).toEqual({ backwards: true, limit: 20 })
      expect(second.messages.length).toBe(20)
      expect(second.messages[0].message.id).toBe('older-1')
      expect(second.isLast).toBe(false)

      // 无更多历史：paginate 返回 false 且无新增 => isLast=true
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        paginateEventTimeline: vi.fn(async () => false)
      } as unknown as MatrixClient)
      const last = await matrixEventService.getPagedRoomMessages('!room:e', 20, second.cursor)
      expect(last.messages.length).toBe(0)
      expect(last.isLast).toBe(true)
    })

    it('初始 live 窗口不足一页时，用 paginateEventTimeline 补齐最近历史（SlidingSync 兼容）', async () => {
      let events = Array.from({ length: 15 }, (_, i) => makeMessageEvent(`local-${i + 1}`))
      const getEvents = vi.fn(() => events)
      const room = makeRoom([], { getEvents })
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)

      const paginate = vi.fn(async (_timeline: unknown, _opts: { backwards: boolean; limit: number }) => {
        const server = Array.from({ length: 15 }, (_, i) => makeMessageEvent(`server-${i + 1}`))
        events = [...server, ...events] // 服务端更早，前置到时间线
        return true
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        supportsThreads: () => false,
        paginateEventTimeline: paginate
      } as unknown as MatrixClient)

      const first = await matrixEventService.getPagedRoomMessages('!room:e', 20, '')
      expect(paginate).toHaveBeenCalledTimes(1)
      expect(paginate.mock.calls[0][1]).toEqual({ backwards: true, limit: 20 })
      expect(first.messages.length).toBe(30)
      expect(first.messages[0].message.id).toBe('server-1')
      expect(first.isLast).toBe(false)
    })

    it('历史加载过滤已焚毁的 redacted 事件，不生成撤回占位（D-38）', async () => {
      const events = Array.from({ length: 50 }, (_, i) => makeMessageEvent(`event-${i + 1}`))
      events[10] = makeMessageEvent('event-burned', { redacted: true })
      upsertBurnEntry('@alice:e', {
        eventId: 'event-burned',
        roomId: '!room:e',
        senderId: '@alice:e',
        ttlMs: 30000,
        deleteAt: 1700000000000,
        state: 'purged',
        mediaUrls: [],
        updatedAt: 1700000000000
      })
      const room = makeRoom(events)
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getUserId: () => '@alice:e',
        supportsThreads: () => false,
        paginateEventTimeline: vi.fn()
      } as unknown as MatrixClient)

      const result = await matrixEventService.getPagedRoomMessages('!room:e', 20, '')

      expect(result.messages).toHaveLength(49)
      expect(result.messages.find((m) => m.message.id === 'event-burned')).toBeUndefined()
      expect(result.messages.every((m) => m.message.type !== MsgEnum.RECALL)).toBe(true)
    })

    it('非焚毁的普通 redacted 事件仍保留撤回占位（不误伤常规撤回）', async () => {
      const events = [makeMessageEvent('event-recalled', { redacted: true }), makeMessageEvent('event-2')]
      const room = makeRoom(events)
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getUserId: () => '@alice:e',
        supportsThreads: () => false,
        paginateEventTimeline: vi.fn()
      } as unknown as MatrixClient)

      const result = await matrixEventService.getPagedRoomMessages('!room:e', 2, '')

      expect(result.messages).toHaveLength(2)
      expect(result.messages[0].message.type).toBe(MsgEnum.RECALL)
    })

    it('初始加载且开启 threadSupport 时拉起历史讨论串（D14）', async () => {
      const events = Array.from({ length: 6 }, (_, i) => makeMessageEvent(`event-${i + 1}`))
      const room = makeRoom(events)
      vi.mocked(matrixRoomQueryService.getRoom).mockResolvedValue(room)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        supportsThreads: () => true,
        paginateEventTimeline: vi.fn(async () => false)
      } as unknown as MatrixClient)

      await matrixEventService.getPagedRoomMessages('!room:e', 20, '')

      expect(room.fetchRoomThreads).toHaveBeenCalledTimes(1)
    })
  })
})
