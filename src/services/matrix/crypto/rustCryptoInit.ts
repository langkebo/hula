/**
 * Rust Crypto 初始化步骤（从 `MatrixCryptoStateTracker` 下沉，Batch 4.3）。
 *
 * 抽出的原因：storageKey 获取、旧 store 提前清理、失败后「清理 + 重试」这三段
 * 都是与状态机无关的 IO 编排，留在 tracker 里让 `doEnsureCrypto` 同时承担
 * 「准备环境」与「写调试状态」两件事，既不直观也难以单独验证。
 *
 * 本模块只做两件事，且都不写调试状态：
 *   1. {@link prepareRustCryptoStore}：取 storageKey，并按身份 / 加密原语变化提前清理旧 store；
 *   2. {@link initRustCryptoWithCleanupRetry}：调用 `initRustCrypto`，失败时清理重试一次。
 *
 * 不依赖 `matrix-js-sdk` 运行时（仅类型引用），故不受 `check:sdk-boundary` 约束。
 */

import { readKeySource } from '@/services/secure/cryptoKeySource'
import { getOrCreateCryptoStorageKey, logCryptoStorageKeyBackend } from '@/services/secure/cryptoStorageKey'
import { createLogger } from '@/utils/Logger'
import { clearPersistedDeviceId } from '../deviceIdPersistence'
import type { RustCryptoCapableClient } from '../MatrixCryptoStateTrackerCore'
import { normalizeCryptoError } from './cryptoErrorNormalize'
import {
  readLastCryptoEncrypted,
  readLastCryptoUser,
  writeLastCryptoEncrypted,
  writeLastCryptoUser
} from './cryptoLocalState'
import { clearStaleCryptoStores } from './cryptoStoreCleanup'

const logger = createLogger('MatrixCrypto')

/** 调用方已确认 `initRustCrypto` 存在；这里把它收窄成必选，避免重复判空。 */
export type RustCryptoInitClient = RustCryptoCapableClient & {
  initRustCrypto: NonNullable<RustCryptoCapableClient['initRustCrypto']>
}

interface PrepareRustCryptoStoreParams {
  userId: string
  deviceId: string
  useIndexedDB: boolean
}

interface RustCryptoStorePreparation {
  /** 系统 keychain 取到的 32 字节密钥；null 表示本次必须 fail-closed（由调用方处理） */
  storageKey: Uint8Array | null
  /** 是否以加密 store 初始化，用于写入调试状态 */
  storeEncrypted: boolean
  /** `userId:deviceId`，用于写 initialized 状态时的归属说明 */
  identity: string
}

/**
 * 从 `lastCryptoUser` 标记（`userId:deviceId`）解析旧 userId。
 *
 * 旧版本只存了 userId（无 deviceId 后缀），或缺失时返回 null。
 */
function resolveUserIdFromIdentity(identity: string | null): string | null {
  if (!identity) return null
  const match = /^(@[^:]+:[^:]+):.+$/.exec(identity)
  return match ? match[1] : null
}

/**
 * 清理 crypto store 后同步失效受影响账号的 persistedDeviceId。
 *
 * 本地 Olm 身份密钥随 store 一起被清空后，旧 deviceId 不能再复用：
 * 复用会让新密钥与服务器已发布的同 deviceId 密钥冲突（`M_DEVICE_KEY_MISMATCH`）。
 */
function invalidatePersistedDeviceIds(userId: string, previousIdentity: string | null): void {
  clearPersistedDeviceId(userId)
  const previousUserId = resolveUserIdFromIdentity(previousIdentity)
  if (previousUserId && previousUserId !== userId) {
    clearPersistedDeviceId(previousUserId)
  }
}

/**
 * 准备 crypto store：取 storageKey、按需提前清理旧库、回写身份标记。
 *
 * 提前清理的两种场景（都在 `initRustCrypto` 之前做，省掉「失败 → 清理 → 重试」的耗时）：
 *   1. `userId:deviceId` 变化（同一用户换设备登录，旧 store 残留会报 account mismatch）；
 *   2. 加密状态 / 加密原语变化（上次不加密→这次加密，或 storageKey↔storagePassword 切换）。
 *
 * 加密原语标记（见 `cryptoStorageKey.ts`）：`k1` = storageKey，`p1`/`1`/`0` = 历史标记。
 * 只比较「是否加密」发现不了原语切换，所以把原语编进标记。
 */
export async function prepareRustCryptoStore({
  userId,
  deviceId,
  useIndexedDB
}: PrepareRustCryptoStoreParams): Promise<RustCryptoStorePreparation> {
  const identity = `${userId}:${deviceId}`
  const lastCryptoUser = readLastCryptoUser()
  const lastKeySource = readKeySource(identity)

  // ISSUE-08 对接：keychain 不可用时返回 null，由调用方 fail-closed（不写明文 store）。
  const storageKey = await getOrCreateCryptoStorageKey(userId, deviceId)
  const storeEncrypted = storageKey !== null
  const currentEncrypted = storeEncrypted ? 'k1' : '0'
  const lastEncrypted = readLastCryptoEncrypted()

  const userChanged = lastCryptoUser !== identity
  // P-04：本次拿不到 storageKey，但本地已有加密 store —— 这是"暂时不可用"，
  // 不是"密钥已丢失"。此时绝不能清理 store，也不能把标记降级成 '0'
  // （降级会让恢复后用未加密路径打开，等于静默丢弃本地密钥）。保留 `k1` 等待恢复。
  const failClosedWithEncryptedStore = !storeEncrypted && lastEncrypted === 'k1'
  const encryptedChanged =
    !failClosedWithEncryptedStore &&
    lastCryptoUser === identity &&
    lastEncrypted !== null &&
    lastEncrypted !== currentEncrypted

  if (failClosedWithEncryptedStore) {
    logger.warn(
      `本次未取得 crypto storageKey，但本地存在加密 crypto store：保留现有 store 与加密标记，本次跳过初始化等待密钥恢复（fail-closed，不清理、不降级）: ${identity}`
    )
  }

  // 安全存储暂时不可用 → 本次改用本地解锁密钥打开：旧 store 由原密钥加密，必然解密失败。
  // 在清理前先明确告警，避免"静默丢密钥"。
  const currentKeySource = readKeySource(identity)
  if (storeEncrypted && lastEncrypted === 'k1' && lastKeySource === 'secure' && currentKeySource === 'local') {
    logger.warn(
      `crypto storageKey 来源由安全存储切换到本地解锁：既有加密 store 无法用新密钥解密，初始化失败后将清理重建（本地房间密钥会重新从服务端备份取回）: ${identity}`
    )
  }

  if (useIndexedDB && !failClosedWithEncryptedStore && (userChanged || encryptedChanged)) {
    const reason = userChanged
      ? `用户/设备变化（${lastCryptoUser} → ${identity}）`
      : `加密状态/原语变化（${lastEncrypted} → ${currentEncrypted}）`
    logger.info(`检测到 crypto ${reason}，提前清理旧 crypto store 避免 initRustCrypto 失败`)
    await clearStaleCryptoStores(userId)
    // store 被清空后旧 deviceId 绑定失效：当前账号与（换账号时）旧账号都必须换新设备。
    invalidatePersistedDeviceIds(userId, lastCryptoUser)
  }
  if (!failClosedWithEncryptedStore && (userChanged || encryptedChanged || lastEncrypted === null)) {
    writeLastCryptoUser(identity)
    writeLastCryptoEncrypted(currentEncrypted)
  }

  if (storeEncrypted) {
    await logCryptoStorageKeyBackend(userId, deviceId)
  }

  return { storageKey, storeEncrypted, identity }
}

interface InitRustCryptoParams {
  userId: string
  useIndexedDB: boolean
  /** 调用方已确认非 null（无密钥在准备阶段就 fail-closed） */
  storageKey: Uint8Array | null
}

type RustCryptoInitOutcome = { ok: true; retried: boolean } | { ok: false; error: string; retried: boolean }

/**
 * SDK `DeviceKeyMismatchError`（errcode `M_DEVICE_KEY_MISMATCH`）：本地 crypto store
 * 的 Olm 身份密钥与服务端已发布的同 deviceId 密钥不一致（通常是复用 deviceId 但
 * store 被重建）。此时清理后以同一 deviceId 重试只会生成又一份冲突密钥（其他客户端
 * 会永久拒绝该设备更新，导致无法解密与 `m.mismatched_sas`），必须立即停止。
 *
 * 不直接 import SDK 运行时类，保持本模块仅类型引用 SDK 的约束；按 name / errorCode 判定。
 */
function isDeviceKeyMismatchError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { name?: unknown; errorCode?: unknown; errcode?: unknown }
  return (
    record.name === 'DeviceKeyMismatchError' ||
    record.errorCode === 'M_DEVICE_KEY_MISMATCH' ||
    record.errcode === 'M_DEVICE_KEY_MISMATCH'
  )
}

/**
 * 调用 `initRustCrypto`；失败且 IndexedDB 可用时，清理旧 store 后重试一次。
 *
 * WASM 抛出的错误通常是空对象 `{}`（wasm-bindgen 转换），无法按具体错误字符串分支，
 * 因此只要 IndexedDB 可用就无条件清理重试。常见触发场景：
 *   - "account in the store doesn't match"（换设备登录，旧 store 残留）
 *   - "An object failed to be decrypted while unpickling"（storageKey 跨会话不一致）
 *   - store 损坏 / 版本不兼容
 *
 * @returns 成功/失败与错误串；失败串已归一化，供调用方写入调试状态
 */
export async function initRustCryptoWithCleanupRetry(
  client: RustCryptoInitClient,
  { userId, useIndexedDB, storageKey }: InitRustCryptoParams
): Promise<RustCryptoInitOutcome> {
  const args = { useIndexedDB, ...(storageKey ? { storageKey } : {}) }

  try {
    await client.initRustCrypto(args)
    return { ok: true, retried: false }
  } catch (err) {
    const errMsg = normalizeCryptoError(err)

    if (isDeviceKeyMismatchError(err)) {
      // 当前 deviceId 已无法用于本机：失效持久化 deviceId，下次登录由服务端分配新设备。
      clearPersistedDeviceId(userId)
      logger.error(
        `Rust Crypto 本机设备密钥与服务端不一致，停止以同一 deviceId 清理重试（复用 deviceId 但 crypto store 已重建会导致密钥冲突与 SAS 校验失败，需要重新登录新设备）: ${errMsg}`
      )
      return { ok: false, error: errMsg, retried: false }
    }

    if (!useIndexedDB) {
      logger.warn(`Rust Crypto 初始化失败，继续以非加密模式启动: ${errMsg}`)
      return { ok: false, error: errMsg, retried: false }
    }

    logger.warn(`Rust Crypto 初始化失败（${errMsg}），尝试清除旧 crypto 数据后重试...`)
    try {
      const cleanupResult = await clearStaleCryptoStores(userId)
      // store 已清空重建，旧 deviceId 绑定同步失效，避免下次登录复用后触发密钥不一致。
      clearPersistedDeviceId(userId)
      // 等待浏览器释放 IndexedDB 连接句柄，避免重试时数据库仍被占用。
      // 如果有数据库删除失败/超时（通常是 meta 被 SDK 持有），延长等待到 1s。
      const waitMs = cleanupResult.failed > 0 || cleanupResult.blocked > 0 ? 1_000 : 100
      if (waitMs > 100) {
        logger.warn(
          `IndexedDB 清理部分失败 (failed=${cleanupResult.failed}, blocked=${cleanupResult.blocked})，等待 ${waitMs}ms 后重试`
        )
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      await client.initRustCrypto(args)
      return { ok: true, retried: true }
    } catch (retryErr) {
      const retryMsg = normalizeCryptoError(retryErr)
      logger.warn(`Rust Crypto 重试仍失败，继续以非加密模式启动: ${retryMsg}`)
      return { ok: false, error: retryMsg, retried: true }
    }
  }
}
