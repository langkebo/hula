/**
 * useMsgInputSend 的纯函数辅助。
 *
 * 消息体构造、草稿快照、直发/定时发送载荷与 blob URL 清理从主 composable 抽出，
 * 发送流程与错误语义保持不变，仅用于降低主文件体量。
 */

import { MsgEnum } from '@/enums'
import type { SendMessagePayload } from '@/services/matrix/messaging/MatrixMessageService'
import type { MessageStrategy } from '@/strategy/MessageStrategy'
import type { ReplyState, StrategyReplyArg } from './msgInputTypes'
import { revokeBlobUrl } from './msgInputTypes'

/** 发送失败时用于回填的草稿快照；媒体消息回填会产生裂图，故只保留文本类。 */
export function buildDraftSnapshot(
  msg: Record<string, unknown>,
  html: string,
  reply: ReplyState
): { html: string; reply: ReplyState } | null {
  if (msg.type !== MsgEnum.TEXT && msg.type !== MsgEnum.NOTICE) return null
  return { html, reply: { ...reply } }
}

/** 组装带 @ 提及列表的消息体（策略消息体 + atUidList）。 */
export function buildBodyWithMentions(
  messageStrategy: MessageStrategy,
  msg: Record<string, unknown>,
  reply: ReplyState,
  atUidList: string[]
): Record<string, unknown> {
  return {
    ...messageStrategy.buildMessageBody(msg, reply as StrategyReplyArg),
    atUidList
  }
}

/** 按阅后即焚开关补充载荷元数据。 */
function applyBurnMetadata(
  payload: SendMessagePayload,
  burnAfterRead: boolean,
  burnDurationSeconds: number
): SendMessagePayload {
  if (burnAfterRead) {
    payload.burnAfterRead = true
    payload.burnExpiresInMs = burnDurationSeconds * 1000
  }
  return payload
}

/** 构造直发载荷。 */
export function buildSendPayload(
  tempMsgId: string,
  roomId: string,
  msgType: MsgEnum,
  body: Record<string, unknown>,
  burnAfterRead: boolean,
  burnDurationSeconds: number
): SendMessagePayload {
  return applyBurnMetadata(
    { id: tempMsgId, roomId, msgType, body, txId: `tx-${tempMsgId}` },
    burnAfterRead,
    burnDurationSeconds
  )
}

/** 构造定时发送载荷。 */
export function buildDelayedPayload(
  roomId: string,
  msgType: MsgEnum,
  body: Record<string, unknown>,
  burnAfterRead: boolean,
  burnDurationSeconds: number
): SendMessagePayload {
  return applyBurnMetadata({ roomId, msgType, body }, burnAfterRead, burnDurationSeconds)
}

/** 回收消息中的本地预览 blob URL。 */
export function cleanupBlobUrls(msg: Record<string, unknown>, messageBody: Record<string, unknown>): void {
  if (msg.type === MsgEnum.IMAGE || msg.type === MsgEnum.EMOJI) {
    revokeBlobUrl(msg.url)
  }
  if (msg.type === MsgEnum.VIDEO) {
    revokeBlobUrl(messageBody.thumbUrl)
  }
}
