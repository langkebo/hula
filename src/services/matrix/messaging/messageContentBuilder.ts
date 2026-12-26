import { MatrixBurnDuration, MatrixContentField, MatrixMsgType } from '@/common/matrixConstants'
import { MsgEnum } from '@/enums/chat'
import { ContentHelpers, type IContent, LocationAssetType } from '@/services/matrix/sdk'

/**
 * 消息内容构建器 — 从 MatrixMessageService 抽离的纯函数模块。
 *
 * 负责将业务层 SendMessagePayload.body 转换为 Matrix 协议要求的 content 对象，
 * 涵盖文本/图片/视频/语音/文件/位置等消息类型。
 */

function asRecord(value: unknown): IContent {
  return value && typeof value === 'object' ? (value as IContent) : {}
}

function convertMsgTypeToMatrix(msgType: MsgEnum): string {
  switch (msgType) {
    case MsgEnum.TEXT:
      return MatrixMsgType.TEXT
    case MsgEnum.IMAGE:
    case MsgEnum.EMOJI:
      return MatrixMsgType.IMAGE
    case MsgEnum.VIDEO:
      return MatrixMsgType.VIDEO
    case MsgEnum.AUDIO:
    case MsgEnum.VOICE:
      return MatrixMsgType.AUDIO
    case MsgEnum.FILE:
      return MatrixMsgType.FILE
    case MsgEnum.LOCATION:
      return MatrixMsgType.LOCATION
    case MsgEnum.NOTICE:
      return MatrixMsgType.NOTICE
    default:
      return MatrixMsgType.TEXT
  }
}

/** 构建 Matrix 消息内容体
 */
export function buildMatrixContent(msgType: MsgEnum, body: unknown): IContent {
  const bodyRecord = asRecord(body)
  const reply = asRecord(bodyRecord.reply)
  const encryptedFile = asRecord(bodyRecord.encryptedFile)
  const hasEncryptedFile = typeof encryptedFile.url === 'string' && typeof encryptedFile.v === 'string'

  const content: IContent = {
    msgtype: convertMsgTypeToMatrix(msgType),
    body: ''
  }

  switch (msgType) {
    case MsgEnum.TEXT:
    case MsgEnum.NOTICE: {
      content.body = (bodyRecord.content as string | undefined) || (typeof body === 'string' ? body : '') || ''
      // 透传 @ 提及列表：接收端/推送规则据此识别提及（at 兼容 synapse-rust，m.mentions 兼容 MSC3952）
      const atUidList = Array.isArray(bodyRecord.atUidList)
        ? bodyRecord.atUidList.filter((uid): uid is string => typeof uid === 'string' && uid.length > 0)
        : []
      if (atUidList.length > 0) {
        content['at'] = atUidList
        content['m.mentions'] = { user_ids: atUidList }
      }
      if (typeof reply.id === 'string') {
        content[MatrixContentField.RELATES_TO] = {
          'm.in_reply_to': {
            event_id: reply.id
          }
        }
      }
      break
    }
    case MsgEnum.IMAGE:
    case MsgEnum.EMOJI: {
      content.body = (bodyRecord.fileName as string | undefined) || 'image'
      if (hasEncryptedFile) {
        content.file = encryptedFile
      } else {
        const url = bodyRecord.url as string | undefined
        if (url !== undefined) content.url = url
      }
      content.info = {
        size: (bodyRecord.size as number | undefined) || 0,
        w: (bodyRecord.width as number | undefined) || 0,
        h: (bodyRecord.height as number | undefined) || 0,
        mimetype: (bodyRecord.mimetype as string | undefined) || 'image/png'
      }
      break
    }
    case MsgEnum.VIDEO: {
      const thumbnailEncryptedFile = asRecord(bodyRecord.thumbnailEncryptedFile)
      const hasEncryptedThumbnail =
        typeof thumbnailEncryptedFile.url === 'string' && typeof thumbnailEncryptedFile.v === 'string'
      content.body = (bodyRecord.fileName as string | undefined) || 'video'
      if (hasEncryptedFile) {
        content.file = encryptedFile
      } else {
        const url = bodyRecord.url as string | undefined
        if (url !== undefined) content.url = url
      }
      content.info = {
        size: (bodyRecord.size as number | undefined) || 0,
        duration: (bodyRecord.duration as number | undefined) || 0,
        w: (bodyRecord.thumbWidth as number | undefined) || 0,
        h: (bodyRecord.thumbHeight as number | undefined) || 0,
        mimetype: (bodyRecord.mimetype as string | undefined) || 'video/mp4',
        thumbnail_info: {
          size: (bodyRecord.thumbSize as number | undefined) || 0,
          w: (bodyRecord.thumbWidth as number | undefined) || 0,
          h: (bodyRecord.thumbHeight as number | undefined) || 0
        }
      }
      if (hasEncryptedThumbnail) {
        ;(content.info as IContent).thumbnail_file = thumbnailEncryptedFile
      } else {
        ;(content.info as IContent).thumbnail_url = bodyRecord.thumbUrl
      }
      break
    }
    case MsgEnum.VOICE: {
      content.body = (bodyRecord.fileName as string | undefined) || 'voice'
      if (hasEncryptedFile) {
        content.file = encryptedFile
      } else {
        const mediaUrl = (bodyRecord.mxcUrl || bodyRecord.url) as string | undefined
        if (mediaUrl !== undefined) content.url = mediaUrl
      }
      content.info = {
        size: (bodyRecord.size as number | undefined) || 0,
        duration: (bodyRecord.second as number | undefined) || 0,
        mimetype:
          (bodyRecord.mimeType as string | undefined) || (bodyRecord.mimetype as string | undefined) || 'audio/ogg'
      }
      break
    }
    case MsgEnum.FILE: {
      content.body = (bodyRecord.fileName as string | undefined) || 'file'
      if (hasEncryptedFile) {
        content.file = encryptedFile
      } else {
        const url = bodyRecord.url as string | undefined
        if (url !== undefined) content.url = url
      }
      content.info = {
        size: (bodyRecord.size as number | undefined) || 0,
        mimetype: (bodyRecord.mimetype as string | undefined) || 'application/octet-stream'
      }
      break
    }
    case MsgEnum.LINK_PREVIEW: {
      const legacyExt = asRecord(bodyRecord['org.matrix.msc2788.room.message'])
      const hasLegacyExt = Object.keys(legacyExt).length > 0
      const url =
        (typeof bodyRecord.url === 'string' ? bodyRecord.url : '') ||
        (hasLegacyExt && typeof legacyExt.url === 'string' ? legacyExt.url : '') ||
        (typeof bodyRecord.body === 'string' ? bodyRecord.body : '')
      const title =
        (typeof bodyRecord.title === 'string' && bodyRecord.title) ||
        (hasLegacyExt && typeof legacyExt.title === 'string' && legacyExt.title) ||
        url
      const msc2788 = hasLegacyExt
        ? legacyExt
        : {
            url,
            title,
            description: (bodyRecord.description as string | undefined) || '',
            image_url: (bodyRecord.imageUrl as string | undefined) || '',
            site_name: (bodyRecord.siteName as string | undefined) || ''
          }
      content.msgtype = MatrixMsgType.TEXT
      content.body = url
      content['format'] = 'org.matrix.custom.html'
      content['formatted_body'] = `<a href="${url}">${title}</a>`
      content['org.matrix.msc2788.room.message'] = msc2788
      if (typeof reply.id === 'string') {
        content[MatrixContentField.RELATES_TO] = {
          'm.in_reply_to': {
            event_id: reply.id
          }
        }
      }
      break
    }
    case MsgEnum.LOCATION: {
      const info = asRecord(bodyRecord.info)
      const geoUri = (bodyRecord.geoUri as string | undefined) || (bodyRecord.geo_uri as string | undefined) || ''
      const text = (bodyRecord.description as string | undefined) || (bodyRecord.body as string | undefined) || ''
      const description =
        (bodyRecord.description as string | undefined) ||
        (bodyRecord.address as string | undefined) ||
        (typeof info.address === 'string' ? info.address : undefined) ||
        text
      const rawTimestamp = bodyRecord.timestamp ?? info.timestamp
      const parsedTimestamp = Number(rawTimestamp)
      const timestamp = Number.isFinite(parsedTimestamp) && parsedTimestamp > 0 ? parsedTimestamp : undefined
      // 统一复用 SDK MSC3488 位置内容构造（包含 m.location/m.asset/m.text/m.ts 扩展字段）
      Object.assign(
        content,
        ContentHelpers.makeLocationContent(text, geoUri, timestamp, description, LocationAssetType.Pin)
      )
      if (Object.keys(info).length > 0) {
        content.info = info
      }
      break
    }
    default: {
      content.body = typeof body === 'string' ? body : JSON.stringify(body)
    }
  }

  return content
}

/** 构建待发送消息的完整 content：在协议内容体之上补齐阅后即焚扩展字段。 */
export function buildSendContent(payload: {
  msgType: MsgEnum
  body: unknown
  burnAfterRead?: boolean
  burnExpiresInMs?: number
}): IContent {
  const content = buildMatrixContent(payload.msgType, payload.body)
  if (payload.burnAfterRead) {
    content['m.burn_after_read'] = {
      expires_in: payload.burnExpiresInMs || MatrixBurnDuration.DEFAULT_MS
    }
  }
  return content
}

export { MatrixBurnDuration }
