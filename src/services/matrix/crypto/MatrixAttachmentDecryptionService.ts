import { unknownToObject } from '@/utils/typeGuard'
import type { EncryptedAttachmentFile } from './MatrixAttachmentEncryptionService'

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

class MatrixAttachmentDecryptionService {
  private ensureCrypto(): Crypto {
    if (!globalThis.crypto?.subtle) {
      throw new Error('当前环境不支持 Web Crypto')
    }

    return globalThis.crypto
  }

  private decodeUnpaddedBase64(input: string): Uint8Array<ArrayBuffer> {
    const normalized = input.padEnd(Math.ceil(input.length / 4) * 4, '=')
    const binary = atob(normalized)
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    return bytes
  }

  private toArrayBuffer(source: ArrayBuffer | Uint8Array): ArrayBuffer {
    if (source instanceof ArrayBuffer) {
      return source.slice(0)
    }

    const bytes = new Uint8Array(new ArrayBuffer(source.byteLength))
    bytes.set(source)
    return bytes.buffer
  }

  private assertValidHash(actual: Uint8Array, expectedBase64: string) {
    const expected = this.decodeUnpaddedBase64(expectedBase64)
    if (expected.length !== actual.length) {
      throw new Error('加密附件校验失败')
    }

    for (let index = 0; index < expected.length; index += 1) {
      if (expected[index] !== actual[index]) {
        throw new Error('加密附件校验失败')
      }
    }
  }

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

  async decryptAttachment(
    source: ArrayBuffer | Uint8Array,
    fileLike: MatrixEncryptedAttachmentLike
  ): Promise<Uint8Array> {
    const cryptoApi = this.ensureCrypto()
    const encryptedFile = this.parseEncryptedFile(fileLike)
    const ciphertextBuffer = this.toArrayBuffer(source)
    const digest = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', ciphertextBuffer))
    this.assertValidHash(digest, encryptedFile.hashes.sha256)

    const counter = this.decodeUnpaddedBase64(encryptedFile.iv)
    const cryptoKey = await cryptoApi.subtle.importKey(
      'jwk',
      {
        kty: encryptedFile.key.kty,
        key_ops: encryptedFile.key.key_ops,
        alg: encryptedFile.key.alg,
        ext: encryptedFile.key.ext,
        k: encryptedFile.key.k
      },
      { name: 'AES-CTR', length: 256 },
      false,
      ['decrypt']
    )

    const plaintext = await cryptoApi.subtle.decrypt(
      {
        name: 'AES-CTR',
        counter,
        length: 64
      },
      cryptoKey,
      ciphertextBuffer
    )

    return new Uint8Array(plaintext)
  }

  /**
   * §9.4.4 批量并行解密加密附件
   *
   * 使用并发限制（默认 4）并行解密多个附件，单个失败不影响其他项。
   * 结果顺序与输入一致，每项携带 index + ok 标志。
   *
   * @param items 待解密附件列表（source + fileLike）
   * @param concurrency 最大并发数，默认 4
   */
  async decryptBatch(
    items: { source: ArrayBuffer | Uint8Array; fileLike: MatrixEncryptedAttachmentLike }[],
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
          const data = await this.decryptAttachment(item.source, item.fileLike)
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
