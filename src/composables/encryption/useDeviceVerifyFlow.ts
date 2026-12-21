import { computed, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { matrixVerificationService } from '@/services/matrix/crypto/MatrixVerificationService'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('useDeviceVerifyFlow')

type VerificationStep =
  | 'intro'
  | 'pending'
  | 'showKey'
  | 'success'
  /** 本端已确认，但对端尚未确认（设备还未进入已验证状态）。不是失败，也不是成功。 */
  | 'awaiting'
  | 'rejected'
  | 'cancelled'
  | 'failed'

interface PendingRequest {
  transactionId: string
  userId: string
  deviceId: string
  methods: string[]
  timestamp: number
}

interface UseDeviceVerifyFlowOptions {
  userId?: string
  deviceId?: string
  transactionId?: string
}

type VerifyFailureAction = 'start' | 'accept' | 'loadSas' | 'confirm'

interface FailedAttempt {
  action: VerifyFailureAction
  transactionId?: string
  userId?: string
  deviceId?: string
  match?: boolean
}

/**
 * 跨端设备验证流程 composable
 * PC 端 DeviceVerifyDialog.vue 与移动端 MobileDeviceVerifyDialog.vue 共用此逻辑
 */
export function useDeviceVerifyFlow(options: UseDeviceVerifyFlowOptions = {}) {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()

  const step = ref<VerificationStep>('intro')
  const loading = ref(false)
  const emojis = ref<Array<{ emoji: string; description: string }>>([])
  /** decimal SAS（三个 0-8191 数字），emoji 方法未协商时使用 */
  const sasDecimal = ref<number[]>([])
  const pendingRequests = ref<PendingRequest[]>([])
  const currentTransactionId = ref<string | null>(options.transactionId ?? null)
  const targetUserId = ref<string>(options.userId ?? '')
  const targetDeviceId = ref<string>(options.deviceId ?? '')
  const errorMessage = ref<string | null>(null)
  /** 记录最近一次失败的操作，供「重试」按原操作重放（不降级为指纹、不静默成功） */
  const failedAttempt = ref<FailedAttempt | null>(null)

  const canRetry = computed(() => failedAttempt.value !== null)
  const isIdle = computed(() => step.value === 'intro')
  const isVerifying = computed(() => ['pending', 'showKey'].includes(step.value))
  // `awaiting` 也算终态：流程已交回给用户，只是结果还没判定为成功。
  const isFinished = computed(() => ['success', 'awaiting', 'rejected', 'cancelled', 'failed'].includes(step.value))

  let unsubscribeTerminal: (() => void) | null = null

  const clearTerminalSubscription = (): void => {
    unsubscribeTerminal?.()
    unsubscribeTerminal = null
  }

  const refreshPendingRequests = async (): Promise<void> => {
    try {
      const list = (await matrixVerificationService.getPendingVerifications?.()) as PendingRequest[]
      pendingRequests.value = list ?? []
    } catch (err) {
      logger.warn('Failed to load pending verifications', err)
    }
  }

  /**
   * 订阅当前事务的终态：远端取消 / 本地取消时清理 pending 与当前事务，
   * 避免界面停留在 showKey 等旧步骤，随后再点取消撞上 request not found。
   */
  const bindTransactionTerminal = (transactionId: string | null): void => {
    clearTerminalSubscription()
    if (!transactionId) return
    if (typeof matrixVerificationService.subscribeTransactionTerminal !== 'function') return
    const boundId = transactionId
    unsubscribeTerminal = matrixVerificationService.subscribeTransactionTerminal(boundId, (event) => {
      if (currentTransactionId.value !== boundId) return
      clearTerminalSubscription()
      if (event.state === 'cancelled') {
        logger.info('Verification transaction cancelled', boundId)
        currentTransactionId.value = null
        errorMessage.value = null
        failedAttempt.value = null
        if (!['success', 'awaiting', 'rejected'].includes(step.value)) {
          step.value = 'cancelled'
        }
      }
      void refreshPendingRequests()
    })
  }

  /**
   * 等待并载入 SAS。
   *
   * 必须等：`startSasVerification` 只发出请求，SAS 要等对端接受后才产生。
   * 历史实现发完请求就进 `showKey`，此时 emojis 为空 —— 用户对着空网格点「匹配」，
   * 就是最典型的假安全信号。
   */
  const loadSas = async (transactionId: string): Promise<boolean> => {
    try {
      const sas = await matrixVerificationService.waitForSasView(transactionId, {
        shouldAbort: () => currentTransactionId.value !== transactionId
      })
      if (currentTransactionId.value !== transactionId) return false
      // 消费方（MobileDeviceVerifyDialog）读取 emoji.description，保持该字段名
      emojis.value = sas.emoji.map(([emoji, name]) => ({ emoji, description: name }))
      sasDecimal.value = sas.decimal ? [...sas.decimal] : []
      errorMessage.value = null
      failedAttempt.value = null
      step.value = 'showKey'
      return true
    } catch (err) {
      if (currentTransactionId.value !== transactionId) return false
      logger.error('loadSas failed', err)
      errorMessage.value = t('verification.errors.sas_failed')
      failedAttempt.value = { action: 'loadSas', transactionId }
      step.value = 'failed'
      showFeedback(errorMessage.value, 'error')
      return false
    }
  }

  const startSas = async (userId?: string, deviceId?: string): Promise<boolean> => {
    const uid = userId ?? targetUserId.value
    const did = deviceId ?? targetDeviceId.value
    if (!uid || !did) {
      showFeedback(t('verification.errors.start_failed'), 'error')
      return false
    }

    if (loading.value) return false
    loading.value = true
    step.value = 'pending'
    errorMessage.value = null
    failedAttempt.value = null

    let txnId: string | null = null
    try {
      // 本账号其它设备走专用入口，避免把当前会话 deviceId 误当目标
      const isOwnUser = matrixVerificationService.getCurrentUserId?.() === uid
      txnId = isOwnUser
        ? await matrixVerificationService.startSasVerificationWithCurrentUser(did)
        : await matrixVerificationService.startSasVerification(uid, did)
      currentTransactionId.value = txnId
      bindTransactionTerminal(txnId)
      targetUserId.value = uid
      targetDeviceId.value = did
    } catch (err) {
      logger.error('startSas failed', err)
      errorMessage.value = t('verification.errors.start_failed')
      failedAttempt.value = { action: 'start', userId: uid, deviceId: did }
      step.value = 'failed'
      showFeedback(errorMessage.value, 'error')
      return false
    } finally {
      loading.value = false
    }

    // 保持 `pending`（等待对方接受）直到 SAS 真正就绪
    return txnId ? loadSas(txnId) : false
  }

  const acceptVerification = async (transactionId: string): Promise<boolean> => {
    if (loading.value) return false
    loading.value = true
    errorMessage.value = null
    failedAttempt.value = null
    try {
      await matrixVerificationService.acceptVerification(transactionId)
      currentTransactionId.value = transactionId
      bindTransactionTerminal(transactionId)
      // 补齐对端身份：接受入站请求时 options 里没有 userId/deviceId，若沿用空值，
      // 后续「等待设备已验证」无法定位目标，验证成功也会被判成 awaiting。
      let resolved = pendingRequests.value.find((req) => req.transactionId === transactionId)
      if (!resolved) {
        const pending = (await matrixVerificationService.getPendingVerifications().catch(() => [])) ?? []
        resolved = pending.find((req) => req.transactionId === transactionId)
      }
      if (resolved) {
        targetUserId.value = resolved.userId
        targetDeviceId.value = resolved.deviceId
      }
    } catch (err) {
      logger.error('acceptVerification failed', err)
      errorMessage.value = t('verification.errors.accept_failed')
      failedAttempt.value = { action: 'accept', transactionId }
      step.value = 'failed'
      showFeedback(errorMessage.value, 'error')
      return false
    } finally {
      loading.value = false
    }

    // 没有可展示的 SAS 时绝不能进入 showKey
    return loadSas(transactionId)
  }

  /**
   * 用户对 SAS 作出判定。
   *
   * @param match `true` = emoji 与对端一致
   * @returns `true` **仅当设备确实已进入已验证状态**（或用户明确判定不匹配）；
   *          对端尚未确认时返回 `false` 且 `step` 为 `awaiting`——调用方不得据此宣称验证成功。
   */
  const confirmSas = async (match: boolean): Promise<boolean> => {
    const transactionId = currentTransactionId.value
    if (!transactionId) {
      return false
    }
    if (loading.value) return false
    loading.value = true
    errorMessage.value = null
    failedAttempt.value = null
    try {
      if (!match) {
        // 不匹配：发送 m.mismatched_sas，让对端明确知道是 SAS 不一致而非普通取消
        await matrixVerificationService.mismatchSas(transactionId)
        step.value = 'rejected'
        return true
      }

      // SDK confirmSas 仅表示"本端已确认 emoji 一致",无 match 参数；
      // 协议可能尚未收尾，更不代表设备已被信任。
      await matrixVerificationService.confirmSas(transactionId)

      // 以 crypto store 的真实状态为准：对端点「不匹配」或压根没确认时，这里必须是 false。
      const verified = await matrixVerificationService.waitForDeviceVerified(targetUserId.value, targetDeviceId.value, {
        shouldAbort: () => currentTransactionId.value !== transactionId
      })
      if (currentTransactionId.value !== transactionId) return false

      step.value = verified ? 'success' : 'awaiting'
      return verified
    } catch (err) {
      if (currentTransactionId.value !== transactionId) return false
      logger.error('confirmSas failed', err)
      errorMessage.value = t('verification.errors.confirm_failed')
      failedAttempt.value = { action: 'confirm', transactionId, match }
      step.value = 'failed'
      showFeedback(errorMessage.value, 'error')
      return false
    } finally {
      loading.value = false
    }
  }

  /**
   * 按失败前的操作重放（重试按钮入口）。
   * `loadSas` 重试保持同一事务重等 SAS；`confirm` 重试沿用用户上次的判定。
   */
  const retry = async (): Promise<boolean> => {
    const attempt = failedAttempt.value
    if (!attempt || loading.value) return false
    failedAttempt.value = null
    errorMessage.value = null
    switch (attempt.action) {
      case 'start':
        return startSas(attempt.userId, attempt.deviceId)
      case 'accept':
        return attempt.transactionId ? acceptVerification(attempt.transactionId) : false
      case 'loadSas': {
        const transactionId = attempt.transactionId
        if (!transactionId || currentTransactionId.value !== transactionId) return false
        loading.value = true
        step.value = 'pending'
        try {
          return await loadSas(transactionId)
        } finally {
          loading.value = false
        }
      }
      case 'confirm':
        return confirmSas(attempt.match ?? true)
    }
  }

  const cancelVerification = async (reason: string = 'user_cancelled'): Promise<void> => {
    const transactionId = currentTransactionId.value
    errorMessage.value = null
    failedAttempt.value = null
    if (!transactionId) {
      step.value = 'cancelled'
      void refreshPendingRequests()
      return
    }
    try {
      await matrixVerificationService.cancelVerification(transactionId, reason)
      // 服务在本地取消成功时会广播 terminal 事件；若事务早已结束则这里是唯一清理点
      if (currentTransactionId.value === transactionId) {
        clearTerminalSubscription()
        currentTransactionId.value = null
        step.value = 'cancelled'
        void refreshPendingRequests()
      }
    } catch (err) {
      logger.warn('cancelVerification failed', err)
    } finally {
      if (currentTransactionId.value === transactionId) {
        currentTransactionId.value = null
      }
      step.value = 'cancelled'
    }
  }

  const reset = (): void => {
    clearTerminalSubscription()
    step.value = 'intro'
    emojis.value = []
    sasDecimal.value = []
    errorMessage.value = null
    failedAttempt.value = null
    currentTransactionId.value = options.transactionId ?? null
    targetUserId.value = options.userId ?? ''
    targetDeviceId.value = options.deviceId ?? ''
    bindTransactionTerminal(currentTransactionId.value)
  }

  onUnmounted(() => {
    clearTerminalSubscription()
    if (isVerifying.value && currentTransactionId.value) {
      void cancelVerification('component_unmounted').catch(() => {
        /* swallow */
      })
    }
  })

  // 选项直接传入 transactionId（如外部指定事务）时同样订阅终态
  bindTransactionTerminal(currentTransactionId.value)

  return {
    // state
    step,
    loading,
    emojis,
    sasDecimal,
    pendingRequests,
    currentTransactionId,
    targetUserId,
    targetDeviceId,
    errorMessage,
    // getters
    canRetry,
    isIdle,
    isVerifying,
    isFinished,
    // actions
    refreshPendingRequests,
    startSas,
    acceptVerification,
    confirmSas,
    retry,
    cancelVerification,
    reset
  }
}
