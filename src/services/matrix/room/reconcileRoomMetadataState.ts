import { MatrixEvent, type Room } from '@/services/matrix/sdk'

const ROOM_METADATA_STATE_TYPES = new Set(['m.room.name', 'm.room.topic'])

export interface RoomDataWithRequiredState {
  required_state?: Array<Record<string, unknown>>
}

/**
 * K-73：在 SDK 的 ensureNameEvent 改写 required_state 之前，克隆原始房间级元数据事件。
 *
 * Sliding Sync 的响应摘要 `roomData.name` 可能陈旧，SDK 会用摘要覆盖 required_state
 * 中同名事件的内容；移动端 4G 预设 timeline_limit=5 时，时间线里可能根本没有
 * m.room.name / m.room.topic 事件，只能依赖响应里原始 required_state 的事件内容。
 */
export function captureRoomMetadataEvents(roomData: RoomDataWithRequiredState | null | undefined): MatrixEvent[] {
  const captured: MatrixEvent[] = []
  for (const raw of roomData?.required_state ?? []) {
    const type = raw.type
    if (typeof type !== 'string' || !ROOM_METADATA_STATE_TYPES.has(type)) continue
    const stateKey = typeof raw.state_key === 'string' ? raw.state_key : ''
    if (stateKey !== '') continue
    const content =
      raw.content && typeof raw.content === 'object' ? { ...(raw.content as Record<string, unknown>) } : {}
    captured.push(new MatrixEvent({ ...raw, content }))
  }
  return captured
}

/**
 * K-73：把时间线上比当前状态更新的 m.room.name / m.room.topic 状态事件回写到 RoomState。
 *
 * Sliding Sync 响应里的 `roomData.name` 摘要可能滞后，SDK 的 `ensureNameEvent` 会用该摘要
 * 覆盖 `required_state` 中同事件 ID 的 `m.room.name` 内容（不修改事件 ID 与时间戳），
 * 因此除时间戳外还需比较内容，避免同 ID 但内容陈旧的摘要覆盖最新群名。
 * 仅当事件属于房间级状态（state_key 为空）且未被撤回、时间不早于当前状态事件时生效。
 */
export function reconcileRoomMetadataState(room: Room, event: MatrixEvent): boolean {
  const type = event.getType()
  if (!ROOM_METADATA_STATE_TYPES.has(type)) return false
  if (typeof event.getStateKey !== 'function' || event.getStateKey() !== '') return false
  if (typeof event.isRedacted === 'function' && event.isRedacted()) return false
  const currentState = room.currentState
  if (typeof currentState?.setStateEvents !== 'function') return false

  const field = type === 'm.room.name' ? 'name' : 'topic'
  const current = currentState.getStateEvents?.(type, '')
  const currentValue = current?.getContent?.()?.[field]
  const eventValue = event.getContent?.()?.[field]
  if (current && current.getId?.() === event.getId?.() && currentValue === eventValue) return false
  const currentTs = current?.getTs?.() ?? 0
  const eventTs = typeof event.getTs === 'function' ? event.getTs() : 0
  if (eventTs < currentTs) return false

  currentState.setStateEvents([event])
  return true
}

/**
 * K-73：每次 Sliding Sync Complete 后，以房间 live timeline 中最新一条
 * m.room.name / m.room.topic 状态事件校正 RoomState。
 *
 * synapse-rust 每次增量响应仍会携带陈旧摘要 name，SDK 的 ensureNameEvent 会把
 * required_state 的最新事件内容改回摘要值；若该事件已在时间线中（无新时间线事件），
 * Room.timeline 监听不会再次触发，需在同步完成点兜底校正。
 */
export function reconcileRoomMetadataFromTimeline(room: Room): boolean {
  const events = room.getLiveTimeline?.()?.getEvents?.() ?? []
  const seen = new Set<string>()
  let changed = false
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    const type = event.getType?.()
    if (!type || !ROOM_METADATA_STATE_TYPES.has(type) || seen.has(type)) continue
    if (typeof event.getStateKey === 'function' && event.getStateKey() !== '') continue
    seen.add(type)
    if (reconcileRoomMetadataState(room, event)) changed = true
    if (seen.size === ROOM_METADATA_STATE_TYPES.size) break
  }
  return changed
}
