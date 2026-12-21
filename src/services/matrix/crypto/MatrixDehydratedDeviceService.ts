/**
 * 脱水设备服务 (MSC3814)
 * 允许在不使用密钥的情况下创建和恢复设备
 */

import type { DehydratedDeviceData } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'

const logger = createLogger('DehydratedDevice')

export interface DehydratedDevice {
  deviceId: string
  userId: string
  initialDeviceDisplayName?: string | undefined
  deviceData?: DehydratedDeviceData | undefined
  createdAt: number
  expiresAt?: number | undefined
}

export interface CreateDehydratedDeviceParams {
  initialDeviceDisplayName?: string
  deviceData?: DehydratedDeviceData
}

class MatrixDehydratedDeviceService {
  private getClient() {
    const client = matrixClientService.getClient()
    if (!client) {
      logger.warn('Matrix client not initialized, dehydrated device service unavailable.')
      return null
    }
    return client
  }

  /**
   * 当前客户端是否支持脱水设备（MSC3814）。
   *
   * 判据是「crypto 已就绪 + client 上确有 `getDehydratedDeviceManager`」——
   * SDK 版本差异下该 API 可能不存在，直接调用会抛 TypeError，
   * 因此入口必须在渲染前探测，而不是等用户点了「创建」再报错。
   */
  isSupported(): boolean {
    const client = this.getClient()
    if (!client?.getCrypto()) return false
    return typeof (client as { getDehydratedDeviceManager?: unknown }).getDehydratedDeviceManager === 'function'
  }

  /**
   * 创建脱水设备
   */
  async createDevice(params: CreateDehydratedDeviceParams): Promise<DehydratedDevice | null> {
    const { initialDeviceDisplayName, deviceData } = params
    const client = this.getClient()
    if (!client) return null

    try {
      const response = await client.getDehydratedDeviceManager().createDevice({
        device_data: deviceData ?? ({} as DehydratedDeviceData),
        ...(initialDeviceDisplayName !== undefined ? { initial_device_display_name: initialDeviceDisplayName } : {})
      })

      return {
        deviceId: response.device_id,
        userId: client.getUserId() || '',
        initialDeviceDisplayName,
        deviceData: deviceData,
        createdAt: Date.now()
      }
    } catch (error) {
      logger.error('创建失败:', error)
      return null
    }
  }

  /**
   * 获取脱水设备信息
   */
  async getDevice(deviceId: string): Promise<DehydratedDevice | null> {
    const client = this.getClient()
    if (!client) return null
    try {
      const response = await client.getDehydratedDeviceManager().getDevice(deviceId)

      return {
        deviceId: response.device_id,
        userId: client.getUserId() || '',
        initialDeviceDisplayName: response.initial_device_display_name,
        deviceData: response.device_data,
        createdAt: response.created_at ?? Date.now(),
        expiresAt: response.expires_at
      }
    } catch (error) {
      logger.error('获取设备失败:', error)
      return null
    }
  }

  /**
   * 获取用户所有脱水设备
   */
  async getDevices(): Promise<DehydratedDevice[]> {
    const client = this.getClient()
    if (!client) return []
    try {
      const response = await client.getDehydratedDeviceManager().getDevices()
      const devices: DehydratedDevice[] = []

      for (const device of response.devices || []) {
        devices.push({
          deviceId: device.device_id,
          userId: client.getUserId() || '',
          initialDeviceDisplayName: device.initial_device_display_name,
          deviceData: device.device_data,
          createdAt: device.created_at ?? Date.now(),
          expiresAt: device.expires_at
        })
      }

      return devices
    } catch (error) {
      logger.error('获取设备列表失败:', error)
      return []
    }
  }

  /**
   * 认领脱水设备
   */
  async claimDevice(
    deviceId: string,
    signingPubKey: string
  ): Promise<{ accessToken: string; deviceId: string } | null> {
    const client = this.getClient()
    if (!client) return null
    try {
      const response = await client.getDehydratedDeviceManager().claimDevice(deviceId, {
        rehydrate_data: {
          algorithm: 'org.matrix.msc3814.v1',
          account: signingPubKey
        }
      })

      // 后端在 claim 响应里附加 access_token / device_id，SDK 以索引签名承载
      return {
        accessToken: response.access_token as string,
        deviceId: response.device_id as string
      }
    } catch (error) {
      logger.error('认领设备失败:', error)
      return null
    }
  }

  /**
   * 更新脱水设备数据
   */
  async updateDeviceData(deviceId: string, deviceData: DehydratedDeviceData): Promise<boolean> {
    const client = this.getClient()
    if (!client) return false
    try {
      await client.getDehydratedDeviceManager().updateDeviceData(deviceId, {
        device_data: deviceData
      })

      return true
    } catch (error) {
      logger.error('更新设备数据失败:', error)
      return false
    }
  }

  /**
   * 显式删除单个脱水设备（仅由用户在管理弹窗确认后调用）。
   *
   * 禁止在此路径用 `resetEncryption` / `resetKey` 兜底删除 —— 那会连带
   * 清空密钥备份、4S 与交叉签名身份，代价远超删除一个脱水设备。
   */
  async deleteDevice(deviceId: string): Promise<boolean> {
    const client = this.getClient()
    if (!client) return false
    try {
      await client.getDehydratedDeviceManager().deleteDevice(deviceId)

      return true
    } catch (error) {
      logger.error('删除设备失败:', error)
      return false
    }
  }
}

export const matrixDehydratedDeviceService = new MatrixDehydratedDeviceService()
