import type { AppError } from '@/common/errors'
import { resolveDisplayMessage } from '@/common/errors'
import { getLocalizedMessageFromAppError, resolveErrorMessage } from '@/locales/errors'
import { useI18nGlobal } from '@/services/i18n'
import type { AriaLivePoliteness } from './useAriaLive'
import { useAriaLive } from './useAriaLive'

type ActionFeedbackType = 'info' | 'warning' | 'success' | 'error'
type ActionProgressFeedbackType = 'info' | 'loading'
interface ActionFeedbackHandle {
  destroy: () => void
}

const defaultPolitenessByType: Record<ActionFeedbackType, AriaLivePoliteness> = {
  info: 'polite',
  warning: 'assertive',
  success: 'polite',
  error: 'assertive'
}

/** 类型守卫：判断对象是否为已分类的 AppError */
function isAppError(value: unknown): value is AppError {
  if (typeof value !== 'object' || value === null) return false
  const kind = (value as { kind?: unknown }).kind
  return kind === 'auth' || kind === 'validation' || kind === 'not_found' || kind === 'retryable' || kind === 'fatal'
}

export function useActionFeedback() {
  const { announce } = useAriaLive()

  const showFeedback = (
    message: string,
    type: ActionFeedbackType,
    politeness: AriaLivePoliteness = defaultPolitenessByType[type]
  ) => {
    if (!message) {
      return
    }

    window.$message?.[type]?.(message)
    announce(message, politeness)
  }

  /**
   * §9.3.5 展示错误反馈，优先从 `AppError.i18nKey` 解析 vue-i18n 文案；
   * key 缺失或未注册时回落到 errcode 文案表。
   *
   * @param err errcode 字符串、AppError、原始 Error 或其他抛出值
   * @param type 反馈类型，默认 'error'
   */
  const showError = (err: unknown, type: ActionFeedbackType = 'error') => {
    let message: string
    if (typeof err === 'string') {
      message = resolveErrorMessage(err)
    } else if (isAppError(err)) {
      const localized = resolveDisplayMessage(err, (key) => useI18nGlobal().t(key))
      // 无 i18nKey / key 未注册时 resolveDisplayMessage 回落为 message，
      // 此时保留既有 errcode 表行为，保证原本文案不变。
      message = localized === err.message ? getLocalizedMessageFromAppError(err) : localized
    } else {
      const errcode = (err as { errcode?: string } | null | undefined)?.errcode
      const fallbackMessage = err instanceof Error ? err.message : ''
      message = errcode ? resolveErrorMessage(errcode) : fallbackMessage || resolveErrorMessage('UNKNOWN')
    }
    showFeedback(message, type)
  }

  const showProgressFeedback = (
    message: string,
    type: ActionProgressFeedbackType = 'loading',
    politeness: AriaLivePoliteness = 'polite',
    options?: Record<string, unknown>
  ): ActionFeedbackHandle => {
    if (!message) {
      return {
        destroy: () => {}
      }
    }

    const handle = window.$message?.[type]?.(message, options) as Partial<ActionFeedbackHandle> | undefined
    announce(message, politeness)

    return {
      destroy: () => {
        handle?.destroy?.()
      }
    }
  }

  const clearFeedback = () => {
    window.$message?.destroyAll?.()
  }

  const startLoading = () => {
    window.$loadingBar?.start?.()
  }

  const finishLoading = () => {
    window.$loadingBar?.finish?.()
  }

  const errorLoading = () => {
    window.$loadingBar?.error?.()
  }

  return {
    showFeedback,
    showError,
    showProgressFeedback,
    clearFeedback,
    startLoading,
    finishLoading,
    errorLoading
  }
}
