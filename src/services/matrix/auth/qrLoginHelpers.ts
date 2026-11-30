/**
 * MSC4108 QR 登录 — 辅助函数模块。
 *
 * 从 MatrixQrLoginSdkService 抽离的纯函数：base64 转换、设备 ID 生成、
 * SDK 懒加载、HTTP 请求封装。
 */

import { resolveMatrixRuntimeEndpointConfig } from '@/services/backend/config'
import { getRuntimeAwareFetch } from '@/services/matrix/network/runtimeFetch'
import { createLogger } from '@/utils/Logger'
import { bytesToHex } from '@/utils/StringUtils'
import { matrixHttpClient } from '../MatrixHttpClient'
import { PREFIX_V3 } from '../paths'
import type { MatrixJsonBody } from './authHelpers'
import type { SdkRendezvousModule } from './qrLoginTypes'

const logger = createLogger('QrLoginHelpers')

let sdkModulePromise: Promise<SdkRendezvousModule> | null = null
let cryptoWasmPromise: Promise<void> | null = null

/**
 * 确保 RustCrypto WASM 已初始化。
 *
 * MSC4108 安全通道（generateCode / QrCodeData.fromBytes 等）直接调用 WASM 绑定。
 * 登录页尚未创建 MatrixClient，`initRustCrypto` 不会执行；若不先 initAsync，
 * 会抛 "matrix-sdk-crypto-wasm was used before it was initialized"。
 */
export function ensureCryptoWasmReady(): Promise<void> {
  if (!cryptoWasmPromise) {
    cryptoWasmPromise = import('@matrix-org/matrix-sdk-crypto-wasm')
      .then((mod) => mod.initAsync())
      .catch((err) => {
        // 初始化失败不缓存，允许用户点击「重试」再次加载
        cryptoWasmPromise = null
        throw err
      })
  }
  return cryptoWasmPromise
}

/** 加载 SDK 扫码登录会话模块
 */
export async function loadSdkRendezvous(): Promise<SdkRendezvousModule> {
  if (!sdkModulePromise) {
    sdkModulePromise = import('matrix-js-sdk/rendezvous').then((mod) => ({
      MSC4108RendezvousSession: mod.MSC4108RendezvousSession,
      MSC4108SecureChannel: mod.MSC4108SecureChannel
    })) as Promise<SdkRendezvousModule>
  }
  return sdkModulePromise
}

/** 字节数组转 Base64 字符串
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

/** Base64 字符串转字节数组
 */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** 生成设备 ID
 */
export function generateDeviceId(): string {
  const random = crypto.getRandomValues(new Uint8Array(8))
  return bytesToHex(random).toUpperCase()
}

export { getRuntimeAwareFetch, logger, resolveMatrixRuntimeEndpointConfig }

/**
 * FT-087: 通过 matrixHttpClient 发送未认证的 POST 请求（走 SDK 基础设施：重试、URL 解析）。
 */
export async function postJson<T>(path: string, body: MatrixJsonBody): Promise<T> {
  return matrixHttpClient.request<T>('POST', path, { body })
}

export { PREFIX_V3 }
