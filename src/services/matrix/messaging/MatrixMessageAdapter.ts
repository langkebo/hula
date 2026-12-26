import { MessageStatusEnum, MsgEnum } from '@/enums/chat'
import type { EncryptedAttachmentFile } from '@/services/matrix/crypto/MatrixAttachmentEncryptionService'
import type { IContent, MatrixEvent } from '@/services/matrix/sdk'
import type {
  BeaconBody,
  FileBody,
  ImageBody,
  LinkPreviewBody,
  LocationBody,
  MergeBody,
  MergeBodyBody,
  MessageBody,
  TextBody,
  VideoBody,
  VoiceBody
} from '@/services/types'
import type { MessageType } from '@/types/message'
import { locationEventGeoUri, parseGeoUri } from '@/utils/location'

interface MatrixMessageAdapter {
  convertMatrixEventToMessageType(event: MatrixEvent, roomId: string): MessageType
  getMsgTypeFromMatrixEvent(event: MatrixEvent): MsgEnum
  getMsgTypeFromEventLike(eventType: string, content: IContent): MsgEnum
  convertMatrixContent(content: IContent, msgType: MsgEnum): MessageBody
}

/**
 * 提取消息内容中的 @ 提及用户列表。
 * 兼容本项目自定义字段 atUidList、synapse-rust 使用的 at 以及标准 m.mentions.user_ids。
 */
function extractMentionUids(content: IContent): string[] {
  const mentions = content['m.mentions']
  const result: string[] = []
  const push = (value: unknown) => {
    if (!Array.isArray(value)) return
    for (const item of value) {
      if (typeof item === 'string' && item.length > 0 && !result.includes(item)) {
        result.push(item)
      }
    }
  }
  push(content.atUidList)
  push(content.at)
  push(mentions?.user_ids)
  return result
}

const matrixMessageAdapter: MatrixMessageAdapter = {
  /** 将 Matrix 事件转换为消息类型结构 */
  convertMatrixEventToMessageType(event: MatrixEvent, roomId: string): MessageType {
    const sender = event.getSender() ?? ''
    const senderMember = event.sender
    const content = event.getContent()
    const msgType = this.getMsgTypeFromMatrixEvent(event)

    return {
      clientKey: event.getId() || '',
      fromUser: {
        uid: sender,
        username: senderMember?.name || sender.split(':')[0],
        avatar: senderMember?.getMxcAvatarUrl?.() || ''
      },
      message: {
        id: event.getId() || '',
        roomId,
        type: msgType,
        body: this.convertMatrixContent(content, msgType) as MessageType['message']['body'],
        sendTime: event.getTs(),
        messageMarks: {}, // Matrix SDK handles marks differently, initializing empty
        status: MessageStatusEnum.SUCCESS // Assuming success for received events
      },
      sendTime: event.getTs(),
      loading: false
    }
  },

  /** 从 Matrix 事件推断消息枚举类型 */
  getMsgTypeFromMatrixEvent(event: MatrixEvent): MsgEnum {
    return this.getMsgTypeFromEventLike(event.getType(), event.getContent())
  },

  /** 根据事件类型与内容推断消息枚举类型 */
  getMsgTypeFromEventLike(eventType: string, content: IContent): MsgEnum {
    if (eventType === 'm.room.redaction') {
      return MsgEnum.RECALL
    }

    if (eventType === 'm.room.member') {
      return MsgEnum.SYSTEM
    }

    if (eventType === 'm.beacon_info' || eventType === 'org.matrix.msc3672.beacon_info') {
      return MsgEnum.BEACON
    }

    if (eventType === 'm.room.message' || eventType === 'm.room.encrypted') {
      const msgtype = content.msgtype

      if (content['org.matrix.msc2788.room.message']) {
        return MsgEnum.LINK_PREVIEW
      }

      // 合并转发（D-18）：本项目自定义 msgtype，快照随事件下发
      if (msgtype === 'com.hula.merge' || content['com.hula.merge']) {
        return MsgEnum.MERGE
      }

      switch (msgtype) {
        case 'm.text':
        case 'm.notice':
          return MsgEnum.TEXT
        case 'm.image':
          return MsgEnum.IMAGE
        case 'm.video':
          return MsgEnum.VIDEO
        case 'm.audio':
        case 'm.voice':
          return MsgEnum.VOICE
        case 'm.file':
          return MsgEnum.FILE
        case 'm.location':
          return MsgEnum.LOCATION
        default:
          return MsgEnum.UNKNOWN
      }
    }

    return MsgEnum.UNKNOWN
  },

  /** 将 Matrix 事件内容转换为对应消息体 */
  convertMatrixContent(content: IContent, msgType: MsgEnum): MessageBody {
    const info = (content.info || {}) as {
      size?: number
      w?: number
      h?: number
      mimetype?: string
      duration?: number
      thumbnail_info?: { w?: number; h?: number; size?: number }
      thumbnail_url?: string
      thumbnail_file?: EncryptedAttachmentFile
      [key: string]: unknown
    }
    const encryptedFile = content.file as EncryptedAttachmentFile | undefined
    const mediaUrl = ((content.url as string | undefined) || (encryptedFile?.url as string | undefined) || '') as string

    switch (msgType) {
      case MsgEnum.TEXT: {
        const textBody: TextBody = {
          content: (content.body as string) || ''
        }
        const atUidList = extractMentionUids(content)
        if (atUidList.length > 0) {
          textBody.atUidList = atUidList
        }
        return textBody
      }
      case MsgEnum.IMAGE:
        return {
          size: info.size || 0,
          width: info.w || 0,
          height: info.h || 0,
          mimetype: info.mimetype || '',
          fileName: (content.body as string) || '',
          url: mediaUrl,
          encryptedFile
        } as ImageBody
      case MsgEnum.VIDEO:
        return {
          size: info.size || 0,
          duration: info.duration || 0,
          thumbWidth: info.thumbnail_info?.w || 0,
          thumbHeight: info.thumbnail_info?.h || 0,
          thumbSize: info.thumbnail_info?.size || 0,
          mimetype: info.mimetype || '',
          url: mediaUrl,
          thumbUrl:
            (typeof info.thumbnail_url === 'string' && info.thumbnail_url) ||
            (typeof info.thumbnail_file?.url === 'string' && info.thumbnail_file.url) ||
            '',
          thumbnailEncryptedFile: info.thumbnail_file,
          filename: (content.body as string) || '',
          encryptedFile
        } as VideoBody
      case MsgEnum.VOICE:
        return {
          size: info.size || 0,
          second: info.duration || 0,
          url: mediaUrl,
          mxcUrl: mediaUrl,
          fileName: (content.body as string) || '',
          mimeType: info.mimetype || '',
          encryptedFile
        } as VoiceBody
      case MsgEnum.FILE:
        return {
          size: info.size || 0,
          fileName: (content.body as string) || '',
          url: mediaUrl,
          encryptedFile
        } as FileBody
      case MsgEnum.LINK_PREVIEW: {
        const ext =
          (content['org.matrix.msc2788.room.message'] as
            | {
                url?: unknown
                title?: unknown
                description?: unknown
                image_url?: unknown
                imageUrl?: unknown
                site_name?: unknown
                siteName?: unknown
              }
            | undefined) ?? {}
        const url = (typeof ext.url === 'string' && ext.url) || (typeof content.body === 'string' ? content.body : '')
        const title = (typeof ext.title === 'string' && ext.title) || url
        return {
          url,
          title,
          description: (typeof ext.description === 'string' && ext.description) || '',
          imageUrl:
            (typeof ext.image_url === 'string' && ext.image_url) ||
            (typeof ext.imageUrl === 'string' && ext.imageUrl) ||
            '',
          siteName:
            (typeof ext.site_name === 'string' && ext.site_name) ||
            (typeof ext.siteName === 'string' && ext.siteName) ||
            ''
        } as LinkPreviewBody
      }
      case MsgEnum.LOCATION: {
        const location = (content['m.location'] ?? content['org.matrix.msc3488.location']) as
          | { description?: unknown }
          | undefined
        const geo = parseGeoUri(locationEventGeoUri(content))
        const precision = geo?.uncertainty === undefined ? '' : geo.uncertainty <= 50 ? '高精度' : '低精度'
        return {
          latitude: String(geo?.latitude ?? 0),
          longitude: String(geo?.longitude ?? 0),
          address:
            (typeof location?.description === 'string' && location.description) ||
            (typeof content.body === 'string' ? content.body : '') ||
            '',
          precision,
          timestamp: String(content['m.ts'] ?? content['org.matrix.msc3488.ts'] ?? 0)
        } as LocationBody
      }
      case MsgEnum.BEACON: {
        const info = ((content['m.beacon_info'] as IContent | undefined) ?? content) as IContent
        return {
          description: (info.description as string | undefined) ?? '',
          timeout: (info.timeout as number | undefined) ?? 0,
          isLive: (info.live as boolean | undefined) ?? false,
          uri: locationEventGeoUri(content),
          lastUpdateTs: (info['m.ts'] ?? info['org.matrix.msc3488.ts']) as number | undefined
        } as BeaconBody
      }
      case MsgEnum.MERGE: {
        const mergeData = (content['com.hula.merge'] ?? {}) as {
          title?: unknown
          messages?: unknown
        }
        const rawMessages = Array.isArray(mergeData.messages) ? mergeData.messages : []
        const body: MergeBodyBody[] = rawMessages.map((raw) => {
          const item = (raw ?? {}) as Record<string, unknown>
          const timestampValue = item.timestamp ?? item.ts
          const entry: MergeBodyBody = {
            messageId: String(item.event_id ?? item.messageId ?? ''),
            uid: String(item.sender ?? item.uid ?? ''),
            senderName:
              typeof (item.sender_name ?? item.senderName) === 'string'
                ? String(item.sender_name ?? item.senderName)
                : String(item.sender ?? item.uid ?? ''),
            content: String(item.body ?? item.content ?? '')
          }
          if (typeof timestampValue === 'number') entry.timestamp = timestampValue
          return entry
        })
        return {
          body,
          content: body.map((item) => `${item.senderName || item.uid}: ${item.content || ''}`),
          title: typeof mergeData.title === 'string' ? mergeData.title : undefined
        } as MergeBody
      }
      default:
        return {
          content: typeof content.body === 'string' ? content.body : JSON.stringify(content)
        } as TextBody
    }
  }
}

export default matrixMessageAdapter
