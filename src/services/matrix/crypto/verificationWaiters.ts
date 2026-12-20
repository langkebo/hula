import type { SasVerificationView } from './verificationTransactionRegistry'

/** SAS 回调的最小结构（SDK `ShowSasCallbacks` 的子集），避免新模块直连 SDK 子路径 */
export interface ShowSasLike {
  sas: {
    emoji?: ReadonlyArray<readonly [string, string]> | null
    decimal?: readonly number[] | null
  }
}

/** 轮询等待 SAS 就绪的参数 */
export interface SasWaitOptions {
  transactionId: string
  timeoutMs?: number
  intervalMs?: number
  shouldAbort?: () => boolean
}

/** 轮询等待设备已验证的参数 */
export interface DeviceVerifiedWaitOptions {
  timeoutMs?: number
  intervalMs?: number
  shouldAbort?: () => boolean
}

/**
 * 把 SDK `ShowSasCallbacks` 归一化为对外 SAS 展示视图。
 *
 * @param showSas SDK 回调（含 `sas.emoji` 与 `sas.decimal`）
 */
export function toSasVerificationView(showSas: ShowSasLike): SasVerificationView {
  return {
    emoji: (showSas.sas.emoji ?? []).map(([emoji, name]) => [emoji, name] as const),
    decimal: showSas.sas.decimal ?? null
  }
}

/**
 * 取消请求时 SDK / rust-crypto 可能因对端已先结束而报 request not found，应视为幂等成功。
 *
 * @param err 取消调用抛出的错误
 */
export function isVerificationRequestGoneError(err: unknown): boolean {
  const errcode = (err as { errcode?: unknown } | null)?.errcode
  if (errcode === 'M_NOT_FOUND') return true
  const message = err instanceof Error ? err.message : String(err)
  return /verification request .*not found|request not found/i.test(message)
}

/**
 * 轮询等待 SAS 可用。
 *
 * SDK 没有对外暴露「SAS 可用」事件，因此只能轮询读取；事务注销或进入终态时没有
 * 恢复可能，立即抛出最近一次错误而不是空转到超时。
 *
 * @param readSasView 读取当前 SAS 视图
 * @param isSettled 事务是否已注销或进入终态（返回 true 时立即抛错）
 * @param options 事务 id、超时、轮询间隔与中止判据
 */
export async function pollSasView(
  readSasView: (transactionId: string) => Promise<SasVerificationView>,
  isSettled: (transactionId: string) => boolean,
  options: SasWaitOptions
): Promise<SasVerificationView> {
  const { transactionId } = options
  const timeoutMs = options.timeoutMs ?? 120_000
  const intervalMs = options.intervalMs ?? 500
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null

  while (Date.now() < deadline) {
    if (options.shouldAbort?.()) {
      throw new Error(`SAS wait aborted: ${transactionId}`)
    }
    try {
      return await readSasView(transactionId)
    } catch (err) {
      lastError = err
      // 事务已注销或进入终态时没有恢复可能，立即抛错而不是空转到超时
      if (isSettled(transactionId)) {
        throw err
      }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  throw lastError instanceof Error ? lastError : new Error(`Timed out waiting for SAS: ${transactionId}`)
}

/**
 * 轮询等待设备真正进入已验证状态；超时瞬间再确认一次，避免把「刚成功」误报为「未验证」。
 *
 * @param isVerified 查询设备当前是否已验证
 * @param options 超时、轮询间隔与中止判据
 */
export async function pollDeviceVerified(
  isVerified: () => Promise<boolean>,
  options: DeviceVerifiedWaitOptions = {}
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 60_000
  const intervalMs = options.intervalMs ?? 1_000
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (options.shouldAbort?.()) return false
    if (await isVerified()) return true
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  // 超时瞬间可能刚好完成验证，再确认一次，避免把「刚成功」误报为「未验证」
  return isVerified()
}

/**
 * 等待 `Verifier.verify()` 收尾（双方 MAC 交换完成），到达上限即返回。
 *
 * @param verifyPromises 进行中的 verify() Promise 表
 * @param transactionId 事务 id
 * @param timeoutMs 最长等待时间
 * @returns `true` 表示超时后该事务的 verify() 仍在进行中
 */
export async function awaitVerifySettle(
  verifyPromises: ReadonlyMap<string, Promise<void>>,
  transactionId: string,
  timeoutMs: number
): Promise<boolean> {
  const pending = verifyPromises.get(transactionId)
  if (!pending) return false

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => resolve(), timeoutMs)
  })
  await Promise.race([pending, timeout])
  if (timer) clearTimeout(timer)
  return verifyPromises.has(transactionId)
}
