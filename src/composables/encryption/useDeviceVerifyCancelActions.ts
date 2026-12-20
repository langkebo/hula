import type { Ref, WritableComputedRef } from 'vue'
import type { useI18n } from 'vue-i18n'
import type { VerificationTransaction } from '@/services/matrix/crypto/MatrixVerificationService'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('DeviceVerify')

type DeviceVerifyTranslate = ReturnType<typeof useI18n>['t']
type FeedbackType = 'info' | 'warning' | 'success' | 'error'

/** 取消/拒绝动作所需的外部依赖（由 useDeviceVerifyDialog 注入） */
export interface DeviceVerifyCancelActionsDeps {
  t: DeviceVerifyTranslate
  showFeedback: (message: string, type: FeedbackType) => void
  encryption: {
    cancelVerification(transactionId: string, reason: string): Promise<void>
  }
  visible: WritableComputedRef<boolean>
  loading: Ref<boolean>
  transactionId: Ref<string | null>
  cancelReason: Ref<string>
  showCancelReason: Ref<boolean>
  getInboundRequest: () => VerificationTransaction | null | undefined
  resetState: () => void
  loadPendingVerifications: () => Promise<void>
}

/**
 * 设备验证对话框的取消 / 拒绝动作。
 *
 * 从 `useDeviceVerifyDialog.ts` 原样提取：只负责取消事务、关闭对话框与复位状态，
 * 不参与 SAS 状态机，避免对话框文件继续膨胀。
 */
export function useDeviceVerifyCancelActions(deps: DeviceVerifyCancelActionsDeps) {
  const {
    t,
    showFeedback,
    encryption,
    visible,
    loading,
    transactionId,
    cancelReason,
    showCancelReason,
    getInboundRequest,
    resetState,
    loadPendingVerifications
  } = deps

  async function declinePendingRequest(txId: string) {
    loading.value = true
    try {
      await encryption.cancelVerification(txId, 'declined')
      showFeedback(t('setting.encryption.device_verify_dialog.declined_success'), 'success')
      await loadPendingVerifications()
    } catch (error) {
      logger.error('Failed to decline verification request:', error)
      showFeedback(t('setting.encryption.device_verify_dialog.declined_failed'), 'error')
    } finally {
      loading.value = false
    }
  }

  async function handleDecline() {
    const inboundRequest = getInboundRequest()
    if (!inboundRequest) return
    loading.value = true
    try {
      await encryption.cancelVerification(inboundRequest.transactionId, 'declined')
      showFeedback(t('setting.encryption.device_verify_dialog.declined_success'), 'success')
      visible.value = false
      resetState()
    } catch (error) {
      logger.error('Failed to decline verification request:', error)
      showFeedback(t('setting.encryption.device_verify_dialog.declined_failed'), 'error')
    } finally {
      loading.value = false
    }
  }

  async function cancelActiveVerification(reason: string) {
    if (transactionId.value) {
      try {
        await encryption.cancelVerification(transactionId.value, reason)
      } catch (err) {
        logger.error('Failed to cancel verification:', err)
      }
    }
  }

  async function handleCancel() {
    await cancelActiveVerification('User cancelled verification')
    visible.value = false
    resetState()
  }

  async function handleCancelWithReason() {
    const reason = cancelReason.value.trim() || 'User cancelled verification'
    loading.value = true
    try {
      await cancelActiveVerification(reason)
      showFeedback(t('setting.encryption.device_verify_dialog.cancel_success'), 'success')
      visible.value = false
      resetState()
    } catch (error) {
      logger.error('Failed to cancel verification:', error)
      showFeedback(t('setting.encryption.device_verify_dialog.cancel_failed'), 'error')
    } finally {
      loading.value = false
    }
  }

  function hideCancelReason() {
    showCancelReason.value = false
    cancelReason.value = ''
  }

  function handleClose() {
    visible.value = false
    resetState()
  }

  return {
    declinePendingRequest,
    handleDecline,
    cancelActiveVerification,
    handleCancel,
    handleCancelWithReason,
    hideCancelReason,
    handleClose
  }
}
