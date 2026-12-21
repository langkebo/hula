/**
 * MatrixBeaconService 单元测试
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import { Direction } from '@/services/matrix/sdk'

// 局部结构类型（mock 断言用）：不直接 import matrix-js-sdk，避免 sdk-boundary 门禁违规
type MockBeacon = {
  beaconInfoId: string
  latestLocationState?: { uri?: string }
}

type MockClient = {
  getBeaconManager(): {
    getBeaconsForRoom(roomId: string): unknown[]
    setLiveBeacon(roomId: string, content: unknown): Promise<unknown>
    sendBeaconLocation(roomId: string, beaconInfoEventId: string, geoUri: string, timestamp?: number): Promise<unknown>
    stopBeaconSharing(roomId: string, timeout?: number, description?: string): Promise<unknown>
  }
  getUserId(): string
  getEventManager(): { createMessagesRequest: (...args: unknown[]) => Promise<unknown> }
  search: (...args: unknown[]) => Promise<unknown>
  sendEvent: (...args: unknown[]) => Promise<{ event_id: string }>
  getRoomEvent: (roomId: string, eventId: string) => Promise<{ getContent(): unknown }>
  getRoom(roomId: string): { currentState?: { beacons?: Map<string, MockBeacon> } } | null
}

// 通过真实 getClient 的返回类型对齐注入，避免测试内 import matrix-js-sdk
function mockGetClient(client: MockClient): void {
  vi.mocked(matrixClientService.getClient).mockReturnValue(
    client as unknown as NonNullable<ReturnType<typeof matrixClientService.getClient>>
  )
}

vi.mock('@/services/matrix/MatrixClientService')

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

describe('MatrixBeaconService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('createBeacon', () => {
    it('should throw when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(
        matrixBeaconService.createBeacon({
          roomId: '!room:id',
          description: 'Test beacon'
        })
      ).rejects.toThrow('Matrix client not initialized')
    })
  })

  describe('getBeaconInfo', () => {
    it('should return null when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const result = await matrixBeaconService.getBeaconInfo('!room:id', '$event:id')

      expect(result).toBeNull()
    })

    it('should read top-level description/timeout/live (not nested beacon_info)', async () => {
      const fetchRoomEvent = vi.fn().mockResolvedValue({
        sender: '@alice:example.com',
        origin_server_ts: 1700000000000,
        content: { description: 'Alice beacon', timeout: 3600000, live: true }
      })
      const mockClient = { fetchRoomEvent } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.getBeaconInfo('!room:id', '$beacon_info_1')

      expect(result).toEqual({
        event_id: '$beacon_info_1',
        room_id: '!room:id',
        user_id: '@alice:example.com',
        description: 'Alice beacon',
        timeout: 3600000,
        is_live: true,
        last_updated: 1700000000000
      })
    })
  })

  describe('getActiveBeacons', () => {
    it('should return empty array when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const result = await matrixBeaconService.getActiveBeacons('!room:id')

      expect(result).toEqual([])
    })

    it('should read live beacons via BeaconManager.getBeaconsForRoom without calling client.search', async () => {
      const getBeaconsForRoom = vi.fn().mockReturnValue([
        {
          isLive: true,
          beaconInfoId: '$beacon_info_1',
          beaconInfoOwner: '@alice:example.com',
          beaconInfo: { description: 'Alice beacon', timeout: 3600000, timestamp: 1700000000000 }
        },
        {
          isLive: false,
          beaconInfoId: '$beacon_info_2',
          beaconInfoOwner: '@bob:example.com',
          beaconInfo: { description: 'Bob beacon', timeout: 3600000, timestamp: 1700000001000 }
        }
      ])
      const search = vi.fn()
      const mockClient = {
        getBeaconManager: vi.fn(() => ({ getBeaconsForRoom })),
        getUserId: () => '@alice:example.com',
        search
      } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.getActiveBeacons('!room:id')

      expect(mockClient.getBeaconManager).toHaveBeenCalled()
      expect(getBeaconsForRoom).toHaveBeenCalledWith('!room:id')
      expect(search).not.toHaveBeenCalled()
      // 只返回 live 的信标，字段完整映射
      expect(result).toEqual([
        {
          event_id: '$beacon_info_1',
          room_id: '!room:id',
          user_id: '@alice:example.com',
          description: 'Alice beacon',
          timeout: 3600000,
          is_live: true,
          last_updated: 1700000000000
        }
      ])
    })

    it('should only return live beacons owned by the current user (Blocker 2)', async () => {
      const getBeaconsForRoom = vi.fn().mockReturnValue([
        {
          isLive: true,
          beaconInfoId: '$beacon_info_1',
          beaconInfoOwner: '@alice:example.com',
          beaconInfo: { description: 'Alice beacon', timeout: 3600000, timestamp: 1700000000000 }
        },
        {
          isLive: true,
          beaconInfoId: '$beacon_info_2',
          beaconInfoOwner: '@bob:example.com',
          beaconInfo: { description: 'Bob beacon', timeout: 3600000, timestamp: 1700000001000 }
        }
      ])
      const search = vi.fn()
      const mockClient = {
        getBeaconManager: vi.fn(() => ({ getBeaconsForRoom })),
        getUserId: () => '@alice:example.com',
        search
      } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.getActiveBeacons('!room:id')

      expect(result).toEqual([
        {
          event_id: '$beacon_info_1',
          room_id: '!room:id',
          user_id: '@alice:example.com',
          description: 'Alice beacon',
          timeout: 3600000,
          is_live: true,
          last_updated: 1700000000000
        }
      ])
    })

    it('should return empty array when BeaconManager has no live beacons for the room', async () => {
      const getBeaconsForRoom = vi.fn().mockReturnValue([
        {
          isLive: false,
          beaconInfoId: '$beacon_info_2',
          beaconInfoOwner: '@bob:example.com',
          beaconInfo: { timeout: 3600000 }
        }
      ])
      const search = vi.fn()
      const mockClient = {
        getBeaconManager: vi.fn(() => ({ getBeaconsForRoom })),
        getUserId: () => '@alice:example.com',
        search
      } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.getActiveBeacons('!room:id')

      expect(result).toEqual([])
      expect(search).not.toHaveBeenCalled()
    })
  })

  describe('getBeaconLatestUri', () => {
    it('should return undefined when client is not initialized', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      expect(matrixBeaconService.getBeaconLatestUri('!room:id', '$beacon_info_1')).toBeUndefined()
    })

    it('should return undefined when the room is not found', () => {
      const getRoom = vi.fn().mockReturnValue(null)
      const mockClient = { getRoom } as unknown as MockClient
      mockGetClient(mockClient)

      expect(matrixBeaconService.getBeaconLatestUri('!room:id', '$beacon_info_1')).toBeUndefined()
      expect(getRoom).toHaveBeenCalledWith('!room:id')
    })

    it('should return the latest location uri of the matching beacon info event', () => {
      const getRoom = vi.fn().mockReturnValue({
        currentState: {
          beacons: new Map<string, MockBeacon>([
            ['!room:id_@alice', { beaconInfoId: '$beacon_info_1', latestLocationState: { uri: 'geo:39.9,116.3' } }],
            ['!room:id_@bob', { beaconInfoId: '$beacon_info_2', latestLocationState: { uri: 'geo:31.2,121.5' } }]
          ])
        }
      })
      const mockClient = { getRoom } as unknown as MockClient
      mockGetClient(mockClient)

      expect(matrixBeaconService.getBeaconLatestUri('!room:id', '$beacon_info_2')).toBe('geo:31.2,121.5')
    })

    it('should return undefined when the beacon has no latest location state', () => {
      const getRoom = vi.fn().mockReturnValue({
        currentState: {
          beacons: new Map<string, MockBeacon>([['!room:id_@alice', { beaconInfoId: '$beacon_info_1' }]])
        }
      })
      const mockClient = { getRoom } as unknown as MockClient
      mockGetClient(mockClient)

      expect(matrixBeaconService.getBeaconLatestUri('!room:id', '$beacon_info_1')).toBeUndefined()
    })

    it('should return undefined when no beacon matches the info event id', () => {
      const getRoom = vi.fn().mockReturnValue({
        currentState: {
          beacons: new Map<string, MockBeacon>([
            ['!room:id_@alice', { beaconInfoId: '$beacon_info_1', latestLocationState: { uri: 'geo:39.9,116.3' } }]
          ])
        }
      })
      const mockClient = { getRoom } as unknown as MockClient
      mockGetClient(mockClient)

      expect(matrixBeaconService.getBeaconLatestUri('!room:id', '$beacon_info_missing')).toBeUndefined()
    })

    it('should return undefined when getRoom throws', () => {
      const getRoom = vi.fn().mockImplementation(() => {
        throw new Error('room unavailable')
      })
      const mockClient = { getRoom } as unknown as MockClient
      mockGetClient(mockClient)

      expect(matrixBeaconService.getBeaconLatestUri('!room:id', '$beacon_info_1')).toBeUndefined()
    })
  })

  describe('updateBeaconLocation', () => {
    it('should throw when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(
        matrixBeaconService.updateBeaconLocation({
          roomId: '!room:id',
          beaconInfoEventId: '$event:id',
          latitude: 39.9042,
          longitude: 116.4074
        })
      ).rejects.toThrow('Matrix client not initialized')
    })

    it('should send an M_BEACON event with the standard makeBeaconContent shape', async () => {
      const sendBeaconLocation = vi.fn().mockResolvedValue({ event_id: '$beacon_loc_1' })
      const getBeaconManager = vi.fn(() => ({ sendBeaconLocation }))
      const mockClient = { getBeaconManager } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.updateBeaconLocation({
        roomId: '!room:id',
        beaconInfoEventId: '$beacon_info_1',
        latitude: 39.9042,
        longitude: 116.4074,
        uncertainty: 10
      })

      expect(sendBeaconLocation).toHaveBeenCalledTimes(1)
      expect(sendBeaconLocation).toHaveBeenCalledWith(
        '!room:id',
        '$beacon_info_1',
        'geo:39.9042,116.4074;u=10',
        expect.any(Number)
      )
      expect(result.event_id).toBe('$beacon_loc_1')
      expect(result.beacon_info_id).toBe('$beacon_info_1')
    })

    it('should encode altitude in the geo URI and report timestamp sent to SDK', async () => {
      const sendBeaconLocation = vi.fn().mockResolvedValue({ event_id: '$beacon_loc_2' })
      const getBeaconManager = vi.fn(() => ({ sendBeaconLocation }))
      const mockClient = { getBeaconManager } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.updateBeaconLocation({
        roomId: '!room:id',
        beaconInfoEventId: '$beacon_info_1',
        latitude: 39.9042,
        longitude: 116.4074,
        uncertainty: 8,
        altitude: 52.5
      })

      const sentTimestamp = sendBeaconLocation.mock.calls[0][3]
      expect(sendBeaconLocation).toHaveBeenCalledWith(
        '!room:id',
        '$beacon_info_1',
        'geo:39.9042,116.4074;u=8;alt=52.5',
        sentTimestamp
      )
      expect(result.timestamp).toBe(sentTimestamp)
      expect(result.altitude).toBe(52.5)
    })
  })

  describe('getBeaconLocationHistory', () => {
    it('should reject when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      await expect(matrixBeaconService.getBeaconLocationHistory('!room:id', '$event:id')).rejects.toThrow(
        'Matrix client not initialized'
      )
    })

    it('should load history via EventManager createMessagesRequest with beacon types', async () => {
      const createMessagesRequest = vi.fn().mockResolvedValue({
        chunk: [
          {
            event_id: '$beacon_loc_1',
            origin_server_ts: 1700000002000,
            content: {
              'org.matrix.msc3488.location': { uri: 'geo:39.9042,116.4074' },
              'org.matrix.msc3488.ts': 1700000001500,
              'm.relates_to': { rel_type: 'm.reference', event_id: '$event:id' }
            }
          }
        ],
        end: 'next_batch_token'
      })
      const mockClient = { getEventManager: () => ({ createMessagesRequest }) } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.getBeaconLocationHistory('!room:id', '$event:id')

      expect(createMessagesRequest).toHaveBeenCalledWith('!room:id', null, 50, Direction.Backward, {
        types: ['org.matrix.msc3672.beacon', 'm.beacon']
      })
      expect(result).toEqual([
        {
          event_id: '$beacon_loc_1',
          beacon_info_id: '$event:id',
          timestamp: 1700000001500,
          latitude: 39.9042,
          longitude: 116.4074
        }
      ])
    })

    it('should parse uncertainty/altitude from geo URI and skip other beacons', async () => {
      const createMessagesRequest = vi.fn().mockResolvedValue({
        chunk: [
          {
            event_id: '$beacon_loc_1',
            origin_server_ts: 1700000002000,
            content: {
              'org.matrix.msc3488.location': { uri: 'geo:39.9042,116.4074;u=10;alt=52.5' },
              'org.matrix.msc3488.ts': 1700000001500,
              'm.relates_to': { rel_type: 'm.reference', event_id: '$event:id' }
            }
          },
          {
            event_id: '$beacon_loc_other',
            origin_server_ts: 1700000002500,
            content: {
              'org.matrix.msc3488.location': { uri: 'geo:31,121' },
              'm.relates_to': { rel_type: 'm.reference', event_id: '$other_beacon' }
            }
          }
        ]
      })
      mockGetClient({ getEventManager: () => ({ createMessagesRequest }) } as unknown as MockClient)

      const result = await matrixBeaconService.getBeaconLocationHistory('!room:id', '$event:id')

      expect(result).toEqual([
        {
          event_id: '$beacon_loc_1',
          beacon_info_id: '$event:id',
          timestamp: 1700000001500,
          latitude: 39.9042,
          longitude: 116.4074,
          uncertainty: 10,
          altitude: 52.5
        }
      ])
    })

    it('should expose nextBatch and pass from cursor when loading a page', async () => {
      const createMessagesRequest = vi.fn().mockResolvedValue({
        chunk: [],
        end: 'older_cursor'
      })
      mockGetClient({ getEventManager: () => ({ createMessagesRequest }) } as unknown as MockClient)

      const page = await matrixBeaconService.getBeaconLocationHistoryPage('!room:id', '$event:id', {
        from: 'cursor_1',
        limit: 20
      })

      expect(createMessagesRequest).toHaveBeenCalledWith('!room:id', 'cursor_1', 20, Direction.Backward, {
        types: ['org.matrix.msc3672.beacon', 'm.beacon']
      })
      expect(page).toEqual({ locations: [], nextBatch: 'older_cursor' })
    })

    it('should reject when messages request fails', async () => {
      const createMessagesRequest = vi.fn().mockRejectedValue(new Error('network failed'))
      mockGetClient({ getEventManager: () => ({ createMessagesRequest }) } as unknown as MockClient)

      await expect(matrixBeaconService.getBeaconLocationHistory('!room:id', '$event:id')).rejects.toThrow(
        'network failed'
      )
    })
  })

  describe('stopBeacon', () => {
    it('should return false when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const result = await matrixBeaconService.stopBeacon('!room:id', '$beacon_info_1')

      expect(result).toBe(false)
    })

    it('should stop beacon via BeaconManager.stopBeaconSharing with a live:false state event', async () => {
      const fetchRoomEvent = vi.fn().mockResolvedValue({
        content: { timeout: 3600000, description: 'Test beacon' }
      })
      const stopBeaconSharing = vi.fn().mockResolvedValue({ event_id: '$beacon_info_stopped' })
      const getBeaconManager = vi.fn(() => ({ stopBeaconSharing }))
      const mockClient = { fetchRoomEvent, getBeaconManager } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.stopBeacon('!room:id', '$beacon_info_1')

      expect(result).toBe(true)
      expect(fetchRoomEvent).toHaveBeenCalledWith('!room:id', '$beacon_info_1')
      expect(getBeaconManager).toHaveBeenCalled()
      expect(stopBeaconSharing).toHaveBeenCalledWith('!room:id', 3600000, 'Test beacon')
    })

    it('should default timeout to 3600000 when beacon_info content omits timeout', async () => {
      const fetchRoomEvent = vi.fn().mockResolvedValue({
        content: { description: 'Test beacon' }
      })
      const stopBeaconSharing = vi.fn().mockResolvedValue({ event_id: '$beacon_info_stopped' })
      const getBeaconManager = vi.fn(() => ({ stopBeaconSharing }))
      const mockClient = { fetchRoomEvent, getBeaconManager } as unknown as MockClient
      mockGetClient(mockClient)

      const result = await matrixBeaconService.stopBeacon('!room:id', '$beacon_info_1')

      expect(result).toBe(true)
      expect(stopBeaconSharing).toHaveBeenCalledWith('!room:id', 3600000, 'Test beacon')
    })
  })
})
