import type { VerificationRequest as SDKVerificationRequest, Verifier } from '@/services/matrix/sdk'
import { VerificationPhase } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MatrixVerificationService')

/**
 * 非主启动侧在 Ready 阶段等待对端 start 的宽限时间。
 *
 * 两端同时调用 `startVerification('m.sas.v1')` 会触发 rust-crypto 并发 start 冲突，
 * 双方各自 cancel（实测 `Verification cancelled by us with code m.user`），SAS 永远不可用。
 * 因此按设备 ID 字典序只让一侧立即启动，另一侧延迟兜底：主侧因 otherDeviceId 缺失
 * 无法启动时，兜底侧仍能在宽限后接管。
 */
const SAS_START_FALLBACK_DELAY_MS = 6_000

/** 协调器宿主：由 `MatrixVerificationService` 提供设备 ID、驱动 verifier 与真正启动 SAS 的能力 */
export interface SasStartHost {
  getCurrentDeviceId(): string | null
  driveVerifier(transactionId: string, verifier: Verifier): void
  startSasForRequest(transactionId: string): Promise<void>
}

/**
 * SAS 启动协调器（K-27）。
 *
 * 设备 ID 字典序较小的一侧在 Ready 阶段立即启动 `m.sas.v1`；另一侧只挂宽限兜底定时器，
 * 宽限期内收到对端 start（进入 Started）则清掉定时器，否则到期接管启动避免死等。
 * 同一事务的启动 Promise 去重，避免多次 Ready 变化并发启动。
 */
export class SasStartCoordinator {
  private readonly timers: Map<string, ReturnType<typeof setTimeout>> = new Map()
  private readonly startPromises: Map<string, Promise<void>> = new Map()

  constructor(
    private readonly host: SasStartHost,
    private readonly transactions: ReadonlyMap<string, { request: SDKVerificationRequest }>
  ) {}

  /** 事务进入 Ready 且对端支持 SAS 时调用：主启动侧立即启动，另一侧挂宽限兜底 */
  ensureStarted(transactionId: string, request: SDKVerificationRequest): void {
    // 已有 verifier 说明 SAS 方法已创建，只需驱动 verify()，绝不能再 start 一次
    if (request.verifier) {
      this.host.driveVerifier(transactionId, request.verifier)
      return
    }
    if (this.shouldStartNow(request)) {
      this.triggerStart(transactionId)
    } else {
      this.scheduleFallback(transactionId)
    }
  }

  /** 取消指定事务尚未触发的宽限兜底定时器 */
  clearTimer(transactionId: string): void {
    const timer = this.timers.get(transactionId)
    if (!timer) return
    clearTimeout(timer)
    this.timers.delete(transactionId)
  }

  /** 清理所有兜底定时器与启动去重记录（切换 client / 登出时调用） */
  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.startPromises.clear()
  }

  /** 设备 ID 字典序较小的一侧作为主启动方（两端判断结果确定且互斥） */
  private shouldStartNow(request: SDKVerificationRequest): boolean {
    const myDeviceId = this.host.getCurrentDeviceId()
    const otherDeviceId = request.otherDeviceId
    if (!myDeviceId || !otherDeviceId) return false
    return myDeviceId.localeCompare(otherDeviceId) < 0
  }

  private triggerStart(transactionId: string): void {
    if (this.startPromises.has(transactionId)) return
    const task = this.host
      .startSasForRequest(transactionId)
      .catch((err: unknown) => {
        logger.warn(`[Verification] 自动启动 SAS 失败: ${transactionId}: ${err}`)
      })
      .finally(() => {
        this.startPromises.delete(transactionId)
      })
    this.startPromises.set(transactionId, task)
  }

  /** 非主启动侧：等待对端 start；若宽限期后仍停在 Ready，则接管启动避免死等 */
  private scheduleFallback(transactionId: string): void {
    if (this.timers.has(transactionId)) return
    const timer = setTimeout(() => {
      this.timers.delete(transactionId)
      const latest = this.transactions.get(transactionId)?.request ?? null
      if (!latest || latest.phase !== VerificationPhase.Ready) return
      if (latest.verifier) {
        this.host.driveVerifier(transactionId, latest.verifier)
        return
      }
      if (!latest.otherDeviceId || !latest.otherPartySupportsMethod('m.sas.v1')) return
      this.triggerStart(transactionId)
    }, SAS_START_FALLBACK_DELAY_MS)
    this.timers.set(transactionId, timer)
  }
}
