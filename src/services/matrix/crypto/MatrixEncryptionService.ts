import type { MatrixClient } from '@/services/matrix/sdk'
import type { GeneratedSecretStorageKey, MatrixAuthData } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'

const logger = createLogger('MatrixEncryptionService')

export interface EncryptionSettings {
  algorithm: string
  rotationPeriodMs: number
  rotationPeriodMsgs: number
}

export interface KeyRotationStatus {
  enabled: boolean
  intervalMs: number
  lastRotation?: number | undefined
  needsRotation: boolean
  /** 服务端返回的当前密钥 ID（`status.current_key_id`），无则为 undefined */
  currentKeyId?: string | undefined
}

/** 单个密钥的有效性校验结果 */
export interface KeyValidityResult {
  keyId: string
  needsRotation: boolean
  lastRotation?: number | undefined
  intervalMs: number
}

export interface KeyRotationRecord {
  keyId: string
  rotatedAt: number
  deviceId: string
}

/** 交叉签名信息（由 useEncryption 聚合返回） */
export interface CrossSigningInfo {
  isSetup: boolean
  /** 服务端交叉签名公钥是否已在本机可用 */
  publicKeysOnDevice?: boolean
  /** 交叉签名私钥是否已存入 4S */
  privateKeysInSecretStorage?: boolean
  /** 交叉签名私钥是否已缓存在本机 */
  privateKeysCachedLocally?: boolean
  masterPublicKey?: string | null
  selfSigningPublicKey?: string | null
  userSigningPublicKey?: string | null
}

/** 密钥备份设置选项 */
export interface SetupKeyBackupOptions {
  recoveryKey?: string
  password?: string
  authData?: MatrixAuthData
  generatedKey?: GeneratedSecretStorageKey | null
}

/** 密钥备份信息 */
export interface KeyBackupInfo {
  version: string
  algorithm: string
  authData?: unknown
  count?: number
  etag?: string
}

/** 通用验证请求句柄（默认透传，调用方无需关注具体实现） */
export interface VerificationRequest {
  [key: string]: unknown
}

/**
 * @remarks 密钥轮换需要管理员权限，普通用户调用将降级处理
 */
class MatrixEncryptionService extends BaseMatrixService {
  /** 读取房间加密设置（算法与轮换周期），无设置返回 null */
  async getEncryptionSettings(roomId: string): Promise<EncryptionSettings | null> {
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch (err) {
      logger.error(`[Encryption] 获取加密设置失败：客户端不可用: ${err}`)
      return null
    }

    try {
      const room = client.getRoom(roomId)
      if (!room) return null

      const encryptionEvent = room.currentState.getStateEvents('m.room.encryption', '')
      if (!encryptionEvent) return null

      const content = encryptionEvent.getContent() as {
        algorithm?: string
        rotation_period_ms?: number
        rotation_period_msgs?: number
      }
      return {
        algorithm: content.algorithm || 'm.megolm.v1.aes-sha2',
        rotationPeriodMs: content.rotation_period_ms || 604800000,
        rotationPeriodMsgs: content.rotation_period_msgs || 100
      }
    } catch (err) {
      logger.error(`[Encryption] 获取加密设置失败: ${err}`)
      return null
    }
  }

  /** 获取密钥轮换的启用状态与周期 */
  async getKeyRotationStatus(): Promise<KeyRotationStatus> {
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch {
      return { enabled: false, intervalMs: 0, needsRotation: false }
    }

    try {
      const manager = client.getKeyRotationManager()
      // SDK 契约：KeyCheckResponse 不再含 enabled，启用状态须读状态端点。
      // 用 POST 变体 postStatus：绕过 30s 本地缓存，避免轮换/改配置后读到旧值。
      const [status, check] = await Promise.all([manager.postStatus(), manager.postCheck()])
      const currentKeyId = status.status?.current_key_id
      return {
        enabled: status.enabled,
        intervalMs: check.interval_ms ?? 604800000,
        lastRotation: check.last_rotation ?? undefined,
        needsRotation: check.needs_rotation ?? true,
        ...(typeof currentKeyId === 'string' && currentKeyId.length > 0 ? { currentKeyId } : {})
      }
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 密钥轮换需要管理员权限，降级返回默认值')
        return { enabled: false, intervalMs: 0, needsRotation: false, lastRotation: undefined }
      }
      logger.error(`[Encryption] 获取密钥轮换状态失败: ${err}`)
      return { enabled: true, intervalMs: 604800000, needsRotation: false }
    }
  }

  /** 检查当前密钥是否已到轮换时间 */
  async checkNeedsRotation(): Promise<boolean> {
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch (err) {
      logger.error(`[Encryption] 检查密钥轮换需求失败：客户端不可用: ${err}`)
      return false
    }

    try {
      const response = await client.getKeyRotationManager().postCheck()
      return response.needs_rotation ?? false
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 检查密钥轮换需要管理员权限，降级返回 false')
        return false
      }
      logger.error(`[Encryption] 检查密钥轮换需求失败: ${err}`)
      return false
    }
  }

  /** 触发一次密钥轮换并返回结果 */
  async rotateKeys(): Promise<{ success: boolean; keyId: string; rotatedAt: number }> {
    const client = this.getClient()

    try {
      const response = await client.getKeyRotationManager().rotateKey()
      logger.info('[Encryption] 密钥轮换成功')
      return {
        success: response.success,
        keyId: '',
        rotatedAt: Date.now()
      }
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 密钥轮换需要管理员权限，降级返回失败结果')
        return { success: false, keyId: '', rotatedAt: 0 }
      }
      logger.error(`[Encryption] 密钥轮换失败: ${err}`)
      throw err
    }
  }

  /** 获取当前设备 ID，客户端不可用时返回 null */
  getCurrentDeviceId(): string | null {
    let client: MatrixClient
    try {
      client = this.getClient()
      return client.deviceId ?? null
    } catch (err) {
      logger.error(`[Encryption] 获取当前设备 ID 失败：客户端不可用: ${err}`)
      return null
    }
  }

  /** 获取指定设备的密钥轮换历史 */
  async getRotationHistory(deviceId: string): Promise<KeyRotationRecord[]> {
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch (err) {
      logger.error(`[Encryption] 获取轮换历史失败：客户端不可用: ${err}`)
      return []
    }

    try {
      const response = await client.getKeyRotationManager().getRotationHistory(deviceId)
      return (response.rotations ?? []).map((r: { key_id: string | null; rotated_ts: number | null }) => ({
        keyId: r.key_id ?? '',
        rotatedAt: r.rotated_ts ?? 0,
        deviceId
      }))
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 获取轮换历史需要管理员权限，降级返回空数组')
        return []
      }
      logger.error(`[Encryption] 获取轮换历史失败: ${err}`)
      return []
    }
  }

  /** 撤销指定旧密钥并返回撤销数量 */
  async revokeOldKeys(_deviceId: string, keyIds: string[]): Promise<number> {
    const client = this.getClient()

    try {
      let totalRevoked = 0
      for (const keyId of keyIds) {
        const response = await client.getKeyRotationManager().revokeKey({ key_id: keyId })
        totalRevoked += response.revoked
      }
      logger.info(`[Encryption] 撤销旧密钥成功: ${totalRevoked} 个`)
      return totalRevoked
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 撤销旧密钥需要管理员权限，降级返回 0')
        return 0
      }
      logger.error(`[Encryption] 撤销旧密钥失败: ${err}`)
      throw err
    }
  }

  /** 配置密钥轮换的启用状态与周期 */
  async configureKeyRotation(enabled: boolean, intervalDays: number = 30): Promise<void> {
    const client = this.getClient()

    try {
      // SDK 的 config 端点同时支持 PUT/POST；POST 变体与后端 configure_key_rotation_post 对齐。
      await client.getKeyRotationManager().postConfig({
        enabled,
        interval_ms: intervalDays * 24 * 60 * 60 * 1000
      })
      logger.info('[Encryption] 密钥轮换配置已更新')
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 配置密钥轮换需要管理员权限，降级跳过')
        return
      }
      logger.error(`[Encryption] 配置密钥轮换失败: ${err}`)
      throw err
    }
  }

  /**
   * 校验单个密钥是否仍然有效（是否已超过轮换间隔）。
   *
   * 返回 null 表示**无法判定**（客户端不可用 / 无权限 / 请求失败），
   * 调用方不得把 null 当作"密钥有效"。
   */
  async checkKeyValidity(keyId: string): Promise<KeyValidityResult | null> {
    let client: MatrixClient
    try {
      client = this.getClient()
    } catch (err) {
      logger.error(`[Encryption] 校验密钥有效性失败：客户端不可用: ${err}`)
      return null
    }

    try {
      const response = await client.getKeyRotationManager().checkKeyValidity(keyId)
      return {
        keyId,
        needsRotation: response.needs_rotation ?? false,
        lastRotation: response.last_rotation ?? undefined,
        intervalMs: response.interval_ms ?? 0
      }
    } catch (err) {
      if (this.isForbiddenError(err)) {
        logger.warn('[Encryption] 校验密钥有效性需要管理员权限，无法判定')
        return null
      }
      logger.error(`[Encryption] 校验密钥有效性失败: ${err}`)
      return null
    }
  }

  private isForbiddenError(err: unknown): boolean {
    if (err instanceof Error) {
      const msg = err.message.toLowerCase()
      if (msg.includes('403') || msg.includes('forbidden') || msg.includes('forbidden access')) {
        return true
      }
    }
    if (typeof err === 'object' && err !== null) {
      // 错误对象形状由 SDK 抛出方决定，这里只读取 403 判定所需字段
      const { httpStatus, errcode, error } = err as { httpStatus?: unknown; errcode?: unknown; error?: unknown }
      if (httpStatus === 403) return true
      const errCode = errcode || error
      if (typeof errCode === 'string' && (errCode.includes('403') || errCode.toLowerCase().includes('forbidden'))) {
        return true
      }
    }
    return false
  }
}

export const matrixEncryptionService = new MatrixEncryptionService()
