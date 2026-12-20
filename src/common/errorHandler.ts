/**
 * 全局错误处理工具
 * 提供统一的错误处理和上报机制
 */

import { useI18nGlobal } from '@/services/i18n'
import { createLogger } from '@/utils/Logger'
import { type AppError, resolveDisplayMessage, toAppError } from './errors'
import { AppException, ErrorType } from './exception'

const logger = createLogger('GlobalErrorHandler')

// 错误回调类型
type ErrorCallback = (error: Error, context?: Record<string, unknown>) => void

// 全局错误处理器
class GlobalErrorHandler {
  private static instance: GlobalErrorHandler
  private errorCallbacks: ErrorCallback[] = []
  private isHandling = false

  private constructor() {
    this.init()
  }

  static getInstance(): GlobalErrorHandler {
    if (!GlobalErrorHandler.instance) {
      GlobalErrorHandler.instance = new GlobalErrorHandler()
    }
    return GlobalErrorHandler.instance
  }

  private init() {
    // 监听未处理的 Promise 拒绝
    window.addEventListener('unhandledrejection', (event) => {
      this.handleError(event.reason, { type: 'unhandledrejection' })
    })

    // 监听全局错误
    window.addEventListener('error', (event) => {
      this.handleError(event.error || new Error(event.message), {
        type: 'global',
        filename: event.filename,
        lineno: event.lineno
      })
    })
  }

  /**
   * 注册错误回调
   */
  public onError(callback: ErrorCallback): () => void {
    this.errorCallbacks.push(callback)
    // 返回取消注册的函数
    return () => {
      const index = this.errorCallbacks.indexOf(callback)
      if (index > -1) {
        this.errorCallbacks.splice(index, 1)
      }
    }
  }

  /**
   * 处理错误
   */
  public handleError(error: unknown, context?: Record<string, unknown>): void {
    // 防止重复处理
    if (this.isHandling) return
    this.isHandling = true

    try {
      // 转换为标准错误对象
      let standardError: Error
      if (error instanceof Error) {
        standardError = error
      } else if (error instanceof AppException) {
        standardError = error
      } else if (error && typeof error === 'object') {
        // D-13：Promise 可能以普通对象 rejection（如 MatrixError-like / 请求配置），
        // 直接 String(error) 会退化成 [object Object] 无法定位失败请求。
        const record = error as { name?: unknown; message?: unknown; stack?: unknown }
        let message: string
        if (typeof record.message === 'string' && record.message.trim()) {
          message = record.message
        } else {
          try {
            const serialized = JSON.stringify(error)
            message = typeof serialized === 'string' ? serialized : String(error)
          } catch {
            message = String(error)
          }
        }
        standardError = new Error(message)
        if (typeof record.name === 'string' && record.name) standardError.name = record.name
        if (typeof record.stack === 'string' && record.stack) standardError.stack = record.stack
      } else {
        standardError = new Error(String(error))
      }

      logger.error(standardError.message, standardError.stack ? { ...context, stack: standardError.stack } : context)

      this.errorCallbacks.forEach((callback) => {
        try {
          callback(standardError, context)
        } catch (callbackError) {
          logger.error('回调执行失败:', callbackError)
        }
      })
    } finally {
      this.isHandling = false
    }
  }

  /**
   * 处理 Matrix SDK 错误，返回用户友好的翻译结果
   */
  public handleMatrixError(error: unknown, context?: Record<string, unknown>): AppError {
    const appError = toAppError(error)
    const level = appError.kind === 'auth' ? 'dialog' : appError.kind === 'fatal' ? 'dialog' : 'toast'
    // 展示出口：优先用 `i18nKey` 解析本地化文案；无 key 或 key 未注册时回落 `message`，
    // 既有能正确展示的文案不受影响。
    const userMessage = resolveDisplayMessage(appError, (key) => useI18nGlobal().t(key))
    this.handleError(error, { ...context, matrixErrorLevel: level, userMessage })
    return appError
  }

  /**
   * 创建业务错误
   */
  public createError(
    message: string,
    type: ErrorType,
    options?: {
      code?: number | undefined
      details?: Record<string, unknown> | undefined
      showError?: boolean
    }
  ): AppException {
    return new AppException(message, {
      type,
      code: options?.code,
      details: options?.details,
      showError: options?.showError ?? false
    })
  }
}

// 导出单例
export const globalErrorHandler = GlobalErrorHandler.getInstance()

// 便捷函数：创建各类错误
export const createValidationError = (message: string, details?: Record<string, unknown>) =>
  globalErrorHandler.createError(message, ErrorType.Validation, { details, showError: true })

export const createNetworkError = (message: string, details?: Record<string, unknown>) =>
  globalErrorHandler.createError(message, ErrorType.Network, { details })
