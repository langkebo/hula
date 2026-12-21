import { encryptAttachment } from '@/services/matrix/sdk'

export interface EncryptedAttachmentFile {
  url: string
  key: {
    alg: string
    key_ops: string[]
    kty: string
    k: string
    ext: boolean
  }
  iv: string
  hashes: Record<string, string>
  v: string
}

interface EncryptedAttachmentPayload {
  encryptedData: Blob
  encryptedFile: Omit<EncryptedAttachmentFile, 'url'>
}

/**
 * Matrix v2 附件加密适配层。
 *
 * 核心加解密算法由 SDK `encryptAttachment` 提供（P1-4，AES-256-CTR + SHA-256）；
 * 本层只负责把返回的 `Uint8Array` 包装为上传所用的 `Blob`，并输出事件 content.file 所需描述符。
 */
class MatrixAttachmentEncryptionService {
  /** 使用 SDK AES-CTR 加密附件并返回密文与密钥描述符 */
  async encryptAttachment(source: Blob): Promise<EncryptedAttachmentPayload> {
    const { data, file } = await encryptAttachment(source)

    return {
      encryptedData: new Blob([data], { type: 'application/octet-stream' }),
      encryptedFile: {
        key: {
          alg: file.key.alg,
          key_ops: [...file.key.key_ops],
          kty: file.key.kty,
          k: file.key.k,
          ext: file.key.ext
        },
        iv: file.iv,
        hashes: { ...file.hashes },
        v: file.v
      }
    }
  }
}

export const matrixAttachmentEncryptionService = new MatrixAttachmentEncryptionService()
