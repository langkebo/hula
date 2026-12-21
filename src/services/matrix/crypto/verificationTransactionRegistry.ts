import type { MatrixClient, VerificationRequest as SDKVerificationRequest } from '@/services/matrix/sdk'
import { VerificationPhase, VerificationRequestEvent } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MatrixVerificationService')

/** 支持的设备验证方式 */
export type VerificationMethod = 'm.sas.v1' | 'm.qr_code.show.v1' | 'm.reciprocate.v1'

/**
 * 验证事务的对外视图（扁平化，供 UI 列表渲染）。
 *
 * 由 SDK `VerificationRequest` 归一化而来：SDK 的字段是 `otherUserId` / `otherDeviceId`，
 * 视图统一为 `userId` / `deviceId`，UI 无需感知哪一侧是发起方。
 */
export interface VerificationTransaction {
  transactionId: string
  userId: string
  deviceId: string
  methods: VerificationMethod[]
  timestamp: number
}

/**
 * SAS 展示视图：用户需要肉眼比对的短认证字符串。
 *
 * 与 SDK `GeneratedSas` 对齐：`emoji` 是 `[emoji, name]` 元组数组，
 * `decimal` 是三个 0-8191 的数字。
 */
export interface SasVerificationView {
  emoji: ReadonlyArray<readonly [string, string]>
  decimal: readonly number[] | null
}

/** 事务注册表条目：元数据 + SDK 真身对象，二者必须成对存储 */
export interface TransactionEntry {
  view: VerificationTransaction
  request: SDKVerificationRequest
}

/** 事务终态：完成或取消 */
export type VerificationTerminalState = 'done' | 'cancelled'

/** 事务进入终态时推送给订阅者的事件载荷 */
export interface VerificationTerminalEvent {
  transactionId: string
  state: VerificationTerminalState
}

/** 注册表宿主：阶段变化交由 MatrixVerificationService 处理 */
export interface VerificationRegistryHost {
  /** 处理事务阶段变化（终态解绑由注册表在调用前完成） */
  handlePhaseChange(transactionId: string, request: SDKVerificationRequest): void
}

/** 阶段是否为终态（Done / Cancelled） */
export function isTerminalPhase(phase: SDKVerificationRequest['phase']): boolean {
  return phase === VerificationPhase.Done || phase === VerificationPhase.Cancelled
}

/**
 * 将 SDK crypto store 中仍在进行中的收件验证请求合并进注册表。
 *
 * 冷启动或重连后 SDK 不会重放 `VerificationRequestReceived`，需主动取回并按
 * transactionId 去重登记；已登记事务直接跳过，避免重复弹窗与重复绑定监听。
 *
 * @param getClient 获取当前 MatrixClient（不可用时抛错）
 * @param registry 本地事务注册表
 * @returns 本次新登记的请求数量
 */
export function reconcileRequests(getClient: () => MatrixClient, registry: VerificationTransactionRegistry): number {
  let client: MatrixClient
  try {
    client = getClient()
  } catch {
    return 0
  }
  const crypto = client.getCrypto?.()
  const userId = client.getUserId?.()
  if (!crypto || !userId || typeof crypto.getVerificationRequestsToDeviceInProgress !== 'function') {
    return 0
  }

  let added = 0
  try {
    for (const request of crypto.getVerificationRequestsToDeviceInProgress(userId) ?? []) {
      const transactionId = request?.transactionId
      if (!transactionId || isTerminalPhase(request.phase)) continue
      if (registry.get(transactionId)) continue
      registry.register(request)
      added += 1
    }
  } catch (err) {
    logger.warn(`[Verification] 对账进行中验证请求失败: ${err}`)
  }
  return added
}

/**
 * 验证事务注册表。
 *
 * 持有 SDK `VerificationRequest` 真身对象、每个请求的 change 处理器缓存与终态订阅集合。
 * 从 MatrixVerificationService 原样提取，保证原服务对外行为与日志不变。
 */
export class VerificationTransactionRegistry {
  /** 已登记事务表（按 transactionId 索引） */
  readonly transactions: Map<string, TransactionEntry> = new Map()
  /** 每个请求对象上的 change 处理器缓存（WeakMap 避免请求终态后仍被持有） */
  private readonly changeHandlers = new WeakMap<SDKVerificationRequest, Map<string, () => void>>()
  /** 订阅事务终态（done / cancelled）的回调，用于 UI 在远端取消时及时收尾 */
  private readonly terminalListeners: Map<string, Set<(event: VerificationTerminalEvent) => void>> = new Map()

  constructor(private readonly host: VerificationRegistryHost) {}

  /** 取出已登记的事务条目；未登记时返回 undefined */
  get(transactionId: string): TransactionEntry | undefined {
    return this.transactions.get(transactionId)
  }

  /**
   * 订阅某个验证事务进入终态（完成 / 取消）。
   *
   * 远端取消时 SDK 只会触发请求对象的 Change 事件并进入 Cancelled，UI 侧若没有
   * 订阅就只能停留在旧步骤（如 showKey）等用户操作，随后取消还会撞上 request not found。
   *
   * @returns 取消订阅函数
   */
  subscribeTerminal(transactionId: string, listener: (event: VerificationTerminalEvent) => void): () => void {
    if (!transactionId) return () => {}
    let listeners = this.terminalListeners.get(transactionId)
    if (!listeners) {
      listeners = new Set()
      this.terminalListeners.set(transactionId, listeners)
    }
    listeners.add(listener)
    return () => {
      const current = this.terminalListeners.get(transactionId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.terminalListeners.delete(transactionId)
    }
  }

  /** 通知并清空某个事务的终态订阅者（回调异常只告警，不影响其它订阅者） */
  notifyTerminal(transactionId: string, state: VerificationTerminalState): void {
    const listeners = this.terminalListeners.get(transactionId)
    if (!listeners) return
    this.terminalListeners.delete(transactionId)
    for (const listener of [...listeners]) {
      try {
        listener({ transactionId, state })
      } catch (err) {
        logger.warn(`[Verification] 事务终态回调执行失败: ${transactionId}/${state}: ${err}`)
      }
    }
  }

  /**
   * 取出已登记的 SDK 验证请求。
   *
   * @param transactionId 事务 id
   * @param action 用于错误文案的动作名
   * @throws 未登记时抛错（验证请求只在收到事件时登记）
   */
  requireRequest(transactionId: string, action: string): SDKVerificationRequest {
    const entry = this.transactions.get(transactionId)
    if (!entry) {
      throw new Error(`Cannot ${action}: verification request ${transactionId} was not found`)
    }
    return entry.request
  }

  /** 删除事务登记并记录日志；terminalState 存在时同步通知终态订阅者 */
  unregister(transactionId?: string, terminalState?: VerificationTerminalState): void {
    if (!transactionId) return
    const removed = this.transactions.delete(transactionId)
    if (removed) {
      logger.info(`[Verification] 注销验证请求: ${transactionId}`)
    }
    if (terminalState) {
      this.notifyTerminal(transactionId, terminalState)
    }
  }

  /** 登记一个 SDK 验证请求，并接管其阶段变化；同一 id 重复到达时以最新对象为准 */
  register(request: SDKVerificationRequest): void {
    const transactionId = request?.transactionId
    if (!transactionId) return

    const existing = this.transactions.get(transactionId)
    if (existing?.request === request) return
    existing?.request.off(VerificationRequestEvent.Change, this.getChangeHandler(transactionId, existing.request))

    this.transactions.set(transactionId, {
      request,
      view: {
        transactionId,
        // SDK VerificationRequest 的对端字段是 otherUserId / otherDeviceId
        userId: request.otherUserId ?? '',
        deviceId: request.otherDeviceId ?? '',
        methods: (request.methods ?? []) as VerificationMethod[],
        timestamp: Date.now()
      }
    })

    request.on(VerificationRequestEvent.Change, this.getChangeHandler(transactionId, request))
    logger.info(`[Verification] 登记验证请求: ${transactionId}`)
  }

  /** 每个请求独立的 change 处理器（需要同时拿到 request 才能解绑；终态时先解绑自身再通知宿主） */
  private getChangeHandler(transactionId: string, request: SDKVerificationRequest): () => void {
    const handlers = this.changeHandlers.get(request) ?? new Map<string, () => void>()
    const cached = handlers.get(transactionId)
    if (cached) return cached

    const handler = (): void => {
      if (isTerminalPhase(request.phase)) {
        request.off(VerificationRequestEvent.Change, handler)
        this.changeHandlers.delete(request)
      }
      this.host.handlePhaseChange(transactionId, request)
    }
    handlers.set(transactionId, handler)
    this.changeHandlers.set(request, handlers)
    return handler
  }

  /** 解绑所有事务的 change 处理器并清空登记表与终态订阅（宿主状态由调用方清理） */
  clear(): void {
    for (const entry of this.transactions.values()) {
      entry.request.off(VerificationRequestEvent.Change, this.getChangeHandler(entry.view.transactionId, entry.request))
    }
    this.transactions.clear()
    this.terminalListeners.clear()
  }
}
