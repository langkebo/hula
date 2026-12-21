import { SecretStorage } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('SsssKeyDescription')

/** 默认密钥名（写入 m.secret_storage.key.<keyId>，供用户识别） */
const DEFAULT_SSSS_KEY_NAME = 'TJG Security Key'

/** 可写入 `m.secret_storage.key.<keyId>` 的密钥描述 */
interface SsssKeyDescription {
  algorithm: string
  name: string
  iv: string
  mac: string
  passphrase?: {
    algorithm: string
    iterations: number
    salt: string
    bits?: number
  }
}

interface BuildSsssKeyDescriptionOptions {
  /** 人类可读名称；同时作为 HKDF info（规范要求解密方使用同一值） */
  name?: string
  /** 口令派生信息（若密钥来自口令） */
  passphrase?: SsssKeyDescription['passphrase']
}

/**
 * 构造 SSSS 密钥描述（R1：直接复用 SDK `SecretStorage.calculateKeyCheck`）。
 *
 * SDK 按 m.secret_storage.v1.aes-hmac-sha2 规范生成 16 字节 IV（bit 63 清零）
 * 并计算 `mac = HMAC-SHA256(AES-CTR-encrypt(32 个 0 字节, iv))`，与
 * `SecretStorage.addKey` / `checkKey` 完全一致。
 *
 * 重要：**不要**从 `GeneratedSecretStorageKey.keyInfo` 读取 algorithm/iv/mac——
 * vendored SDK 的该字段只有 `{ passphrase?, name? }`（见 crypto-api/index.d.ts
 * 的 GeneratedSecretStorageKey）。历史上正因为读了这三个不存在的字段，
 * 本函数必然抛错，导致 SSSS 密钥从未真正上传到服务端。
 *
 * @param privateKey 32 字节 SSSS 私钥
 * @param options 名称与口令信息
 * @returns 可直接写入 account data 的密钥描述
 */
export async function buildSsssKeyDescription(
  privateKey: Uint8Array<ArrayBuffer>,
  options: BuildSsssKeyDescriptionOptions = {}
): Promise<SsssKeyDescription> {
  const name = options.name ?? DEFAULT_SSSS_KEY_NAME

  if (!privateKey || privateKey.length === 0) {
    throw new Error('无法构造 SSSS 密钥描述：私钥为空')
  }

  const { iv, mac } = await SecretStorage.calculateKeyCheck(privateKey)

  logger.info(`已按 SDK 规范计算 SSSS 密钥描述: name=${name}`)

  const description: SsssKeyDescription = {
    algorithm: SecretStorage.SECRET_STORAGE_ALGORITHM_V1_AES,
    name,
    iv,
    mac
  }
  if (options.passphrase) {
    description.passphrase = options.passphrase
  }
  return description
}

/* ── 密钥备份导入校验（同属密钥备份域工具，与 SSSS 描述共用此文件以免服务层文件数增长） ── */

/**
 * 备份导出中的单条房间密钥记录：字段随 SDK 备份格式变化，属真·动态包。
 */
interface RoomKeyBackupEntry {
  room_id?: string
  sessions?: unknown
  [field: string]: unknown
}

/** 从备份对象中取出 room keys 数组。
 *
 * @param keys 备份对象（数组或含 room_keys 的对象）
 * @returns room keys 数组
 * @throws 当 room_keys 不是数组时抛出可读错误
 */
export function extractRoomKeys(keys: unknown): RoomKeyBackupEntry[] {
  const roomKeys =
    typeof keys === 'object' && keys !== null && 'room_keys' in keys ? (keys as { room_keys: unknown }).room_keys : keys
  if (!Array.isArray(roomKeys)) {
    throw new Error('[KeyBackup] 导入数据格式无效：room_keys 必须为数组')
  }
  return roomKeys as RoomKeyBackupEntry[]
}

/** 解析 JSON 备份文件并取出 room keys 数组。
 *
 * @param data 备份文件原始文本
 * @returns room keys 数组
 * @throws 当文本不是合法 JSON 或 room_keys 不是数组时抛出可读错误
 */
export function parseRoomKeysExport(data: string): RoomKeyBackupEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`[KeyBackup] 备份文件不是合法 JSON: ${reason}`)
  }
  return extractRoomKeys(parsed)
}
