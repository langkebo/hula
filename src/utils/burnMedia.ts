const MEDIA_KEY_PATTERN =
  /^(url|src|thumbnail_url|thumbnailUrl|thumb_url|thumbUrl|file_url|fileUrl|avatar_url|avatarUrl)$/
const URL_PATTERN = /^(mxc|https?):\/\//

/**
 * 从消息 body 中递归收集可清理的媒体地址。
 *
 * 只认媒体字段名或数组元素，避免把正文里的 URL 文本误当成附件删掉。
 */
export function collectMediaUrls(body: unknown): string[] {
  const found = new Set<string>()
  const walk = (node: unknown, key?: string) => {
    if (typeof node === 'string') {
      if ((key === undefined || MEDIA_KEY_PATTERN.test(key)) && URL_PATTERN.test(node)) found.add(node)
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, k)
    }
  }
  walk(body)
  return [...found]
}
