/**
 * keyBackupSetupHelpers — CryptoKeyBackupAdapter 密钥备份设置流程的辅助函数。
 *
 * 从 CryptoKeyBackupAdapter 提取，包含 SSSS 密钥 REST 直传、超时保护、
 * sync 启动等待与 bootstrapSecretStorage 结果核验。
 */

import type { MatrixClient } from '@/services/matrix/sdk'
import { AccountDataEchoTimeoutError, type SetAccountDataOptions } from '@/services/matrix/sdk'
import type { CryptoApi, GeneratedSecretStorageKey, MatrixAuthData } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { safeRandomUUID } from '@/utils/webCompat'
import { buildSsssKeyDescription } from './ssssKeyDescription'

const logger = createLogger('CryptoKeyBackupAdapter')

/** 备份关键路径等待 account data 回显的上限（毫秒），超时后回查服务端状态判定成败 */
export const KEY_BACKUP_RESET_ECHO_TIMEOUT_MS = 10_000
export const KEY_BACKUP_RESET_ACCOUNT_DATA_OPTIONS: SetAccountDataOptions = {
  echoTimeoutMs: KEY_BACKUP_RESET_ECHO_TIMEOUT_MS
}

/** 读取服务端当前 key backup 版本号；失败返回 null，不打断主流程 */
export async function readBackupVersion(crypto: CryptoApi, log: (msg: string) => void): Promise<string | null> {
  try {
    const info = await withTimeout(crypto.getKeyBackupInfo(), 5_000, 'getKeyBackupInfo 超时 (5s)')
    return info?.version ?? null
  } catch (err) {
    log(`阶段 C: 读取备份版本失败 — ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/**
 * 调用 resetKeyBackup 并用短超时 + 服务端回查兜底，避免等待 sync 回显时无限挂起。
 *
 * @param crypto CryptoApi 实例
 * @param authData UIA 认证数据
 * @param log 日志输出函数
 * @param stage 日志阶段标识（如「阶段 C」「分支 4」）
 */
export async function resetKeyBackupWithEchoGuard(
  crypto: CryptoApi,
  authData: MatrixAuthData | undefined,
  log: (msg: string) => void,
  stage: string
): Promise<void> {
  const versionBefore = await readBackupVersion(crypto, log)
  try {
    await withTimeout(
      crypto.resetKeyBackup(authData, KEY_BACKUP_RESET_ACCOUNT_DATA_OPTIONS),
      20_000,
      'resetKeyBackup 超时 (20s)'
    )
  } catch (err) {
    const versionAfter = await readBackupVersion(crypto, log)
    if (versionAfter && versionAfter !== versionBefore) {
      log(`${stage} 超时或回显丢失但服务端已出现备份版本 ${versionAfter}，视为成功`)
      return
    }
    const reason =
      err instanceof AccountDataEchoTimeoutError
        ? `未收到同步回显（超时 ${KEY_BACKUP_RESET_ECHO_TIMEOUT_MS}ms），请重试`
        : err instanceof Error
          ? err.message
          : String(err)
    throw new Error(`密钥备份版本创建失败：${reason}（当前备份版本=${versionAfter ?? '无'}）`)
  }
}

/** 密钥备份设置入参：字符串等价于 recoveryKey；对象形式带 password / authData / generatedKey。 */
export type KeyBackupSetupInput =
  | string
  | {
      recoveryKey?: string
      password?: string
      authData?: MatrixAuthData
      generatedKey?: GeneratedSecretStorageKey | null
    }

/**
 * 直接通过 REST API 上传 SSSS 密钥到 account_data（绕过 SDK 的 sync echo 等待）。
 *
 * 根因：SDK 的 bootstrapSecretStorage → setDefaultKeyId 内部先 PUT account_data，
 * 再等待 /sync 回送 AccountData 事件。在 sliding sync 模式下，account_data 回送
 * 可能延迟 30s+ 或不回送，导致 bootstrap 永久挂起。
 *
 * 本函数使用 SDK 的 `setAccountDataRaw`（底层 HTTP PUT，不等待 sync echo）上传：
 *   1. m.secret_storage.key.{keyId} — 密钥描述（iv、mac 等）
 *   2. m.secret_storage.default_key — 默认密钥 ID
 *
 * 生成唯一的 keyId，上传后密钥立即持久化到服务端，无需等待 sync 回声。
 *
 * @param client MatrixClient 实例
 * @param generatedKey 由 createRecoveryKeyFromPassphrase 生成的密钥
 * @returns 上传成功的 keyId（供后续 bootstrap 对比验证）
 */
export async function uploadSsssKeyDirectly(
  client: MatrixClient,
  generatedKey: GeneratedSecretStorageKey
): Promise<string> {
  // 生成唯一 keyId（与 SDK 的 secureRandomString(32) 对齐）
  const keyId = safeRandomUUID().replace(/-/g, '')

  // 按规范从原始私钥本地计算 algorithm/iv/mac。
  // 重要：**不要**从 generatedKey.keyInfo 读取这三个字段——vendored SDK 的
  // GeneratedSecretStorageKey.keyInfo 只有 `{ passphrase?, name? }`，
  // 历史上正因为读了不存在的字段，本函数必然抛错并导致 SSSS 密钥从未上传。
  const keyInfo = await buildSsssKeyDescription(Uint8Array.from(generatedKey.privateKey), {
    passphrase: generatedKey.keyInfo?.passphrase
  })

  // 使用 setAccountDataRaw（底层 HTTP PUT，不等待 sync echo）直接上传。
  // SDK 的 setAccountData 会等待 ClientEvent.AccountData 回声（sliding sync 下可能 30s+），
  // 而 setAccountDataRaw 立即返回（仅 HTTP PUT 完成即 resolve）。
  const clientWithRaw = client as MatrixClient & {
    setAccountDataRaw?: (eventType: string, content: unknown) => Promise<unknown>
  }
  const setAccountData = client.setAccountData?.bind(client)
  const uploadFn =
    clientWithRaw.setAccountDataRaw?.bind(client) ??
    (setAccountData
      ? (eventType: string, content: unknown) => setAccountData(eventType, content, { waitForEcho: false })
      : undefined)
  if (!uploadFn) {
    throw new Error('无法上传 SSSS 密钥：客户端不支持写入 account_data')
  }

  await uploadFn(`m.secret_storage.key.${keyId}`, keyInfo)
  logger.info(`[SSSS] 已通过 REST 上传密钥描述: m.secret_storage.key.${keyId}`)

  await uploadFn('m.secret_storage.default_key', { key: keyId })
  logger.info(`[SSSS] 已通过 REST 上传默认密钥 ID: ${keyId}`)

  return keyId
}

/**
 * 带超时的 Promise 竞争。
 *
 * 与 `Promise.race([p, new Promise(...setTimeout...)])` 的区别：竞争结束后会清掉定时器。
 * 否则每次调用都会留下一个悬挂的 timer（在 vitest 里表现为「进程不退出」）。
 *
 * @param promise 待等待的 Promise
 * @param ms 超时毫秒数
 * @param message 超时后抛出的错误文案
 * @returns 原 Promise 的结果，超时则 reject
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * 确保 sync 正在运行（`bootstrapSecretStorage` 依赖 AccountData 回声）。
 *
 * `startClient()` 是幂等的，但这里只在 STOPPED/ERROR 时调用，避免打断正在进行的同步。
 *
 * @param client MatrixClient 实例
 */
export async function ensureSyncRunning(client: MatrixClient): Promise<void> {
  const syncState = client.getSyncState?.()
  if (syncState !== 'STOPPED' && syncState !== null && syncState !== 'ERROR') return

  client.startClient?.()
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const state = client.getSyncState?.()
    if (state === 'SYNCING' || state === 'PREPARED') return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * 调用 `bootstrapSecretStorage` 完成 SDK 内部状态注册。
 *
 * 超时/失败**不等于**成功：必须再验证 `m.secret_storage.default_key` 确实落在服务端，
 * 否则抛错。历史实现把这段放在 fire-and-forget 里，导致「密钥没上传也报成功」。
 *
 * @param crypto CryptoApi 实例
 * @param client MatrixClient 实例
 * @param generatedKey 已生成的 SSSS 密钥
 * @param log 日志输出函数
 */
export async function bootstrapSecretStorageVerified(
  crypto: CryptoApi,
  client: MatrixClient,
  generatedKey: GeneratedSecretStorageKey,
  log: (msg: string) => void
): Promise<void> {
  try {
    await withTimeout(
      crypto.bootstrapSecretStorage({
        createSecretStorageKey: async () => {
          log('分支 3B: createSecretStorageKey 被 SDK 调用')
          return generatedKey
        },
        setupNewSecretStorage: true,
        setupNewKeyBackup: false,
        // SSSS 创建不等待 /sync 回显，避免 sync 停止时挂起；是否落盘由下方服务端回查确认
        waitForAccountDataEcho: false
      }),
      45_000,
      'bootstrapSecretStorage(SSSS) 超时 (45s)'
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // 注意：可选链只保护「调用」，返回值仍可能是 undefined，不能直接接 .catch
    const pending = client.getAccountDataFromServer?.('m.secret_storage.default_key')
    const defaultKey = pending ? await pending.catch(() => null) : null
    if (!defaultKey?.key) {
      // 密钥没确认落到服务端 → 后续即便是「成功」也是假的，必须向上抛
      throw new Error(`SSSS 密钥未能确认落到服务端: ${msg}`)
    }
    log(`分支 3B: bootstrapSecretStorage 未正常结束（${msg}），但 default_key 已在服务端 (${defaultKey.key})`)
  }
}
