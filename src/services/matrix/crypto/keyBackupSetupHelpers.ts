/**
 * keyBackupSetupHelpers — CryptoKeyBackupAdapter 密钥备份设置流程的辅助函数。
 *
 * 从 CryptoKeyBackupAdapter 提取，包含 SSSS 密钥 REST 直传、超时保护、
 * sync 启动等待与 bootstrapSecretStorage 结果核验。
 */

import type { MatrixClient } from '@/services/matrix/sdk'
import { AccountDataEchoTimeoutError, MatrixEvent, type SetAccountDataOptions } from '@/services/matrix/sdk'
import type { CryptoApi, GeneratedSecretStorageKey, MatrixAuthData } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'
import { safeRandomUUID } from '@/utils/webCompat'
import { safeGet } from '../MatrixRequestHelper'
import { storeSecretStorageKey } from '../secretStorageKeyVault'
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

/** 阶段 A 上传结果：后续阶段复用同一 keyId / 描述，不再让 bootstrap 新建 key */
export interface UploadedSsssKey {
  keyId: string
  keyInfo: Awaited<ReturnType<typeof buildSsssKeyDescription>>
}

/** 客户端 account_data 管理扩展（SDK 原型扩展方法，类型未并入主声明） */
type SecretStorageAccountDataClient = MatrixClient & {
  getAccountDataManager?: () => {
    listAccountData?: () => Promise<{ account_data?: Record<string, unknown> }>
  }
  deleteAccountData?: (eventType: string) => Promise<void>
  store?: { storeAccountDataEvents?: (events: MatrixEvent[]) => void }
}

/** 把阶段 A 上传的 key 描述/默认 key 写入 SDK 本地 account data 缓存，供同流程后续 SDK 调用直接复用 */
function seedLocalSecretStorageAccountData(
  client: MatrixClient,
  keyId: string,
  keyInfo: UploadedSsssKey['keyInfo']
): void {
  const store = (client as SecretStorageAccountDataClient).store
  if (typeof store?.storeAccountDataEvents !== 'function') return
  store.storeAccountDataEvents([
    new MatrixEvent({ type: `m.secret_storage.key.${keyId}`, content: { ...keyInfo } }),
    new MatrixEvent({ type: 'm.secret_storage.default_key', content: { key: keyId } })
  ])
}

/**
 * 清理未被默认 key 且未被任何密文引用的旧 SSSS 密钥描述，避免重试累积孤立条目。
 *
 * 仅在能读取全量 account_data 且客户端支持删除时执行；失败只记日志、不影响主流程。
 */
async function pruneOrphanSsssKeyDescriptions(
  client: MatrixClient,
  activeKeyId: string,
  log: (msg: string) => void
): Promise<void> {
  const api = client as SecretStorageAccountDataClient
  const manager = api.getAccountDataManager?.()
  if (typeof manager?.listAccountData !== 'function' || typeof api.deleteAccountData !== 'function') return

  try {
    const listed = await manager.listAccountData()
    const accountData = listed?.account_data
    if (!accountData || typeof accountData !== 'object') return

    const referencedKeyIds = new Set<string>()
    for (const content of Object.values(accountData)) {
      if (!content || typeof content !== 'object') continue
      const encrypted = (content as { encrypted?: unknown }).encrypted
      if (!encrypted || typeof encrypted !== 'object') continue
      for (const keyId of Object.keys(encrypted)) referencedKeyIds.add(keyId)
    }

    for (const eventType of Object.keys(accountData)) {
      if (!eventType.startsWith('m.secret_storage.key.')) continue
      const keyId = eventType.slice('m.secret_storage.key.'.length)
      if (keyId === activeKeyId || referencedKeyIds.has(keyId)) continue
      await api.deleteAccountData?.(eventType)
      log(`阶段 A: 已清理孤立 SSSS 密钥描述 m.secret_storage.key.${keyId}`)
    }
  } catch (err) {
    log(`阶段 A: 清理孤立 SSSS 密钥描述失败（忽略）— ${err instanceof Error ? err.message : String(err)}`)
  }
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
 * 同时把私钥写入内存保险箱、预置 SDK 本地 account data 缓存，并清理未被引用的旧
 * key 描述，确保同一流程后续 bootstrap / 重试都复用同一个 key 描述而不产生孤立条目。
 *
 * @param client MatrixClient 实例
 * @param generatedKey 由 createRecoveryKeyFromPassphrase 生成的密钥
 * @returns 上传成功的 keyId 与描述（供后续 bootstrap 对比验证）
 */
export async function uploadSsssKeyDirectly(
  client: MatrixClient,
  generatedKey: GeneratedSecretStorageKey
): Promise<UploadedSsssKey> {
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

  // SDK 通过回调把生成的私钥缓存到内存保险箱；阶段 A 不经过 SDK addKey，需显式缓存
  storeSecretStorageKey(keyId, Uint8Array.from(generatedKey.privateKey))
  seedLocalSecretStorageAccountData(client, keyId, keyInfo)
  await pruneOrphanSsssKeyDescriptions(client, keyId, (msg) => logger.info(`[CryptoKeyBackupAdapter] ${msg}`))

  return { keyId, keyInfo }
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

/** 读取服务端当前默认 SSSS keyId（失败返回 null，不抛错） */
async function readServerDefaultKeyId(client: MatrixClient): Promise<string | null> {
  const userId = client.getUserId?.()
  if (userId) {
    try {
      const content = await safeGet<{ key?: string } | null>(
        `/user/${encodeURIComponent(userId)}/account_data/m.secret_storage.default_key`
      )
      if (content?.key) return content.key
    } catch {
      // 读取失败时退回 SDK 本地兼容读取
    }
  }
  const pending = client.getAccountDataFromServer?.('m.secret_storage.default_key')
  if (!pending) return null
  const defaultKey = await pending.catch(() => null)
  return (defaultKey as { key?: string } | null)?.key ?? null
}

/**
 * 调用 `bootstrapSecretStorage` 完成 SDK 内部状态注册。
 *
 * 阶段 A 已完成唯一一次 key 描述上传，并把 key 描述/默认 key 预置到 SDK 本地缓存与内存
 * 保险箱；这里固定 `setupNewSecretStorage: false` 且不传 `createSecretStorageKey`，
 * 让 SDK 复用同一 key 描述（补齐交叉签名私钥/缓存等内部状态），绝不新建第二条 key 描述。
 *
 * 超时/失败**不等于**成功：必须再验证 `m.secret_storage.default_key` 确实指向本次 key，
 * 否则抛错。历史实现把这段放在 fire-and-forget 里，导致「密钥没上传也报成功」。
 *
 * @param crypto CryptoApi 实例
 * @param client MatrixClient 实例
 * @param uploadedKey 阶段 A 上传成功的 keyId / 描述
 * @param log 日志输出函数
 */
export async function bootstrapSecretStorageVerified(
  crypto: CryptoApi,
  client: MatrixClient,
  uploadedKey: UploadedSsssKey,
  log: (msg: string) => void
): Promise<void> {
  try {
    await withTimeout(
      crypto.bootstrapSecretStorage({
        setupNewSecretStorage: false,
        setupNewKeyBackup: false,
        // SSSS 创建不等待 /sync 回显，避免 sync 停止时挂起；是否落盘由下方服务端回查确认
        waitForAccountDataEcho: false
      }),
      45_000,
      'bootstrapSecretStorage(SSSS) 超时 (45s)'
    )
    log('阶段 B: 复用阶段 A 已上传的 SSSS 密钥描述完成 SDK 注册（未新建 key 描述）')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const defaultKeyId = await readServerDefaultKeyId(client)
    if (defaultKeyId !== uploadedKey.keyId) {
      // 密钥没确认落到服务端 → 后续即便是「成功」也是假的，必须向上抛
      throw new Error(`SSSS 密钥未能确认落到服务端: ${msg}`)
    }
    log(`阶段 B: bootstrapSecretStorage 未正常结束（${msg}），但 default_key 已在服务端 (${defaultKeyId})`)
  }
}

/**
 * 确保备份解密密钥已写入 SSSS（`m.megolm_backup.v1`）。
 *
 * 阶段 A 已预置 SDK 本地 account data（key 描述 + default_key）与内存保险箱密钥，
 * 阶段 C 的 `resetKeyBackup` 可直接使用该 key 写入 `m.megolm_backup.v1`。若服务端仍无
 * 该条目，这里只触发**一次** `bootstrapSecretStorage({ setupNewSecretStorage: false,
 * setupNewKeyBackup: false })` 让 SDK 写入，随后轮询服务端确认 `m.megolm_backup.v1`
 * 落盘；不再循环重复调用 bootstrap，也不会新建任何 key 描述。
 *
 * @param crypto CryptoApi 实例
 * @param client MatrixClient 实例
 * @param log 日志输出函数
 */
export async function ensureBackupKeyStoredInSecretStorage(
  crypto: CryptoApi,
  client: MatrixClient,
  log: (msg: string) => void
): Promise<void> {
  const isBackupKeyStored = async (): Promise<boolean> => {
    // 注意：client.getAccountDataFromServer 在 initial sync 完成后会优先返回本地 store，
    // 本地缓存可能仍是旧值/null，导致误判未落盘并反复调用 bootstrap。这里经
    // MatrixRequestHelper.safeGet（唯一 authedRequest 适配器）读取服务端 account_data。
    const userId = client.getUserId?.()
    if (userId) {
      try {
        const content = await safeGet<unknown>(`/user/${encodeURIComponent(userId)}/account_data/m.megolm_backup.v1`)
        if (content) return true
      } catch {
        // 404 / 未落盘时继续走下方兼容读取
      }
    }
    const pending = client.getAccountDataFromServer?.('m.megolm_backup.v1')
    if (!pending) return false
    const content = await pending.catch(() => null)
    return Boolean(content)
  }

  if (await isBackupKeyStored()) return
  if (typeof crypto.bootstrapSecretStorage !== 'function') {
    throw new Error('无法将备份解密密钥写入安全备份存储：bootstrapSecretStorage 不可用')
  }

  try {
    await withTimeout(
      crypto.bootstrapSecretStorage({
        setupNewSecretStorage: false,
        setupNewKeyBackup: false,
        waitForAccountDataEcho: false
      }),
      20_000,
      'bootstrapSecretStorage(保存备份密钥) 超时 (20s)'
    )
  } catch (err) {
    if (await isBackupKeyStored()) {
      log('阶段 D: 备份解密密钥已写入 SSSS (m.megolm_backup.v1)')
      return
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`备份解密密钥未能写入安全备份存储: ${msg}`)
  }

  // 轮询服务端确认 m.megolm_backup.v1 落盘（SDK 写入为异步/可能短暂不可见）
  const storedDeadline = Date.now() + 10_000
  while (Date.now() < storedDeadline) {
    if (await isBackupKeyStored()) {
      log('阶段 D: 备份解密密钥已写入 SSSS (m.megolm_backup.v1)')
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error('备份解密密钥未能写入安全备份存储: 服务端无 m.megolm_backup.v1')
}
