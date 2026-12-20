import { computed, type Ref, ref } from 'vue'
import type { VerificationTransaction } from '@/services/matrix/crypto/MatrixVerificationService'

/** 失败后允许重试的操作类型 */
export type DeviceVerifyFailedAction = 'start' | 'accept' | 'confirm' | 'sas'

/** 对话框步骤（本模块只需置为 rejected） */
type DialogStep = 'intro' | 'pendingList' | 'showKey' | 'success' | 'awaiting' | 'rejected'

/**
 * 设备验证对话框的失败态与重试信息。
 *
 * 从 `useDeviceVerifyDialog.ts` 原样提取：记录失败的动作与提示文案，
 * 供 UI 展示失败原因并按原操作重试（不降级为设备指纹、不静默当作成功）。
 *
 * @param step 对话框步骤 ref；失败时会被置为 `rejected`
 */
export function useDeviceVerifyFailureState(step: Ref<DialogStep>) {
  const failureMessage = ref<string | null>(null)
  const failedAction = ref<DeviceVerifyFailedAction | null>(null)
  const failedAcceptRequest = ref<VerificationTransaction | null>(null)
  const canRetry = computed(() => failedAction.value !== null)

  function clearFailure() {
    failureMessage.value = null
    failedAction.value = null
    failedAcceptRequest.value = null
  }

  function failVerification(
    action: DeviceVerifyFailedAction,
    message: string,
    acceptRequest: VerificationTransaction | null = null
  ) {
    failureMessage.value = message
    failedAction.value = action
    failedAcceptRequest.value = acceptRequest
    step.value = 'rejected'
  }

  return {
    failureMessage,
    failedAction,
    failedAcceptRequest,
    canRetry,
    clearFailure,
    failVerification
  }
}
