import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMswServer } from '@/../tests/msw'
import { matrixClientService } from '../../MatrixClientService'
import { RoomOperations } from '../RoomOperations'

const TEST_BASE_URL = 'https://matrix.example.com'
const PREFIX_V3 = '/_matrix/client/v3'

const server = setupMswServer(
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/translate`, () => {
    return HttpResponse.json({ translated_text: '你好' })
  }),
  http.get(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/invite_blocklist`, () => {
    return HttpResponse.json({ blocked: ['@bad:e'] })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/invite_blocklist`, () => {
    return HttpResponse.json({})
  }),
  http.get(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/invite_allowlist`, () => {
    return HttpResponse.json({ allowed: ['@good:e'] })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/invite_allowlist`, () => {
    return HttpResponse.json({})
  }),
  http.get(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/sticky_events`, () => {
    return HttpResponse.json({ key: 'value' })
  }),
  http.post(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/sticky_events`, () => {
    return HttpResponse.json({})
  }),
  http.get('https://translate.googleapis.com/translate_a/single', () => {
    return new HttpResponse(null, { status: 500 })
  })
)

const logSpy = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('@tauri-apps/plugin-log', () => logSpy)

const safeDeleteMock = vi.hoisted(() => vi.fn(async () => ({})))

vi.mock('@/services/matrix/MatrixRequestHelper', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/matrix/MatrixRequestHelper')>()
  return { ...actual, safeDelete: safeDeleteMock }
})

vi.mock('@/services/offline/OfflineQueueService', () => ({
  offlineQueueService: {
    enqueue: vi.fn()
  }
}))

vi.mock('@/services/i18n', () => ({
  useI18nGlobal: () => ({
    t: (key: string) => (key === 'matrix_error.common.client_not_initialized' ? '客户端未初始化' : key)
  })
}))

import { offlineQueueService } from '@/services/offline/OfflineQueueService'

const authedRequestImpl = vi.fn()
const getRoomManagerMock = vi.fn(() => ({
  translateText: (text: string, targetLang: string, sourceLang?: string) => {
    const body: Record<string, unknown> = { text, target_lang: targetLang }
    if (sourceLang) body.source_lang = sourceLang
    return authedRequestImpl('POST', '/translate', undefined, body)
  },
  getStickyEvents: (roomId: string) => authedRequestImpl('GET', `/rooms/${encodeURIComponent(roomId)}/sticky_events`),
  setStickyEvents: (roomId: string, events: Record<string, unknown>) =>
    authedRequestImpl('POST', `/rooms/${encodeURIComponent(roomId)}/sticky_events`, undefined, events)
}))

describe('RoomOperations', () => {
  let ops: InstanceType<typeof RoomOperations>

  beforeEach(() => {
    vi.clearAllMocks()
    authedRequestImpl.mockImplementation(
      async (method: string, path: string, queryParams?: unknown, body?: unknown) => {
        const defaultPrefix = path.startsWith('/_') ? '' : PREFIX_V3
        const prefixedPath = `${defaultPrefix}${path}`
        const url = new URL(`${TEST_BASE_URL}${prefixedPath}`)
        if (queryParams && typeof queryParams === 'object') {
          for (const [key, value] of Object.entries(queryParams as Record<string, string>)) {
            url.searchParams.set(key, value)
          }
        }
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-access-token'
        }
        const response = await fetch(url.toString(), {
          method,
          headers,
          ...(body ? { body: JSON.stringify(body) } : {})
        })
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        return response.json()
      }
    )
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    vi.spyOn(matrixClientService, 'waitForClientReady').mockResolvedValue(undefined as never)
    ops = new RoomOperations()
  })

  // === State methods ===

  describe('setRoomName', () => {
    it('forwards to client.setRoomName', async () => {
      const setRoomName = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setRoomName } as never)
      await ops.setRoomName('!r', 'New')
      expect(setRoomName).toHaveBeenCalledWith('!r', 'New')
    })

    it('enqueues when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      await ops.setRoomName('!r', 'Offline Name')
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('state', '!r', {
        roomId: '!r',
        type: 'name',
        content: 'Offline Name'
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  describe('setRoomTopic', () => {
    it('forwards to client.setRoomTopic', async () => {
      const setRoomTopic = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setRoomTopic } as never)
      await ops.setRoomTopic('!r', 'hello')
      expect(setRoomTopic).toHaveBeenCalledWith('!r', 'hello')
    })
  })

  describe('setRoomAvatar', () => {
    it('sends m.room.avatar state event with url', async () => {
      const sendStateEvent = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ sendStateEvent } as never)
      await ops.setRoomAvatar('!r', 'mxc://e/abc')
      expect(sendStateEvent).toHaveBeenCalledWith('!r', 'm.room.avatar', { url: 'mxc://e/abc' }, '')
    })
  })

  describe('getRoomState', () => {
    it('throws when room is missing from local cache', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => null } as never)
      await expect(ops.getRoomState('!r')).rejects.toThrow('房间不存在: !r')
    })

    it('returns all state events via currentState', async () => {
      const events = [{ type: 'm.room.name' }, { type: 'm.room.topic' }]
      const room = { currentState: { getStateEvents: vi.fn().mockReturnValue(events) } }
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => room } as never)
      expect(await ops.getRoomState('!r')).toBe(events)
    })
  })

  describe('setPushRule', () => {
    it('enabled=true restores default notifications via setRoomMutePushRule', async () => {
      const setRoomMutePushRule = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getPushManager: vi.fn().mockReturnValue({ setRoomMutePushRule })
      } as never)
      await ops.setPushRule('!r', true)
      expect(setRoomMutePushRule).toHaveBeenCalledWith('global', '!r', false)
    })

    it('enabled=false mutes the room via setRoomMutePushRule', async () => {
      const setRoomMutePushRule = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getPushManager: vi.fn().mockReturnValue({ setRoomMutePushRule })
      } as never)
      await ops.setPushRule('!r', false)
      expect(setRoomMutePushRule).toHaveBeenCalledWith('global', '!r', true)
    })
  })

  describe('setNotificationLevel', () => {
    it('mentions level uses m.mentions user_ids condition', async () => {
      const deletePushRule = vi.fn().mockResolvedValue(undefined)
      const createPushRule = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getPushManager: vi.fn().mockReturnValue({ deletePushRule, createPushRule }),
        getUserId: vi.fn().mockReturnValue('@me:example.com')
      } as never)

      await ops.setNotificationLevel('!r', 'mentions')

      expect(createPushRule).toHaveBeenCalledWith('global', 'override', '!r', {
        conditions: [
          { kind: 'event_match', key: 'room_id', pattern: '!r' },
          { kind: 'event_property_contains', key: 'content.m\\.mentions.user_ids', value: '@me:example.com' }
        ],
        actions: ['notify', { set_tweak: 'highlight', value: true }]
      })
    })

    it('mentions level falls back to contains_display_name without a user id', async () => {
      const deletePushRule = vi.fn().mockResolvedValue(undefined)
      const createPushRule = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getPushManager: vi.fn().mockReturnValue({ deletePushRule, createPushRule }),
        getUserId: vi.fn().mockReturnValue(null)
      } as never)

      await ops.setNotificationLevel('!r', 'mentions')

      expect(createPushRule).toHaveBeenCalledWith('global', 'override', '!r', {
        conditions: [{ kind: 'event_match', key: 'room_id', pattern: '!r' }, { kind: 'contains_display_name' }],
        actions: ['notify', { set_tweak: 'highlight', value: true }]
      })
    })
  })

  // === Tags methods ===

  describe('getTags', () => {
    it('forwards to client.getRoomTags', async () => {
      const getRoomTags = vi.fn().mockResolvedValue({ tags: { 'm.favourite': { order: 0.5 } } })
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomTags } as never)
      expect(await ops.getTags('!r')).toEqual({ 'm.favourite': { order: 0.5 } })
    })

    it('returns {} on M_UNRECOGNIZED and caches unavailability', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoomTags: vi.fn().mockRejectedValue({ errcode: 'M_UNRECOGNIZED' })
      } as never)
      expect(await ops.getTags('!r')).toEqual({})
      expect(await ops.getTags('!r')).toEqual({})
    })

    it('returns {} on any error (rate-limit resilience)', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoomTags: vi.fn().mockRejectedValue(new Error('429'))
      } as never)
      expect(await ops.getTags('!r')).toEqual({})
    })
  })

  describe('setTag', () => {
    it('delegates to client.setRoomTag', async () => {
      const setRoomTag = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setRoomTag, getUserId: () => '@me:e' } as never)
      await ops.setTag('!r', 'm.favourite', 0.5)
      expect(setRoomTag).toHaveBeenCalledWith('!r', 'm.favourite', { order: 0.5 })
    })

    it('enqueues with full payload when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      await ops.setTag('!r', 'm.favourite', 0.5)
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('tag', '!r', {
        roomId: '!r',
        tag: 'm.favourite',
        order: 0.5,
        action: 'set'
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  describe('removeTag', () => {
    it('delegates to client.deleteRoomTag', async () => {
      const deleteRoomTag = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ deleteRoomTag, getUserId: () => '@me:e' } as never)
      await ops.removeTag('!r', 'm.favourite')
      expect(deleteRoomTag).toHaveBeenCalledWith('!r', 'm.favourite')
    })

    it('enqueues with full payload when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      await ops.removeTag('!r', 'm.favourite')
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('tag', '!r', {
        roomId: '!r',
        tag: 'm.favourite',
        action: 'remove'
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  // === Aliases methods ===

  describe('setAlias', () => {
    it('forwards to client.createAlias', async () => {
      const createAlias = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ createAlias } as never)
      await ops.setAlias('!r', '#alias:e')
      expect(createAlias).toHaveBeenCalledWith('#alias:e', '!r')
    })
  })

  describe('deleteAlias', () => {
    it('forwards to client.deleteAlias', async () => {
      const deleteAlias = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ deleteAlias } as never)
      await ops.deleteAlias('#alias:e')
      expect(deleteAlias).toHaveBeenCalledWith('#alias:e')
    })
  })

  describe('getAliases', () => {
    it('returns empty array when room not found', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => null } as never)
      expect(await ops.getAliases('!r')).toEqual([])
    })

    it('returns alt aliases with canonical alias first', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({
          getAltAliases: () => ['#alt1:e', '#alt2:e'],
          getCanonicalAlias: () => '#canon:e'
        })
      } as never)
      expect(await ops.getAliases('!r')).toEqual(['#canon:e', '#alt1:e', '#alt2:e'])
    })
  })

  // === Lifecycle methods ===

  describe('getServerDomain', () => {
    it('returns client.getDomain() when available', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getDomain: () => 'example.org' } as never)
      expect(await ops.getServerDomain()).toBe('example.org')
    })

    it('falls back to baseUrl hostname', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getDomain: () => '',
        baseUrl: 'https://matrix.example.com'
      } as never)
      expect(await ops.getServerDomain()).toBe('matrix.example.com')
    })

    it('falls back to matrix.org when everything is unusable', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getDomain: () => '' } as never)
      expect(await ops.getServerDomain()).toBe('matrix.org')
    })
  })

  describe('upgradeRoom', () => {
    it('forwards to client.upgradeRoom and returns replacement_room string', async () => {
      const upgradeRoom = vi.fn().mockResolvedValue({ replacement_room: '!new:e' })
      vi.mocked(matrixClientService.getClient).mockReturnValue({ upgradeRoom } as never)
      expect(await ops.upgradeRoom('!old:e', '11')).toBe('!new:e')
      expect(upgradeRoom).toHaveBeenCalledWith('!old:e', '11')
    })
  })

  // === Translate methods ===

  describe('translateText', () => {
    it('calls backend translate and returns translated text', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      expect(await ops.translateText('Hello', 'zh-CN')).toBe('你好')
    })

    it('falls back to Google Translate on backend failure', async () => {
      server.use(
        http.post(`${TEST_BASE_URL}/_matrix/client/v3/translate`, () => {
          return new HttpResponse(null, { status: 502 })
        })
      )
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      const result = await ops.translateText('Hello', 'de', false)
      expect(result).toBe('Hello')
    })

    it('throws when all paths fail and throwOnError is true', async () => {
      server.use(
        http.post(`${TEST_BASE_URL}/_matrix/client/v3/translate`, () => {
          return new HttpResponse(null, { status: 502 })
        })
      )
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      await expect(ops.translateText('Hello', 'de', true)).rejects.toThrow()
    })

    it('defaults target language to zh-CN', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      expect(await ops.translateText('Hello')).toBe('你好')
    })
  })

  // === Pins methods ===

  describe('getPinnedEvents', () => {
    it('returns pinned event IDs from room state', async () => {
      const getStateEvents = vi.fn().mockReturnValue({
        getContent: () => ({ pinned: ['$e1', '$e2'] })
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({ currentState: { getStateEvents } })
      } as never)
      expect(await ops.getPinnedEvents('!r')).toEqual(['$e1', '$e2'])
    })

    it('returns empty array when room not found', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => null } as never)
      expect(await ops.getPinnedEvents('!r')).toEqual([])
    })
  })

  describe('setPinnedEvents', () => {
    it('sends m.room.pinned_events state event', async () => {
      const sendStateEvent = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ sendStateEvent } as never)
      await ops.setPinnedEvents('!r', ['$e1'])
      expect(sendStateEvent).toHaveBeenCalledWith('!r', 'm.room.pinned_events', { pinned: ['$e1'] }, '')
    })

    it('enqueues with pin type and subtype when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      await ops.setPinnedEvents('!r', ['$e1'])
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('pin', '!r', {
        roomId: '!r',
        type: 'pinned',
        eventIds: ['$e1']
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  describe('pinEvent', () => {
    it('appends eventId to pinned list', async () => {
      const sendStateEvent = vi.fn().mockResolvedValue(undefined)
      const getStateEvents = vi.fn().mockReturnValue({
        getContent: () => ({ pinned: ['$e1'] })
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({ currentState: { getStateEvents } }),
        sendStateEvent
      } as never)
      await ops.pinEvent('!r', '$e2')
      expect(sendStateEvent).toHaveBeenCalledWith('!r', 'm.room.pinned_events', { pinned: ['$e1', '$e2'] }, '')
    })

    it('does not duplicate existing eventId', async () => {
      const sendStateEvent = vi.fn()
      const getStateEvents = vi.fn().mockReturnValue({
        getContent: () => ({ pinned: ['$e1'] })
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({ currentState: { getStateEvents } }),
        sendStateEvent
      } as never)
      await ops.pinEvent('!r', '$e1')
      expect(sendStateEvent).not.toHaveBeenCalled()
    })

    it('enqueues when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      await ops.pinEvent('!r', '$e1')
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('pin', '!r', {
        roomId: '!r',
        type: 'pin',
        eventId: '$e1'
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  describe('unpinEvent', () => {
    it('removes eventId from pinned list', async () => {
      const sendStateEvent = vi.fn().mockResolvedValue(undefined)
      const getStateEvents = vi.fn().mockReturnValue({
        getContent: () => ({ pinned: ['$e1', '$e2'] })
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({ currentState: { getStateEvents } }),
        sendStateEvent
      } as never)
      await ops.unpinEvent('!r', '$e1')
      expect(sendStateEvent).toHaveBeenCalledWith('!r', 'm.room.pinned_events', { pinned: ['$e2'] }, '')
    })

    it('enqueues when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      await ops.unpinEvent('!r', '$e1')
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('pin', '!r', {
        roomId: '!r',
        type: 'unpin',
        eventId: '$e1'
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  describe('canPinEvents', () => {
    const buildClient = (powerLevels: Record<string, unknown>, userId = '@me:s') => ({
      getUserId: () => userId,
      getRoom: () => ({
        currentState: {
          getStateEvents: vi.fn().mockReturnValue({
            getContent: () => powerLevels
          })
        }
      })
    })

    it('returns true when user power meets pinned_events event requirement', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        buildClient({
          users: { '@me:s': 50 },
          events: { 'm.room.pinned_events': 50 },
          users_default: 0,
          state_default: 50
        }) as never
      )
      expect(ops.canPinEvents('!r')).toBe(true)
    })

    it('returns false when user power below pinned_events event requirement', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        buildClient({
          users: { '@me:s': 0 },
          events: { 'm.room.pinned_events': 50 },
          users_default: 0,
          state_default: 50
        }) as never
      )
      expect(ops.canPinEvents('!r')).toBe(false)
    })

    it('falls back to state_default when pinned_events not in events map', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        buildClient({
          users: { '@me:s': 25 },
          state_default: 25,
          users_default: 0
        }) as never
      )
      expect(ops.canPinEvents('!r')).toBe(true)
    })

    it('falls back to users_default when user not in users map', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        buildClient({
          users_default: 50,
          events: { 'm.room.pinned_events': 50 },
          state_default: 50
        }) as never
      )
      expect(ops.canPinEvents('!r')).toBe(true)
    })

    it('uses default 50 for state_default when missing', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(
        buildClient({
          users: { '@me:s': 50 }
        }) as never
      )
      expect(ops.canPinEvents('!r')).toBe(true)
    })

    it('returns false when room not found', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getUserId: () => '@me:s',
        getRoom: () => null
      } as never)
      expect(ops.canPinEvents('!r')).toBe(false)
    })

    it('returns false when no power_levels state event', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getUserId: () => '@me:s',
        getRoom: () => ({
          currentState: {
            getStateEvents: vi.fn().mockReturnValue(null)
          }
        })
      } as never)
      expect(ops.canPinEvents('!r')).toBe(false)
    })

    it('returns false when client is null', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)
      expect(ops.canPinEvents('!r')).toBe(false)
    })
  })

  // === Moderation methods ===

  describe('getInviteBlocklist', () => {
    it('calls InviteBlocklistManager.getBlocklist and returns its result', async () => {
      const getBlocklist = vi.fn().mockResolvedValue(['@bad:e'])
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getInviteBlocklistManager: () => ({ getBlocklist }) as never
      } as never)
      expect(await ops.getInviteBlocklist('!r')).toEqual(['@bad:e'])
      expect(getBlocklist).toHaveBeenCalledWith('!r')
    })

    it('returns empty array when manager accessor throws (client not initialized)', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({} as never)
      expect(await ops.getInviteBlocklist('!r')).toEqual([])
    })
  })

  describe('setInviteBlocklist', () => {
    it('calls InviteBlocklistManager.setBlocklist with roomId and userIds', async () => {
      const setBlocklist = vi.fn().mockResolvedValue({ success: true, blocklist: ['@bad:e'] })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getInviteBlocklistManager: () => ({ setBlocklist }) as never
      } as never)
      await ops.setInviteBlocklist('!r', ['@bad:e'])
      expect(setBlocklist).toHaveBeenCalledWith('!r', ['@bad:e'])
    })
  })

  describe('getInviteAllowlist', () => {
    it('calls InviteBlocklistManager.getAllowlist and returns its result', async () => {
      const getAllowlist = vi.fn().mockResolvedValue(['@good:e'])
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getInviteBlocklistManager: () => ({ getAllowlist }) as never
      } as never)
      expect(await ops.getInviteAllowlist('!r')).toEqual(['@good:e'])
      expect(getAllowlist).toHaveBeenCalledWith('!r')
    })

    it('returns empty array when manager accessor throws (client not initialized)', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({} as never)
      expect(await ops.getInviteAllowlist('!r')).toEqual([])
    })
  })

  describe('setInviteAllowlist', () => {
    it('calls InviteBlocklistManager.setAllowlist with roomId and userIds', async () => {
      const setAllowlist = vi.fn().mockResolvedValue({ success: true, allowlist: ['@good:e'] })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getInviteBlocklistManager: () => ({ setAllowlist }) as never
      } as never)
      await ops.setInviteAllowlist('!r', ['@good:e'])
      expect(setAllowlist).toHaveBeenCalledWith('!r', ['@good:e'])
    })
  })

  describe('getStickyEvents', () => {
    it('GETs sticky events via client.http', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      expect(await ops.getStickyEvents('!r')).toEqual({ key: 'value' })
    })

    it('returns empty object on error', async () => {
      server.use(
        http.get(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/sticky_events`, () => {
          return new HttpResponse(null, { status: 500 })
        })
      )
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      expect(await ops.getStickyEvents('!r')).toEqual({})
    })
  })

  describe('setStickyEvents', () => {
    it('POSTs sticky events via client.http', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      const body = { events: [{ event_type: 'm.room.message', event_id: '$e' }] }
      await ops.setStickyEvents('!r', body)
      expect(authedRequestImpl).toHaveBeenCalledWith('POST', '/rooms/!r/sticky_events', undefined, body)
    })

    it('enqueues with pin type and sticky subtype when offline', async () => {
      const originalOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
      const body = { events: [{ event_type: 'm.room.message', event_id: '$e' }] }
      await ops.setStickyEvents('!r', body)
      expect(offlineQueueService.enqueue).toHaveBeenCalledWith('pin', '!r', {
        roomId: '!r',
        type: 'sticky',
        events: body
      })
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    })
  })

  describe('clearStickyEvent', () => {
    it('calls safeDelete with the MSC4354 unstable prefix', async () => {
      await ops.clearStickyEvent('!r', 'm.room.message')

      // prefix 只给根常量、MSC 段在路径里（`prefix + path` 是字符串拼接）。
      // 这样 check:bare-matrix-paths 才能用根前缀拼出完整路径比对后端台账；
      // 若把 MSC 段塞进 prefix，「前缀既不是根也不是完整路径」会被判成未登记缺陷。
      //
      // 两条断言合起来锁定了最终 URL：`/_matrix/client/unstable` +
      // `/org.matrix.msc4354/rooms/!r/sticky_events/m.room.message`，与改造前逐字一致。
      // （不额外解构 mock.calls 做拼接断言：它的类型是空元组，强转会触发
      //  `as unknown as`，而 check-ratchet 把 as_unknown_as 钉在 0。）
      expect(safeDeleteMock).toHaveBeenCalledWith(
        '/org.matrix.msc4354/rooms/!r/sticky_events/m.room.message',
        undefined,
        { prefix: '/_matrix/client/unstable' }
      )
    })
  })

  // === MemberProfile methods ===

  describe('setMemberDisplayName', () => {
    it('merges displayName into existing member content', async () => {
      const sendStateEvent = vi.fn().mockResolvedValue(undefined)
      const getStateEvents = vi.fn().mockReturnValue({
        getContent: () => ({ membership: 'join', displayname: 'Old' })
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({ currentState: { getStateEvents } }),
        getUserId: () => '@me:e',
        sendStateEvent
      } as never)
      await ops.setMemberDisplayName('!r', 'New')
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!r',
        'm.room.member',
        {
          membership: 'join',
          displayname: 'New',
          third_party_invite: undefined
        },
        '@me:e'
      )
    })
  })

  describe('getMemberDisplayName', () => {
    it('returns rawDisplayName from room member', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getRoom: () => ({
          getMember: (_uid: string) => ({ rawDisplayName: 'Alice', name: 'alice' })
        })
      } as never)
      expect(await ops.getMemberDisplayName('!r', '@alice:e')).toBe('Alice')
    })

    it('returns null when room is missing', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => null } as never)
      expect(await ops.getMemberDisplayName('!r', '@alice:e')).toBeNull()
    })
  })

  describe('setMemberPowerLevel', () => {
    // 回归防护：SDK 真实签名为 setPowerLevel(roomId, userId, powerLevel)。
    // 历史缺陷曾调用不存在的 `setUserPowerLevel` 且把 (roomId, userId) 写反（RoomOperations.ts:497）。
    // 下面的断言同时锁住「方法名」与「实参顺序」——任一处回退都会红。
    it('forwards to client.setPowerLevel with (roomId, userId, powerLevel)', async () => {
      const setPowerLevel = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setPowerLevel } as never)
      await ops.setMemberPowerLevel('!r:e', '@u:e', 50)
      expect(setPowerLevel).toHaveBeenCalledWith('!r:e', '@u:e', 50)
    })

    it('把 roomId 放在第一参、userId 放在第二参（反序即失败）', async () => {
      const captured: unknown[][] = []
      const setPowerLevel = vi.fn((...args: unknown[]) => {
        captured.push(args)
        return Promise.resolve(undefined)
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setPowerLevel } as never)
      await ops.setMemberPowerLevel('!room:e', '@user:e', 50)
      const [first, second] = captured[0] ?? []
      expect(String(first).startsWith('!')).toBe(true)
      expect(String(second).startsWith('@')).toBe(true)
    })
  })

  describe('setMemberAsAdmin', () => {
    it('sets power level to 50', async () => {
      const setPowerLevel = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setPowerLevel } as never)
      await ops.setMemberAsAdmin('!r:e', '@u:e')
      expect(setPowerLevel).toHaveBeenCalledWith('!r:e', '@u:e', 50)
    })
  })

  describe('transferOwnership', () => {
    it('grants target 100 then demotes current user to 0', async () => {
      const calls: unknown[][] = []
      const setPowerLevel = vi.fn((...args: unknown[]) => {
        calls.push(args)
        return Promise.resolve(undefined)
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        setPowerLevel,
        getUserId: () => '@me:e'
      } as never)
      await ops.transferOwnership('!r:e', '@target:e')
      expect(calls).toEqual([
        ['!r:e', '@target:e', 100],
        ['!r:e', '@me:e', 0]
      ])
    })

    it('rejects transferring to self before calling server', async () => {
      const setPowerLevel = vi.fn()
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        setPowerLevel,
        getUserId: () => '@me:e'
      } as never)
      await expect(ops.transferOwnership('!r:e', '@me:e')).rejects.toThrow('不能转让给自己')
      expect(setPowerLevel).not.toHaveBeenCalled()
    })

    it('rolls back target admin when demoting self fails', async () => {
      const setPowerLevel = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('M_FORBIDDEN'))
        .mockResolvedValueOnce(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        setPowerLevel,
        getUserId: () => '@me:e'
      } as never)
      await expect(ops.transferOwnership('!r:e', '@target:e')).rejects.toThrow('M_FORBIDDEN')
      expect(setPowerLevel).toHaveBeenNthCalledWith(3, '!r:e', '@target:e', 50)
    })
  })

  describe('removeMemberAsAdmin', () => {
    it('sets power level to 0', async () => {
      const setPowerLevel = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({ setPowerLevel } as never)
      await ops.removeMemberAsAdmin('!r:e', '@u:e')
      expect(setPowerLevel).toHaveBeenCalledWith('!r:e', '@u:e', 0)
    })
  })

  // R-12: stickyEvents 错误吞没 — 安全风险
  // 注：invite blocklist/allowlist 的错误日志由 SDK InviteBlocklistManager 内部处理
  // （SDK 捕获错误并返回缓存值，记录 warn 日志），前端包装器仅在 SDK 本身抛错时记录。
  describe('R-12: error logging in moderation methods', () => {
    beforeEach(() => {
      logSpy.error.mockClear()
    })

    it('getStickyEvents 错误时记录 error 日志', async () => {
      server.use(
        http.get(`${TEST_BASE_URL}/_matrix/client/v3/rooms/:roomId/sticky_events`, () => {
          return new HttpResponse(null, { status: 500 })
        })
      )
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoomManager: getRoomManagerMock } as never)
      expect(await ops.getStickyEvents('!r')).toEqual({})
      expect(logSpy.error).toHaveBeenCalled()
    })
  })
})
