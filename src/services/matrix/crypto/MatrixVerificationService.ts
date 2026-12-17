import type { MatrixClient } from 'matrix-js-sdk'
import type {
  CryptoApi,
  VerificationRequest as SDKVerificationRequest,
  ShowSasCallbacks,
  Verifier
} from 'matrix-js-sdk/crypto'
import { CryptoEvent, VerificationPhase, VerificationRequestEvent } from 'matrix-js-sdk/crypto'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixClientService } from '../MatrixClientService'
import { SasStartCoordinator } from './sasStartCoordinator'

const logger = createLogger('MatrixVerificationService')

/** confirm() 之后等待对端 MAC 的上限；超时只告警，不把验证判死 */
const VERIFY_SETTLE_TIMEOUT_MS = 15_000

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
interface TransactionEntry {
  view: VerificationTransaction
  request: SDKVerificationRequest
}

export type VerificationTerminalState = 'done' | 'cancelled'

export interface VerificationTerminalEvent {
  transactionId: string
  state: VerificationTerminalState
}

/**
 * 设备验证服务。
 *
 * 核心不变量：**SDK 抛给我们的 `VerificationRequest` 是唯一可用于操作的对象**。
 * SDK 没有按 transactionId 反查的公开 API（`crypto.verificationRequests` 并不存在），
 * 因此本服务在收到 `VerificationRequestReceived` 时按 id 登记真身对象，
 * accept/confirm/cancel 全部从本注册表取对象——不再向 SDK 反向查询。
 */
export class VerificationService extends BaseMatrixService {
  private observedClient: MatrixClient | null = null
  private readonly transactions: Map<string, TransactionEntry> = new Map()
  /** 每个事务的 `Verifier.verify()` 进行中 Promise，用于确认后等待 MAC 交换结束 */
  private readonly verifyPromises: Map<string, Promise<void>> = new Map()
  /** 每个事务当前正在驱动的 verifier 实例，用于区分同一事务重建出的新 verifier */
  private readonly verifyVerifiers: Map<string, Verifier> = new Map()
  /** 同一目标设备进行中的发起请求，避免并发重复 start 触发 rust-crypto 取消 */
  private readonly startPromises: Map<string, Promise<string>> = new Map()
  /** 每个请求对象上的 change 处理器缓存（WeakMap 避免请求终态后仍被持有） */
  private readonly changeHandlers = new WeakMap<SDKVerificationRequest, Map<string, () => void>>()
  /** 订阅事务终态（done / cancelled）的回调，用于 UI 在远端取消时及时收尾 */
  private readonly terminalListeners: Map<string, Set<(event: VerificationTerminalEvent) => void>> = new Map()
  private readonly sasStarts = new SasStartCoordinator(this, this.transactions)

  /**
   * 订阅某个验证事务进入终态（完成 / 取消）。
   *
   * 远端取消时 SDK 只会触发请求对象的 Change 事件并进入 Cancelled，UI 侧若没有
   * 订阅就只能停留在旧步骤（如 showKey）等用户操作，随后取消还会撞上 request not found。
   *
   * @returns 取消订阅函数
   */
  subscribeTransactionTerminal(
    transactionId: string,
    listener: (event: VerificationTerminalEvent) => void
  ): () => void {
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

  private notifyTransactionTerminal(transactionId: string, state: VerificationTerminalState): void {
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
  private requireRequest(transactionId: string, action: string): SDKVerificationRequest {
    const entry = this.transactions.get(transactionId)
    if (!entry) {
      throw new Error(`Cannot ${action}: verification request ${transactionId} was not found`)
    }
    return entry.request
  }

  private unregister(transactionId?: string, terminalState?: VerificationTerminalState): void {
    if (!transactionId) return
    // D11：终态后一并清 verifyPromises，避免只等 SDK Change 的 Promise 永久滞留。
    this.verifyPromises.delete(transactionId)
    this.verifyVerifiers.delete(transactionId)
    const removed = this.transactions.delete(transactionId)
    if (removed) {
      logger.info(`[Verification] 注销验证请求: ${transactionId}`)
    }
    if (terminalState) {
      this.notifyTransactionTerminal(transactionId, terminalState)
    }
  }

  /** 登记一个 SDK 验证请求，并接管其阶段变化；同一 id 重复到达时以最新对象为准 */
  private register(request: SDKVerificationRequest): void {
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

  /** 每个请求独立的 change 处理器（需要同时拿到 request 才能解绑） */
  private getChangeHandler(transactionId: string, request: SDKVerificationRequest): () => void {
    const handlers = this.changeHandlers.get(request) ?? new Map<string, () => void>()
    const cached = handlers.get(transactionId)
    if (cached) return cached

    const handler = (): void => this.handlePhaseChange(transactionId, request, handler)
    handlers.set(transactionId, handler)
    this.changeHandlers.set(request, handlers)
    return handler
  }

  /**
   * 事务阶段变化：终态注销，Started 自动 `verify()`，Ready 且已知对端设备时自动选 SAS。
   *
   * 自动驱动的原因：SDK 的 `Verifier.verify()` 只等待双方 MAC 交换，**不会**自己发起；
   * 若任一端不调用，SAS 永远不产生，界面就会卡在「等待对方」。参见 D10。
   */
  private handlePhaseChange(transactionId: string, request: SDKVerificationRequest, handler: () => void): void {
    const phase = request.phase

    if (phase === VerificationPhase.Done || phase === VerificationPhase.Cancelled) {
      request.off(VerificationRequestEvent.Change, handler)
      this.changeHandlers.delete(request)
      this.verifyPromises.delete(transactionId)
      this.verifyVerifiers.delete(transactionId)
      this.unregister(transactionId, phase === VerificationPhase.Done ? 'done' : 'cancelled')
      return
    }

    if (phase === VerificationPhase.Started && request.verifier) {
      this.sasStarts.clearTimer(transactionId)
      this.driveVerifier(transactionId, request.verifier)
      return
    }

    // Ready：rust-crypto 发起方常拿不到 otherDeviceId（SDK 未回填），接收方已知；两端同时 start 会被以 m.user 取消（K-27），
    // 由协调器按设备 ID 字典序主启动 + 宽限兜底。
    if (phase === VerificationPhase.Ready && request.otherDeviceId && request.otherPartySupportsMethod('m.sas.v1')) {
      this.sasStarts.ensureStarted(transactionId, request)
    }
  }

  /**
   * 对已创建的 verifier 调用 `verify()`（幂等：同一 verifier 实例只驱动一次）。
   *
   * 按实例而非仅按 transactionId 去重：同一事务在重新登记后可能拿到新的 verifier，
   * 旧实现的 `verifyPromises.has()` 会把新 verifier 误判为「已驱动」而直接跳过；
   * 旧 Promise 收尾时也只清理属于它自己的记录，不覆盖新 verifier 的状态。
   */
  driveVerifier(transactionId: string, verifier: Verifier): void {
    if (this.verifyVerifiers.get(transactionId) === verifier) return

    this.verifyVerifiers.set(transactionId, verifier)
    const promise = verifier
      .verify()
      .then(() => logger.info(`[Verification] 验证完成: ${transactionId}`))
      .catch((err: unknown) => {
        logger.warn(`[Verification] verify() 未正常结束: ${transactionId}: ${err}`)
      })
      .finally(() => {
        if (this.verifyVerifiers.get(transactionId) !== verifier) return
        this.verifyPromises.delete(transactionId)
        this.verifyVerifiers.delete(transactionId)
      })

    this.verifyPromises.set(transactionId, promise)
  }

  /** 本端作为发起方在对端接受后选择 SAS 方法，并驱动 `verify()` */
  async startSasForRequest(transactionId: string): Promise<void> {
    const request = this.requireRequest(transactionId, 'start SAS verification')
    if (request.verifier) {
      this.driveVerifier(transactionId, request.verifier)
      return
    }

    logger.info(`[Verification] 对端已接受，启动 m.sas.v1: ${transactionId}`)
    const verifier = await request.startVerification('m.sas.v1')
    // await 期间请求可能已被取消/替换：对已失效的 request 继续驱动会操作 wasm 侧已释放对象
    const latest = this.transactions.get(transactionId)
    if (!latest || latest.request !== request) {
      logger.warn(`[Verification] 请求在启动 SAS 期间已失效，丢弃 verifier: ${transactionId}`)
      return
    }
    if (request.phase === VerificationPhase.Done || request.phase === VerificationPhase.Cancelled) {
      logger.warn(`[Verification] 请求已进入终态，丢弃 verifier: ${transactionId}`)
      return
    }
    this.driveVerifier(transactionId, verifier)
  }

  /**
   * 订阅请求生命周期事件。
   */
  private readonly handleRequestReceived = (request: SDKVerificationRequest): void => {
    this.register(request)
  }

  initialize(): void {
    this.setupEventListeners()
    logger.info('[Verification] 服务已初始化')
  }

  private getVerificationClient(): MatrixClient {
    const client = this.getClient()
    this.setupEventListeners(client)
    return client
  }

  private setupEventListeners(clientParam?: MatrixClient): void {
    const client = clientParam ?? matrixClientService.getClient()
    if (!client || this.observedClient === client) return

    if (this.observedClient) {
      this.observedClient.off(CryptoEvent.VerificationRequestReceived, this.handleRequestReceived)
      // 换 client（登出/换账号）时旧事务不可再操作，必须一并丢弃（D11）
      this.clearTransactions()
    }

    client.on(CryptoEvent.VerificationRequestReceived, this.handleRequestReceived)
    this.observedClient = client
  }

  /** 仅供测试与登出清理：断开对当前 client 的事件订阅 */
  reset(): void {
    if (this.observedClient) {
      this.observedClient.off(CryptoEvent.VerificationRequestReceived, this.handleRequestReceived)
      this.observedClient = null
    }
    this.clearTransactions()
  }

  /** 丢弃所有已登记事务与进行中的 verify()，避免陈旧事务跨账号/跨会话残留 */
  private clearTransactions(): void {
    this.sasStarts.clearAll()
    for (const entry of this.transactions.values()) {
      entry.request.off(VerificationRequestEvent.Change, this.getChangeHandler(entry.view.transactionId, entry.request))
    }
    this.transactions.clear()
    this.terminalListeners.clear()
    this.verifyPromises.clear()
    this.verifyVerifiers.clear()
    this.startPromises.clear()
  }

  getCurrentUserId(): string | null {
    try {
      const client = this.getVerificationClient()
      return client.getUserId() || null
    } catch (err) {
      logger.error(`[Verification] 获取当前用户 ID 失败: ${err}`)
      return null
    }
  }

  getCurrentDeviceId(): string | null {
    try {
      const client = this.getVerificationClient()
      return client.getDeviceId() || null
    } catch (err) {
      logger.error(`[Verification] 获取当前设备 ID 失败: ${err}`)
      return null
    }
  }

  /**
   * 向指定设备发起 SAS 验证。
   *
   * 同一目标设备的并发调用复用同一个进行中 Promise：重复 `requestDeviceVerification`
   * 会生成多条验证请求，rust-crypto 侧会以重复请求为由取消（K-30 日志中的取消来源之一）。
   */
  async startSasVerification(userId: string, deviceId: string): Promise<string> {
    const key = `${userId}:${deviceId}`
    const inflight = this.startPromises.get(key)
    if (inflight) return inflight

    const promise = this.doStartSasVerification(userId, deviceId)
    this.startPromises.set(key, promise)
    const clear = (): void => {
      if (this.startPromises.get(key) === promise) this.startPromises.delete(key)
    }
    promise.then(clear, clear)
    return promise
  }

  private async doStartSasVerification(userId: string, deviceId: string): Promise<string> {
    const client = this.getVerificationClient()
    try {
      const crypto = client.getCrypto()
      if (!crypto) {
        throw new Error(this.t('matrix_error.crypto.not_enabled'))
      }

      const verificationRequest = await crypto.requestDeviceVerification(userId, deviceId)
      const transactionId = verificationRequest?.transactionId || ''

      if (verificationRequest) {
        this.register(verificationRequest)
      }

      logger.info(`[Verification] SAS 验证已开始: ${userId}/${deviceId}`)
      return transactionId
    } catch (err) {
      logger.error(`[Verification] 开始 SAS 验证失败: ${err}`)
      throw err
    }
  }

  async startSasVerificationWithCurrentUser(deviceId: string): Promise<string> {
    const userId = this.getCurrentUserId()
    if (!userId) {
      throw new Error(this.t('matrix_error.common.user_not_logged_in'))
    }
    return this.startSasVerification(userId, deviceId)
  }

  async acceptVerification(transactionId: string): Promise<void> {
    this.getVerificationClient()
    try {
      const verification = this.requireRequest(transactionId, 'accept verification request')
      if (verification.phase === VerificationPhase.Done || verification.phase === VerificationPhase.Cancelled) {
        throw new Error(`Cannot accept verification request: ${transactionId} is already closed`)
      }
      await verification.accept()
      logger.info(`[Verification] 验证请求已接受: ${transactionId}`)
    } catch (err) {
      logger.error(`[Verification] 接受验证请求失败: ${err}`)
      throw err
    }
  }

  /**
   * 取得用于比对的 SAS。
   *
   * 若事务尚未进入 Started 阶段（无可比对的 SAS），抛错而不是返回空值——
   * 否则 UI 会展示空的 emoji 网格并诱导用户确认一个不存在的 SAS。
   *
   * @param transactionId 事务 id
   */
  async getSasView(transactionId: string): Promise<SasVerificationView> {
    this.getVerificationClient()
    const verification = this.requireRequest(transactionId, 'read SAS')

    const verifier = verification.verifier
    if (!verifier) {
      throw new Error(`Cannot read SAS: verification ${transactionId} has not started a SAS method yet`)
    }

    const showSas: ShowSasCallbacks | null = verifier.getShowSasCallbacks()
    if (!showSas) {
      throw new Error(`Cannot read SAS: verification ${transactionId} has no SAS available`)
    }

    return {
      emoji: (showSas.sas.emoji ?? []).map(([emoji, name]) => [emoji, name] as const),
      decimal: showSas.sas.decimal ?? null
    }
  }

  /**
   * 等待 SAS 就绪后再返回。
   *
   * 为什么必须等：`startSasVerification` 只是**发出请求**，SAS 要等对端接受后才产生。
   * 若发完立刻读 SAS，只能拿到 null —— 这正是历史上 PC 端「没有 emoji 也比对成功」的成因。
   * SDK 没有对外暴露「SAS 可用」事件，因此只能轮询。
   *
   * @param transactionId 事务 id
   * @param options.timeoutMs 最长等待（默认 120s，需覆盖对端人工点接受的时间）
   * @param options.intervalMs 轮询间隔（默认 500ms）
   * @param options.shouldAbort 返回 true 时立即中止（用户取消/关闭对话框），抛错由调用方忽略
   */
  async waitForSasView(
    transactionId: string,
    options: { timeoutMs?: number; intervalMs?: number; shouldAbort?: () => boolean } = {}
  ): Promise<SasVerificationView> {
    const timeoutMs = options.timeoutMs ?? 120_000
    const intervalMs = options.intervalMs ?? 500
    const deadline = Date.now() + timeoutMs
    let lastError: unknown = null

    while (Date.now() < deadline) {
      if (options.shouldAbort?.()) {
        throw new Error(`SAS wait aborted: ${transactionId}`)
      }
      try {
        return await this.getSasView(transactionId)
      } catch (err) {
        lastError = err
        // 事务已注销或进入终态时没有恢复可能，立即抛错而不是空转到超时
        const entry = this.transactions.get(transactionId)
        if (
          !entry ||
          entry.request.phase === VerificationPhase.Done ||
          entry.request.phase === VerificationPhase.Cancelled
        ) {
          throw err
        }
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }

    throw lastError instanceof Error ? lastError : new Error(`Timed out waiting for SAS: ${transactionId}`)
  }

  /**
   * 用户确认 SAS 匹配。
   *
   * 必须调用 `ShowSasCallbacks.confirm()`——SDK 的 `Verifier.verify()` 只等待
   * 双方完成 MAC 交换，它本身不会确认 SAS。若没有可确认的 SAS，抛错。
   *
   * @param transactionId 事务 id
   */
  async confirmSas(transactionId: string): Promise<void> {
    this.getVerificationClient()
    try {
      const verification = this.requireRequest(transactionId, 'confirm SAS')
      const verifier = verification.verifier
      const showSas = verifier?.getShowSasCallbacks() ?? null

      if (!showSas) {
        throw new Error(`Cannot confirm SAS: verification ${transactionId} has no SAS to confirm`)
      }

      await showSas.confirm()
      logger.info(`[Verification] SAS 已确认: ${transactionId}`)
      await this.waitForVerifySettle(transactionId)
    } catch (err) {
      logger.error(`[Verification] 确认 SAS 失败: ${err}`)
      throw err
    }
  }

  /**
   * 等待 `Verifier.verify()` 收尾（双方 MAC 交换完成）。
   *
   * 本端 confirm() 只发送自己的 MAC，仍需对端确认；这里给一个上限，
   * 超时只告警不抛错，避免对端稍晚确认时被误判为失败。
   */
  private async waitForVerifySettle(transactionId: string): Promise<void> {
    const pending = this.verifyPromises.get(transactionId)
    if (!pending) return

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => resolve(), VERIFY_SETTLE_TIMEOUT_MS)
    })
    await Promise.race([pending, timeout])
    if (timer) clearTimeout(timer)
    if (this.verifyPromises.has(transactionId)) {
      logger.warn(`[Verification] verify() 仍在等待对端确认: ${transactionId}`)
    }
  }

  /**
   * 用户判定 SAS 不匹配：发送 m.mismatched_sas 取消。
   *
   * @param transactionId 事务 id
   */
  async mismatchSas(transactionId: string): Promise<void> {
    this.getVerificationClient()
    try {
      const verification = this.requireRequest(transactionId, 'reject SAS')
      const showSas = verification.verifier?.getShowSasCallbacks() ?? null
      if (!showSas) {
        throw new Error(`Cannot reject SAS: verification ${transactionId} has no SAS to reject`)
      }
      showSas.mismatch()
      this.unregister(transactionId, 'cancelled')
      logger.warn(`[Verification] SAS 不匹配，已取消: ${transactionId}`)
    } catch (err) {
      logger.error(`[Verification] 标记 SAS 不匹配失败: ${err}`)
      throw err
    }
  }

  /** 取消请求时 SDK / rust-crypto 可能因对端已先结束而报 request not found，应视为幂等成功 */
  private isRequestGoneError(err: unknown): boolean {
    const errcode = (err as { errcode?: unknown } | null)?.errcode
    if (errcode === 'M_NOT_FOUND') return true
    const message = err instanceof Error ? err.message : String(err)
    return /verification request .*not found|request not found/i.test(message)
  }

  async cancelVerification(transactionId: string, reason: string): Promise<void> {
    this.getVerificationClient()
    const entry = this.transactions.get(transactionId)
    if (!entry) {
      // 远端已取消 / 事务已自然结束时，本地取消按钮不应再报错
      logger.info(`[Verification] 验证请求已结束，取消操作按幂等成功处理: ${transactionId}`)
      this.notifyTransactionTerminal(transactionId, 'cancelled')
      return
    }
    if (entry.request.phase === VerificationPhase.Done || entry.request.phase === VerificationPhase.Cancelled) {
      this.unregister(transactionId, entry.request.phase === VerificationPhase.Done ? 'done' : 'cancelled')
      return
    }
    try {
      await entry.request.cancel({ reason })
      this.unregister(transactionId, 'cancelled')
      logger.info(`[Verification] 验证已取消: ${transactionId}, 原因: ${reason}`)
    } catch (err) {
      if (this.isRequestGoneError(err)) {
        logger.info(`[Verification] 取消时请求已不存在，按幂等成功处理: ${transactionId}: ${err}`)
        this.unregister(transactionId, 'cancelled')
        return
      }
      logger.error(`[Verification] 取消验证失败: ${err}`)
      throw err
    }
  }

  /**
   * 列出当前待处理的验证事务。
   *
   * 仅包含本会话内通过事件登记的事务——SDK 没有可靠的跨会话反查 API，
   * 因此这里不做"猜测式"补全。已进入终态的事务在返回前顺手注销，
   * 避免调用方「取第一条」时选中已经结束的旧事务（D11）。
   */
  async getPendingVerifications(): Promise<VerificationTransaction[]> {
    const pending: VerificationTransaction[] = []

    for (const [transactionId, entry] of this.transactions) {
      const { phase } = entry.request
      if (phase === VerificationPhase.Done || phase === VerificationPhase.Cancelled) {
        this.unregister(transactionId, phase === VerificationPhase.Done ? 'done' : 'cancelled')
        continue
      }
      pending.push(entry.view)
    }

    return pending.sort((a, b) => b.timestamp - a.timestamp)
  }

  async isDeviceVerified(userId: string, deviceId: string): Promise<boolean> {
    const client = this.getVerificationClient()
    try {
      const crypto: CryptoApi | undefined = client.getCrypto()
      if (!crypto) {
        return false
      }

      const deviceInfo = await crypto.getDeviceVerificationStatus(userId, deviceId)
      return deviceInfo?.isVerified() ?? false
    } catch (err) {
      logger.error(`[Verification] 检查设备验证状态失败: ${err}`)
      return false
    }
  }

  async isCurrentDeviceVerified(): Promise<boolean> {
    const userId = this.getCurrentUserId()
    const deviceId = this.getCurrentDeviceId()
    if (!userId || !deviceId) {
      return false
    }
    return this.isDeviceVerified(userId, deviceId)
  }

  /**
   * 等待设备真正进入「已验证」状态。
   *
   * `confirmSas()` 只发送本端的 MAC，`Verifier.verify()` 也只等待双方 MAC 交换；
   * 二者都**不代表设备已可信**——对端可能看到不同的 emoji 并点「不匹配」，
   * 也可能根本没确认。唯一可信的判据是 crypto store 里该设备的 `isVerified()`。
   *
   * 因此「验证成功」必须以本方法返回 `true` 为准，而不是「confirm 调用没抛错」。
   *
   * @param userId 目标用户
   * @param deviceId 目标设备
   * @param options.timeoutMs 最长等待（默认 60s，需覆盖对端人工点击确认的时间）
   * @param options.intervalMs 轮询间隔（默认 1s）
   * @param options.shouldAbort 返回 true 时立即放弃（用户关闭对话框/切换事务）
   * @returns `true` = 设备确实已验证；`false` = 超时、中止或查询失败
   */
  async waitForDeviceVerified(
    userId: string,
    deviceId: string,
    options: { timeoutMs?: number; intervalMs?: number; shouldAbort?: () => boolean } = {}
  ): Promise<boolean> {
    if (!userId || !deviceId) return false

    const timeoutMs = options.timeoutMs ?? 60_000
    const intervalMs = options.intervalMs ?? 1_000
    const deadline = Date.now() + timeoutMs

    while (Date.now() < deadline) {
      if (options.shouldAbort?.()) return false
      if (await this.isDeviceVerified(userId, deviceId)) return true
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }

    // 超时瞬间可能刚好完成验证，再确认一次，避免把「刚成功」误报为「未验证」
    return this.isDeviceVerified(userId, deviceId)
  }
}

export const matrixVerificationService = new VerificationService()
