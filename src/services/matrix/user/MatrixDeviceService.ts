/**
 * Matrix 设备管理服务
 *
 * 提供设备列表、设备详情、设备更新、设备删除等功能
 * 参考 API 契约: device.md
 */

import type { IDeviceUpdateRequest, MatrixClient } from 'matrix-js-sdk'
import type { AuthDict, DeviceManager, MatrixClientExtended } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixCryptoService } from '../crypto/MatrixCryptoService'
import { bumpTrustCacheVersion, clearSenderDeviceCache } from '../crypto/messageTrustCache'
import type { DeviceListUpdatesRequest, DeviceListUpdatesResponse } from './deviceTypes'
import { loadDeviceVerification } from './deviceVerification'
import { UserDevicesCache } from './userDevicesCache'

const logger = createLogger('MatrixDeviceService')

/**
 * 设备信息接口
 */
export interface Device {
  device_id: string
  display_name?: string | undefined
  last_seen_ts?: number | undefined
  last_seen_ip?: string | undefined
  last_seen_user_agent?: string | undefined
  /** `isVerified()`：交叉签名已验证 **或** 本机手动标记（仅用于展示） */
  verified?: boolean
  /** 交叉签名已验证（安全决策唯一依据，如消息锁是否算已验证） */
  crossSigningVerified?: boolean
}

/**
 * 设备更新响应
 */
interface DeviceUpdateResponse {
  device_id: string
  display_name: string
  updated_ts: number
}

/**
 * `/keys/query` 返回的设备密钥条目。
 *
 * SDK 的 `getUserDevices` 只把内容声明为字典，这里按 keys/query 契约补齐本服务读取的字段。
 */
interface DeviceKeysContent {
  device_id?: string
  display_name?: string
  last_seen_ts?: number
  last_seen_ip?: string
  last_seen_user_agent?: string
  unsigned?: {
    device_display_name?: string
  }
}

/**
 * 设备管理服务
 */
class MatrixDeviceService extends BaseMatrixService {
  /** 设备列表 TTL 缓存 + 并发去重 + `DevicesUpdated` 失效（H-12）。 */
  private readonly userDevicesCache = new UserDevicesCache((userId) => this.fetchUserDevices(userId))

  /** 失效设备列表缓存；省略 userId 时清空全部（登出 / 切换账号）。 */
  invalidateUserDevicesCache(userId?: string): void {
    this.userDevicesCache.invalidate(userId)
  }

  /**
   * 获取 DeviceManager（不存在时抛出）。
   *
   * 本地 `MatrixClientExtended` 的部分成员（如 `getKeyBackupManager`）以不同签名遮蔽了
   * SDK `MatrixClient`，导致单次 `as MatrixClientExtended` 因 comparability 失败；
   * 故先用交叉类型断言再显式注解（`as MatrixClient & MatrixClientExtended`），
   * 使成员访问回归本地契约签名。
   */
  private requireDeviceManager(): DeviceManager {
    const client: MatrixClientExtended = this.getClient() as MatrixClient & MatrixClientExtended
    const deviceManager = client.getDeviceManager?.()
    if (!deviceManager) {
      throw new Error('DeviceManager 不可用')
    }
    return deviceManager
  }

  /** DeviceManager 是否已就绪（client 已建立且 deviceManager 可用）。 */
  isDeviceManagerReady(): boolean {
    try {
      const client: MatrixClientExtended = this.getClient() as MatrixClient & MatrixClientExtended
      return Boolean(client.getDeviceManager?.())
    } catch {
      return false
    }
  }

  /**
   * 等待 DeviceManager 就绪（K-57）。
   *
   * 冷启动 / 深链直接进入加密设置页时 mount 可能早于 client 初始化完成，
   * 这里轮询等待而不是立刻抛出「DeviceManager 不可用」。
   */
  async waitForDeviceManager(timeoutMs = 8000, intervalMs = 200): Promise<void> {
    if (this.isDeviceManagerReady()) return
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
      if (this.isDeviceManagerReady()) return
    }
    throw new Error('DeviceManager 不可用')
  }

  /**
   * 查询用户拥有 device_keys 的设备 ID 集合（K-58）。
   *
   * `GET /devices` 会包含未上传加密密钥的历史设备，对它们发起 SAS 验证必然报
   * `Not a known device`。keys/query 只返回有 device_keys 的设备，故用它做过滤依据。
   *
   * @returns 有密钥的设备 ID 集合；keys/query 失败或无 client 返回 null（未知，不应据此过滤）
   */
  async getUserDeviceIdsWithKeys(userId: string): Promise<Set<string> | null> {
    try {
      const deviceMap = (await this.getClient().getDeviceKeysManager().getUserDevices(userId)) ?? {}
      const ids = new Set<string>()
      for (const [deviceId, content] of Object.entries(deviceMap)) {
        if (!content) continue
        const contentDeviceId = (content as Record<string, unknown>).device_id
        ids.add(typeof contentDeviceId === 'string' && contentDeviceId ? contentDeviceId : deviceId)
      }
      return ids
    } catch (err) {
      logger.warn(`[DeviceService] 获取用户设备密钥集合失败: userId=${userId}, ${err}`)
      return null
    }
  }

  /**
   * 获取当前用户的所有设备
   *
   * @returns 设备列表
   */
  async getDevices(): Promise<Device[]> {
    try {
      const deviceManager = this.requireDeviceManager()

      const devices = await deviceManager.getDevices()
      logger.info(`[DeviceService] 获取设备列表成功: ${devices.length} 个设备`)
      return devices
    } catch (err) {
      logger.error(`[DeviceService] 获取设备列表失败: ${err}`)
      throw err
    }
  }

  /**
   * 获取指定用户的所有设备（用于好友详情页设备列表展示）
   *
   * 契约：`DeviceKeysManager.getUserDevices(userId)`
   *   → `MatrixClient.getUserDevices` → `POST /_matrix/client/v3/keys/query`
   *   → 返回 `{ device_keys: { [userId]: { [deviceId]: DeviceKeys } } }`，
   *   SDK 已解包为 `{ [deviceId]: DeviceKeys }`。
   *
   * ⚠️ 不能用 `GET /devices` 收口：该端点没有 `{user_id}` 路径段
   * （`synapse-web/src/routes/device.rs` 用 `auth_user.user_id`），只能查自己，
   * 且响应是 `{ devices: [...] }` 数组。用它做第三方查询会让好友设备列表恒为空。
   *
   * @param userId 目标用户 MXID
   * @returns 设备列表（失败时返回空数组，不抛出异常）
   */
  async getUserDevices(userId: string): Promise<Device[]> {
    let client: MatrixClient
    try {
      // ⚠️ 必须走 `this.getClient()`（BaseMatrixService 的 provider 取 client）。
      // 上一版收口写成 `this.client.getDeviceKeysManager()`，而本类没有 `client`
      // 字段 → 运行期 TypeError 被 catch 吞掉，好友设备列表恒为空。
      client = this.getClient()
    } catch (err) {
      logger.error(`[DeviceService] 获取用户设备列表失败: userId=${userId}, ${err}`)
      return []
    }
    return this.userDevicesCache.get(userId, client)
  }

  /**
   * 真正打 `POST /keys/query` 并读本地 crypto store 的实现（失败降级为空数组）。
   * 缓存与并发去重由 {@link getUserDevices} 负责。
   */
  private async fetchUserDevices(userId: string): Promise<Device[]> {
    try {
      const deviceMap = (await this.getClient().getDeviceKeysManager().getUserDevices(userId)) ?? {}
      const rawDevices = Object.values(deviceMap) as DeviceKeysContent[]
      // 逐设备查**本地 crypto store** 的验证状态（见 loadDeviceVerification 的说明）。
      const verification = await loadDeviceVerification(userId, rawDevices)
      const devices: Device[] = rawDevices
        .map((content) => {
          // keys/query 返回的是设备密钥，display_name 通常位于 unsigned.device_display_name
          const unsigned = content.unsigned ?? {}
          const displayName =
            typeof content.display_name === 'string'
              ? content.display_name
              : typeof unsigned.device_display_name === 'string'
                ? unsigned.device_display_name
                : undefined
          const deviceId = String(content.device_id ?? '')
          const flags = verification.get(deviceId)
          return {
            device_id: deviceId,
            display_name: displayName,
            last_seen_ts: typeof content.last_seen_ts === 'number' ? content.last_seen_ts : undefined,
            last_seen_ip: typeof content.last_seen_ip === 'string' ? content.last_seen_ip : undefined,
            last_seen_user_agent:
              typeof content.last_seen_user_agent === 'string' ? content.last_seen_user_agent : undefined,
            verified: flags?.verified ?? false,
            crossSigningVerified: flags?.crossSigningVerified ?? false
          }
        })
        .filter((device) => device.device_id)
      logger.info(`[DeviceService] 获取用户设备列表成功: userId=${userId}, ${devices.length} 个设备`)
      return devices
    } catch (err) {
      logger.error(`[DeviceService] 获取用户设备列表失败: userId=${userId}, ${err}`)
      return []
    }
  }

  /**
   * 获取单个设备详情
   *
   * @param deviceId 设备 ID
   * @returns 设备详情
   */
  async getDevice(deviceId: string): Promise<Device> {
    try {
      const deviceManager = this.requireDeviceManager()

      const device = await deviceManager.getDevice(deviceId)
      logger.info(`[DeviceService] 获取设备详情成功: ${deviceId}`)
      return device
    } catch (err) {
      logger.error(`[DeviceService] 获取设备详情失败: ${deviceId}, ${err}`)
      throw err
    }
  }

  /**
   * 更新设备显示名称
   *
   * @param deviceId 设备 ID
   * @param displayName 新的显示名称
   * @returns 更新结果
   */
  async updateDevice(deviceId: string, displayName: string): Promise<DeviceUpdateResponse> {
    try {
      // SDK-9: 设备名称长度 ≤100 字符前端校验
      if (displayName && displayName.length > 100) {
        throw new Error(`设备名称不能超过 100 个字符（当前: ${displayName.length}）`)
      }

      const deviceManager = this.requireDeviceManager()

      // SDK-9: 适配 IDeviceUpdateRequest 对象签名
      const updates: IDeviceUpdateRequest = { display_name: displayName }
      await deviceManager.updateDevice(deviceId, updates)
      logger.info(`[DeviceService] 更新设备成功: ${deviceId}`)
      return {
        device_id: deviceId,
        display_name: displayName,
        updated_ts: Date.now()
      }
    } catch (err) {
      logger.error(`[DeviceService] 更新设备失败: ${deviceId}, ${err}`)
      throw err
    }
  }

  /**
   * 设备删除后清理本地信任与缓存（K6）。
   *
   * SDK 删除设备只移除服务端会话，本地 crypto store 的已验证标记不会自动失效，
   * 直接回读 `getDeviceVerificationStatus` 仍会得到 verified=true（直到重启重新拉键）。
   * 这里复用既有 `setDeviceVerified(false)`（matrixCryptoService.unverifyDevice）撤销本地信任，
   * 并清设备列表缓存与消息信任缓存，避免界面继续显示已验证/绿锁。
   *
   * 清理失败不阻断删除结果（失败只记录日志），但必须尝试到每个被删设备。
   */
  async cleanupDeletedDevices(deviceIds: string[]): Promise<void> {
    if (!deviceIds.length) return
    let currentUserId: string | null = null
    try {
      currentUserId = this.getClient().getUserId() ?? null
    } catch (err) {
      logger.warn(`[DeviceService] 删除设备后无法获取当前用户，跳过本地信任清理: ${err}`)
    }

    if (currentUserId) {
      for (const deviceId of deviceIds) {
        try {
          await matrixCryptoService.unverifyDevice(currentUserId, deviceId)
        } catch (err) {
          logger.warn(`[DeviceService] 已删除设备本地信任清理失败: ${currentUserId}:${deviceId}, ${err}`)
        }
      }
      this.invalidateUserDevicesCache(currentUserId)
    } else {
      this.invalidateUserDevicesCache()
    }
    clearSenderDeviceCache()
    bumpTrustCacheVersion()
  }

  /**
   * 删除单个设备
   *
   * @param deviceId 设备 ID
   * @param auth 可选的认证信息（用于 UIA）
   */
  async deleteDevice(deviceId: string, auth?: AuthDict): Promise<void> {
    try {
      const deviceManager = this.requireDeviceManager()

      // DeviceManager 会自动保护当前设备
      await deviceManager.deleteDevice(deviceId, auth)
      logger.info(`[DeviceService] 删除设备成功: ${deviceId}`)
    } catch (err) {
      logger.error(`[DeviceService] 删除设备失败: ${deviceId}, ${err}`)
      throw err
    }
    await this.cleanupDeletedDevices([deviceId])
  }

  /**
   * 批量删除设备
   *
   * @param deviceIds 设备 ID 列表
   * @param auth 可选的认证信息（用于 UIA）
   */
  async deleteDevices(deviceIds: string[], auth?: AuthDict): Promise<void> {
    try {
      const deviceManager = this.requireDeviceManager()

      // SDK 真实签名只接受一个参数，且仅对象形式会读取 auth。
      // 传第二个位置参数会被静默丢弃，导致 UIA 重试永远失败。
      await deviceManager.deleteDevices(auth ? { devices: deviceIds, auth } : { devices: deviceIds })
      logger.info(`[DeviceService] 批量删除设备成功: ${deviceIds.length} 个设备`)
    } catch (err) {
      logger.error(`[DeviceService] 批量删除设备失败: ${err}`)
      throw err
    }
    await this.cleanupDeletedDevices(deviceIds)
  }

  /**
   * 查询多用户设备列表变更
   *
   * @param request 查询请求
   * @returns 设备变更信息
   */
  async getDeviceListUpdates(request: DeviceListUpdatesRequest): Promise<DeviceListUpdatesResponse> {
    try {
      const client = this.getClient()
      const deviceManager = client.getDeviceManager()
      const updates = await deviceManager.getDeviceListUpdates(request.users)
      logger.info(`[DeviceService] 获取设备变更成功: ${request.users.length} 个用户`)
      return updates as DeviceListUpdatesResponse
    } catch (err) {
      logger.error(`[DeviceService] 获取设备变更失败: ${err}`)
      throw err
    }
  }

  /**
   * 获取当前设备 ID
   *
   * @returns 当前设备 ID
   */
  getCurrentDeviceId(): string | null {
    try {
      const client = this.getClient()
      return client.getDeviceId() || null
    } catch (err) {
      logger.error(`[DeviceService] 获取当前设备 ID 失败: ${err}`)
      return null
    }
  }

  /**
   * 检查是否为当前设备
   *
   * @param deviceId 设备 ID
   * @returns 是否为当前设备
   */
  isCurrentDevice(deviceId: string): boolean {
    const currentDeviceId = this.getCurrentDeviceId()
    return currentDeviceId === deviceId
  }
}

/**
 * 单例实例
 */
export const matrixDeviceService = new MatrixDeviceService()
