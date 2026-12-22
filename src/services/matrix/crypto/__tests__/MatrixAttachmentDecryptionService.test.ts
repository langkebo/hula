import { describe, expect, it } from 'vitest'
import { decryptAttachment as sdkDecryptAttachment, encryptAttachment as sdkEncryptAttachment } from '../../sdk'
import { matrixAttachmentDecryptionService } from '../MatrixAttachmentDecryptionService'
import { matrixAttachmentEncryptionService } from '../MatrixAttachmentEncryptionService'

const sdkCrypto = {
  encryptAttachment: sdkEncryptAttachment,
  decryptAttachment: sdkDecryptAttachment
}

const toUnpaddedBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/=+$/g, '')
}

/** 复刻迁移前的旧前端 WebCrypto 实现，用于历史密文互解回归 */
const legacyEncrypt = async (plaintext: Uint8Array<ArrayBuffer>) => {
  const counter = new Uint8Array(16)
  globalThis.crypto.getRandomValues(counter.subarray(0, 8))
  const cryptoKey = await globalThis.crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, true, [
    'encrypt',
    'decrypt'
  ])
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', cryptoKey)
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: 'AES-CTR', counter, length: 64 }, cryptoKey, plaintext)
  )
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', ciphertext))

  return {
    ciphertext,
    fileLike: {
      url: 'mxc://hs.test/legacy',
      key: {
        alg: typeof jwk.alg === 'string' ? jwk.alg : 'A256CTR',
        key_ops: Array.isArray(jwk.key_ops) ? [...jwk.key_ops] : ['encrypt', 'decrypt'],
        kty: typeof jwk.kty === 'string' ? jwk.kty : 'oct',
        k: typeof jwk.k === 'string' ? jwk.k : '',
        ext: typeof jwk.ext === 'boolean' ? jwk.ext : true
      },
      iv: toUnpaddedBase64(counter),
      hashes: { sha256: toUnpaddedBase64(digest) },
      v: 'v2'
    }
  }
}

const encryptForTest = async (plaintext: Uint8Array) => {
  const { encryptedData, encryptedFile } = await matrixAttachmentEncryptionService.encryptAttachment(
    new Blob([plaintext as Uint8Array<ArrayBuffer>]),
    sdkCrypto
  )
  return {
    ciphertext: new Uint8Array(await encryptedData.arrayBuffer()),
    fileLike: { ...encryptedFile, url: 'mxc://hs.test/attachment' }
  }
}

describe('MatrixAttachmentDecryptionService', () => {
  it('加密→解密往返恢复原始字节', async () => {
    const plaintext = new TextEncoder().encode('端到端附件加解密往返')
    const { ciphertext, fileLike } = await encryptForTest(plaintext)

    const decrypted = await matrixAttachmentDecryptionService.decryptAttachment(ciphertext, fileLike, sdkCrypto)

    expect(Array.from(decrypted)).toEqual(Array.from(plaintext))
  })

  it('空附件往返得到空字节', async () => {
    const { ciphertext, fileLike } = await encryptForTest(new Uint8Array(0))

    const decrypted = await matrixAttachmentDecryptionService.decryptAttachment(ciphertext, fileLike, sdkCrypto)

    expect(decrypted.length).toBe(0)
  })

  it('密文被篡改时抛出校验失败', async () => {
    const { ciphertext, fileLike } = await encryptForTest(new TextEncoder().encode('tamper me'))
    ciphertext[0] = ciphertext[0] ^ 0xff

    await expect(matrixAttachmentDecryptionService.decryptAttachment(ciphertext, fileLike, sdkCrypto)).rejects.toThrow(
      '加密附件校验失败'
    )
  })

  it('哈希字段被篡改时抛出校验失败', async () => {
    const { ciphertext, fileLike } = await encryptForTest(new TextEncoder().encode('hash mismatch'))
    fileLike.hashes = { sha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }

    await expect(matrixAttachmentDecryptionService.decryptAttachment(ciphertext, fileLike, sdkCrypto)).rejects.toThrow(
      '加密附件校验失败'
    )
  })

  it('旧前端算法加密的历史密文可由 SDK 解密链路读取', async () => {
    const plaintext = new TextEncoder().encode('legacy webcrypto ciphertext')
    const { ciphertext, fileLike } = await legacyEncrypt(plaintext)

    const viaSdk = await sdkDecryptAttachment(ciphertext, fileLike)
    expect(Array.from(viaSdk)).toEqual(Array.from(plaintext))

    const viaService = await matrixAttachmentDecryptionService.decryptAttachment(ciphertext, fileLike, sdkCrypto)
    expect(Array.from(viaService)).toEqual(Array.from(plaintext))
  })

  it('SDK encryptAttachment 产出的密文可由现有服务链路读取', async () => {
    const plaintext = new TextEncoder().encode('sdk attachment ciphertext')
    const { data, file } = await sdkEncryptAttachment(plaintext, { url: 'mxc://hs.test/sdk' })

    const viaService = await matrixAttachmentDecryptionService.decryptAttachment(data, file, sdkCrypto)
    expect(Array.from(viaService)).toEqual(Array.from(plaintext))

    const viaAdapter = await matrixAttachmentEncryptionService.encryptAttachment(new Blob([plaintext]), sdkCrypto)
    const decryptedAgain = await matrixAttachmentDecryptionService.decryptAttachment(
      new Uint8Array(await viaAdapter.encryptedData.arrayBuffer()),
      { ...viaAdapter.encryptedFile, url: 'mxc://hs.test/adapter' },
      sdkCrypto
    )
    expect(Array.from(decryptedAgain)).toEqual(Array.from(plaintext))
  })

  it('SDK 描述符校验失败时映射为描述符无效文案', async () => {
    const { ciphertext, fileLike } = await encryptForTest(new TextEncoder().encode('invalid descriptor'))
    fileLike.v = 'v1'

    await expect(matrixAttachmentDecryptionService.decryptAttachment(ciphertext, fileLike, sdkCrypto)).rejects.toThrow(
      '加密附件描述符无效'
    )
  })

  describe('parseEncryptedFile 字段校验', () => {
    const validFile = {
      url: 'mxc://hs.test/file',
      iv: 'AAECAwQFBgc',
      v: 'v2',
      key: { k: 'c2VjcmV0LWtleQ' },
      hashes: { sha256: 'ZGlnZXN0' }
    }

    const omit = (field: keyof typeof validFile) => {
      const copy: Record<string, unknown> = { ...validFile }
      delete copy[field]
      return copy
    }

    it('缺少 url 时报错', () => {
      expect(() => matrixAttachmentDecryptionService.parseEncryptedFile(omit('url'))).toThrow('缺少加密附件 URL')
    })

    it('缺少 iv 时报错', () => {
      expect(() => matrixAttachmentDecryptionService.parseEncryptedFile(omit('iv'))).toThrow('缺少加密附件 IV')
    })

    it('缺少版本信息时报错', () => {
      expect(() => matrixAttachmentDecryptionService.parseEncryptedFile(omit('v'))).toThrow('缺少加密附件版本信息')
    })

    it('缺少密钥时报错', () => {
      expect(() => matrixAttachmentDecryptionService.parseEncryptedFile({ ...validFile, key: {} })).toThrow(
        '缺少加密附件密钥'
      )
    })

    it('缺少哈希时报错', () => {
      expect(() => matrixAttachmentDecryptionService.parseEncryptedFile({ ...validFile, hashes: {} })).toThrow(
        '缺少加密附件哈希'
      )
    })

    it('缺省字段回填默认值（alg/kty/ext/key_ops）', () => {
      const parsed = matrixAttachmentDecryptionService.parseEncryptedFile(validFile)

      expect(parsed.key.alg).toBe('A256CTR')
      expect(parsed.key.kty).toBe('oct')
      expect(parsed.key.ext).toBe(true)
      expect(parsed.key.key_ops).toEqual(['decrypt'])
    })
  })
})
