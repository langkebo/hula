import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useEncryption } from '@/composables/encryption'
import { useDeviceVerifyCancelActions } from '@/composables/encryption/useDeviceVerifyCancelActions'
import { useDeviceVerifyFailureState } from '@/composables/encryption/useDeviceVerifyFailureState'
import { useDeviceVerifySasState } from '@/composables/encryption/useDeviceVerifySasState'
import { useVerificationTargetDevices } from '@/composables/encryption/useVerificationTargetDevices'
import type { VerificationTransaction } from '@/services/matrix/crypto/MatrixVerificationService'
import { createLogger } from '@/utils/Logger'
import type { UseDeviceVerifyDialogOptions } from './deviceVerifyDialogTypes'

export type { DeviceOption, DeviceVerifyDialogProps } from './deviceVerifyDialogTypes'

const logger = createLogger('DeviceVerify')

/** 设备验证对话框步骤状态机 */
type DeviceVerifyStep = 'intro' | 'pendingList' | 'showKey' | 'success' | 'awaiting' | 'rejected'

/**
 * PC 端 DeviceVerifyDialog 状态机 composable
 * 封装 SAS 验证流程：request → accept → show SAS → confirm → done
 * 通过 useEncryption 服务层调用 Matrix，不直接依赖 SDK
 */
export function useDeviceVerifyDialog({ props, emit, visible }: UseDeviceVerifyDialogOptions) {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()
  const encryption = useEncryption()

  const step = ref<DeviceVerifyStep>('intro')
  const loading = ref(false)
  const { failureMessage, failedAction, failedAcceptRequest, canRetry, clearFailure, failVerification } =
    useDeviceVerifyFailureState(step)

  const sas = useDeviceVerifySasState({
    waitForSasView: (transactionId, options) => encryption.waitForSasView(transactionId, options),
    onUnavailable: () => {
      logger.error('SAS unavailable; abort (no fingerprint fallback)')
      const message = t('setting.encryption.device_verify_dialog.sas_unavailable')
      showFeedback(message, 'error')
      failVerification('sas', message)
    }
  })
  const { sasReady, sasEmojis, sasDecimal, sasConfirmed } = sas
  const transactionId = ref<string | null>(null)
  const targetUserId = ref<string>('')
  const targetDeviceId = ref<string>('')
  const cancelReason = ref('')
  const showCancelReason = ref(false)
  const pendingVerifications = ref<VerificationTransaction[]>([])
  const { targetDevices, devicesLoading, isVerifyingOtherUser, isVerifyingOwnUser, loadTargetDevices } =
    useVerificationTargetDevices({
      targetUserId,
      targetDeviceId,
      getSessionContext: () => encryption.getCurrentSessionContext()
    })

  const currentStepIndex = computed(() => {
    switch (step.value) {
      case 'intro':
      case 'pendingList':
        return 1
      case 'showKey':
        return 2
      case 'success':
      case 'awaiting':
      case 'rejected':
        return 3
      default:
        return 1
    }
  })

  function resetState(initialInboundRequest: VerificationTransaction | null = null) {
    step.value = 'intro'
    clearFailure()
    sas.reset()
    loading.value = false
    cancelReason.value = ''
    showCancelReason.value = false
    pendingVerifications.value = []
    targetDevices.value = []
    devicesLoading.value = false

    if (initialInboundRequest) {
      transactionId.value = initialInboundRequest.transactionId
      targetUserId.value = initialInboundRequest.userId
      targetDeviceId.value = initialInboundRequest.deviceId
      return
    }

    transactionId.value = null
    const sessionContext = encryption.getCurrentSessionContext()
    // props.userId 优先：调用方可显式指定「验证谁」，缺省才回到「验证本账号其它设备」
    targetUserId.value = props.userId || sessionContext.userId || ''
    // 任何出站验证都不得把当前会话 deviceId 当作目标：跨用户会拼出
    // (对方 userId, 我的 deviceId) 的无效事务，本账号自验证则会「自己验证自己」。
    // 当前设备一律忽略，等设备列表选好其它设备再发起。
    const providedDeviceId = props.deviceId || ''
    const isCurrentDevice = !!providedDeviceId && providedDeviceId === (sessionContext.deviceId || '')
    const isOwnTarget = !!sessionContext.userId && targetUserId.value === sessionContext.userId
    targetDeviceId.value = isOwnTarget && isCurrentDevice ? '' : providedDeviceId
  }

  watch(
    () => props.inboundRequest,
    (newVal) => {
      resetState(newVal ?? null)
    },
    { immediate: true }
  )

  watch(
    () => [props.show, props.initialMode, props.userId, props.deviceId] as const,
    async ([show]) => {
      if (show) {
        resetState(props.inboundRequest || null)
        await loadTargetDevices()
        await loadPendingVerifications()
      }
    },
    { immediate: true }
  )

  async function loadPendingVerifications() {
    try {
      pendingVerifications.value = await encryption.getPendingVerifications()
    } catch (err) {
      logger.error('Failed to load pending verifications:', err)
      pendingVerifications.value = []
    }
  }

  function openPendingList() {
    step.value = 'pendingList'
    loadPendingVerifications()
  }

  function backToIntro() {
    step.value = 'intro'
  }

  async function acceptPendingRequest(req: VerificationTransaction) {
    clearFailure()
    loading.value = true
    try {
      await encryption.acceptVerification(req.transactionId)
      transactionId.value = req.transactionId
      targetUserId.value = req.userId
      targetDeviceId.value = req.deviceId
      step.value = 'showKey'
      showFeedback(t('setting.encryption.device_verify_dialog.accepted_success'), 'success')
      await loadPendingVerifications()
    } catch (error) {
      logger.error('Failed to accept verification request:', error)
      const message = t('setting.encryption.device_verify_dialog.accepted_failed')
      showFeedback(message, 'error')
      failVerification('accept', message, req)
    } finally {
      loading.value = false
    }
    if (step.value === 'showKey' && transactionId.value) {
      const txId = transactionId.value
      await sas.load(txId, () => transactionId.value === txId)
    }
  }

  const {
    declinePendingRequest,
    handleDecline,
    cancelActiveVerification,
    handleCancel,
    handleCancelWithReason,
    hideCancelReason,
    handleClose
  } = useDeviceVerifyCancelActions({
    t,
    showFeedback,
    encryption,
    visible,
    loading,
    transactionId,
    cancelReason,
    showCancelReason,
    getInboundRequest: () => props.inboundRequest,
    resetState: () => resetState(),
    loadPendingVerifications
  })

  /** 本机会话上下文是否可用（区分「没选设备」与「crypto 未就绪」，设备守卫仅在前者生效）。 */
  function hasLocalDeviceContext(): boolean {
    try {
      const sessionContext = encryption.getCurrentSessionContext()
      return !!sessionContext.userId && !!sessionContext.deviceId
    } catch {
      return false
    }
  }

  async function startVerification() {
    // 出站验证必须指名「其它设备」：跨用户/本账号其它设备均由设备列表选择，
    // 未选或误选当前会话设备都会产生无效事务。
    const selectedCurrentDevice =
      !!targetDeviceId.value && targetDeviceId.value === (encryption.getCurrentSessionContext().deviceId || '')
    if (
      !transactionId.value &&
      (!targetDeviceId.value || (isVerifyingOwnUser.value && selectedCurrentDevice)) &&
      hasLocalDeviceContext()
    ) {
      showFeedback(t('setting.encryption.device_verify_dialog.select_device_required'), 'warning')
      return
    }

    clearFailure()
    loading.value = true

    try {
      const sessionContext = encryption.getCurrentSessionContext()
      const currentUserId = sessionContext.userId
      const currentDeviceId = sessionContext.deviceId

      if (!currentUserId || !currentDeviceId) {
        throw new Error('Device context unavailable')
      }

      if (transactionId.value) {
        // 入站请求：接受后才有 SAS
        await encryption.acceptVerification(transactionId.value)
      } else {
        // 出站请求：本账号其它设备走 startSasVerificationWithCurrentUser(deviceId)，
        // 跨用户走 (userId, deviceId)；SAS 仍需等对端接受后才产生。
        transactionId.value = isVerifyingOwnUser.value
          ? await encryption.startSasVerificationWithCurrentUser(targetDeviceId.value)
          : await encryption.startSasVerification(targetUserId.value, targetDeviceId.value)
      }
      step.value = 'showKey'
    } catch (error) {
      logger.warn('Failed to start/accept verification:', error)
      const message = transactionId.value
        ? t('verification.errors.accept_failed')
        : t('verification.errors.start_failed')
      showFeedback(message, 'error')
      failVerification('start', message)
    } finally {
      loading.value = false
    }

    // 等待 SAS 不占 loading：让用户在等待期间看到「等待对方接受」并能取消
    if (step.value === 'showKey' && transactionId.value) {
      const txId = transactionId.value
      await sas.load(txId, () => transactionId.value === txId)
    }
  }

  async function handleConfirm() {
    // 唯一的安全信号：用户明确勾选过「emoji 一致」且 SAS 确实已就绪。
    // 缺任一条件直接拒绝，绝不发送确认（历史实现无此守卫，无比对也能完成验证）。
    if (!sasReady.value || !sasConfirmed.value) {
      logger.warn('忽略确认请求：SAS 未就绪或用户未勾选一致性')
      return
    }

    loading.value = true

    try {
      const txId = transactionId.value
      if (!txId) {
        throw new Error('No active verification transaction to confirm.')
      }

      // confirmSas 仅发送本端 MAC；协议可能尚未收尾，更不代表设备已被信任。
      await encryption.confirmSas(txId)

      // 以 crypto store 的真实状态为准：对端点「不匹配」或未确认时必须是 false，
      // 否则会在对端还没确认时就宣告「验证成功」。
      const verified = await encryption.waitForDeviceVerified(targetUserId.value, targetDeviceId.value, {
        shouldAbort: () => transactionId.value !== txId
      })
      if (transactionId.value !== txId) return

      if (!verified) {
        // 本端已确认，但对端尚未确认：不是失败，也不能算成功
        step.value = 'awaiting'
        return
      }

      step.value = 'success'
      emit('success')
      showFeedback(t('setting.encryption.verify_success'), 'success')
    } catch (error) {
      logger.error('Device verification failed:', error)
      const message = t('verification.errors.confirm_failed')
      showFeedback(message, 'error')
      failVerification('confirm', message)
    } finally {
      loading.value = false
    }
  }

  async function handleReject() {
    clearFailure()
    await cancelActiveVerification('User rejected verification')
    step.value = 'rejected'
  }

  /**
   * 失败后按原操作重试，不降级为设备指纹、不静默当作成功。
   */
  async function retryVerification() {
    const action = failedAction.value
    if (!action || loading.value) return
    const acceptRequest = failedAcceptRequest.value
    clearFailure()

    switch (action) {
      case 'accept':
        if (acceptRequest) await acceptPendingRequest(acceptRequest)
        return
      case 'start':
        await startVerification()
        return
      case 'confirm':
        await handleConfirm()
        return
      case 'sas': {
        const txId = transactionId.value
        if (!txId) return
        loading.value = true
        step.value = 'showKey'
        try {
          await sas.load(txId, () => transactionId.value === txId)
        } finally {
          loading.value = false
        }
        return
      }
    }
  }

  return {
    // state
    step,
    loading,
    sasReady,
    sasEmojis,
    sasDecimal,
    sasConfirmed,
    transactionId,
    targetUserId,
    targetDeviceId,
    cancelReason,
    showCancelReason,
    pendingVerifications,
    targetDevices,
    devicesLoading,
    failureMessage,
    failedAction,
    // getters
    currentStepIndex,
    isVerifyingOtherUser,
    isVerifyingOwnUser,
    canRetry,
    // actions
    resetState,
    loadPendingVerifications,
    loadTargetDevices,
    openPendingList,
    backToIntro,
    acceptPendingRequest,
    declinePendingRequest,
    handleDecline,
    handleCancel,
    handleCancelWithReason,
    hideCancelReason,
    handleClose,
    startVerification,
    handleConfirm,
    handleReject,
    retryVerification
  }
}
