import { IdempotencyGuard } from '@/utils/ExecutionGuard'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('ErrorTracker')

export interface ErrorContext {
  component?: string
  action?: string
  route?: string
  userId?: string
  sessionId?: string
  [key: string]: unknown
}

interface TrackedError {
  type: 'unhandled' | 'promise' | 'vue' | 'manual'
  message: string
  stack?: string | undefined
  context: ErrorContext
  timestamp: number
  fingerprint: string
  count: number
  firstSeen: number
  lastSeen: number
}

interface ErrorTrackerConfig {
  maxStoredErrors: number
  dedupWindow: number
  enableGlobalHandlers: boolean
  reportToPerfReporter: boolean
}

const DEFAULT_CONFIG: ErrorTrackerConfig = {
  maxStoredErrors: 100,
  dedupWindow: 60000,
  enableGlobalHandlers: true,
  reportToPerfReporter: true
}

const MAX_REJECTION_DETAIL_LENGTH = 1000

/** 安全序列化 Promise rejection 原因，处理循环引用、BigInt 与嵌套 Error。 */
function serializeRejectionReason(reason: unknown): string {
  try {
    const seen = new WeakSet<object>()
    const json = JSON.stringify(reason, (_key, value: unknown) => {
      if (typeof value === 'bigint') return value.toString()
      if (value instanceof Error) {
        return { name: value.name, message: value.message, stack: value.stack }
      }
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value)) return '[Circular]'
        seen.add(value)
      }
      return value
    })
    if (typeof json === 'string') {
      return json.length > MAX_REJECTION_DETAIL_LENGTH ? `${json.slice(0, MAX_REJECTION_DETAIL_LENGTH)}...` : json
    }
  } catch {
    // JSON.stringify 失败（如 getter 抛错）时退回 String，避免二次异常掩盖原始 rejection
  }
  return String(reason)
}

/**
 * 归一化 Promise rejection 原因。
 *
 * - Error 实例原样返回；
 * - 非 Error 对象（MatrixError-like / 请求配置 / 普通对象）提取 message 并保留 stack，
 *   同时在 context 中记录安全序列化后的明细，避免退化成 `[object Object]` 无法定位；
 * - 原始值保持 `String(reason)`。
 */
export function normalizePromiseRejection(reason: unknown): { error: Error; context: ErrorContext } {
  if (reason instanceof Error) {
    return { error: reason, context: {} }
  }
  if (reason && typeof reason === 'object') {
    const record = reason as Record<string, unknown>
    const rejectionDetail = serializeRejectionReason(reason)
    const message = typeof record.message === 'string' && record.message.trim() ? record.message : rejectionDetail
    const error = new Error(message)
    if (typeof record.name === 'string' && record.name) error.name = record.name
    if (typeof record.stack === 'string' && record.stack) error.stack = record.stack
    return { error, context: { rejectionDetail } }
  }
  return { error: new Error(String(reason)), context: {} }
}

class ErrorTracker {
  private config: ErrorTrackerConfig = DEFAULT_CONFIG
  private errors: Map<string, TrackedError> = new Map()
  // O9: 迁移到 IdempotencyGuard，统一守卫语义
  private initGuard = new IdempotencyGuard()
  private originalOnError: OnErrorEventHandler | null = null
  private originalOnUnhandledRejection: ((event: PromiseRejectionEvent) => void) | null = null

  initialize(config?: Partial<ErrorTrackerConfig>): void {
    // 同步检查：已完成或正在进行中则跳过
    if (this.initGuard.isSettled || this.initGuard.isRunning) {
      logger.warn('[ErrorTracker] 已经初始化，跳过重复调用')
      return
    }

    this.config = { ...DEFAULT_CONFIG, ...config }

    // 通过 IdempotencyGuard 管理幂等性，factory 返回 resolved Promise 表示同步完成
    void this.initGuard.run(() => {
      if (this.config.enableGlobalHandlers) {
        this.installGlobalHandlers()
      }
      logger.info('[ErrorTracker] 错误追踪已初始化')
      return Promise.resolve()
    })
  }

  private installGlobalHandlers(): void {
    if (typeof window === 'undefined') {
      logger.warn('[ErrorTracker] 当前环境不支持 window，跳过全局处理器安装')
      return
    }

    this.originalOnError = window.onerror
    window.onerror = (message, source, lineno, colno, error) => {
      this.trackError('unhandled', error ?? new Error(String(message)), {
        source: source ?? undefined,
        lineno,
        colno
      })

      if (this.originalOnError) {
        this.originalOnError(message, source, lineno, colno, error)
      }
    }

    this.originalOnUnhandledRejection = window.onunhandledrejection
    window.onunhandledrejection = (event: PromiseRejectionEvent) => {
      const { error, context } = normalizePromiseRejection(event.reason)
      this.trackError('promise', error, context)

      if (this.originalOnUnhandledRejection) {
        this.originalOnUnhandledRejection(event)
      }
    }
  }

  private static readonly IGNORED_MESSAGES = [
    'ResizeObserver loop completed with undelivered notifications',
    'ResizeObserver loop limit exceeded',
    // Vite HMR SharedWorker 在 WKWebView (macOS Tauri) 中受限，仅开发模式出现
    'The operation is insecure',
    // Naive UI seemly/rgba 无法解析 CSS 变量，已在 NaiveProvider 中用具体色值修复
    '[seemly/rgba]: Invalid color value',
    // Tauri 窗口关闭后异步操作引用了已销毁的窗口，属于良性生命周期问题
    'window not found',
    // N-3: 登出/切换账号时 syncManager.stop() 触发 abortController.abort()，
    // 浏览器中止 in-flight /sync fetch，SDK 内部已 catch，属良性 abort 错误
    '/sync failed: fetch failed: Failed to fetch',
    // N-3: 同上 abort 时序也会中断 presence status 设置请求
    '/status failed: fetch failed: Failed to fetch',
    // N-3: abort 后 SlidingSync 进入 backoff 路径产生的退避警告
    'SlidingSync backing off for'
  ]

  trackError(type: TrackedError['type'], error: Error, context: ErrorContext = {}): void {
    // 过滤已知的良性浏览器警告
    if (ErrorTracker.IGNORED_MESSAGES.some((msg) => error.message.includes(msg))) {
      return
    }

    const fingerprint = this.computeFingerprint(error, context)
    const now = Date.now()
    const existing = this.errors.get(fingerprint)

    if (existing && now - existing.lastSeen < this.config.dedupWindow) {
      existing.count++
      existing.lastSeen = now
      return
    }

    const tracked: TrackedError = {
      type,
      message: error.message,
      stack: error.stack,
      context,
      timestamp: now,
      fingerprint,
      count: existing ? existing.count + 1 : 1,
      firstSeen: existing ? existing.firstSeen : now,
      lastSeen: now
    }

    this.errors.set(fingerprint, tracked)
    this.enforceMaxErrors()

    if (type === 'unhandled' || type === 'promise') {
      logger.error(`[ErrorTracker] 未捕获${type === 'promise' ? ' Promise' : ''}错误:`, {
        message: error.message,
        stack: error.stack,
        fingerprint,
        context
      })
    }
  }

  trackVueError(error: Error, context: ErrorContext = {}): void {
    this.trackError('vue', error, context)
  }

  trackManual(message: string, context: ErrorContext = {}): void {
    this.trackError('manual', new Error(message), context)
  }

  getErrors(type?: TrackedError['type']): TrackedError[] {
    const all = Array.from(this.errors.values())
    if (type) {
      return all.filter((e) => e.type === type)
    }
    return all
  }

  getErrorCount(type?: TrackedError['type']): number {
    return this.getErrors(type).reduce((sum, e) => sum + e.count, 0)
  }

  getErrorSummary(): {
    total: number
    unhandled: number
    promise: number
    vue: number
    manual: number
    topErrors: TrackedError[]
  } {
    return {
      total: this.getErrorCount(),
      unhandled: this.getErrorCount('unhandled'),
      promise: this.getErrorCount('promise'),
      vue: this.getErrorCount('vue'),
      manual: this.getErrorCount('manual'),
      topErrors: this.getTopErrors(5)
    }
  }

  getTopErrors(limit: number): TrackedError[] {
    return Array.from(this.errors.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, limit)
  }

  clearErrors(): void {
    this.errors.clear()
  }

  terminate(): void {
    if (typeof window !== 'undefined') {
      if (this.originalOnError) {
        window.onerror = this.originalOnError
      }
      // 原处理器为空（null）时也必须恢复，否则旧 handler 残留并被下一次 initialize
      // 捕获成 originalOnUnhandledRejection，形成自递归调用。
      window.onunhandledrejection = this.originalOnUnhandledRejection
    }
    this.originalOnError = null
    this.originalOnUnhandledRejection = null
    this.errors.clear()
    this.initGuard.reset()
  }

  private computeFingerprint(error: Error, context: ErrorContext): string {
    const parts: string[] = [error.message]

    if (error.stack) {
      const stackLines = error.stack.split('\n').slice(0, 3)
      parts.push(...stackLines)
    }

    if (context.component) {
      parts.push(context.component)
    }
    if (context.action) {
      parts.push(context.action)
    }

    return parts.join('|')
  }

  private enforceMaxErrors(): void {
    if (this.errors.size <= this.config.maxStoredErrors) return

    const sorted = Array.from(this.errors.entries()).sort((a, b) => a[1].lastSeen - b[1].lastSeen)

    const toRemove = sorted.slice(0, this.errors.size - this.config.maxStoredErrors)
    for (const [key] of toRemove) {
      this.errors.delete(key)
    }
  }
}

export const errorTracker = new ErrorTracker()
