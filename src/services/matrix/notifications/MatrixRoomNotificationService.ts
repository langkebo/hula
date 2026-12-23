import { NotificationTypeEnum } from '@/enums'
import { matrixHttpClient } from '@/services/matrix/MatrixHttpClient'
import { MatrixRequestDeduper } from '@/services/matrix/MatrixRequestDeduper'
import { PREFIX_VENDOR_V1 } from '@/services/matrix/paths/prefixes'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixPushService } from './MatrixPushService'

const logger = createLogger('MatrixRoomNotification')
const ROOM_NOTIFICATION_SETTINGS_EVENT = 'tjg.room.notification_settings'

/**
 * 契约: GET {PREFIX_VENDOR_V1}/rooms/{room_id}/unread_count
 * 顶层稳定字段 - notification_count, highlight_count
 *
 * 注：该端点是私有扩展，唯一规范位置是 PREFIX_VENDOR_V1（vendor/v1，后端 2026-10-08 从
 * v3 前缀迁走，见 MIXED_MODULE_PRIVATE_ROUTES_PLAN_2026-10-08.md §3 M3）。
 * 找不到会被 404 静默降级为本地计数，故前缀必须显式给。
 */
interface RoomUnreadCountPayload {
  notification_count: number
  highlight_count: number
}

/**
 * 房间级通知设置内容。
 *
 * 用 `type` 而非 `interface`：`setRoomAccountData` 的 content 契约是带索引签名的对象字典，
 * 对象字面量类型具备隐式索引签名而 interface 没有，改用 type 后可直接传值、无需断言。
 */
type RoomNotificationSettings = {
  shield?: boolean
  muteNotification?: NotificationTypeEnum
}

class MatrixRoomNotificationService extends BaseMatrixService {
  private isUnreadCountSupported = true
  private hasLoggedUnreadCountFallback = false
  private hasLoggedUnreadCountForbidden = false

  private getRoomSettings(roomId: string): RoomNotificationSettings {
    const client = this.getClient()
    const room = client.getRoom(roomId)

    if (!room) {
      return {}
    }

    const content = room.getAccountData(ROOM_NOTIFICATION_SETTINGS_EVENT)?.getContent()
    return (content || {}) as RoomNotificationSettings
  }

  private async saveRoomSettings(roomId: string, updates: RoomNotificationSettings): Promise<void> {
    const client = this.getClient()
    const nextSettings: RoomNotificationSettings = {
      ...this.getRoomSettings(roomId),
      ...updates
    }

    await client.setRoomAccountData(roomId, ROOM_NOTIFICATION_SETTINGS_EVENT, nextSettings)
  }

  /**
   * 设置房间的通知类型。
   *
   * 勿扰类型会静音该房间，其余类型取消静音，并写入房间级账号数据。
   */
  async setRoomNotification(roomId: string, type: NotificationTypeEnum): Promise<void> {
    if (type === NotificationTypeEnum.NOT_DISTURB) {
      await matrixPushService.muteRoom(roomId)
    } else {
      await matrixPushService.unmuteRoom(roomId)
    }

    await this.saveRoomSettings(roomId, {
      muteNotification: type
    })

    logger.info('房间通知设置已更新:', roomId, type)
  }

  /**
   * 设置房间的通知屏蔽标记，写入房间级账号数据。
   */
  async setRoomShield(roomId: string, shield: boolean): Promise<void> {
    await this.saveRoomSettings(roomId, { shield })
    logger.info('房间屏蔽状态已更新:', roomId, shield)
  }

  /**
   * 拉取房间最新未读 / 提及计数
   * 契约 GET /_matrix/vendor/v1/rooms/{room_id}/unread_count
   */
  async fetchUnreadCount(roomId: string): Promise<RoomUnreadCountPayload | null> {
    if (!roomId || !this.isUnreadCountSupported) return null

    return MatrixRequestDeduper.dedupe(`room-unread-count:${roomId}`, async () => {
      const path = matrixHttpClient.buildRoomPath(roomId, 'unread_count', PREFIX_VENDOR_V1)

      try {
        const result = await matrixHttpClient.get<Partial<RoomUnreadCountPayload>>(path, {
          logPrefix: 'RoomUnreadCount',
          throwOnError: true,
          quiet: true
        })

        if (!result) return null
        return {
          notification_count: Number(result.notification_count ?? 0) || 0,
          highlight_count: Number(result.highlight_count ?? 0) || 0
        }
      } catch (err: unknown) {
        const httpStatus = (err as { httpStatus?: number })?.httpStatus
        const message = String(err)
        // 如果返回 404 (M_NOT_FOUND 或 类似)，说明服务端不支持该扩展接口
        if (httpStatus === 404 || message.includes('404')) {
          this.isUnreadCountSupported = false
          if (!this.hasLoggedUnreadCountFallback) {
            this.hasLoggedUnreadCountFallback = true
            logger.info(`[MatrixRoomNotification] 服务端不支持 unread_count 接口，已降级为本地计数: ${roomId}`)
          }
        } else if (httpStatus === 403 || message.includes('403') || message.includes('must be a member')) {
          // 会话过期/已退出房间时旧客户端会持续 403；仅首次记 warn，避免刷屏并且不永久降级
          // （重新登录或换客户端后 unread_count 仍可用）。
          if (!this.hasLoggedUnreadCountForbidden) {
            this.hasLoggedUnreadCountForbidden = true
            logger.warn(
              `[MatrixRoomNotification] 无权读取未读计数（可能已不在房间或会话过期），后续同类错误不再重复记录: ${roomId}`
            )
          }
        } else {
          logger.error(`[MatrixRoomNotification] 获取未读计数失败: ${roomId}`, err)
        }
        return null
      }
    })
  }
}

export const matrixRoomNotificationService = new MatrixRoomNotificationService()
