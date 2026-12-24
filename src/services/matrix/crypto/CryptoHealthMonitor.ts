import { createLogger } from '@/utils/Logger'
import { matrixClientService } from '../MatrixClientService'
import { matrixCryptoService } from './MatrixCryptoService'
import { matrixKeyBackupService } from './MatrixKeyBackupService'
import { collectRoomTimelineEvents } from './roomTimelineEvents'

const logger = createLogger('CryptoHealthMonitor')

export interface CryptoHealthStatus {
  hasUnverifiedDevices: boolean
  isKeyBackupSynced: boolean
  undecryptableMessageCount: number
  crossSigningReady: boolean
  /** 当前生效的 SDK 加密模块版本（CryptoApi.getVersion），不可用时为 null */
  cryptoVersion: string | null
  /** 本机仍保留本设备密钥，但服务端无对应设备/设备密钥（D-07 旧 crypto store 残留） */
  localCryptoStoreStale: boolean
  lastCheckTime: number
}

export interface CryptoHealthCallbacks {
  onHealthStatusChange?: (status: CryptoHealthStatus) => void
  onKeyRequestTriggered?: (roomId: string, sessionId: string) => void
  onBackupNeeded?: () => void
}

const CHECK_INTERVAL_MS = 5 * 60 * 1000
/** 同一 session 首次密钥请求后的退避基数，随后按 2 倍递增。 */
const KEY_REQUEST_BACKOFF_BASE_MS = 5 * 60 * 1000
/** 同一 session 密钥请求退避上限。 */
const KEY_REQUEST_BACKOFF_MAX_MS = 60 * 60 * 1000
/** 启动后首次 /keys/upload 完成前的宽限期，避免把刚登录尚未上传密钥误报为旧 store 残留。 */
const LOCAL_STORE_KEYS_GRACE_MS = 90 * 1000

export class CryptoHealthMonitor {
  private status: CryptoHealthStatus = {
    hasUnverifiedDevices: false,
    isKeyBackupSynced: true,
    undecryptableMessageCount: 0,
    crossSigningReady: false,
    cryptoVersion: null,
    localCryptoStoreStale: false,
    lastCheckTime: 0
  }
  private callbacks: CryptoHealthCallbacks = {}
  private checkTimer: ReturnType<typeof setInterval> | null = null
  private running = false
  private startedAt = 0
  /** 按 sessionId 记录已请求次数与下次允许请求时间，避免巡检重复刷请求。 */
  private keyRequestAttempts = new Map<string, { attempts: number; nextAttemptAt: number }>()

  /** 注册健康状态变更等回调 */
  registerCallbacks(callbacks: CryptoHealthCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  /** 返回当前健康状态的副本 */
  getStatus(): CryptoHealthStatus {
    return { ...this.status }
  }

  /**
   * 读取 SDK 加密模块版本（CryptoApi.getVersion）。
   *
   * 用于诊断页与日志定位加密实现版本；客户端未初始化、加密未启用或读取失败时返回 null。
   */
  getVersion(): string | null {
    try {
      const client = matrixClientService.getClient()
      if (!client) return null
      const crypto = (
        client as {
          getCrypto?: () => { getVersion?: () => unknown } | null
        }
      ).getCrypto?.()
      const version = crypto?.getVersion?.()
      return typeof version === 'string' && version.length > 0 ? version : null
    } catch (err) {
      logger.warn('读取加密模块版本失败:', err)
      return null
    }
  }

  /** 启动定时健康检查 */
  start(): void {
    if (this.running) return
    this.running = true
    this.startedAt = Date.now()
    this.performCheck()
    this.checkTimer = setInterval(() => this.performCheck(), CHECK_INTERVAL_MS)
    logger.info('加密健康监控已启动')
  }

  /** 停止定时健康检查 */
  stop(): void {
    this.running = false
    if (this.checkTimer) {
      clearInterval(this.checkTimer)
      this.checkTimer = null
    }
    logger.info('加密健康监控已停止')
  }

  /** 执行一次加密健康检查并更新状态 */
  async performCheck(): Promise<CryptoHealthStatus> {
    const client = matrixClientService.getClient()
    if (!client) {
      return this.status
    }

    try {
      const [unverified, backupSynced, crossSigning, undecryptable, staleStore] = await Promise.allSettled([
        this.checkUnverifiedDevices(),
        this.checkKeyBackupSync(),
        this.checkCrossSigningReady(),
        this.countUndecryptableMessages(),
        this.checkLocalCryptoStoreStale()
      ])

      const prevStatus = { ...this.status }
      const cryptoVersion = this.getVersion()

      this.status = {
        hasUnverifiedDevices: unverified.status === 'fulfilled' ? unverified.value : false,
        isKeyBackupSynced: backupSynced.status === 'fulfilled' ? backupSynced.value : true,
        crossSigningReady: crossSigning.status === 'fulfilled' ? crossSigning.value : false,
        undecryptableMessageCount: undecryptable.status === 'fulfilled' ? undecryptable.value : 0,
        cryptoVersion,
        localCryptoStoreStale: staleStore.status === 'fulfilled' ? staleStore.value : false,
        lastCheckTime: Date.now()
      }

      // 版本仅在首次可见或变化时输出一次，避免每轮巡检刷日志
      if (cryptoVersion && cryptoVersion !== prevStatus.cryptoVersion) {
        logger.info(`加密模块版本: ${cryptoVersion}`)
      }

      if (JSON.stringify(prevStatus) !== JSON.stringify(this.status)) {
        this.callbacks.onHealthStatusChange?.(this.status)
      }

      if (!this.status.isKeyBackupSynced) {
        this.callbacks.onBackupNeeded?.()
      }

      if (this.status.undecryptableMessageCount > 0) {
        await this.triggerKeyRequests()
      }

      // 健康检查完成不输出日志，避免定时刷屏
    } catch (err) {
      logger.error('加密健康检查失败:', err)
    }

    return this.status
  }

  private async checkUnverifiedDevices(): Promise<boolean> {
    try {
      const client = matrixClientService.getClient()
      if (!client) return false
      const userId = (client as { getUserId?: () => string }).getUserId?.()
      if (!userId) return false
      const devices = await matrixCryptoService.getDevices(userId)
      if (!Array.isArray(devices)) return false
      // 健康巡检关心的是「有没有设备只靠本机标记就被放行」⇒ 用交叉签名判据。
      return devices.some((d) => d.crossSigningVerified !== true)
    } catch (err) {
      // R-01: 未验证设备检查失败不应静默，记录日志便于排查鉴权/网络问题
      logger.error('checkUnverifiedDevices 失败:', err)
      return false
    }
  }

  private async checkKeyBackupSync(): Promise<boolean> {
    try {
      const versions = await matrixKeyBackupService.getBackupVersions()
      if (!versions || (Array.isArray(versions) && versions.length === 0)) {
        return false
      }
      return true
    } catch (err) {
      // R-02: 备份检查失败不能误报 true（"已同步"），否则会掩盖真实的备份缺失风险
      logger.error('checkKeyBackupSync 失败，降级为未同步:', err)
      return false
    }
  }

  private async checkCrossSigningReady(): Promise<boolean> {
    try {
      const client = matrixClientService.getClient()
      if (!client) return false
      const crypto = (
        client as {
          getCrypto?: () => {
            isCrossSigningReadyLocally?: () => Promise<boolean>
            isCrossSigningReady?: () => Promise<boolean>
          }
        }
      ).getCrypto?.()
      // 健康检查关注本机是否可立即签名：优先本地就绪；兼容仅有全局方法的测试桩
      if (crypto?.isCrossSigningReadyLocally) {
        return await crypto.isCrossSigningReadyLocally()
      }
      if (crypto?.isCrossSigningReady) {
        return await crypto.isCrossSigningReady()
      }
      return false
    } catch (err) {
      // R-03: 跨签名检查失败不应静默
      logger.error('checkCrossSigningReady 失败:', err)
      return false
    }
  }

  /** UTD 判定：优先使用 SDK 的解密失败标记，兼容未实现该方法的测试桩。 */
  private isUndecryptableEvent(event: {
    isDecryptionFailure?: () => boolean
    getContent?: () => { msgtype?: string }
  }): boolean {
    const failureFlag = event.isDecryptionFailure?.()
    if (typeof failureFlag === 'boolean') return failureFlag
    return event.getContent?.()?.msgtype === 'm.bad.encrypted'
  }

  private countUndecryptableMessages(): number {
    try {
      const client = matrixClientService.getClient()
      if (!client) return 0
      const rooms = client.getRooms()
      let count = 0
      for (const room of rooms) {
        for (const event of collectRoomTimelineEvents(room)) {
          if (this.isUndecryptableEvent(event)) {
            count++
          }
        }
      }
      return count
    } catch (err) {
      // R-04: 不可解密消息计数失败不应静默
      logger.error('countUndecryptableMessages 失败:', err)
      return 0
    }
  }

  /**
   * D-07：检测本机 crypto store 是否残留已被服务端删除/重置的旧设备密钥。
   *
   * 判据：本机能读出自身设备密钥（说明本地 store 存在），但服务端 `/devices`
   * 已无当前设备，或当前设备在服务端没有任何设备密钥。任一异常查询失败都返回
   * false，避免网络抖动误报。
   */
  private async checkLocalCryptoStoreStale(): Promise<boolean> {
    try {
      const client = matrixClientService.getClient()
      if (!client) return false
      const userId = (client as { getUserId?: () => string | null }).getUserId?.()
      const deviceId = (client as { getDeviceId?: () => string | null }).getDeviceId?.()
      if (!userId || !deviceId) return false
      const crypto = (
        client as {
          getCrypto?: () => {
            getOwnDeviceKeys?: () => Promise<{ ed25519?: string; curve25519?: string }>
            getUserDeviceInfo?: (
              userIds: string[],
              downloadUncached?: boolean
            ) => Promise<Map<string, Map<string, { keys?: Map<string, string> | Record<string, string> }>> | null>
          } | null
        }
      ).getCrypto?.()
      if (!crypto?.getOwnDeviceKeys) return false
      try {
        await crypto.getOwnDeviceKeys()
      } catch {
        // 本地无本机设备密钥 → 不是旧 store 残留场景
        return false
      }
      const getDevices = (client as { getDevices?: () => Promise<Array<{ device_id?: string }>> }).getDevices?.bind(
        client
      )
      if (!getDevices) return false
      const devices = await getDevices()
      if (!Array.isArray(devices)) return false
      if (!devices.some((device) => device.device_id === deviceId)) {
        return true
      }
      if (!crypto.getUserDeviceInfo) return false
      if (this.startedAt > 0 && Date.now() - this.startedAt < LOCAL_STORE_KEYS_GRACE_MS) {
        return false
      }
      const deviceMap = await crypto.getUserDeviceInfo([userId], true)
      const deviceInfo = deviceMap?.get?.(userId)?.get?.(deviceId)
      if (!deviceInfo) return true
      const keys = deviceInfo.keys
      const keyCount = keys instanceof Map ? keys.size : Object.keys(keys ?? {}).length
      return keyCount === 0
    } catch (err) {
      logger.warn('checkLocalCryptoStoreStale 失败:', err)
      return false
    }
  }

  private async triggerKeyRequests(): Promise<void> {
    try {
      const client = matrixClientService.getClient()
      if (!client) return
      const rooms = client.getRooms()
      const activeSessions = new Set<string>()
      for (const room of rooms) {
        const roomId = (room as { roomId?: string }).roomId
        for (const event of collectRoomTimelineEvents(room)) {
          if (!this.isUndecryptableEvent(event)) continue
          const wireContent = event.getWireContent()
          const sessionId = typeof wireContent.session_id === 'string' ? wireContent.session_id : undefined
          // 标准 m.room_key_request 的 body 必须携带 sender_key，否则对端 rust-crypto 会忽略请求
          const senderKey = typeof wireContent.sender_key === 'string' ? wireContent.sender_key : undefined
          if (!roomId || !sessionId || !senderKey) {
            logger.warn(
              `UTD 事件缺少发起密钥请求所需字段，跳过: room=${roomId ?? 'unknown'}, event=${event.getId?.() ?? 'unknown'}, sessionId=${sessionId ?? 'none'}, hasSenderKey=${Boolean(senderKey)}`
            )
            continue
          }
          activeSessions.add(sessionId)
          const now = Date.now()
          const state = this.keyRequestAttempts.get(sessionId)
          if (state && now < state.nextAttemptAt) {
            // 同一 session 仍在退避窗口内（含同轮多个 UTD 事件复用同一 session）
            continue
          }
          const attempts = (state?.attempts ?? 0) + 1
          const backoff = Math.min(KEY_REQUEST_BACKOFF_BASE_MS * 2 ** (attempts - 1), KEY_REQUEST_BACKOFF_MAX_MS)
          this.keyRequestAttempts.set(sessionId, { attempts, nextAttemptAt: now + backoff })
          try {
            await matrixCryptoService.createRoomKeyRequest(roomId, sessionId, 'm.megolm.v1.aes-sha2', senderKey)
            this.callbacks.onKeyRequestTriggered?.(roomId, sessionId)
          } catch (err) {
            logger.warn(
              `发起密钥请求失败: room=${roomId}, sessionId=${sessionId}, error=${err instanceof Error ? err.message : String(err)}`
            )
          }
        }
      }
      // 已不再出现 UTD 的 session 清理退避状态，避免长期运行下 Map 无限增长
      for (const sessionId of [...this.keyRequestAttempts.keys()]) {
        if (!activeSessions.has(sessionId)) {
          this.keyRequestAttempts.delete(sessionId)
        }
      }
    } catch (err) {
      logger.error('触发密钥请求失败:', err)
    }
  }

  /** 停止检查并清空回调 */
  destroy(): void {
    this.stop()
    this.callbacks = {}
  }
}

export const cryptoHealthMonitor = new CryptoHealthMonitor()
