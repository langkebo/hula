import { createLogger } from '@/utils/Logger'
import type { MediaManager, MediaQuotaAlert, UrlPreview } from '../sdk'
import type { MediaUrlPreview } from './mediaTypes'

const logger = createLogger('MatrixMediaConfig')

/**
 * 媒体「配置 / 配额 / 删除」操作的实现。
 *
 * 从 `MatrixMediaService` 抽出：这部分只读媒体配置与配额、不涉及上传编排与压缩，
 * 与上传路径（`upload*`）无共享状态，独立成模块后两块可以分别演进。
 *
 * 统一通过 `getMedia` 访问器取 `MediaManager`：调用方负责在此之前完成客户端就绪校验。
 */

/** 读取媒体上传配置（含 `m.upload.size` 上限）；失败抛出。 */
export async function fetchMediaConfig(
  getMedia: () => MediaManager
): Promise<{ 'm.upload.size'?: number; [key: string]: unknown }> {
  try {
    const result = await getMedia().getMediaConfig(false)
    logger.info('[MatrixMedia] 获取上传配置成功')
    return result as { 'm.upload.size'?: number; [key: string]: unknown }
  } catch (err) {
    logger.error(`[MatrixMedia] 获取上传配置失败: ${err}`)
    throw err
  }
}

/** 删除指定服务器上的媒体；成功返回 true，失败抛出。 */
export async function deleteMediaById(
  getMedia: () => MediaManager,
  serverName: string,
  mediaId: string
): Promise<boolean> {
  try {
    await getMedia().deleteMedia(serverName, mediaId)
    logger.info(`[MatrixMedia] 媒体删除成功: ${serverName}/${mediaId}`)
    return true
  } catch (err) {
    logger.error(`[MatrixMedia] 媒体删除失败: ${serverName}/${mediaId}, ${err}`)
    throw err
  }
}

/**
 * 获取媒体配额告警列表。
 *
 * 失败时带原因返回，不折叠成空数组：「没有告警」与「取不到告警」是两种状态，
 * 折叠后 UI 只能把读取失败画成「暂无告警」（谎报确定值）。
 */
export async function fetchQuotaAlerts(getMedia: () => MediaManager): Promise<MediaQuotaAlertsResult> {
  try {
    const response = await getMedia().getMediaQuotaAlerts()
    logger.info('[MatrixMedia] 获取配额告警成功')
    return { ok: true, alerts: response.alerts ?? [] }
  } catch (err) {
    const reason = classifyMediaQuotaError(err)
    logger.error(`[MatrixMedia] 获取配额告警失败(${reason}): ${err}`)
    return { ok: false, reason }
  }
}

/** 配额上限来源：用户级配额 / 服务端上限 / 无（均未配置）。 */
export type MediaQuotaLimitSource = 'user' | 'server' | 'none'

/**
 * 配额接口的有效结果。
 *
 * `unlimited` 为 true 表示真正不限（后端约定 `limit == 0` 且 `unlimited == true`），
 * 此时 `remaining` 为 null —— 不能把 0 当成「额度为 0 / 不可用」渲染。
 */
export interface MediaQuotaUsage {
  /** 用户与服务端合成后的有效上限；`unlimited` 时为 0 */
  limit: number
  used: number
  /** 剩余字节；`unlimited` 时无意义，固定为 null */
  remaining: number | null
  unlimited: boolean
  limitSource: MediaQuotaLimitSource | null
  maxFileSize: number | null
}

/**
 * synapse-rust 在配额接口上新增了 `unlimited` / `limit_source` / `max_file_size`，
 * SDK 的 `checkMediaQuota()` 类型尚未声明这些字段，这里按实际契约本地补齐字段形状（全可选），避免改 SDK。
 */
interface RawQuotaCheckResponse {
  limit?: unknown
  used?: unknown
  remaining?: unknown
  unlimited?: unknown
  limit_source?: unknown
  max_file_size?: unknown
}

/** 同上的统计接口原始字段；`limit_bytes` 是用户级额度，真正生效的是 `effective_limit_bytes`。 */
interface RawQuotaStatsResponse {
  storage_bytes?: unknown
  media_count?: unknown
  limit_bytes?: unknown
  effective_limit_bytes?: unknown
  unlimited?: unknown
  limit_source?: unknown
  max_file_size?: unknown
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readLimitSource(value: unknown): MediaQuotaLimitSource | null {
  return value === 'user' || value === 'server' || value === 'none' ? value : null
}

/**
 * 检查媒体配额（上限/已用/剩余）；失败返回 null。
 *
 * - `unlimited == true`：真正不限，返回 `limit: 0`、`remaining: null`，不判为不可用；
 * - 否则上限仍必须 > 0，缺字段或 <=0 视为不可用（缺字段不等于「真实额度为 0」）；
 * - 后端未给 `remaining` 时按 `max(limit - used, 0)` 兜底。
 */
export async function fetchQuotaUsage(getMedia: () => MediaManager): Promise<MediaQuotaUsage | null> {
  try {
    // 字段补齐靠可选 `unknown` 声明：SDK 返回值可结构化赋给该形状，无需双重断言
    const result: RawQuotaCheckResponse = await getMedia().checkMediaQuota()
    const used = toFiniteNumber(result.used) ?? 0
    const limit = toFiniteNumber(result.limit) ?? 0
    const remaining = toFiniteNumber(result.remaining)
    const maxFileSize = toFiniteNumber(result.max_file_size)
    const limitSource = readLimitSource(result.limit_source)

    if (result.unlimited === true) {
      return { limit: 0, used, remaining: null, unlimited: true, limitSource, maxFileSize }
    }

    if (limit <= 0) {
      logger.warn('[MatrixMedia] 配额接口未返回有效上限，按不可用处理')
      return null
    }
    return {
      limit,
      used,
      remaining: remaining ?? Math.max(limit - used, 0),
      unlimited: false,
      limitSource,
      maxFileSize
    }
  } catch (err) {
    logger.error(`[MatrixMedia] 配额检查失败: ${err}`)
    return null
  }
}

/** 媒体配额统计字段（存储字节 / 媒体数 / 生效上限字节 / 是否不限）。 */
export interface MediaQuotaStats {
  storageBytes: number
  mediaCount: number
  /** 真正生效的上限（`effective_limit_bytes`，回退用户级 `limit_bytes`）；不限时为 0 */
  limitBytes: number
  unlimited: boolean
  limitSource: MediaQuotaLimitSource | null
  maxFileSize: number | null
}

/**
 * 配额取不到的原因：
 * - `unsupported`：该 homeserver 没有配额统计接口（404/405/501 或 M_UNRECOGNIZED/M_NOT_FOUND）
 * - `unavailable`：接口存在，但本次请求失败（鉴权 / 网络 / 5xx 等）
 *
 * UI 必须区分两者：前者说明「服务端没有配额这一概念」，没有可展示的东西；
 * 后者应给出「暂不可用」并允许重试，而不是把自己的失败画成用量 0。
 */
export type MediaQuotaUnavailableReason = 'unsupported' | 'unavailable'

/** `fetchQuotaStats` 的结果：成功带 stats，失败带可判定的原因。 */
export type MediaQuotaStatsResult =
  | { ok: true; stats: MediaQuotaStats }
  | { ok: false; reason: MediaQuotaUnavailableReason }

/** `fetchQuotaAlerts` 的结果：成功带 alerts，失败带可判定的原因。 */
export type MediaQuotaAlertsResult =
  | { ok: true; alerts: MediaQuotaAlert[] }
  | { ok: false; reason: MediaQuotaUnavailableReason }

/** 「该接口不存在」类 errcode（与 `adminApiAvailability` 的判定保持一致） */
const QUOTA_UNSUPPORTED_ERRCODES = new Set(['M_UNRECOGNIZED', 'M_NOT_FOUND'])
/** 「该接口不存在」类 HTTP 状态码 */
const QUOTA_UNSUPPORTED_STATUS_CODES = new Set([404, 405, 501])

interface QuotaErrorShape {
  errorCode?: unknown
  errcode?: unknown
  statusCode?: unknown
  httpStatus?: unknown
}

/** 把配额接口的异常分类为可判定的原因（纯函数，便于单测）。 */
function classifyMediaQuotaError(error: unknown): MediaQuotaUnavailableReason {
  const shape = (typeof error === 'object' && error !== null ? error : {}) as QuotaErrorShape
  const errorCode =
    typeof shape.errorCode === 'string' ? shape.errorCode : typeof shape.errcode === 'string' ? shape.errcode : null
  if (errorCode !== null && QUOTA_UNSUPPORTED_ERRCODES.has(errorCode)) return 'unsupported'

  const statusCode = [shape.statusCode, shape.httpStatus].find(
    (candidate): candidate is number => typeof candidate === 'number' && Number.isFinite(candidate)
  )
  if (statusCode !== undefined && QUOTA_UNSUPPORTED_STATUS_CODES.has(statusCode)) return 'unsupported'

  return 'unavailable'
}

/** 获取媒体配额统计；失败时带原因返回，不折叠成 `null`（无法区分「无配额」与「取不到」）。 */
export async function fetchQuotaStats(getMedia: () => MediaManager): Promise<MediaQuotaStatsResult> {
  try {
    // 同 checkQuota：可选 `unknown` 形状直接接收 SDK 返回值，避免双重断言
    const result: RawQuotaStatsResponse = await getMedia().getMediaQuotaStats()
    return {
      ok: true,
      stats: {
        storageBytes: toFiniteNumber(result.storage_bytes) ?? 0,
        mediaCount: toFiniteNumber(result.media_count) ?? 0,
        limitBytes: toFiniteNumber(result.effective_limit_bytes) ?? toFiniteNumber(result.limit_bytes) ?? 0,
        unlimited: result.unlimited === true,
        limitSource: readLimitSource(result.limit_source),
        maxFileSize: toFiniteNumber(result.max_file_size)
      }
    }
  } catch (err) {
    const reason = classifyMediaQuotaError(err)
    logger.error(`[MatrixMedia] 获取配额统计失败(${reason}): ${err}`)
    return { ok: false, reason }
  }
}

/** 获取认证媒体配置（是否启用 authenticated_media）；失败返回 null。 */
export async function fetchAuthenticatedMediaConfig(
  getMedia: () => MediaManager
): Promise<{ authenticated_media: boolean; [key: string]: unknown } | null> {
  try {
    const result = (await getMedia().getMediaConfig(true)) as {
      authenticated_media?: boolean
      [key: string]: unknown
    }
    logger.info('[MatrixMedia] 获取认证媒体配置成功')
    return { authenticated_media: result.authenticated_media ?? false, ...result }
  } catch (err) {
    logger.error(`[MatrixMedia] 获取认证媒体配置失败: ${err}`)
    return null
  }
}

/**
 * 服务端原始 OpenGraph / Matrix 命名空间字段。
 *
 * SDK 的 `UrlPreview` 只声明归一化字段，而 synapse-rust 会原样透传 `og:*` 等键，
 * 这里按实际契约补齐，全部可选：缺失时由 `normalizeUrlPreview` 走回退链。
 */
type UrlPreviewRawFields = {
  'og:title'?: string
  'og:description'?: string
  'og:image'?: string
  'og:site_name'?: string
  site_name?: string
  'matrix:site_name'?: string
}

/**
 * 把 SDK 的 `UrlPreview` 归一化为展示字段。
 *
 * 服务端可能用 `image_url` / `og_image` / `matrix:image` / `image` 任一字段给缩略图，
 * 标题缺失时回退为原始 URL，保证调用方总能拿到可渲染的卡片。
 */
function normalizeUrlPreview(preview: UrlPreview, fallbackUrl: string): MediaUrlPreview {
  // 服务端返回原始 OpenGraph 字段（og:*），SDK 类型则声明了归一化字段，两者都要兼容。
  const raw: UrlPreview & UrlPreviewRawFields = preview
  const title = (preview.title ?? raw['og:title']) as string | undefined
  const description = (preview.description ?? raw['og:description']) as string | undefined
  const imageUrl = (preview.image_url ??
    raw['og:image'] ??
    preview.og_image ??
    preview['matrix:image'] ??
    preview.image) as string | undefined
  // 站点名同样是多字段并存：SDK 归一化字段 `site_name`，服务端原始 OpenGraph `og:site_name`，
  // 以及 Matrix 命名空间 `matrix:site_name`。缺失时不要回退域名，交给展示层决定。
  const siteName = (raw.site_name ?? raw['og:site_name'] ?? raw['matrix:site_name']) as string | undefined
  const result: MediaUrlPreview = {
    url: preview.url ?? fallbackUrl,
    title: title?.trim() || fallbackUrl
  }
  const trimmedDescription = description?.trim()
  if (trimmedDescription) result.description = trimmedDescription
  if (imageUrl) result.imageUrl = imageUrl
  const trimmedSiteName = siteName?.trim()
  if (trimmedSiteName) result.siteName = trimmedSiteName
  return result
}

/**
 * 获取链接预览（标题/描述/缩略图）；服务端不支持或抓取失败时返回 null。
 *
 * 返回 null 而非抛出：预览属于增强信息，调用方需要能降级为「仅发送 URL」。
 */
export async function fetchUrlPreview(
  getMedia: () => MediaManager,
  url: string,
  ts?: number
): Promise<MediaUrlPreview | null> {
  try {
    const preview = await getMedia().previewUrl(url, ts)
    logger.info(`[MatrixMedia] 获取链接预览成功: ${url}`)
    return normalizeUrlPreview(preview, url)
  } catch (err) {
    logger.warn(`[MatrixMedia] 获取链接预览失败: ${url}, ${err}`)
    return null
  }
}
