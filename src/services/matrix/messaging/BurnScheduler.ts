import { type BurnLedgerEntry, getDueBurns, loadBurnLedger } from '@/utils/burnLedger'
import { matrixClientService } from '../MatrixClientService'
import { type BurnPurgeReason, burnPurgeService } from './BurnPurgeService'
import { flushBurnTrackRetries } from './burnTrackRetry'

const MAX_TIMEOUT_MS = 2_147_483_647

export interface BurnSchedulerDeps {
  getUserId: () => string | null
  purge: (userId: string, entries: BurnLedgerEntry[], reason: BurnPurgeReason) => Promise<boolean>
  now?: () => number
  /** 重试离线期间未登记成功的服务端 track，默认走 {@link flushBurnTrackRetries}。 */
  flushTrackRetries?: (userId: string) => Promise<void>
}

/**
 * 客户端焚毁调度器。
 *
 * 账本（Task 9）记录每条焚毁消息的绝对 deadline；本调度器只负责「到点触发清理」，
 * 不参与服务端 redaction。启动、账本变化、系统唤醒/可见性恢复时调用 `rescan()`。
 * 单次 setTimeout 只等待最近的 deadline，避免长 TTL 超过 setTimeout 上限。
 */
export class BurnScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private started = false
  private draining = false

  constructor(private readonly deps: BurnSchedulerDeps) {}

  /** 启动调度：立即清一次到期条目并武装下一个 deadline（重复调用无副作用） */
  start(): void {
    if (this.started) return
    this.started = true
    void this.drain()
  }

  /** 停止调度并取消定时器（登出/销毁时调用） */
  stop(): void {
    this.started = false
    this.clearTimer()
  }

  /** 账本写入/删除后调用：重新读取 deadline 并武装定时器 */
  rescan(): void {
    if (!this.started) return
    this.clearTimer()
    void this.drain()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async drain(): Promise<void> {
    if (this.draining || !this.started) return
    this.draining = true
    const handled = new Set<string>()
    try {
      const userId = this.deps.getUserId()
      // 先补偿未登记成功的 track，再取到期集合：补偿可能回写 deleteAt。
      if (userId && this.deps.flushTrackRetries) {
        try {
          await this.deps.flushTrackRetries(userId)
        } catch {
          // 补偿失败不阻断本地到期清理，下轮 drain 再试。
        }
      }
      while (this.started) {
        const userId = this.deps.getUserId()
        if (!userId) return
        const now = this.deps.now?.() ?? Date.now()
        const due = getDueBurns(userId, now).filter((e) => !handled.has(e.eventId))
        if (due.length === 0) break
        for (const e of due) handled.add(e.eventId)
        await this.deps.purge(userId, due, 'local-deadline')
      }
      this.arm()
    } finally {
      this.draining = false
    }
  }

  private arm(): void {
    const userId = this.deps.getUserId()
    if (!this.started || !userId) return
    const now = this.deps.now?.() ?? Date.now()
    let next: number | null = null
    let overdueAttempts = 0
    for (const entry of loadBurnLedger(userId).values()) {
      if (entry.state !== 'pending' || entry.deleteAt <= 0) continue
      if (next === null || entry.deleteAt < next) next = entry.deleteAt
      if (entry.deleteAt <= now) {
        overdueAttempts = Math.max(overdueAttempts, entry.purgeAttempts ?? 0)
      }
    }
    if (next === null) return
    // 已过期但仍在账本里（清理失败/未标记）：按失败次数指数退避，上限 60s，避免空转。
    const retryDelay = Math.min(1_000 * 2 ** Math.min(overdueAttempts, 6), 60_000)
    const delay = next <= now ? retryDelay : Math.min(next - now, MAX_TIMEOUT_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain()
    }, delay)
  }
}

export const burnScheduler = new BurnScheduler({
  getUserId: () => matrixClientService.getClient()?.getUserId() ?? null,
  purge: (userId, entries, reason) => burnPurgeService.purge(userId, entries, reason),
  flushTrackRetries: (userId) => flushBurnTrackRetries(userId)
})
