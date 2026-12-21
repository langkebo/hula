/**
 * Matrix HTTP 客户端的端点 URL 构造辅助。
 *
 * 媒体上传已统一收敛到 SDK MediaManager / 分片上传（P1-5/P1-6），原先的原始 body 上传通道
 * 与网关直传回退已移除；此处仅保留 `MatrixHttpClient.request()` 未鉴权回退路径使用的
 * 绝对 URL 构造逻辑。
 */

import { resolveMatrixRuntimeEndpointConfig } from '@/services/backend'
import { getMatrixHomeserverUrl } from './matrixClientAccessor'

/**
 * 构造绝对请求 URL（homeserver + path + query）。
 */
export function buildAbsoluteEndpointUrl(path: string, queryParams?: Record<string, string>): string {
  const homeserverUrl = getMatrixHomeserverUrl() || resolveMatrixRuntimeEndpointConfig().homeserverUrl
  const baseUrl = homeserverUrl.replace(/\/$/, '')
  let url = path.startsWith('http') ? path : `${baseUrl}/${path.replace(/^\//, '')}`
  if (queryParams) {
    const searchParams = new URLSearchParams(queryParams)
    url = `${url}${url.includes('?') ? '&' : '?'}${searchParams.toString()}`
  }
  return url
}
