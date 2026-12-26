import type { MatrixClient } from 'matrix-js-sdk'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMswServer } from '@/../tests/msw'
import { matrixMessageService } from '../MatrixMessageService'

const TEST_BASE_URL = 'https://matrix.example.com'
const PREFIX_V3 = '/_matrix/client/v3'

setupMswServer(
  http.get(`${TEST_BASE_URL}${PREFIX_V3}/rooms/:roomId/messages`, () => {
    return HttpResponse.json({ chunk: [], start: '', end: '' })
  })
)

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('../MatrixReceiptService', () => ({
  matrixReceiptService: {
    sendReadReceiptByEventId: vi.fn()
  }
}))

vi.mock('../../MatrixEventService', () => ({
  matrixEventService: {
    sendEvent: vi.fn()
  }
}))

vi.mock('../MatrixReactionService', () => ({
  matrixReactionService: {
    addReaction: vi.fn(),
    removeReaction: vi.fn()
  }
}))

vi.mock('../MatrixMessageRelationService', () => ({
  matrixMessageRelationService: {
    editMessage: vi.fn()
  }
}))

vi.mock('@/services/offline/OfflineQueueService', () => ({
  offlineQueueService: {
    enqueue: vi.fn()
  }
}))

vi.mock('../../crypto/MatrixCryptoService', () => ({
  matrixCryptoService: {
    createRoomKeyRequest: vi.fn()
  }
}))

import { MsgEnum } from '@/enums'
import { offlineQueueService } from '@/services/offline/OfflineQueueService'
import { createMockMatrixClient, createMockMatrixEvent, createMockRoom } from '@/test-helpers/matrixMocks'
import { matrixCryptoService } from '../../crypto/MatrixCryptoService'
import { matrixClientService } from '../../MatrixClientService'
import { matrixEventService } from '../../MatrixEventService'
import { matrixMessageRelationService } from '../MatrixMessageRelationService'
import { matrixReactionService } from '../MatrixReactionService'
import { matrixReceiptService } from '../MatrixReceiptService'

const authedRequestImpl = vi.fn()

describe('MatrixMessageService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authedRequestImpl.mockImplementation(
      async (method: string, path: string, _queryParams?: unknown, body?: unknown) => {
        const defaultPrefix = path.startsWith('/_') ? '' : PREFIX_V3
        const prefixedPath = `${defaultPrefix}${path}`
        const url = `${TEST_BASE_URL}${prefixedPath}`
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-access-token'
        }
        const response = await fetch(url, {
          method,
          headers,
          ...(body ? { body: JSON.stringify(body) } : {})
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      }
    )
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
  })

  it('markMessagesRead 通过 MatrixReceiptService 发送已读回执', async () => {
    vi.mocked(matrixReceiptService.sendReadReceiptByEventId).mockResolvedValue('$event')

    await matrixMessageService.markMessagesRead('!room:id', '$event')

    expect(matrixReceiptService.sendReadReceiptByEventId).toHaveBeenCalledWith('!room:id', '$event')
  })

  it('markMsg 在转调成功时返回 true', async () => {
    vi.mocked(matrixReceiptService.sendReadReceiptByEventId).mockResolvedValue('$event')

    const result = await matrixMessageService.markMsg('!room:id', '$event')

    expect(matrixReceiptService.sendReadReceiptByEventId).toHaveBeenCalledWith('!room:id', '$event')
    expect(result).toBe(true)
  })

  it('markMsg 在转调失败时返回 false', async () => {
    vi.mocked(matrixReceiptService.sendReadReceiptByEventId).mockRejectedValue(new Error('send failed'))

    const result = await matrixMessageService.markMsg('!room:id', '$event')

    expect(result).toBe(false)
  })

  it('markMsgs 使用最后一条消息发送已读回执并返回总数', async () => {
    vi.mocked(matrixReceiptService.sendReadReceiptByEventId).mockResolvedValue('$event-3')

    const result = await matrixMessageService.markMsgs('!room:id', ['$event-1', '$event-2', '$event-3'])

    expect(matrixReceiptService.sendReadReceiptByEventId).toHaveBeenCalledTimes(1)
    expect(matrixReceiptService.sendReadReceiptByEventId).toHaveBeenCalledWith('!room:id', '$event-3')
    expect(result).toBe(3)
  })

  it('addReaction 通过 MatrixReactionService 发送反应', async () => {
    vi.mocked(matrixReactionService.addReaction).mockResolvedValue('$reaction')

    await matrixMessageService.addReaction('!room:id', '$event', '👍')

    expect(matrixReactionService.addReaction).toHaveBeenCalledWith('!room:id', '$event', '👍')
  })

  it('recallMessage 在离线时应将操作入队', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(offlineQueueService.enqueue).mockReturnValue('q-1')

    await matrixMessageService.recallMessage('!room:id', '$event:id')

    expect(offlineQueueService.enqueue).toHaveBeenCalledWith('redact', '!room:id', {
      roomId: '!room:id',
      eventId: '$event:id'
    })

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  it('recallMessage 正常在线时调用 client.redactEvent', async () => {
    const mockClient = { redactEvent: vi.fn().mockResolvedValue({}) }
    vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

    await matrixMessageService.recallMessage('!room:id', '$event', 'txn-123')

    expect(mockClient.redactEvent).toHaveBeenCalledWith('!room:id', '$event', 'txn-123')
  })

  it('removeReaction 通过 MatrixReactionService 移除反应', async () => {
    vi.mocked(matrixReactionService.removeReaction).mockResolvedValue(undefined)

    await matrixMessageService.removeReaction('!room:id', '$event', '👍', '$reaction')

    expect(matrixReactionService.removeReaction).toHaveBeenCalledWith('!room:id', '$reaction')
  })

  it('editMessage 通过 MatrixMessageRelationService 编辑消息并兼容返回 event_id', async () => {
    vi.mocked(matrixMessageRelationService.editMessage).mockResolvedValue('$edited')

    const result = await matrixMessageService.editMessage('!room:id', '$event', 'new text')

    expect(matrixMessageRelationService.editMessage).toHaveBeenCalledWith('!room:id', '$event', {
      body: 'new text'
    })
    expect(result).toEqual({ event_id: '$edited' })
  })

  it('getMsgListByIds 会跨房间扫描并按传入顺序返回消息', async () => {
    const event1 = { getId: vi.fn(() => '$event-1') }
    const event2 = { getId: vi.fn(() => '$event-2') }
    const room1 = {
      findEventById: vi.fn((eventId: string) => (eventId === '$event-1' ? event1 : null))
    }
    const room2 = {
      findEventById: vi.fn((eventId: string) => (eventId === '$event-2' ? event2 : null))
    }

    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getRooms: vi.fn(() => [room1, room2])
    } as unknown as MatrixClient)

    const result = await matrixMessageService.getMsgListByIds({
      msgIds: ['$event-2', '$event-1', '$missing']
    })

    expect(result).toEqual([event2, event1])
    expect(room1.findEventById).toHaveBeenCalledWith('$event-2')
    expect(room2.findEventById).toHaveBeenCalledWith('$event-2')
    expect(room1.findEventById).toHaveBeenCalledWith('$event-1')
  })

  it('sendStructuredMessage 通过 MatrixEventService 发送文本回复消息', async () => {
    vi.mocked(matrixEventService.sendEvent).mockResolvedValue('$event-text')

    const result = await matrixMessageService.sendStructuredMessage({
      roomId: '!room:id',
      msgType: MsgEnum.TEXT,
      body: {
        content: 'hello',
        reply: {
          id: '$reply'
        }
      }
    })

    expect(matrixEventService.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
      msgtype: 'm.text',
      body: 'hello',
      'm.relates_to': {
        'm.in_reply_to': {
          event_id: '$reply'
        }
      }
    })
    expect(result).toEqual({ event_id: '$event-text' })
  })

  it('sendStructuredMessage 使用标准 m.room.message 发送 notice 内容', async () => {
    vi.mocked(matrixEventService.sendEvent).mockResolvedValue('$event-notice')

    await matrixMessageService.sendStructuredMessage({
      roomId: '!room:id',
      msgType: MsgEnum.NOTICE,
      body: {
        content: 'system message'
      }
    })

    expect(matrixEventService.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
      msgtype: 'm.notice',
      body: 'system message'
    })
  })

  it('sendStructuredMessage 在加密附件场景下使用 file 描述而不是明文 url', async () => {
    vi.mocked(matrixEventService.sendEvent).mockResolvedValue('$event-file')

    await matrixMessageService.sendStructuredMessage({
      roomId: '!room:id',
      msgType: MsgEnum.FILE,
      body: {
        fileName: 'secret.pdf',
        size: 2048,
        mimetype: 'application/pdf',
        encryptedFile: {
          url: 'mxc://example.org/encrypted-file',
          iv: 'iv',
          hashes: { sha256: 'hash' },
          v: 'v2',
          key: {
            alg: 'A256CTR',
            k: 'secret',
            kty: 'oct',
            ext: true,
            key_ops: ['encrypt', 'decrypt']
          }
        }
      }
    })

    expect(matrixEventService.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
      msgtype: 'm.file',
      body: 'secret.pdf',
      file: {
        url: 'mxc://example.org/encrypted-file',
        iv: 'iv',
        hashes: { sha256: 'hash' },
        v: 'v2',
        key: {
          alg: 'A256CTR',
          k: 'secret',
          kty: 'oct',
          ext: true,
          key_ops: ['encrypt', 'decrypt']
        }
      },
      info: {
        size: 2048,
        mimetype: 'application/pdf'
      }
    })
  })

  it('sendStructuredMessage 为加密视频缩略图使用 thumbnail_file 描述', async () => {
    vi.mocked(matrixEventService.sendEvent).mockResolvedValue('$event-video')

    await matrixMessageService.sendStructuredMessage({
      roomId: '!room:id',
      msgType: MsgEnum.VIDEO,
      body: {
        fileName: 'secret.mp4',
        size: 4096,
        duration: 12,
        mimetype: 'video/mp4',
        thumbSize: 256,
        thumbWidth: 320,
        thumbHeight: 180,
        encryptedFile: {
          url: 'mxc://example.org/encrypted-video',
          iv: 'videoIv',
          hashes: { sha256: 'videoHash' },
          v: 'v2',
          key: {
            alg: 'A256CTR',
            k: 'videoSecret',
            kty: 'oct',
            ext: true,
            key_ops: ['encrypt', 'decrypt']
          }
        },
        thumbnailEncryptedFile: {
          url: 'mxc://example.org/encrypted-thumb',
          iv: 'thumbIv',
          hashes: { sha256: 'thumbHash' },
          v: 'v2',
          key: {
            alg: 'A256CTR',
            k: 'thumbSecret',
            kty: 'oct',
            ext: true,
            key_ops: ['encrypt', 'decrypt']
          }
        }
      }
    })

    expect(matrixEventService.sendEvent).toHaveBeenCalledWith('!room:id', 'm.room.message', {
      msgtype: 'm.video',
      body: 'secret.mp4',
      file: expect.objectContaining({
        url: 'mxc://example.org/encrypted-video',
        v: 'v2'
      }),
      info: expect.objectContaining({
        size: 4096,
        duration: 12,
        mimetype: 'video/mp4',
        thumbnail_file: expect.objectContaining({
          url: 'mxc://example.org/encrypted-thumb',
          v: 'v2'
        }),
        thumbnail_info: {
          size: 256,
          w: 320,
          h: 180
        }
      })
    })
  })

  it('sendTextMessage 在离线时应将操作入队', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(offlineQueueService.enqueue).mockReturnValue('q-2')

    const response = await matrixMessageService.sendTextMessage('!room:id', 'hello')

    expect(offlineQueueService.enqueue).toHaveBeenCalledWith('message', '!room:id', {
      roomId: '!room:id',
      eventType: 'm.room.message',
      content: {
        msgtype: 'm.text',
        body: 'hello'
      }
    })
    expect(response.event_id).toBe('local-q-2')

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  it('sendHtmlMessage 在离线时应将操作入队', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(offlineQueueService.enqueue).mockReturnValue('q-3')

    const response = await matrixMessageService.sendHtmlMessage('!room:id', 'hello', '<b>hello</b>')

    expect(offlineQueueService.enqueue).toHaveBeenCalledWith('message', '!room:id', {
      roomId: '!room:id',
      eventType: 'm.room.message',
      content: {
        msgtype: 'm.text',
        body: 'hello',
        format: 'org.matrix.custom.html',
        formatted_body: '<b>hello</b>'
      }
    })
    expect(response.event_id).toBe('local-q-3')

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  it('sendEmoteMessage 在离线时应将操作入队', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(offlineQueueService.enqueue).mockReturnValue('q-4')

    const response = await matrixMessageService.sendEmoteMessage('!room:id', 'dances')

    expect(offlineQueueService.enqueue).toHaveBeenCalledWith('message', '!room:id', {
      roomId: '!room:id',
      eventType: 'm.room.message',
      content: {
        msgtype: 'm.emote',
        body: 'dances'
      }
    })
    expect(response.event_id).toBe('local-q-4')

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  it('sendStructuredMessage 在离线时应将操作入队（H-9）', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(offlineQueueService.enqueue).mockReturnValue('q-5')

    const response = await matrixMessageService.sendStructuredMessage({
      roomId: '!room:id',
      msgType: MsgEnum.TEXT,
      body: 'hello'
    })

    expect(offlineQueueService.enqueue).toHaveBeenCalledWith('message', '!room:id', {
      roomId: '!room:id',
      eventType: 'm.room.message',
      content: {
        msgtype: 'm.text',
        body: 'hello'
      }
    })
    // 离线分支不应尝试直接发送
    expect(matrixEventService.sendEvent).not.toHaveBeenCalled()
    expect(response.event_id).toBe('local-q-5')

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  describe('retryDecryptMessage', () => {
    const crypto = { decryptEvent: vi.fn() }

    const setClient = (event: unknown | null) => {
      const room = createMockRoom('!room:id', {
        findEventById: vi.fn(() => event)
      })
      const client = createMockMatrixClient({
        getCrypto: vi.fn(() => crypto),
        getRoom: vi.fn(() => room)
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(client)
      return client
    }

    const setFailureEvent = (isDecryptionFailure: boolean) =>
      createMockMatrixEvent(
        { msgtype: 'm.bad.encrypted' },
        {
          isEncrypted: vi.fn(() => true),
          isDecryptionFailure: vi.fn(() => isDecryptionFailure),
          attemptDecryption: vi.fn(async () => undefined)
        }
      )

    it('crypto 未就绪时返回 false 且不触发解密', async () => {
      const client = createMockMatrixClient({
        getCrypto: vi.fn(() => null),
        getRoom: vi.fn(() => createMockRoom('!room:id'))
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(client)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$bad')).resolves.toBe(false)
    })

    it('事件不存在时返回 false', async () => {
      setClient(null)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$missing')).resolves.toBe(false)
    })

    it('非加密事件不触发解密并返回 false', async () => {
      const event = setFailureEvent(true)
      vi.mocked(event.isEncrypted).mockReturnValue(false)
      setClient(event)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$plain')).resolves.toBe(false)
      expect(event.attemptDecryption).not.toHaveBeenCalled()
    })

    it('已解密成功的事件不重复解密并返回 false', async () => {
      const event = setFailureEvent(false)
      setClient(event)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$ok')).resolves.toBe(false)
      expect(event.attemptDecryption).not.toHaveBeenCalled()
    })

    it('解密失败状态下以 isRetry 调用 SDK 解密入口，成功后返回 true', async () => {
      const event = setFailureEvent(true)
      const attempt = vi.mocked(event.attemptDecryption).mockImplementation(async () => {
        vi.mocked(event.isDecryptionFailure).mockReturnValue(false)
      })
      setClient(event)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$bad')).resolves.toBe(true)
      expect(attempt).toHaveBeenCalledWith(crypto, { isRetry: true })
    })

    it('重试后仍解密失败时返回 false', async () => {
      const event = setFailureEvent(true)
      setClient(event)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$bad')).resolves.toBe(false)
      expect(event.attemptDecryption).toHaveBeenCalledTimes(1)
    })

    it('SDK 抛错时吞掉异常并返回 false', async () => {
      const event = setFailureEvent(true)
      vi.mocked(event.attemptDecryption).mockRejectedValue(new Error('key missing'))
      setClient(event)

      await expect(matrixMessageService.retryDecryptMessage('!room:id', '$bad')).resolves.toBe(false)
    })
  })

  describe('retryDecryptAndRequestKey', () => {
    const ALGORITHM = 'm.megolm.v1.aes-sha2'
    const crypto = { decryptEvent: vi.fn() }
    const UTD_WIRE = {
      algorithm: ALGORITHM,
      session_id: 'SESSION_1',
      sender_key: 'SENDER_KEY_1'
    }

    const setClientWithEvent = (event: unknown | null) => {
      const room = createMockRoom('!room:id', { findEventById: vi.fn(() => event) })
      const client = createMockMatrixClient({
        getCrypto: vi.fn(() => crypto),
        getRoom: vi.fn(() => room)
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(client)
      return client
    }

    const setUtdEvent = (wireContent: Record<string, unknown>, decryptSucceeds: boolean) => {
      let failure = true
      const event = createMockMatrixEvent(wireContent, {
        isEncrypted: vi.fn(() => true),
        isDecryptionFailure: vi.fn(() => failure),
        attemptDecryption: vi.fn(async () => {
          failure = !decryptSucceeds
        }),
        getWireContent: vi.fn(() => wireContent)
      })
      setClientWithEvent(event)
      return event
    }

    it('重试解密成功后返回 true 且不发起密钥请求', async () => {
      setUtdEvent(UTD_WIRE, true)

      await expect(matrixMessageService.retryDecryptAndRequestKey('!room:id', '$bad')).resolves.toBe(true)
      expect(matrixCryptoService.createRoomKeyRequest).not.toHaveBeenCalled()
    })

    it('重试解密仍失败时使用 wire content 发起标准密钥请求并返回 false', async () => {
      setUtdEvent(UTD_WIRE, false)

      await expect(matrixMessageService.retryDecryptAndRequestKey('!room:id', '$bad')).resolves.toBe(false)
      expect(matrixCryptoService.createRoomKeyRequest).toHaveBeenCalledWith(
        '!room:id',
        'SESSION_1',
        ALGORITHM,
        'SENDER_KEY_1'
      )
    })

    it('wire content 缺少 algorithm 时回退到 m.megolm.v1.aes-sha2', async () => {
      setUtdEvent({ session_id: 'SESSION_1', sender_key: 'SENDER_KEY_1' }, false)

      await expect(matrixMessageService.retryDecryptAndRequestKey('!room:id', '$bad')).resolves.toBe(false)
      expect(matrixCryptoService.createRoomKeyRequest).toHaveBeenCalledWith(
        '!room:id',
        'SESSION_1',
        ALGORITHM,
        'SENDER_KEY_1'
      )
    })

    it('wire content 缺少 sender_key 时不发起密钥请求并返回 false', async () => {
      setUtdEvent({ algorithm: ALGORITHM, session_id: 'SESSION_1' }, false)

      await expect(matrixMessageService.retryDecryptAndRequestKey('!room:id', '$bad')).resolves.toBe(false)
      expect(matrixCryptoService.createRoomKeyRequest).not.toHaveBeenCalled()
    })

    it('事件不是解密失败状态时不发起密钥请求', async () => {
      const event = createMockMatrixEvent(UTD_WIRE, {
        isEncrypted: vi.fn(() => true),
        isDecryptionFailure: vi.fn(() => false),
        attemptDecryption: vi.fn(async () => undefined),
        getWireContent: vi.fn(() => UTD_WIRE)
      })
      setClientWithEvent(event)

      await expect(matrixMessageService.retryDecryptAndRequestKey('!room:id', '$ok')).resolves.toBe(false)
      expect(matrixCryptoService.createRoomKeyRequest).not.toHaveBeenCalled()
    })

    it('密钥请求失败时记录日志并返回 false', async () => {
      setUtdEvent(UTD_WIRE, false)
      vi.mocked(matrixCryptoService.createRoomKeyRequest).mockRejectedValueOnce(new Error('to-device failed'))

      await expect(matrixMessageService.retryDecryptAndRequestKey('!room:id', '$bad')).resolves.toBe(false)
      expect(matrixCryptoService.createRoomKeyRequest).toHaveBeenCalledTimes(1)
    })
  })

  describe('getRawMessageJson', () => {
    it('返回事件线格式 JSON', async () => {
      const event = createMockMatrixEvent(
        {},
        {
          getEffectiveEvent: vi.fn(() => ({ event_id: '$raw', type: 'm.room.encrypted' }))
        }
      )
      const room = createMockRoom('!room:id', { findEventById: vi.fn(() => event) })
      vi.mocked(matrixClientService.getClient).mockReturnValue(createMockMatrixClient({ getRoom: vi.fn(() => room) }))

      const json = await matrixMessageService.getRawMessageJson('!room:id', '$raw')

      expect(JSON.parse(json as string)).toEqual({ event_id: '$raw', type: 'm.room.encrypted' })
    })

    it('事件不存在时返回 null', async () => {
      const room = createMockRoom('!room:id', { findEventById: vi.fn(() => null) })
      vi.mocked(matrixClientService.getClient).mockReturnValue(createMockMatrixClient({ getRoom: vi.fn(() => room) }))

      await expect(matrixMessageService.getRawMessageJson('!room:id', '$missing')).resolves.toBeNull()
    })

    it('读取线格式失败时返回 null', async () => {
      const event = createMockMatrixEvent(
        {},
        {
          getEffectiveEvent: vi.fn(() => {
            throw new Error('boom')
          })
        }
      )
      const room = createMockRoom('!room:id', { findEventById: vi.fn(() => event) })
      vi.mocked(matrixClientService.getClient).mockReturnValue(createMockMatrixClient({ getRoom: vi.fn(() => room) }))

      await expect(matrixMessageService.getRawMessageJson('!room:id', '$raw')).resolves.toBeNull()
    })
  })

  describe('cancelPendingLocalEvent', () => {
    it('匹配 tx-<msgId> 的待发事件并取消', () => {
      const event = createMockMatrixEvent(
        { body: 'failed' },
        { getId: vi.fn(() => '~!room:id:tx-T1'), getTxnId: vi.fn(() => 'tx-T1') }
      )
      const cancelPendingEvent = vi.fn()
      const room = createMockRoom('!room:id', { getPendingEvents: vi.fn(() => [event]) })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createMockMatrixClient({ getRoom: vi.fn(() => room), cancelPendingEvent })
      )

      expect(matrixMessageService.cancelPendingLocalEvent('!room:id', 'T1')).toBe(true)
      expect(cancelPendingEvent).toHaveBeenCalledWith(event)
    })

    it('无匹配待发事件时返回 false', () => {
      const cancelPendingEvent = vi.fn()
      const room = createMockRoom('!room:id', { getPendingEvents: vi.fn(() => []) })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createMockMatrixClient({ getRoom: vi.fn(() => room), cancelPendingEvent })
      )

      expect(matrixMessageService.cancelPendingLocalEvent('!room:id', 'T1')).toBe(false)
      expect(cancelPendingEvent).not.toHaveBeenCalled()
    })

    it('读取待发队列抛错时返回 false', () => {
      const room = createMockRoom('!room:id', {
        getPendingEvents: vi.fn(() => {
          throw new Error('pending unsupported')
        })
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        createMockMatrixClient({ getRoom: vi.fn(() => room), cancelPendingEvent: vi.fn() })
      )

      expect(matrixMessageService.cancelPendingLocalEvent('!room:id', 'T1')).toBe(false)
    })
  })
})
