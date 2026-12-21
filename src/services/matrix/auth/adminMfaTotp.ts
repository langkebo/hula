/**
 * 管理员 TOTP（AD-03）纯算法实现。
 *
 * 服务端 `admin_mfa_required` 与敏感 admin 请求校验使用 RFC 6238 TOTP：
 * Base32 密钥、HMAC-SHA1、30s 步长、6 位验证码。
 * matrix-js-sdk 的 `adminMfaCodeProvider` 是同步零参签名，因此这里用纯 TypeScript
 * 同步实现 SHA-1 / HMAC-SHA1，不依赖异步 Web Crypto。
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

const ADMIN_MFA_STEP_SECONDS = 30
const ADMIN_MFA_DIGITS = 6

/** 归一化 Base32 密钥：去掉空白与连字符、转大写、去掉尾部填充 */
export function normalizeTotpSecret(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase().replace(/=+$/, '')
}

const MIN_TOTP_SECRET_LENGTH = 16

/** 校验密钥是否为合法 Base32（至少 16 个字符，对应 80 位密钥） */
export function isValidTotpSecret(input: string): boolean {
  const normalized = normalizeTotpSecret(input)
  if (normalized.length < MIN_TOTP_SECRET_LENGTH) return false
  for (const ch of normalized) {
    if (!BASE32_ALPHABET.includes(ch)) return false
  }
  return true
}

/** Base32 解码（RFC 4648，忽略填充） */
export function base32Decode(input: string): Uint8Array {
  const normalized = normalizeTotpSecret(input)
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of normalized) {
    const index = BASE32_ALPHABET.indexOf(ch)
    if (index === -1) {
      throw new Error(`Invalid Base32 character: ${ch}`)
    }
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
      value &= (1 << bits) - 1
    }
  }
  return new Uint8Array(bytes)
}

function sha1(message: Uint8Array): Uint8Array {
  const byteLength = message.length
  const paddedLength = (((byteLength + 8) >> 6) + 1) << 6
  const padded = new Uint8Array(paddedLength)
  padded.set(message)
  padded[byteLength] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(byteLength / 0x20000000))
  view.setUint32(paddedLength - 4, (byteLength * 8) >>> 0)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const words = new Uint32Array(80)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      words[i] = view.getUint32(offset + i * 4)
    }
    for (let i = 16; i < 80; i++) {
      const x = words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16]
      words[i] = (x << 1) | (x >>> 31)
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    for (let i = 0; i < 80; i++) {
      let f: number
      let k: number
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + words[i]) >>> 0
      e = d
      d = c
      c = ((b << 30) | (b >>> 2)) >>> 0
      b = a
      a = temp
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  const out = new Uint8Array(20)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, h0)
  outView.setUint32(4, h1)
  outView.setUint32(8, h2)
  outView.setUint32(12, h3)
  outView.setUint32(16, h4)
  return out
}

function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64
  const normalizedKey = key.length > blockSize ? sha1(key) : key
  const keyBlock = new Uint8Array(blockSize)
  keyBlock.set(normalizedKey)

  const inner = new Uint8Array(blockSize + message.length)
  for (let i = 0; i < blockSize; i++) {
    inner[i] = keyBlock[i] ^ 0x36
  }
  inner.set(message, blockSize)
  const innerHash = sha1(inner)

  const outer = new Uint8Array(blockSize + innerHash.length)
  for (let i = 0; i < blockSize; i++) {
    outer[i] = keyBlock[i] ^ 0x5c
  }
  outer.set(innerHash, blockSize)
  return sha1(outer)
}

/** 计算指定步长的 TOTP 验证码 */
export function computeTotp(secret: string, step: number, digits: number = ADMIN_MFA_DIGITS): string {
  const key = base32Decode(secret)
  const counter = new Uint8Array(8)
  const view = new DataView(counter.buffer)
  view.setUint32(0, Math.floor(step / 0x100000000))
  view.setUint32(4, step >>> 0)
  const digest = hmacSha1(key, counter)
  const offset = digest[digest.length - 1] & 0x0f
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)
  const code = (binary % 10 ** digits).toString().padStart(digits, '0')
  return code
}

/** 当前时间对应的 TOTP 步长（Unix 秒 / 30） */
export function resolveTotpStep(timeMs: number): number {
  return Math.floor(timeMs / 1000 / ADMIN_MFA_STEP_SECONDS)
}

/**
 * 管理员敏感请求用码：固定领先当前步 1 步。
 *
 * 服务端 per-user 重放保护要求 `admin_totp_last_used_step` 严格递增，
 * 且允许 ±1 步 drift。管理员登录已消耗当前步，因此敏感请求固定取当前步 + 1：
 * - 当前 30s 窗口内有效且不会与登录用码撞车；
 * - 步长随时间窗口推进而递增，每个 30s 窗口最多支持一次敏感请求，
 *   同一窗口内并发/连续发起的第二个敏感请求仍会收到服务端重放 403，
 *   需等待下一个 30s 窗口重试（服务端安全语义，不做客户端绕过）。
 */
export function computeAdminMfaCode(secret: string, timeMs: number): string {
  return computeTotp(secret, resolveTotpStep(timeMs) + 1)
}
