import type { IContent } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { matrixCryptoService } from '../crypto/MatrixCryptoService'
import { matrixClientService } from '../MatrixClientService'
import { BURN_READ_TO_DEVICE_EVENT, type BurnReadToDeviceContent } from './burnReadSignal'

const logger = createLogger('BurnAfterRead')

/**
 * 焚毁开关的作用域（后端 `scope` 字段）。
 * - `room`：开关是**房间级**的，任一成员改动对全体生效（当前后端语义）；
 * - `per_user`：仅本人生效（旧语义 / 后端未返回 scope 时的兜底）。
 */
export type BurnScope = 'room' | 'per_user'

export interface BurnSettings {
  enabled: boolean
  burnAfterMs: number
  scope: BurnScope
}

export interface BurnStats {
  totalBurned: number
  totalPending: number
  roomsWithBurnEnabled: number
}

export interface BurnPendingEvent {
  eventId: string
  createdAt: number
  deleteAt: number
  /** 是否已被 sweep 处理（已焚毁 / 已取消 / 死信）。 */
  isProcessed: boolean
  /** 是否进入死信队列（重试耗尽）。 */
  isDeadLetter: boolean
  /** 登记行终态；`null` = 登记行缺失（历史行）。 */
  state: BurnPendingState
  /** 仍可取消：未处理、非死信、且不在终态。 */
  cancellable: boolean
}

export type BurnPendingState = 'sent' | 'pending' | 'redacting' | 'redacted' | 'media_purged' | 'cancelled' | null

/** 已进入终态、不可再取消的登记行状态。 */
const TERMINAL_BURN_STATES = new Set(['redacting', 'redacted', 'media_purged', 'cancelled'])

/** 全量拉取后的条目上限；超过按失败处理，避免异常数据集拖垮 UI。 */
export const MAX_PENDING_BURN_EVENTS = 10_000

export interface BurnMessageResponse {
  eventId: string
  expiresIn: number
  expiresAt: number
}

/** `markBurnRead` 的结果：是否登记成功 + 服务端给出的绝对焚毁时间。 */
export interface BurnReadResult {
  success: boolean
  /** 服务端计算的绝对焚毁时间（ms）；0 表示服务端未给出。 */
  deleteAt: number
}

/** Task 8 约定的 SDK `track` 入参。 */
export interface TrackBurnMessageInput {
  eventId: string
  ttlMs: number
  media?: Array<{ url: string; thumbnailUrl?: string }>
}

class MatrixBurnAfterReadService {
  private getManager() {
    const client = matrixClientService.getClient()
    if (!client) {
      logger.warn('[BurnAfterRead] Matrix client not initialized, manager unavailable.')
      return null
    }
    return client.getBurnAfterReadManager()
  }

  /**
   * 为房间启用阅后即焚（可指定时长）；未初始化或失败时返回 null。
   */
  async enableBurn(roomId: string, burnAfterMs?: number, throwOnError = false): Promise<BurnSettings | null> {
    try {
      const manager = this.getManager()
      if (!manager) return null

      const settings = await manager.enableBurn(roomId, burnAfterMs)
      logger.info(`阅后即焚已启用: roomId=${roomId}, burnAfterMs=${settings.burn_after_ms}`)
      return {
        enabled: settings.enabled,
        burnAfterMs: settings.burn_after_ms,
        scope: settings.scope ?? 'per_user'
      }
    } catch (error) {
      logger.error(`启用阅后即焚失败: ${error}`)
      if (throwOnError) throw error
      return null
    }
  }

  /**
   * 关闭房间的阅后即焚。
   */
  async disableBurn(roomId: string, throwOnError = false): Promise<BurnSettings | null> {
    try {
      const manager = this.getManager()
      if (!manager) return null
      const settings = await manager.disableBurn(roomId)
      logger.info(`阅后即焚已禁用: roomId=${roomId}`)
      return {
        enabled: settings.enabled,
        burnAfterMs: settings.burn_after_ms,
        scope: settings.scope ?? 'per_user'
      }
    } catch (error) {
      logger.error(`禁用阅后即焚失败: ${error}`)
      if (throwOnError) throw error
      return null
    }
  }

  /**
   * 读取房间的焚毁设置（是否启用、时长）。
   */
  async getBurnSettings(
    roomId: string,
    throwOnError = false,
    opts: { forceRefresh?: boolean } = {}
  ): Promise<BurnSettings | null> {
    try {
      const manager = this.getManager()
      if (!manager) return null
      // SDK 会缓存房间级设置；房间级开关可能被**其他成员**改掉，需要时必须显式绕过缓存
      const settings = opts.forceRefresh
        ? await manager.getBurnSettings(roomId, { forceRefresh: true })
        : await manager.getBurnSettings(roomId)
      return {
        enabled: settings.enabled,
        burnAfterMs: settings.burn_after_ms,
        scope: settings.scope ?? 'per_user'
      }
    } catch (error) {
      logger.error(`获取阅后即焚设置失败: ${error}`)
      if (throwOnError) throw error
      return null
    }
  }

  /**
   * 判断房间是否启用焚毁；与 `getBurnSettings` 同源，但只返回开关。
   */
  async isBurnEnabled(roomId: string, throwOnError = false, forceRefresh = false): Promise<boolean> {
    try {
      const manager = this.getManager()
      if (!manager) return false
      return forceRefresh ? await manager.isBurnEnabled(roomId, true) : await manager.isBurnEnabled(roomId)
    } catch (error) {
      // FT-131-A: 安全特性不能静默吞错，必须记录日志以便排查鉴权失败/服务异常
      logger.error(`检查阅后即焚状态失败 (isBurnEnabled): roomId=${roomId}, error=${error}`)
      if (throwOnError) throw error
      return false
    }
  }

  /**
   * 列出待焚毁消息及其到期时间。
   *
   * SDK 的 `getPendingBurns` 已沿 `next_batch` 自动翻页，并对重复游标抛错
   * （安装产物 pin >= c17c8605）；服务层不再自写分页循环，只做结果映射与条目上限兜底。
   */
  async getPendingBurns(roomId: string, throwOnError = false): Promise<BurnPendingEvent[]> {
    try {
      const manager = this.getManager()
      if (!manager) return []
      const events = await manager.getPendingBurns(roomId)
      if (events.length > MAX_PENDING_BURN_EVENTS) {
        throw new Error(`[BurnAfterRead] 待焚毁消息超过最大条数 ${MAX_PENDING_BURN_EVENTS}，已中止拉取`)
      }
      return events.map((e) => {
        const state = (e.state ?? null) as BurnPendingState
        const isProcessed = Boolean(e.is_processed)
        const isDeadLetter = Boolean(e.is_dead_letter)
        return {
          eventId: e.event_id,
          createdAt: e.created_at,
          deleteAt: e.delete_ts,
          isProcessed,
          isDeadLetter,
          state,
          cancellable: !isProcessed && !isDeadLetter && !TERMINAL_BURN_STATES.has(state ?? '')
        }
      })
    } catch (error) {
      logger.error(`获取待焚毁消息失败: ${error}`)
      if (throwOnError) throw error
      return []
    }
  }

  /**
   * 把消息标记为已读，触发倒计时，并返回服务端给出的绝对焚毁时间。
   */
  async markBurnRead(roomId: string, eventId: string, throwOnError = false): Promise<BurnReadResult> {
    try {
      const manager = this.getManager()
      if (!manager) return { success: false, deleteAt: 0 }
      const result = await manager.markBurnRead(roomId, eventId)
      const deleteTs = result.delete_ts
      const hasDeleteTs = typeof deleteTs === 'number' && Number.isFinite(deleteTs) && deleteTs > 0
      // S18：旧后端漏字段时 SDK 会用 `success ?? true` 归一化，不能据此判定焚毁成功
      if (result.success && !hasDeleteTs) {
        logger.warn(`[BurnAfterRead] markBurnRead 返回成功但缺少 delete_ts，按失败处理: eventId=${eventId}`)
        return { success: false, deleteAt: 0 }
      }
      logger.info(`消息已标记已读，触发焚毁: eventId=${eventId}`)
      return { success: result.success, deleteAt: hasDeleteTs ? deleteTs : 0 }
    } catch (error) {
      logger.error(`标记已读失败: ${error}`)
      if (throwOnError) throw error
      return { success: false, deleteAt: 0 }
    }
  }

  /**
   * 发送成功后向服务端登记「该消息在何时焚毁」。
   *
   * 依赖 SDK 的 `trackBurnMessage`；失败只记录日志并返回 false，
   * 不阻断发送、也不伪造登记成功。
   */
  async trackBurn(roomId: string, input: TrackBurnMessageInput): Promise<boolean> {
    try {
      const manager = this.getManager()
      if (!manager) return false
      const result = await manager.trackBurnMessage(roomId, {
        event_id: input.eventId,
        ttl_ms: input.ttlMs,
        ...(input.media && input.media.length > 0
          ? {
              media: input.media.map((m) =>
                m.thumbnailUrl ? { url: m.url, thumbnail_url: m.thumbnailUrl } : { url: m.url }
              )
            }
          : {})
      })
      const tracked = Boolean(result?.tracked)
      logger.info(`焚毁登记已提交: eventId=${input.eventId}, ttlMs=${input.ttlMs}, tracked=${tracked}`)
      return tracked
    } catch (error) {
      logger.warn(`登记焚毁消息失败（不阻断发送）: ${error}`)
      return false
    }
  }

  /**
   * 定向告知原消息发送者「我方已读该焚毁消息」。
   *
   * 接收方关闭「发送已读回执」时不会补发 `m.read`，发送端就收不到任何跨端阅读信号；
   * 这里改发 to-device 事件，只投递给消息发送者的全部设备，不向房间其他成员泄露
   * 阅读状态。事件类型与接收侧 `MatrixEventRouter` 保持同一约定。
   *
   * @returns 发送请求是否被服务端确认；找不到目标事件/发送者时返回 false。
   */
  async notifyBurnReadToSender(roomId: string, eventId: string, throwOnError = false): Promise<boolean> {
    try {
      const client = matrixClientService.getClient()
      if (!client) return false

      const target = client.getRoom(roomId)?.findEventById(eventId)
      const senderId = target?.getSender()
      if (!senderId) {
        logger.warn(`焚毁已读定向信号缺少发送者，跳过: eventId=${eventId}`)
        return false
      }
      // 自己的消息不需要通知自己（防御性判断）
      if (client.getUserId() === senderId) return false

      const content: BurnReadToDeviceContent & IContent = {
        room_id: roomId,
        event_id: eventId,
        read_ts: Date.now()
      }
      // 不能发往 '*'：synapse-rust 的 sendToDevice 不展开通配符，会返回 200 后静默丢弃，
      // 与 K-01 密钥请求同类问题。改为按显式 device_id 投递。
      const devices = await matrixCryptoService.getDevices(senderId)
      const deviceIds = devices.map((device) => device.deviceId).filter(Boolean)
      if (deviceIds.length === 0) {
        logger.warn(`焚毁已读定向信号未找到发送者设备，跳过: sender=${senderId}, eventId=${eventId}`)
        return false
      }
      const messages = {
        [senderId]: Object.fromEntries(deviceIds.map((id) => [id, content]))
      }
      const manager = client.getToDeviceManager()
      const result = await manager.sendToDevice(BURN_READ_TO_DEVICE_EVENT, messages)
      if (!result.success) {
        logger.warn(`焚毁已读定向信号发送未确认: eventId=${eventId}`)
      }
      return result.success
    } catch (error) {
      logger.error(`发送焚毁已读定向信号失败: ${error}`)
      if (throwOnError) throw error
      return false
    }
  }

  /**
   * 取消某条消息的待焚毁状态。
   */
  async cancelBurn(roomId: string, eventId: string, throwOnError = false): Promise<boolean> {
    try {
      const manager = this.getManager()
      if (!manager) return false
      const result = await manager.cancelBurn(roomId, eventId)
      logger.info(`已取消焚毁: eventId=${eventId}`)
      return result.success
    } catch (error) {
      logger.error(`取消焚毁失败: ${error}`)
      if (throwOnError) throw error
      return false
    }
  }

  /**
   * 设置全局默认焚毁时长（毫秒），返回服务端生效值。
   */
  async setBurnConfig(defaultBurnMs: number, throwOnError = false): Promise<number | null> {
    try {
      const manager = this.getManager()
      if (!manager) return null
      const result = await manager.setBurnConfig(defaultBurnMs)
      logger.info(`全局默认焚毁时间已设置: ${result.default_burn_ms}ms`)
      return result.default_burn_ms
    } catch (error) {
      logger.error(`设置全局配置失败: ${error}`)
      if (throwOnError) throw error
      return null
    }
  }

  /**
   * 取焚毁统计：累计焚毁数、待处理数、启用焚毁的房间数。
   */
  async getBurnStats(throwOnError = false): Promise<BurnStats> {
    try {
      const manager = this.getManager()
      if (!manager) return { totalBurned: 0, totalPending: 0, roomsWithBurnEnabled: 0 }
      const stats = await manager.getBurnStats()
      return {
        totalBurned: stats.total_burned,
        totalPending: stats.total_pending,
        roomsWithBurnEnabled: stats.rooms_with_burn_enabled
      }
    } catch (error) {
      logger.error(`获取焚毁统计失败: ${error}`)
      if (throwOnError) throw error
      return { totalBurned: 0, totalPending: 0, roomsWithBurnEnabled: 0 }
    }
  }

  /**
   * 立即焚毁该消息。
   * 后端只登记 per-user 销毁时间、**不做 redact**，所以这里的「焚毁」在本地是遮罩语义，不是物理删除。
   */
  async burnMessage(eventId: string, throwOnError = false): Promise<boolean> {
    try {
      const manager = this.getManager()
      if (!manager) return false
      await manager.burnMessage(eventId)
      logger.info(`消息已焚毁: eventId=${eventId}`)
      return true
    } catch (error) {
      logger.error(`焚毁消息失败: ${error}`)
      if (throwOnError) throw error
      return false
    }
  }
}

export const matrixBurnAfterReadService = new MatrixBurnAfterReadService()
