/**
 * 媒体附件（图片 / 视频）→ m.image / m.video 消息体的字段补齐。
 *
 * 上传链本身统一走 FILE 策略（500MB 上限、blob/path 双通道），只在发送时把图片
 * 分流成 m.image、视频分流成 m.video。m.image 分支读的是 `fileName`（body）、
 * `mimetype`（小写 t）与 `width` / `height`；m.video 分支读的是 `fileName`、
 * `mimetype`、`duration`、`thumbWidth/Height/Size` 与 `thumbUrl` / `thumbnailEncryptedFile`，
 * 这些字段在文件上传链里没有，必须在这里补。
 */

import { readFile } from '@tauri-apps/plugin-fs'
import { MsgEnum } from '@/enums'
import {
  getFileExtension,
  getImageMimeType,
  getMessageTypeByFile,
  getVideoMimeType,
  isPathUploadFile,
  SUPPORTED_IMAGE_EXTENSIONS,
  type UploadFile
} from '@/utils/FileType'
import { getImageDimensions } from '@/utils/ImageUtils'
import { createLogger } from '@/utils/Logger'
import { generateVideoThumbnail } from '@/utils/VideoThumbnail'

const logger = createLogger('MediaUploadBody')

/** 探测图片尺寸的大小上限，超过则按 0x0 发送，避免为量尺寸把超大文件读进内存 */
const MAX_DIMENSION_PROBE_SIZE = 20 * 1024 * 1024

/**
 * 判断附件是否应以图片消息（m.image）发送。
 *
 * 只分流图片：视频/音频仍按文件发送，避免引入未验证的缩略图/时长字段。
 * svg 不作为图片消息（与 `getMessageTypeByFile` 的排除逻辑保持一致）。
 */
export function isImageUpload(file: UploadFile): boolean {
  if (getFileExtension(file.name) === 'svg') return false
  if (file.type?.startsWith('image/')) return true
  return (SUPPORTED_IMAGE_EXTENSIONS as readonly string[]).includes(getFileExtension(file.name))
}

/**
 * 读取图片宽高。读取失败时返回 0x0：
 * Matrix 允许 info.w/h 为 0，接收端会退回原始尺寸渲染，不能因为量不到尺寸就发不出去。
 */
async function resolveImageSize(file: UploadFile): Promise<{ width: number; height: number }> {
  if (file.size > MAX_DIMENSION_PROBE_SIZE) return { width: 0, height: 0 }
  try {
    const imageFile = isPathUploadFile(file)
      ? new File([await readFile(file.path)], file.name, {
          type: file.type || getImageMimeType(file.name)
        })
      : file
    const { width, height } = await getImageDimensions(imageFile)
    return { width, height }
  } catch (error) {
    logger.warn('读取图片尺寸失败，按 0x0 发送:', error)
    return { width: 0, height: 0 }
  }
}

/** 让文件上传链产出的消息体满足 m.image 的字段要求。 */
export async function withImageInfo(
  messageBody: Record<string, unknown>,
  file: UploadFile
): Promise<Record<string, unknown>> {
  const { width, height } = await resolveImageSize(file)
  return {
    ...messageBody,
    fileName: (messageBody.fileName as string | undefined) || file.name,
    mimetype: (messageBody.mimeType as string | undefined) || file.type || getImageMimeType(file.name),
    width,
    height
  }
}

/** m.video 缩略图默认尺寸（与视频策略、内容构建的兜底值一致） */
const VIDEO_THUMB_WIDTH = 300
const VIDEO_THUMB_HEIGHT = 150

export interface VideoUploadInfo {
  thumbnail: File | null
  fileName: string
  mimetype: string
  size: number
  duration: number
  thumbWidth: number
  thumbHeight: number
}

/**
 * 判断附件是否应以视频消息（m.video）发送。
 *
 * 与 `getMessageTypeByFile` 的口径保持一致（video/* 前缀或视频扩展名）。
 */
export function isVideoUpload(file: UploadFile): boolean {
  return getMessageTypeByFile(file as File) === MsgEnum.VIDEO
}

/**
 * 推导 m.video 所需字段并尝试截取首帧缩略图。
 *
 * 缩略图生成失败不阻塞发送（按无缩略图发送）；路径型附件为避免把大视频整块读入内存，
 * 跳过缩略图生成。
 */
export async function buildVideoUploadInfo(file: UploadFile): Promise<VideoUploadInfo> {
  const mimetype = file.type?.startsWith('video/') ? file.type : getVideoMimeType(file.name)
  let thumbnail: File | null = null
  if (!isPathUploadFile(file)) {
    try {
      thumbnail = await generateVideoThumbnail(file)
    } catch (error) {
      logger.warn('生成视频缩略图失败，按无缩略图发送:', error)
    }
  }
  return {
    thumbnail,
    fileName: file.name,
    mimetype,
    size: file.size,
    duration: 0,
    thumbWidth: VIDEO_THUMB_WIDTH,
    thumbHeight: VIDEO_THUMB_HEIGHT
  }
}

/**
 * 让文件上传链产出的消息体满足 m.video 的字段要求。
 *
 * 缩略图走加密上传时保留 `thumbnailEncryptedFile`（不写 thumbUrl）；否则写入
 * 已上传的缩略图地址 `thumbUrl`。
 */
export function withVideoInfo(
  messageBody: Record<string, unknown>,
  info: VideoUploadInfo,
  thumbUrl = ''
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...messageBody,
    fileName: (messageBody.fileName as string | undefined) || info.fileName,
    mimetype: info.mimetype,
    size: info.size,
    duration: info.duration,
    thumbWidth: info.thumbWidth,
    thumbHeight: info.thumbHeight,
    thumbSize: info.thumbnail?.size || 0
  }
  delete body.mimeType
  delete body.thumbnail
  delete body.path
  if (body.thumbnailEncryptedFile) {
    delete body.thumbUrl
  } else {
    body.thumbUrl = thumbUrl
  }
  return body
}
