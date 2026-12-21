/**
 * Beacon 服务 (MSC3489)
 * 位置信标功能
 */

import { BEACON_DEFAULT_TIMEOUT_MS } from '@/common/constants'
import { createLogger } from '@/utils/Logger'
import { buildGeoUri, parseGeoUri } from '@/utils/location'
import { matrixClientService } from '../MatrixClientService'
import type { MBeaconEventContent } from '../sdk'
import { ContentHelpers, Direction, M_BEACON } from '../sdk'

const logger = createLogger('MatrixBeaconService')

interface BeaconInfo {
  event_id: string
  room_id: string
  user_id: string
  description?: string | undefined
  timeout?: number | undefined
  is_live: boolean
  last_updated: number
}

export interface BeaconLocationHistoryPage {
  locations: BeaconLocation[]
  nextBatch?: string
}

export interface BeaconLocation {
  event_id: string
  beacon_info_id: string
  timestamp: number
  latitude: number
  longitude: number
  uncertainty?: number | undefined
  altitude?: number | undefined
  speed?: number | undefined
  bearing?: number | undefined
}

interface CreateBeaconParams {
  roomId: string
  description?: string
  timeout?: number
}

interface UpdateBeaconLocationParams {
  roomId: string
  beaconInfoEventId: string
  latitude: number
  longitude: number
  uncertainty?: number
  altitude?: number
  speed?: number
  bearing?: number
}

class MatrixBeaconService {
  private getClient() {
    const client = matrixClientService.getClient()
    if (!client) {
      logger.warn('Matrix client not initialized, beacon service unavailable.')
      return null
    }
    return client
  }

  /**
   * 创建信标 (发送 m.beacon_info state event，符合 MSC3489 规范)
   * 迁移 2026-08-11: 从 client.sendEvent (timeline event) 改为 SDK BeaconManager.createLiveBeacon (state event)
   */
  async createBeacon(params: CreateBeaconParams): Promise<BeaconInfo> {
    const { roomId, description, timeout = BEACON_DEFAULT_TIMEOUT_MS } = params
    const client = this.getClient()
    if (!client) throw new Error('Matrix client not initialized')

    // SDK BeaconManager.createLiveBeacon 内部调用 sendStateEvent，
    // 使用 M_BEACON_INFO 类型 + state_key = userId，符合 MSC3489 规范。
    // 前端之前用 sendEvent (timeline event) 不符合规范。
    const beaconInfoContent = {
      description,
      timeout,
      live: true,
      'm.ts': Date.now(),
      'm.asset': { type: 'm.self' }
    } as Parameters<ReturnType<typeof client.getBeaconManager>['createLiveBeacon']>[1]

    const response = await client.getBeaconManager().createLiveBeacon(roomId, beaconInfoContent)
    if (!response) {
      throw new Error('Failed to send beacon event')
    }

    const userId = client.getUserId()
    if (!userId) {
      throw new Error('User not logged in')
    }

    return {
      event_id: response.event_id,
      room_id: roomId,
      user_id: userId,
      description,
      timeout,
      is_live: true,
      last_updated: Date.now()
    }
  }

  /**
   * 获取信标信息
   */
  async getBeaconInfo(roomId: string, eventId: string): Promise<BeaconInfo | null> {
    try {
      const client = this.getClient()
      if (!client) return null
      // SDK 真实方法名是 `fetchRoomEvent(roomId, eventId): Promise<Partial<IEvent>>`
      // —— 返回的是**普通事件对象**（不是 MatrixEvent），故读 `.content` 而非 `.getContent()`。
      const event = await client.fetchRoomEvent(roomId, eventId)
      const content = event.content as { description?: string; timeout?: number; live?: boolean }

      if (content.timeout === undefined) return null

      return {
        event_id: eventId,
        room_id: roomId,
        // `fetchRoomEvent` 返回的是原始事件对象（Partial<IEvent>），不是 MatrixEvent：
        // `sender` 直接就是 user_id 字符串，时间戳字段是 `origin_server_ts`。
        // （旧代码写的是 MatrixEvent 的 `getSender().userId` / `getTs()`，因为幻影声明成 MatrixEvent 才编译通过。）
        user_id: event.sender || '',
        description: content.description,
        timeout: content.timeout,
        is_live: content.live ?? false,
        last_updated: event.origin_server_ts || Date.now()
      }
    } catch (err) {
      logger.warn('getBeaconInfo failed:', err)
      return null
    }
  }

  /**
   * 获取房间内所有活跃信标
   * 迁移 2026-08-16: 从 client.search 裸调改为 BeaconManager.getBeaconsForRoom 本地读取，
   * 不再发 /search 请求。isLive 由 SDK 按 beacon_info live 标记 + timeout 时效窗口计算。
   */
  async getActiveBeacons(roomId: string): Promise<BeaconInfo[]> {
    try {
      const client = this.getClient()
      if (!client) return []
      const userId = client.getUserId()
      const beacons = client.getBeaconManager().getBeaconsForRoom(roomId)

      // 仅恢复属于当前用户的信标（Blocker 2：正确性级），避免把他人 beacon
      // 写入本地 map、开启共享态并排定时器。
      return beacons
        .filter((beacon) => beacon.isLive && beacon.beaconInfoOwner === userId)
        .map((beacon) => ({
          event_id: beacon.beaconInfoId,
          room_id: roomId,
          user_id: beacon.beaconInfoOwner,
          description: beacon.beaconInfo.description,
          timeout: beacon.beaconInfo.timeout,
          is_live: beacon.isLive,
          last_updated: beacon.beaconInfo.timestamp ?? Date.now()
        }))
    } catch (err) {
      logger.warn('getActiveBeacons failed:', err)
      return []
    }
  }

  /**
   * 获取信标的最新位置 URI（接收端「查看实时位置」聚合展示用）
   *
   * beacon_info content 不含 m.location，因此 `BeaconBody.uri` 恒为 undefined，
   * 点击「查看位置」会报「无法获取位置信息」。这里从 SDK
   * `Room.currentState.beacons`（B1 修复后已正确聚合 m.beacon 位置）按
   * beacon_info 事件 ID 找到对应 beacon，返回 `latestLocationState.uri` 兜底。
   */
  getBeaconLatestUri(roomId: string, beaconInfoEventId: string): string | undefined {
    try {
      const client = this.getClient()
      if (!client) return undefined
      const room = client.getRoom(roomId)
      if (!room?.currentState?.beacons) return undefined

      for (const beacon of room.currentState.beacons.values()) {
        if (beacon.beaconInfoId === beaconInfoEventId) {
          return beacon.latestLocationState?.uri
        }
      }
      return undefined
    } catch (err) {
      logger.warn('getBeaconLatestUri failed:', err)
      return undefined
    }
  }

  /**
   * 更新信标位置 (发送 m.beacon 事件)
   */
  async updateBeaconLocation(params: UpdateBeaconLocationParams): Promise<BeaconLocation> {
    const { roomId, beaconInfoEventId, latitude, longitude, uncertainty, altitude, speed, bearing } = params
    const client = this.getClient()
    if (!client) throw new Error('Matrix client not initialized')

    // SDK sendBeaconLocation 只接受 geo URI + 时间戳；按 RFC 5870 把精度/海拔编码进 URI
    // （MSC3489 的 geo URI 可携带 `;u=` / `;alt=`）。速度/方向不在 geo URI 参数内，保持原样。
    const geoUri = buildGeoUri({ latitude, longitude, uncertainty, altitude })
    const timestamp = Date.now()
    const response = await client.getBeaconManager().sendBeaconLocation(roomId, beaconInfoEventId, geoUri, timestamp)
    if (!response) {
      throw new Error('Failed to send beacon location event')
    }

    return {
      event_id: response.event_id,
      beacon_info_id: beaconInfoEventId,
      timestamp,
      latitude,
      longitude,
      uncertainty,
      altitude,
      speed,
      bearing
    }
  }

  /**
   * 获取信标位置历史分页
   *
   * SDK Beacon 模型只跟踪最新位置，历史位置事件通过 EventManager 的
   * `/messages` 请求按类型筛选拉取；`end` 作为下一页游标继续向更早翻页。
   * 失败时向上抛出，由调用方区分“空轨迹”与“加载失败”。
   */
  async getBeaconLocationHistoryPage(
    roomId: string,
    beaconInfoEventId: string,
    options: { from?: string; limit?: number } = {}
  ): Promise<BeaconLocationHistoryPage> {
    const client = this.getClient()
    if (!client) throw new Error('Matrix client not initialized')

    try {
      const result = await client
        .getEventManager()
        .createMessagesRequest(roomId, options.from ?? null, options.limit ?? 50, Direction.Backward, {
          types: M_BEACON.names
        })

      const locations: BeaconLocation[] = []
      const chunk = result?.chunk ?? []
      for (const event of chunk) {
        const content = event.content
        const relatesTo = (content['m.relates_to'] as { event_id?: string } | undefined)?.event_id
        if (relatesTo && relatesTo !== beaconInfoEventId) continue

        const parsed = ContentHelpers.parseBeaconContent(content as MBeaconEventContent)
        const geo = parseGeoUri(parsed.uri)
        if (!geo) continue

        locations.push({
          event_id: event.event_id,
          beacon_info_id: beaconInfoEventId,
          timestamp: parsed.timestamp || event.origin_server_ts || Date.now(),
          latitude: geo.latitude,
          longitude: geo.longitude,
          uncertainty: geo.uncertainty,
          altitude: geo.altitude
        })
      }

      const sorted = locations.sort((a, b) => a.timestamp - b.timestamp)
      return {
        locations: sorted,
        ...(result?.end ? { nextBatch: result.end } : {})
      }
    } catch (err) {
      logger.warn('getBeaconLocationHistoryPage failed:', err)
      throw err
    }
  }

  /**
   * 获取信标位置历史（单页）
   */
  async getBeaconLocationHistory(
    roomId: string,
    beaconInfoEventId: string,
    limit: number = 50
  ): Promise<BeaconLocation[]> {
    const page = await this.getBeaconLocationHistoryPage(roomId, beaconInfoEventId, { limit })
    return page.locations
  }

  /**
   * 停止信标
   */
  async stopBeacon(roomId: string, beaconInfoEventId: string): Promise<boolean> {
    try {
      const client = this.getClient()
      if (!client) return false

      // 读取现有 beacon_info 以保留 timeout/description
      const event = await client.fetchRoomEvent(roomId, beaconInfoEventId)
      const content = event.content as { description?: string; timeout?: number }

      // SDK BeaconManager.stopBeaconSharing 发送 live:false 的 m.beacon_info state event
      await client.getBeaconManager().stopBeaconSharing(roomId, content.timeout ?? 3600000, content.description)

      return true
    } catch (err) {
      logger.warn('stopBeacon failed:', err)
      return false
    }
  }

  /**
   * 删除信标
   */
  async deleteBeacon(roomId: string, eventId: string): Promise<boolean> {
    try {
      const client = this.getClient()
      if (!client) return false
      await client.redactEvent(roomId, eventId, undefined, { reason: 'Beacon deleted' })
      return true
    } catch (err) {
      logger.warn('deleteBeacon failed:', err)
      return false
    }
  }
}

export const matrixBeaconService = new MatrixBeaconService()
