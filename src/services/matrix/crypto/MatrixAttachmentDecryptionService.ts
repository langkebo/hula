import { AttachmentDecryptionError, type CryptoApi } from '@/services/matrix/sdk'
import { unknownToObject } from '@/utils/typeGuard'
import type { EncryptedAttachmentFile } from './MatrixAttachmentEncryptionService'

/** 附件解密所需的 SDK crypto 能力子集（由 `client.getCrypto()` 提供）。 */
export type AttachmentDecryptionCrypto = Pick<CryptoApi, 'decryptAttachment'>

/**
 * 待解析的加密附件（来自事件 content）。
 * 字段可能缺失或类型不符，由 `parseEncryptedFile` 在运行时逐项校验，故保持宽松。
 */
export interface EncryptedAttachmentLike {
  url?: unknown
  key?: unknown
  iv?: unknown
  hashes?: unknown
  v?: unknown
}

export type MatrixEncryptedAttachmentLike = EncryptedAttachmentFile | EncryptedAttachmentLike

/** 将 SDK 解密失败原因映射为现有用户文案 */
function mapDecryptionError(error: AttachmentDecryptionError): Error {
  switch (error.reason) {
    case 'hash-mismatch':
      return new Error('加密附件校验失败')
    case 'decryption-failed':
      return new Error('加密附件解密失败')
    case 'invalid-descriptor':
      return new Error('加密附件描述符无效')
  }
}

/**
 * Matrix v2 附件解密适配层。
 *
 * 解密与完整性校验由 SDK `CryptoApi.decryptAttachment` 实例方法提供；
 * 本层保留事件 content 的宽松解析（`parseEncryptedFile`）、错误文案映射与批量并发编排（`decryptBatch`）。
 */
class MatrixAttachmentDecryptionService {
  /** 解析并校验加密附件元数据 */
  parseEncryptedFile(fileLike: MatrixEncryptedAttachmentLike): EncryptedAttachmentFile {
    const source: EncryptedAttachmentLike = fileLike
    const key = unknownToObject(source.key) ?? {}
    const hashes = unknownToObject(source.hashes) ?? {}
    const keyOps = Array.isArray(key.key_ops)
      ? key.key_ops.filter((item): item is string => typeof item === 'string')
      : []

    const url = source.url
    if (typeof url !== 'string' || !url) {
      throw new Error('缺少加密附件 URL')
    }
    const iv = source.iv
    if (typeof iv !== 'string' || !iv) {
      throw new Error('缺少加密附件 IV')
    }
    const v = source.v
    if (typeof v !== 'string' || !v) {
      throw new Error('缺少加密附件版本信息')
    }
    const k = key.k
    if (typeof k !== 'string' || !k) {
      throw new Error('缺少加密附件密钥')
    }
    const sha256 = hashes.sha256
    if (typeof sha256 !== 'string' || !sha256) {
      throw new Error('缺少加密附件哈希')
    }

    return {
      url,
      key: {
        alg: typeof key.alg === 'string' ? key.alg : 'A256CTR',
        key_ops: keyOps.length > 0 ? keyOps : ['decrypt'],
        kty: typeof key.kty === 'string' ? key.kty : 'oct',
        k,
        ext: typeof key.ext === 'boolean' ? key.ext : true
      },
      iv,
      hashes: {
        sha256
      },
      v
    }
  }

  /** 使用注入的 crypto 实例方法解密并校验附件 */
  async decryptAttachment(
    source: ArrayBuffer | Uint8Array,
    fileLike: MatrixEncryptedAttachmentLike,
    crypto: AttachmentDecryptionCrypto
  ): Promise<Uint8Array> {
    const encryptedFile = this.parseEncryptedFile(fileLike)
    try {
      return await crypto.decryptAttachment(source, encryptedFile)
    } catch (err) {
      if (err instanceof AttachmentDecryptionError) {
        throw mapDecryptionError(err)
      }
      throw err
    }
  }

  /**
   * §9.4.4 批量并行解密加密附件
   *
   * 使用并发限制（默认 4）并行解密多个附件，单个失败不影响其他项。
   * 结果顺序与输入一致，每项携带 index + ok 标志。
   *
   * @param items 待解密附件列表（source + fileLike）
   * @param crypto 提供 `decryptAttachment` 的 SDK crypto 实例
   * @param concurrency 最大并发数，默认 4
   */
  async decryptBatch(
    items: { source: ArrayBuffer | Uint8Array; fileLike: MatrixEncryptedAttachmentLike }[],
    crypto: AttachmentDecryptionCrypto,
    concurrency = 4
  ): Promise<DecryptBatchResult[]> {
    const results: DecryptBatchResult[] = new Array(items.length)
    if (items.length === 0) return results

    const limit = Math.max(1, concurrency)
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        const index = cursor
        cursor++
        const item = items[index]
        try {
          const data = await this.decryptAttachment(item.source, item.fileLike, crypto)
          results[index] = { index, ok: true, data }
        } catch (err) {
          results[index] = {
            index,
            ok: false,
            error: err instanceof Error ? err : new Error(String(err))
          }
        }
      }
    }

    const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
    await Promise.all(workers)
    return results
  }
}

interface DecryptBatchResult {
  index: number
  ok: boolean
  data?: Uint8Array
  error?: Error
}

export const matrixAttachmentDecryptionService = new MatrixAttachmentDecryptionService()
