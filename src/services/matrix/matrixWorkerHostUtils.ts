/**
 * MatrixWorkerHost 内部使用的 worker 类型与编解码辅助。
 *
 * 从 `MatrixWorkerHost.ts` 拆出，保持宿主实现文件聚焦于生命周期管理。
 */

export type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'addEventListener' | 'removeEventListener'>

export type WorkerFactory = () => WorkerLike

export interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason?: unknown) => void
  type: string
  /** 单请求超时定时器，响应/超时/销毁时统一清理（H-13）。 */
  timer: ReturnType<typeof setTimeout>
}

/** 字节 → base64（跨 worker 传输密钥用）。 */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
