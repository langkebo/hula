import { getRoomTimelinePreview } from '@/services/matrix/room/roomPreviewText'
import type { RoomInfo } from '@/services/types'

/**
 * 可渲染为独立 BEACON 气泡的 beacon 事件类型（含 MSC3672 不稳定名）。
 * 仅 m.beacon_info 作为独立气泡；m.beacon（位置更新）通过 m.relates_to 关联到
 * beacon_info，不单独成气泡（Blocker 3）。
 */
export const BEACON_INFO_EVENT_TYPES = new Set(['m.beacon_info', 'org.matrix.msc3672.beacon_info'])

/**
 * 房间列表「实时位置共享」预览的事件类型（含 MSC3672 不稳定名）。
 * beacon_info 与 m.beacon 位置更新都应让列表预览显示为「实时位置共享」，
 * 避免位置更新到达时把 lastMessage 清空。
 */
export const BEACON_EVENT_TYPES = new Set([
  'm.beacon_info',
  'm.beacon',
  'org.matrix.msc3672.beacon_info',
  'org.matrix.msc3672.beacon'
])

export interface TimelineEvent {
  type?: string
  content?: Record<string, unknown>
  origin_server_ts?: number | null
  sender?: string
  event_id?: string
}

/**
 * 依据时间线最新事件刷新房间列表预览（lastMessage / lastMessageTime）。
 * beacon_info 与 m.beacon 位置更新统一显示为「实时位置共享」，
 * 位置更新到达时不会把 lastMessage 清空。
 */
export function applyTimelinePreview(room: RoomInfo, latestEvent: TimelineEvent): void {
  const msgtype = latestEvent.content?.msgtype as string | undefined
  if (msgtype === 'm.text' || msgtype === 'm.notice') {
    room.lastMessage = (latestEvent.content?.body as string) ?? null
  } else if (msgtype === 'm.image') {
    room.lastMessage = '[图片]'
  } else if (msgtype === 'm.video') {
    room.lastMessage = '[视频]'
  } else if (msgtype === 'm.audio' || msgtype === 'm.voice') {
    room.lastMessage = '[音频]'
  } else if (msgtype === 'm.file') {
    room.lastMessage = '[文件]'
  } else if (msgtype === 'm.location') {
    room.lastMessage = '[位置]'
  } else if (BEACON_EVENT_TYPES.has(latestEvent.type ?? '')) {
    room.lastMessage = '[实时位置共享]'
  } else if (latestEvent.type === 'm.room.member') {
    room.lastMessage = latestEvent.content?.membership === 'join' ? '加入了房间' : '离开了房间'
  } else if (msgtype === 'm.bad.encrypted' || (latestEvent.type === 'm.room.encrypted' && msgtype === undefined)) {
    room.lastMessage = getRoomTimelinePreview(latestEvent.type ?? 'm.room.message', latestEvent.content ?? {})
  } else {
    room.lastMessage = (latestEvent.content?.body as string) ?? null
  }
  room.lastMessageTime = (latestEvent.origin_server_ts as number | null) ?? null
}
