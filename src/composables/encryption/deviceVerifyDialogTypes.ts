import type { WritableComputedRef } from 'vue'
import type { VerificationTransaction } from '@/services/matrix/crypto/MatrixVerificationService'

/** 供 UI 选择的目标设备（跨用户验证时由 keys/query 拉取） */
export interface DeviceOption {
  deviceId: string
  displayName?: string | undefined
}

/** DeviceVerifyDialog 组件入参 */
export interface DeviceVerifyDialogProps {
  show: boolean
  /**
   * 目标用户 MXID。
   *
   * - 缺省：验证**本账号**的其它设备（历史语义，`targetUserId` 取当前会话用户）
   * - 指定：验证**该用户**的设备（例如从消息锁徽章进入，验证发送方设备）
   */
  userId?: string
  deviceId?: string
  deviceName?: string
  inboundRequest?: VerificationTransaction | null
  initialMode?: 'sas'
}

/** DeviceVerifyDialog 组件事件签名 */
export type DeviceVerifyDialogEmit = {
  (e: 'update:show', value: boolean): void
  (e: 'success'): void
}

/** useDeviceVerifyDialog composable 入参 */
export interface UseDeviceVerifyDialogOptions {
  props: Readonly<DeviceVerifyDialogProps>
  emit: DeviceVerifyDialogEmit
  visible: WritableComputedRef<boolean>
}
