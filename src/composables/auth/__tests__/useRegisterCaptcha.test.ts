import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSendCaptcha, mockVerifyCaptcha, mockGetCaptchaStatus, mockShowFeedback, mockLoggerError, mockLoggerWarn } =
  vi.hoisted(() => ({
    mockSendCaptcha: vi.fn(),
    mockVerifyCaptcha: vi.fn(),
    mockGetCaptchaStatus: vi.fn(),
    mockShowFeedback: vi.fn(),
    mockLoggerError: vi.fn(),
    mockLoggerWarn: vi.fn()
  }))

vi.mock('@/services/matrix/auth/MatrixAuthService', () => ({
  MatrixAuthService: {
    sendCaptcha: mockSendCaptcha,
    verifyCaptcha: mockVerifyCaptcha,
    getCaptchaStatus: mockGetCaptchaStatus
  }
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: mockShowFeedback
  })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    error: mockLoggerError,
    warn: mockLoggerWarn,
    info: vi.fn()
  })
}))

import {
  makeCaptchaSendResult,
  makeCaptchaStatusResult,
  makeCaptchaVerify
} from '@/services/matrix/auth/__tests__/fixtures/captcha'
import { useRegisterCaptcha } from '../useRegisterCaptcha'

const CAPTCHA_ID = 'captcha-id-001'
const TARGET = 'user@example.com'

describe('useRegisterCaptcha', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSendCaptcha.mockResolvedValue(makeCaptchaSendResult({ captchaId: CAPTCHA_ID }))
    mockVerifyCaptcha.mockResolvedValue(makeCaptchaVerify())
    mockGetCaptchaStatus.mockResolvedValue(makeCaptchaStatusResult({ captchaId: CAPTCHA_ID }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('初始状态', () => {
    it('captchaType 默认 email,target 为空字符串', () => {
      const captcha = useRegisterCaptcha()
      expect(captcha.captchaType.value).toBe('email')
      expect(captcha.target.value).toBe('')
    })

    it('captchaId 初始为 null', () => {
      const captcha = useRegisterCaptcha()
      expect(captcha.captchaId.value).toBeNull()
    })

    it('captchaInput 初始为空字符串', () => {
      const captcha = useRegisterCaptcha()
      expect(captcha.captchaInput.value).toBe('')
    })

    it('loading 与 verifying 初始为 false', () => {
      const captcha = useRegisterCaptcha()
      expect(captcha.loading.value).toBe(false)
      expect(captcha.verifying.value).toBe(false)
    })

    it('verified 初始为 false,errorMessage 为 null,status 为 idle', () => {
      const captcha = useRegisterCaptcha()
      expect(captcha.verified.value).toBe(false)
      expect(captcha.errorMessage.value).toBeNull()
      expect(captcha.status.value).toBe('idle')
    })
  })

  describe('send', () => {
    it('target 为空时返回 false 并反馈错误,不调用 sendCaptcha', async () => {
      const captcha = useRegisterCaptcha()
      const ok = await captcha.send()
      expect(ok).toBe(false)
      expect(mockSendCaptcha).not.toHaveBeenCalled()
      expect(captcha.errorMessage.value).toBe('captcha.target_required')
      expect(mockShowFeedback).toHaveBeenCalledWith('captcha.target_required', 'error')
    })

    it('send 成功时设置 captchaId/expiresIn/status 并反馈成功', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = `  ${TARGET}  `
      const ok = await captcha.send()
      captcha.stopPolling()
      expect(ok).toBe(true)
      expect(mockSendCaptcha).toHaveBeenCalledWith('email', TARGET, undefined)
      expect(captcha.captchaId.value).toBe(CAPTCHA_ID)
      expect(captcha.expiresIn.value).toBe(300)
      expect(captcha.status.value).toBe('pending')
      expect(captcha.expiresAt.value).toBeGreaterThan(Date.now())
      expect(captcha.captchaInput.value).toBe('')
      expect(captcha.verified.value).toBe(false)
      expect(mockShowFeedback).toHaveBeenCalledWith('captcha.status_sent', 'success')
    })

    it('send 成功时 loading 回到 false', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      expect(captcha.loading.value).toBe(false)
    })

    it('透传 options 中的 captchaType/templateName', async () => {
      const captcha = useRegisterCaptcha({ captchaType: 'phone', templateName: 'tpl-1' })
      captcha.target.value = '13800138000'
      mockSendCaptcha.mockResolvedValueOnce(makeCaptchaSendResult({ captchaId: CAPTCHA_ID, captchaType: 'phone' }))
      await captcha.send()
      captcha.stopPolling()
      expect(mockSendCaptcha).toHaveBeenCalledWith('phone', '13800138000', 'tpl-1')
    })

    it('send 失败时设置 errorMessage 并反馈错误', async () => {
      mockSendCaptcha.mockRejectedValueOnce(new Error('网络错误'))
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      const ok = await captcha.send()
      expect(ok).toBe(false)
      expect(captcha.captchaId.value).toBeNull()
      expect(captcha.errorMessage.value).toBe('captcha.send_failed')
      expect(mockShowFeedback).toHaveBeenCalledWith('captcha.send_failed', 'error')
      expect(mockLoggerError).toHaveBeenCalled()
      expect(captcha.loading.value).toBe(false)
    })
  })

  describe('refresh', () => {
    it('refresh 重新发送验证码并更新 captchaId', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      mockSendCaptcha.mockResolvedValueOnce(makeCaptchaSendResult({ captchaId: 'captcha-id-002' }))
      const ok = await captcha.refresh()
      captcha.stopPolling()
      expect(ok).toBe(true)
      expect(captcha.captchaId.value).toBe('captcha-id-002')
      expect(mockSendCaptcha).toHaveBeenCalledTimes(2)
    })

    it('refresh 清空输入并重置 verified', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = '旧输入'
      captcha.verified.value = true
      await captcha.refresh()
      captcha.stopPolling()
      expect(captcha.captchaInput.value).toBe('')
      expect(captcha.verified.value).toBe(false)
    })
  })

  describe('verify', () => {
    it('无 captchaId 时反馈错误并返回 false', async () => {
      const captcha = useRegisterCaptcha()
      captcha.captchaInput.value = 'ABCD'
      const ok = await captcha.verify()
      expect(ok).toBe(false)
      expect(mockVerifyCaptcha).not.toHaveBeenCalled()
      expect(captcha.errorMessage.value).toBe('captcha.send_required')
    })

    it('输入为空时直接返回 false 且不调用 verifyCaptcha', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      const ok = await captcha.verify()
      expect(ok).toBe(false)
      expect(mockVerifyCaptcha).not.toHaveBeenCalled()
    })

    it('verify 成功时 verified 切换为 true 并返回 true', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = 'ABCD'
      const ok = await captcha.verify()
      expect(ok).toBe(true)
      expect(captcha.verified.value).toBe(true)
      expect(captcha.status.value).toBe('verified')
      expect(mockVerifyCaptcha).toHaveBeenCalledWith(CAPTCHA_ID, 'ABCD')
      expect(mockShowFeedback).toHaveBeenCalledWith('captcha.verify_success', 'success')
    })

    it('verify 成功后 verifying 回到 false', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = 'ABCD'
      await captcha.verify()
      expect(captcha.verifying.value).toBe(false)
    })

    it('verify 返回 success=false 时清空输入并反馈失败', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = 'WRONG'
      mockVerifyCaptcha.mockResolvedValueOnce(makeCaptchaVerify({ success: false }))
      const ok = await captcha.verify()
      expect(ok).toBe(false)
      expect(captcha.verified.value).toBe(false)
      expect(captcha.captchaInput.value).toBe('')
      expect(captcha.errorMessage.value).toBe('captcha.verify_failed')
      expect(mockShowFeedback).toHaveBeenCalledWith('captcha.verify_failed', 'error')
    })

    it('verify 抛错时清空输入并反馈失败', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = 'ABCD'
      mockVerifyCaptcha.mockRejectedValueOnce(new Error('服务异常'))
      const ok = await captcha.verify()
      expect(ok).toBe(false)
      expect(captcha.verified.value).toBe(false)
      expect(captcha.captchaInput.value).toBe('')
      expect(mockLoggerError).toHaveBeenCalled()
      expect(captcha.verifying.value).toBe(false)
    })

    it('verify 时对输入做 trim', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = '  ABCD  '
      await captcha.verify()
      expect(mockVerifyCaptcha).toHaveBeenCalledWith(CAPTCHA_ID, 'ABCD')
    })
  })

  describe('pollStatus', () => {
    it('无 captchaId 时返回 null 且不请求状态', async () => {
      const captcha = useRegisterCaptcha()
      await expect(captcha.pollStatus()).resolves.toBeNull()
      expect(mockGetCaptchaStatus).not.toHaveBeenCalled()
    })

    it('pending 状态更新 status 且保持 verified=false', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      const result = await captcha.pollStatus()
      expect(mockGetCaptchaStatus).toHaveBeenCalledWith(CAPTCHA_ID)
      expect(result?.status).toBe('pending')
      expect(captcha.verified.value).toBe(false)
      expect(captcha.status.value).toBe('pending')
    })

    it('verified 状态将 verified 置为 true 并反馈成功', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      mockGetCaptchaStatus.mockResolvedValueOnce(
        makeCaptchaStatusResult({ captchaId: CAPTCHA_ID, status: 'verified', verified: true })
      )
      await captcha.pollStatus()
      expect(captcha.verified.value).toBe(true)
      expect(mockShowFeedback).toHaveBeenCalledWith('captcha.verify_success', 'success')
    })

    it('expired 状态设置过期错误信息', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      mockGetCaptchaStatus.mockResolvedValueOnce(makeCaptchaStatusResult({ captchaId: CAPTCHA_ID, status: 'expired' }))
      await captcha.pollStatus()
      expect(captcha.status.value).toBe('expired')
      expect(captcha.errorMessage.value).toBe('captcha.status_expired')
      expect(captcha.verified.value).toBe(false)
    })

    it('exhausted 状态设置尝试次数错误信息', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      mockGetCaptchaStatus.mockResolvedValueOnce(
        makeCaptchaStatusResult({ captchaId: CAPTCHA_ID, status: 'exhausted' })
      )
      await captcha.pollStatus()
      expect(captcha.errorMessage.value).toBe('captcha.status_exhausted')
    })

    it('查询异常时仅记录 warn 并返回 null', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      mockGetCaptchaStatus.mockRejectedValueOnce(new Error('boom'))
      await expect(captcha.pollStatus()).resolves.toBeNull()
      expect(mockLoggerWarn).toHaveBeenCalled()
    })

    it('send 成功后启动轮询,间隔 2 秒请求状态', async () => {
      vi.useFakeTimers()
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      await vi.advanceTimersByTimeAsync(2000)
      captcha.stopPolling()
      expect(mockGetCaptchaStatus).toHaveBeenCalledWith(CAPTCHA_ID)
    })
  })

  describe('reset', () => {
    it('reset 清空输入、verified 与 errorMessage,但保留 captchaId', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = 'ABCD'
      captcha.verified.value = true
      captcha.errorMessage.value = 'some error'

      captcha.reset()

      expect(captcha.captchaInput.value).toBe('')
      expect(captcha.verified.value).toBe(false)
      expect(captcha.errorMessage.value).toBeNull()
      expect(captcha.captchaId.value).toBe(CAPTCHA_ID)
    })
  })

  describe('verified 状态切换', () => {
    it('verified 在 verify 成功后由 false 切换为 true', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      expect(captcha.verified.value).toBe(false)
      captcha.captchaInput.value = 'ABCD'
      await captcha.verify()
      expect(captcha.verified.value).toBe(true)
    })

    it('重新发送后 verified 被重置为 false', async () => {
      const captcha = useRegisterCaptcha()
      captcha.target.value = TARGET
      await captcha.send()
      captcha.stopPolling()
      captcha.captchaInput.value = 'ABCD'
      await captcha.verify()
      expect(captcha.verified.value).toBe(true)
      await captcha.refresh()
      captcha.stopPolling()
      expect(captcha.verified.value).toBe(false)
    })
  })
})
