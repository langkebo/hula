import { computed, ref } from 'vue'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'
import { matrixEncryptionContextService } from '@/services/matrix/crypto/MatrixEncryptionContextService'
import { matrixVerificationService } from '@/services/matrix/crypto/MatrixVerificationService'
import { type Device, matrixDeviceService } from '@/services/matrix/user/MatrixDeviceService'
import type { AuthDict } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('useDeviceSessions')

/** 登录设备的统一视图：会话行（GET /devices）+ 当前设备的验证状态。 */
export interface DeviceSessionInfo {
  deviceId: string
  displayName?: string | undefined
  lastSeenTs?: number | undefined
  lastSeenIp?: string | undefined
  /** SDK `isVerified()`：交叉签名已验证**或**本机手动标记（仅用于展示） */
  isVerified: boolean
  /** 交叉签名已验证：身份层面的强证据，展示「已验证」必须用它 */
  crossSigningVerified: boolean
  /** 设备是否上传了 device_keys（无密钥的旧设备无法发起验证，K-58） */
  hasDeviceKeys: boolean
}

/** `GET /devices` 行有两种形状：REST 原始（snake_case）与测试/适配层（camelCase） */
interface DeviceSessionRecord {
  device_id?: string
  display_name?: string
  last_seen_ts?: number
  last_seen_ip?: string
  deviceId?: string
  displayName?: string
  lastSeenTs?: number
  lastSeenIp?: string
}

function normalizeDevice(raw: DeviceSessionRecord): DeviceSessionInfo | null {
  const deviceId = raw.device_id ?? raw.deviceId
  if (!deviceId) return null
  return {
    deviceId,
    displayName: raw.display_name ?? raw.displayName,
    lastSeenTs: raw.last_seen_ts ?? raw.lastSeenTs,
    lastSeenIp: raw.last_seen_ip ?? raw.lastSeenIp,
    isVerified: false,
    crossSigningVerified: false,
    hasDeviceKeys: true
  }
}

/**
 * 登录设备列表：会话、验证状态与设备写操作的唯一入口。
 *
 * 行集合以 `GET /devices` 为准（含本机与 last_seen，是"账号有哪些登录会话"的权威来源），
 * 验证状态按设备读本地 crypto store。移动端加密设置页与登录设备页共用，
 * 避免两处各写一套"拉会话 + 逐设备查验证"的重复实现。
 */
export function useDeviceSessions() {
  const loading = ref(false)
  const devices = ref<DeviceSessionInfo[]>([])
  const currentDeviceId = ref('')
  const userId = ref('')
  let loadSequence = 0

  const otherDevices = computed(() => devices.value.filter((device) => !isCurrentDevice(device.deviceId)))

  function isCurrentDevice(deviceId: string): boolean {
    return deviceId === currentDeviceId.value
  }

  /**
   * 读本地 crypto store 的设备验证状态。
   *
   * 必须同时取 `crossSigningVerified`：`isVerified()` 会把「本机手动标记」也算作已验证，
   * 直接拿它渲染「已验证」会让一个从未做过身份验证的设备被显示成可信。
   */
  async function resolveFlags(
    currentUserId: string,
    deviceId: string
  ): Promise<{ isVerified: boolean; crossSigningVerified: boolean }> {
    if (!currentUserId) return { isVerified: false, crossSigningVerified: false }
    try {
      const status = await matrixCryptoService.getDeviceVerificationStatus(currentUserId, deviceId)
      return { isVerified: status.verified, crossSigningVerified: status.crossSigningVerified }
    } catch {
      return { isVerified: false, crossSigningVerified: false }
    }
  }

  /**
   * 加载设备列表。
   *
   * @param options.silent 静默刷新：不驱动整页 loading，失败也不清空现有列表。
   *   用于 keep-alive 重新激活时的后台刷新，避免每次切 Tab 回来闪骨架、或一次抖动把列表清空。
   * @returns 是否加载成功；失败时清空列表（非静默）并记录日志，提示文案由页面决定
   */
  async function loadDevices(options: { silent?: boolean } = {}): Promise<boolean> {
    const silent = options.silent === true
    const sequence = ++loadSequence
    if (!silent) {
      loading.value = true
    }
    try {
      // K-57：深链 / 冷启动进入时 DeviceManager 可能尚未就绪，先等待再取会话列表。
      // K-76：当前设备 ID 必须在等待之后读取，否则拿不到 client 会得到空值，
      // 导致当前设备被当作「其他设备」传给 SDK 批量删除并报 Cannot delete the current device。
      await matrixDeviceService.waitForDeviceManager?.()

      // 会话上下文同样要在等待之后读取：冷启动时 client 尚未建立，提前取值会把 userId 固定为空，
      // 导致设备验证等入口在页面数据已加载后被判为未登录。
      const sessionContext = matrixEncryptionContextService.getCurrentSessionContext()
      userId.value = sessionContext.userId ?? ''
      currentDeviceId.value = matrixDeviceService.getCurrentDeviceId() ?? sessionContext.deviceId ?? ''

      const rawDevices = (await matrixDeviceService.getDevices()) as Array<Device & DeviceSessionRecord>
      // K-42：并发加载（van-list @load 与 onMounted/刷新同时触发）或服务端重复行会导致同一设备渲染两次，
      // 按 deviceId 去重，只保留首次出现的行。
      const seen = new Set<string>()
      const rows: DeviceSessionInfo[] = []
      for (const raw of rawDevices) {
        const row = normalizeDevice(raw)
        if (!row || seen.has(row.deviceId)) continue
        seen.add(row.deviceId)
        rows.push(row)
      }

      await Promise.all(
        rows.map(async (row) => {
          const flags = await resolveFlags(userId.value, row.deviceId)
          row.isVerified = flags.isVerified
          row.crossSigningVerified = flags.crossSigningVerified
        })
      )

      // K-58：标记未上传 device_keys 的历史设备，UI 据此禁用验证入口。
      if (userId.value) {
        const keyIds = await matrixDeviceService.getUserDeviceIdsWithKeys?.(userId.value)
        if (keyIds) {
          for (const row of rows) {
            row.hasDeviceKeys = keyIds.has(row.deviceId)
          }
        }
      }

      if (sequence !== loadSequence) return true
      devices.value = rows
      return true
    } catch (err) {
      logger.error('Failed to load device sessions:', err)
      if (!silent && sequence === loadSequence) {
        devices.value = []
      }
      return false
    } finally {
      if (!silent && sequence === loadSequence) {
        loading.value = false
      }
    }
  }

  async function deleteDevice(deviceId: string, auth?: AuthDict): Promise<void> {
    if (auth) {
      await matrixDeviceService.deleteDevice(deviceId, auth)
    } else {
      await matrixDeviceService.deleteDevice(deviceId)
    }
    // 静默刷新：避免整页 loading 卸载仍在等待 UIA 关闭的弹窗，导致遮罩残留
    await loadDevices({ silent: true })
  }

  async function deleteDevices(deviceIds: string[], auth?: AuthDict): Promise<void> {
    // K-76：SDK deleteDevices 会拒绝包含当前设备的请求，这里先过滤掉当前设备，避免整批失败。
    const targets = deviceIds.filter((deviceId) => !isCurrentDevice(deviceId))
    if (!targets.length) return
    if (auth) {
      await matrixDeviceService.deleteDevices(targets, auth)
    } else {
      await matrixDeviceService.deleteDevices(targets)
    }
    await loadDevices({ silent: true })
  }

  async function renameDevice(deviceId: string, displayName: string): Promise<void> {
    await matrixDeviceService.updateDevice(deviceId, displayName)
    await loadDevices()
  }

  /** 对指定设备发起 SAS 验证，返回事务 ID。 */
  async function startVerification(deviceId: string): Promise<string> {
    if (!userId.value) {
      throw new Error('No active session user for device verification')
    }
    // K-58：无 device_keys 的旧设备无法参与验证，发起前拦截并给出明确原因。
    const target = devices.value.find((device) => device.deviceId === deviceId)
    if (target && !target.hasDeviceKeys) {
      throw new Error('DEVICE_NOT_KNOWN: 该设备未上传加密密钥，无法进行设备验证')
    }
    return matrixVerificationService.startSasVerification(userId.value, deviceId)
  }

  return {
    loading,
    devices,
    currentDeviceId,
    userId,
    otherDevices,
    isCurrentDevice,
    loadDevices,
    deleteDevice,
    deleteDevices,
    renameDevice,
    startVerification
  }
}
