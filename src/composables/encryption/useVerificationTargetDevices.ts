import type { Ref } from 'vue'
import { computed, ref } from 'vue'
import { matrixDeviceService } from '@/services/matrix/user/MatrixDeviceService'
import { createLogger } from '@/utils/Logger'
import type { DeviceOption } from './deviceVerifyDialogTypes'

const logger = createLogger('DeviceVerify')

/** 当前会话上下文的最小字段集合 */
export interface VerificationSessionContextLike {
  userId?: string | null
  deviceId?: string | null
}

export interface UseVerificationTargetDevicesOptions {
  targetUserId: Ref<string>
  targetDeviceId: Ref<string>
  getSessionContext: () => VerificationSessionContextLike
}

/**
 * 设备验证对话框的目标设备列表管理。
 *
 * 跨用户验证与「本账号其它设备」验证都需要通过 `keys/query` 拉取目标用户设备；
 * 本账号场景必须排除当前会话设备，恰好一台时自动选中，多台留空强制显式选择。
 *
 * @returns 目标设备列表、加载态、身份判定与加载动作
 */
export function useVerificationTargetDevices({
  targetUserId,
  targetDeviceId,
  getSessionContext
}: UseVerificationTargetDevicesOptions) {
  /** 目标用户的可选设备（跨用户验证与本账号其它设备验证均填充） */
  const targetDevices = ref<DeviceOption[]>([])
  /** 设备列表加载中，用于避免空态提示闪烁 */
  const devicesLoading = ref(false)

  /** 是否在验证「别人」的设备（目标用户与会话用户不同） */
  const isVerifyingOtherUser = computed(() => {
    const selfUserId = getSessionContext().userId ?? ''
    return !!targetUserId.value && !!selfUserId && targetUserId.value !== selfUserId
  })

  /** 是否在验证本账号的其它设备（当前会话之外） */
  const isVerifyingOwnUser = computed(() => {
    const selfUserId = getSessionContext().userId ?? ''
    return !!targetUserId.value && !!selfUserId && targetUserId.value === selfUserId
  })

  /**
   * 拉取目标用户的设备列表（跨用户验证与本账号其它设备验证均需要）。
   * 必须走 `keys/query`：`GET /devices` 无 `{user_id}` 段，查他人恒空。
   * 本账号场景排除当前会话设备；恰好一台自动选中，多台留空强制显式选择。
   */
  async function loadTargetDevices() {
    targetDevices.value = []
    if (!isVerifyingOtherUser.value && !isVerifyingOwnUser.value) return

    devicesLoading.value = true
    try {
      const devices = await matrixDeviceService.getUserDevices(targetUserId.value)
      const currentDeviceId = getSessionContext().deviceId || ''
      const options = devices
        .filter((device) => !(isVerifyingOwnUser.value && device.device_id === currentDeviceId))
        .map((device) => ({
          deviceId: device.device_id,
          displayName: device.display_name || undefined
        }))
      targetDevices.value = options

      // 未显式指定目标设备时，恰好一台可选设备则自动选中，多台留空强制选择；
      // 显式传入的 deviceId（来自设备列表点击）已在 resetState 排除当前设备。
      if (!targetDeviceId.value && targetDevices.value.length === 1) {
        targetDeviceId.value = targetDevices.value[0].deviceId
      }
    } catch (err) {
      // getUserDevices 自身已经吞异常返回空数组，这里只兜底并保留诊断痕迹
      logger.error('Failed to load target user devices:', err)
      targetDevices.value = []
    } finally {
      devicesLoading.value = false
    }
  }

  return {
    targetDevices,
    devicesLoading,
    isVerifyingOtherUser,
    isVerifyingOwnUser,
    loadTargetDevices
  }
}
