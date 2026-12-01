import { type ComputedRef, computed, ref } from 'vue'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('SecretChatSession')

/**
 * 私密聊天解锁态（模块级单例，**刻意不用 pinia**）。
 *
 * 为什么不用 store：
 * - 解锁态是进程内瞬时状态，**绝不能落盘，也不该出现在 devtools / 持久化快照里**；
 * - 解锁态必须在进程重启后归零（重启即锁），而 pinia persist 很容易把它一起存下去。
 *
 * 口径：解锁态只表示「本次进程内已通过口令校验」，不代表消息已本地加密。
 * 生命周期：`unlock()` 写入 → 空闲/失焦/切后台/登出 `lock()` 归零。
 */

/** 空闲检查间隔（毫秒）。 */
const SWEEP_INTERVAL_MS = 30_000

const unlockedAt = ref<number | null>(null)
const lastActivityAt = ref(0)
const isUnlocked = computed(() => unlockedAt.value !== null)

let sweepTimer: ReturnType<typeof setInterval> | null = null
let lockListeners: Array<() => void> = []
let timeoutProvider: (() => number) | null = null

/** 注册「已锁定」回调（供路由/页面跳转使用），返回注销函数。 */
export function onSecretChatLocked(listener: () => void): () => void {
  lockListeners.push(listener)
  return () => {
    lockListeners = lockListeners.filter((item) => item !== listener)
  }
}

/** 当前是否已解锁。 */
export function isSecretChatUnlocked(): boolean {
  return isUnlocked.value
}

/** 写入解锁态。 */
export function unlockSecretChatSession(): void {
  unlockedAt.value = Date.now()
  lastActivityAt.value = Date.now()
  logger.info('私密聊天已解锁')
}

/** 主动上锁：归零解锁态、通知监听方。 */
export function lockSecretChatSession(reason?: string): void {
  if (unlockedAt.value === null) return
  unlockedAt.value = null
  lastActivityAt.value = 0
  logger.info(`私密聊天已锁定${reason ? `：${reason}` : ''}`)
  for (const listener of lockListeners) {
    try {
      listener()
    } catch (err) {
      logger.warn('锁定时监听器抛错（已忽略）:', err)
    }
  }
}

/** 记录一次用户活动（由私密页的交互事件调用）。 */
export function touchSecretChatSession(): void {
  if (unlockedAt.value !== null) {
    lastActivityAt.value = Date.now()
  }
}

/**
 * 启动自动锁巡检。
 *
 * @param getTimeoutMinutes 读取当前锁定时长（分钟），由调用方注入，避免 store 循环依赖
 */
export function startSecretChatAutoLock(getTimeoutMinutes: () => number): void {
  timeoutProvider = getTimeoutMinutes
  if (sweepTimer !== null) return
  sweepTimer = setInterval(() => {
    if (unlockedAt.value === null) return
    const minutes = timeoutProvider?.() ?? 5
    const timeoutMs = Math.max(1, minutes) * 60_000
    if (Date.now() - lastActivityAt.value >= timeoutMs) {
      lockSecretChatSession('空闲超时')
    }
  }, SWEEP_INTERVAL_MS)
}

/** 停止自动锁巡检（登出/测试清理时调用）。 */
export function stopSecretChatAutoLock(): void {
  if (sweepTimer !== null) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
  timeoutProvider = null
}

/** 供 UI 读取的响应式视图。 */
export function useSecretChatSession(): {
  isUnlocked: ComputedRef<boolean>
  unlockedAt: typeof unlockedAt
  lastActivityAt: typeof lastActivityAt
} {
  return { isUnlocked, unlockedAt, lastActivityAt }
}

/** 测试用：重置全部状态。 */
export function resetSecretChatSessionForTest(): void {
  unlockedAt.value = null
  lastActivityAt.value = 0
  lockListeners = []
  stopSecretChatAutoLock()
}
