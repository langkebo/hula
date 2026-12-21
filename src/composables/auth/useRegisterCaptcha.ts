import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import type { CaptchaStatusResult } from '@/services/matrix/auth/MatrixAuthCaptcha'
import { MatrixAuthService } from '@/services/matrix/auth/MatrixAuthService'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('useRegisterCaptcha')

const POLL_INTERVAL_MS = 2000

export interface UseRegisterCaptchaOptions {
  /** 验证码类型（email / phone / image） */
  captchaType?: string
  /** 接收验证码的目标（邮箱或手机号） */
  target?: string
  /** 可选模板名 */
  templateName?: string
}

/**
 * 跨端验证码 composable（基于 SDK CaptchaManager）
 *
 * PC 端 CaptchaVerify.vue 与移动端 MobileCaptchaVerify.vue 共用此逻辑。
 *
 * 使用方式:
 * 1. 用户填写 target 后调用 send() 下发验证码（返回 captchaId）
 * 2. captchaInput 通过 v-model 绑定输入框
 * 3. 用户点击「验证」调用 verify()，成功后 verified 变为 true
 * 4. 发送后自动轮询 getCaptchaStatus，也可手动调用 pollStatus()
 */
export function useRegisterCaptcha(options: UseRegisterCaptchaOptions = {}) {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()

  /** 验证码类型 */
  const captchaType = ref(options.captchaType ?? 'email')
  /** 接收验证码的目标 */
  const target = ref(options.target ?? '')
  /** 下发成功后由后端返回的验证码 ID */
  const captchaId = ref<string | null>(null)
  /** 验证码有效期（秒） */
  const expiresIn = ref(0)
  /** 过期时间戳（毫秒） */
  const expiresAt = ref<number | null>(null)
  /** 当前验证码状态（pending / verified / expired / exhausted） */
  const status = ref<string>('idle')
  /** 用户输入的验证码，通过 v-model 绑定输入框 */
  const captchaInput = ref('')
  /** 发送验证码中 */
  const loading = ref(false)
  /** 验证中 */
  const verifying = ref(false)
  /** 是否已通过验证 */
  const verified = ref(false)
  /** 错误信息 */
  const errorMessage = ref<string | null>(null)

  let pollTimer: ReturnType<typeof setInterval> | null = null

  const stopPolling = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  /** 查询当前验证码状态 */
  const pollStatus = async (): Promise<CaptchaStatusResult | null> => {
    if (!captchaId.value) {
      return null
    }
    try {
      const result = await MatrixAuthService.getCaptchaStatus(captchaId.value)
      status.value = result.status
      expiresAt.value = result.expiresAt > 0 ? result.expiresAt : expiresAt.value
      if (result.verified || result.status === 'verified') {
        verified.value = true
        stopPolling()
        showFeedback(t('captcha.verify_success'), 'success')
      } else if (result.status === 'expired') {
        stopPolling()
        errorMessage.value = t('captcha.status_expired')
      } else if (result.status === 'exhausted') {
        stopPolling()
        errorMessage.value = t('captcha.status_exhausted')
      }
      return result
    } catch (err) {
      logger.warn('查询验证码状态失败', err)
      return null
    }
  }

  const startPolling = (): void => {
    stopPolling()
    pollTimer = setInterval(() => {
      void pollStatus()
    }, POLL_INTERVAL_MS)
  }

  /** 发送验证码 */
  const send = async (): Promise<boolean> => {
    const normalizedTarget = target.value.trim()
    if (!normalizedTarget) {
      errorMessage.value = t('captcha.target_required')
      showFeedback(errorMessage.value, 'error')
      return false
    }
    loading.value = true
    errorMessage.value = null
    try {
      const result = await MatrixAuthService.sendCaptcha(
        captchaType.value,
        normalizedTarget,
        options.templateName || undefined
      )
      captchaId.value = result.captchaId
      expiresIn.value = result.expiresIn
      if (result.captchaType) {
        captchaType.value = result.captchaType
      }
      status.value = 'pending'
      expiresAt.value = result.expiresIn > 0 ? Date.now() + result.expiresIn * 1000 : null
      captchaInput.value = ''
      verified.value = false
      showFeedback(t('captcha.status_sent'), 'success')
      startPolling()
      return true
    } catch (err) {
      logger.error('发送验证码失败', err)
      errorMessage.value = t('captcha.send_failed')
      showFeedback(errorMessage.value, 'error')
      return false
    } finally {
      loading.value = false
    }
  }

  /** 重新发送验证码 */
  const refresh = async (): Promise<boolean> => {
    return send()
  }

  /**
   * 验证用户输入
   * 成功:verified=true,返回 true
   * 失败:清空输入,verified=false,返回 false
   */
  const verify = async (): Promise<boolean> => {
    if (!captchaId.value) {
      errorMessage.value = t('captcha.send_required')
      showFeedback(errorMessage.value, 'error')
      return false
    }
    const code = captchaInput.value.trim()
    if (!code) {
      return false
    }
    verifying.value = true
    errorMessage.value = null
    try {
      const result = await MatrixAuthService.verifyCaptcha(captchaId.value, code)
      if (result.success) {
        verified.value = true
        status.value = 'verified'
        stopPolling()
        showFeedback(t('captcha.verify_success'), 'success')
        return true
      }
      verified.value = false
      errorMessage.value = t('captcha.verify_failed')
      showFeedback(errorMessage.value, 'error')
      captchaInput.value = ''
      return false
    } catch (err) {
      logger.error('验证码验证失败', err)
      verified.value = false
      errorMessage.value = t('captcha.verify_failed')
      showFeedback(errorMessage.value, 'error')
      captchaInput.value = ''
      return false
    } finally {
      verifying.value = false
    }
  }

  /** 清空输入与验证状态（保留已发送的 captchaId） */
  const reset = (): void => {
    captchaInput.value = ''
    verified.value = false
    errorMessage.value = null
  }

  return {
    captchaType,
    target,
    captchaId,
    expiresIn,
    expiresAt,
    status,
    captchaInput,
    loading,
    verifying,
    verified,
    errorMessage,
    send,
    refresh,
    verify,
    pollStatus,
    stopPolling,
    reset
  }
}
