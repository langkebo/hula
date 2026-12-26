import type { MatrixEvent } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn()
}))

const mockSendEvent = vi.fn()
const mockGetRoomMessage = vi.fn()

vi.mock('../../MatrixEventService', () => ({
  matrixEventService: {
    sendEvent: mockSendEvent
  }
}))

vi.mock('../MatrixMessageService', () => ({
  matrixMessageService: {
    getRoomMessage: mockGetRoomMessage
  }
}))

const { matrixForwardService } = await import('../MatrixForwardService')
const { cryptoSDKAdapter } = await import('../../crypto/CryptoSDKAdapter')

const makeMergeEvent = (options: {
  id: string
  sender: string
  senderName: string
  ts: number
  content: Record<string, unknown>
}) =>
  ({
    getType: () => 'm.room.message',
    getId: () => options.id,
    getSender: () => options.sender,
    getTs: () => options.ts,
    sender: { name: options.senderName },
    getContent: () => options.content
  }) as unknown as MatrixEvent

describe('MatrixForwardService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should forward event with reference relation payload', async () => {
    const mockEvent = {
      getType: () => 'm.room.message',
      getId: () => '$source-event',
      getContent: () => ({
        body: 'hello',
        msgtype: 'm.text'
      })
    } as unknown as MatrixEvent

    mockSendEvent.mockResolvedValueOnce('$forwarded')

    const result = await matrixForwardService.forwardEvent(mockEvent, '!target:example.com')

    expect(result).toBe('$forwarded')
    expect(mockSendEvent).toHaveBeenCalledWith('!target:example.com', 'm.room.message', {
      body: 'hello',
      msgtype: 'm.text',
      'm.relates_to': {
        rel_type: 'm.reference',
        event_id: '$source-event'
      }
    })
  })

  it('should collect per-room success and failure results', async () => {
    const mockEvent = {
      getType: () => 'm.room.message',
      getId: () => '$source-event',
      getContent: () => ({
        body: 'hello'
      })
    } as unknown as MatrixEvent

    mockSendEvent.mockResolvedValueOnce('$event-a')
    mockSendEvent.mockRejectedValueOnce(new Error('send failed'))

    const result = await matrixForwardService.forwardEventToMultipleRooms(mockEvent, [
      '!a:example.com',
      '!b:example.com'
    ])

    expect(result).toEqual([
      {
        roomId: '!a:example.com',
        success: true,
        eventId: '$event-a'
      },
      {
        roomId: '!b:example.com',
        success: false,
        error: 'send failed'
      }
    ])
  })

  it('should forward room messages by event ids to multiple rooms', async () => {
    const firstEvent = {
      getType: () => 'm.room.message',
      getId: () => '$source-1',
      getContent: () => ({
        body: 'hello',
        msgtype: 'm.text'
      })
    } as unknown as MatrixEvent

    const secondEvent = {
      getType: () => 'm.room.message',
      getId: () => '$source-2',
      getContent: () => ({
        body: 'image.png',
        msgtype: 'm.image'
      })
    } as unknown as MatrixEvent

    mockGetRoomMessage.mockResolvedValueOnce(firstEvent)
    mockGetRoomMessage.mockResolvedValueOnce(secondEvent)
    mockSendEvent
      .mockResolvedValueOnce('$a-1')
      .mockResolvedValueOnce('$b-1')
      .mockResolvedValueOnce('$a-2')
      .mockResolvedValueOnce('$b-2')

    const result = await matrixForwardService.forwardRoomMessages(
      '!source:example.com',
      ['$source-1', '$source-2'],
      ['!a:example.com', '!b:example.com']
    )

    expect(mockGetRoomMessage).toHaveBeenNthCalledWith(1, '!source:example.com', '$source-1')
    expect(mockGetRoomMessage).toHaveBeenNthCalledWith(2, '!source:example.com', '$source-2')
    expect(result).toEqual([
      { roomId: '!a:example.com', success: true, eventId: '$a-1' },
      { roomId: '!b:example.com', success: true, eventId: '$b-1' },
      { roomId: '!a:example.com', success: true, eventId: '$a-2' },
      { roomId: '!b:example.com', success: true, eventId: '$b-2' }
    ])
  })

  it('should report missing source event without sending forwarded messages', async () => {
    mockGetRoomMessage.mockResolvedValueOnce(null)

    const result = await matrixForwardService.forwardRoomMessages(
      '!source:example.com',
      ['$missing'],
      ['!a:example.com', '!b:example.com']
    )

    expect(mockSendEvent).not.toHaveBeenCalled()
    expect(result).toEqual([
      { roomId: '!a:example.com', success: false, error: '源消息不存在: $missing' },
      { roomId: '!b:example.com', success: false, error: '源消息不存在: $missing' }
    ])
  })

  describe('forwardMergedMessages (D-18)', () => {
    it('should pack snapshots into one com.hula.merge event per target room', async () => {
      const textEvent = makeMergeEvent({
        id: '$m1',
        sender: '@alice:example.com',
        senderName: 'Alice',
        ts: 1000,
        content: { msgtype: 'm.text', body: 'hello' }
      })
      const imageEvent = makeMergeEvent({
        id: '$m2',
        sender: '@bob:example.com',
        senderName: 'Bob',
        ts: 2000,
        content: { msgtype: 'm.image', body: 'photo.png' }
      })
      mockGetRoomMessage.mockResolvedValueOnce(textEvent).mockResolvedValueOnce(imageEvent)
      mockSendEvent.mockResolvedValueOnce('$merged-a').mockResolvedValueOnce('$merged-b')

      const result = await matrixForwardService.forwardMergedMessages(
        '!source:example.com',
        ['$m1', '$m2'],
        ['!a:example.com', '!b:example.com']
      )

      expect(result).toEqual([
        { roomId: '!a:example.com', success: true, eventId: '$merged-a' },
        { roomId: '!b:example.com', success: true, eventId: '$merged-b' }
      ])
      expect(mockSendEvent).toHaveBeenCalledTimes(2)
      expect(mockSendEvent).toHaveBeenNthCalledWith(1, '!a:example.com', 'm.room.message', {
        msgtype: 'com.hula.merge',
        body: '[聊天记录] 2 条消息',
        'com.hula.merge': {
          version: 1,
          title: '聊天记录',
          messages: [
            {
              event_id: '$m1',
              sender: '@alice:example.com',
              sender_name: 'Alice',
              body: 'hello',
              timestamp: 1000
            },
            {
              event_id: '$m2',
              sender: '@bob:example.com',
              sender_name: 'Bob',
              body: '[图片]',
              timestamp: 2000
            }
          ]
        }
      })
    })

    it('should fail every room without sending when any source message is missing', async () => {
      mockGetRoomMessage.mockResolvedValueOnce(null)

      const result = await matrixForwardService.forwardMergedMessages(
        '!source:example.com',
        ['$missing'],
        ['!a:example.com', '!b:example.com']
      )

      expect(mockSendEvent).not.toHaveBeenCalled()
      expect(result).toEqual([
        { roomId: '!a:example.com', success: false, error: '源消息不存在: $missing' },
        { roomId: '!b:example.com', success: false, error: '源消息不存在: $missing' }
      ])
    })

    it('should refuse forwarding encrypted merged content into a plain room', async () => {
      const encryptedEvent = makeMergeEvent({
        id: '$enc',
        sender: '@alice:example.com',
        senderName: 'Alice',
        ts: 1000,
        content: { msgtype: 'm.text', body: 'secret' }
      })
      ;(encryptedEvent as unknown as { isEncrypted: () => boolean }).isEncrypted = () => true
      mockGetRoomMessage.mockResolvedValueOnce(encryptedEvent)
      const encryptedSpy = vi
        .spyOn(cryptoSDKAdapter, 'isRoomEncrypted')
        .mockImplementation(async (roomId: string) => roomId === '!enc:example.com')
      mockSendEvent.mockResolvedValueOnce('$merged-enc')

      const result = await matrixForwardService.forwardMergedMessages(
        '!source:example.com',
        ['$enc'],
        ['!plain:example.com', '!enc:example.com']
      )

      expect(encryptedSpy).toHaveBeenCalledWith('!plain:example.com')
      expect(mockSendEvent).toHaveBeenCalledTimes(1)
      expect(mockSendEvent).toHaveBeenCalledWith('!enc:example.com', 'm.room.message', expect.any(Object))
      expect(result[0]).toMatchObject({
        roomId: '!plain:example.com',
        success: false,
        error: '无法转发加密消息到未加密房间：这会泄露明文内容。请先为目标房间开启加密。'
      })
      expect(result[1]).toEqual({ roomId: '!enc:example.com', success: true, eventId: '$merged-enc' })
      encryptedSpy.mockRestore()
    })
  })
})
