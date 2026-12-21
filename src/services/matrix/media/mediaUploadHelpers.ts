/**
 * Media 服务 — 上传辅助模块。
 *
 * 从 MatrixMediaService 抽离，包含上传选项构造、错误判断与分片回退逻辑。
 * 纯函数，接收 MatrixClient / MediaManager 作为依赖。
 */

import { chunkUploadService, type ServerUploadProgress } from '@/services/performance/ChunkUploadService'
import { createLogger } from '@/utils/Logger'
import type { MediaManager } from '../sdk'
import { notifyMediaQuotaChanged } from './mediaQuotaEvents'
import type { UploadOpts } from './mediaTypes'

const logger = createLogger('MediaUploadHelpers')

/** 创建上传选项
 */
export function createUploadOptions(
  mimetype: string | undefined,
  onProgress?: (progress: number) => void,
  filename?: string,
  includeFilename: boolean = true
): UploadOpts {
  return {
    type: mimetype,
    name: filename,
    includeFilename,
    progressHandler: onProgress
      ? ({ loaded, total }) => {
          if (!total) return
          const percentage = Math.min(100, Math.max(0, Math.round((loaded / total) * 100)))
          onProgress(percentage)
        }
      : undefined
  }
}

/** 判断上传数据是否超出大小限制
 */
export function isPayloadTooLarge(err: unknown): boolean {
  const e = err as { httpStatus?: number; errcode?: string }
  return e?.httpStatus === 413 || e?.errcode === 'M_TOO_LARGE'
}

/**
 * 上传内容（带分片回退）：
 * 1. 先用 MediaManager.uploadContent
 * 2. 413 → 分片上传
 * 3. 其余错误原样上抛
 *
 * SDK P1-5 起上传错误已正确分流：仅在真实主动取消时抛 `AbortError`，
 * 断网/status 0 归为 `ConnectionError`。因此不再把 `AbortError` 误路由到网关直传
 * （取消也不应再次发起上传），`ConnectionError` 交给上层正常失败/可重试提示处理。
 */
export async function uploadContentWithChunkFallback(
  getMedia: () => MediaManager,
  file: File,
  opts: UploadOpts,
  onProgress?: (progress: number) => void,
  onServerProgress?: (progress: ServerUploadProgress) => void
): Promise<string> {
  try {
    const uploadResponse = await getMedia().uploadContent(
      file,
      opts as { name?: string; type?: string; progress?: (p: { loaded: number; total: number }) => void }
    )
    const contentUri = typeof uploadResponse === 'string' ? uploadResponse : uploadResponse.content_uri
    notifyMediaQuotaChanged()
    return contentUri
  } catch (err) {
    if (isPayloadTooLarge(err)) {
      logger.warn(`[MatrixMedia] 上传返回 413,回退到分片上传: ${file.name}`)
      const result = await chunkUploadService.upload({
        file,
        onProgress: (p) => onProgress?.(p.percentage),
        onServerProgress
      })
      notifyMediaQuotaChanged()
      return result.mxcUrl
    }
    throw err
  }
}
