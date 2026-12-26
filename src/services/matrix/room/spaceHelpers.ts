/**
 * Space 服务 — 纯辅助函数模块。
 *
 * 从 MatrixSpaceService 抽离，包含类型转换和路径规范化逻辑。
 */

import { Direction, type Room } from '../sdk'
import type { Space as SdkSpace, SpaceChild as SdkSpaceChild } from '../sdk-compat'
import { Visibility } from '../sdkRuntimeConstants'
import type { SpaceInfo } from './MatrixSpaceService'
import { getRoomTopic } from './roomTopic'
import type { SpaceOptions } from './spaceTypes'

/**
 * 从 spaceId 中提取服务器名作为 viaServers
 * 例如：!abc:matrix.test -> ['matrix.test']
 */
export function extractViaServers(spaceId: string): string[] {
  try {
    const serverName = spaceId.split(':')[1]
    return serverName ? [serverName] : []
  } catch {
    return []
  }
}

/**
 * 将空间可见性枚举映射为 SDK 的字符串字面量。
 */
export function toSdkVisibility(visibility?: SpaceOptions['visibility']): 'public' | 'private' | undefined {
  if (visibility === Visibility.Public) return 'public'
  if (visibility === Visibility.Private) return 'private'
  return undefined
}

/** 空间计数（来自 SDK SpaceManager.query.getSpaceStats 的 vendor 成员/子房间统计） */
export interface SpaceStatsLike {
  memberCount?: number
  childCount?: number
}

/** 将 SDK 空间对象转换为空间信息
 * @param room - 可选的已加载房间对象，用于回退读取成员/子房间计数与加入规则
 * @param stats - 可选的 vendor 统计，优先使用（目录加入只写 vendor 成员表，房间成员数会偏少）
 */
export function sdkSpaceToSpaceInfo(space: SdkSpace, room?: Room, stats?: SpaceStatsLike): SpaceInfo {
  return {
    spaceId: space.space_id,
    name: space.name || '',
    topic: space.topic || undefined,
    avatarUrl: space.avatar_url || undefined,
    memberCount: stats?.memberCount ?? (room ? room.getJoinedMembers().length : 0),
    childCount: stats?.childCount ?? (room ? getSpaceChildIds(room).length : 0),
    joinRule: toSpaceJoinRule(room) ?? normalizeSpaceJoinRule(space.join_rule)
  }
}

/** 将房间对象转换为空间信息
 */
export function roomToSpaceInfo(room: Room, getSpaceChildIds: (room: Room) => string[]): SpaceInfo {
  return {
    spaceId: room.roomId,
    name: room.name || '',
    topic: getRoomTopic(room) ?? undefined,
    avatarUrl: room.getMxcAvatarUrl() || undefined,
    memberCount: room.getJoinedMembers().length,
    childCount: getSpaceChildIds(room).length,
    joinRule: toSpaceJoinRule(room)
  }
}

/** 规范化加入规则字符串（非已知取值一律视为未知） */
export function normalizeSpaceJoinRule(rule?: string | null): SpaceInfo['joinRule'] {
  if (rule === 'public' || rule === 'invite' || rule === 'knock' || rule === 'restricted') {
    return rule
  }
  return undefined
}

/** 读取房间加入规则（非已知取值一律视为未知） */
function toSpaceJoinRule(room?: Room): SpaceInfo['joinRule'] {
  return normalizeSpaceJoinRule((room as { getJoinRule?: () => string } | undefined)?.getJoinRule?.())
}

/** 获取空间的子房间 ID 列表
 */
export function getSpaceChildIds(room: Room): string[] {
  const childEvents = room.currentState.getStateEvents('m.space.child')
  return childEvents.map((e) => e.getStateKey()).filter((key): key is string => !!key)
}

/** 规范化空间树路径项
 */
export function normalizeSpaceTreePathItems(
  items: Array<{ space_id: string; name: string }>
): Array<{ space_id: string; name: string }> {
  const dedupedItems: Array<{ space_id: string; name: string }> = []
  for (const item of items) {
    if (!item.space_id) continue
    if (dedupedItems.some((candidate) => candidate.space_id === item.space_id)) continue
    dedupedItems.push({ space_id: item.space_id, name: item.name || '' })
  }
  return dedupedItems
}

/** 从已加载房间的 m.space.child 状态事件构造子房间列表（SpaceManager 不可用时的回退）
 */
export function getSpaceChildrenFromRoom(room: Room, spaceId: string): SdkSpaceChild[] {
  const childEvents = room.getLiveTimeline().getState(Direction.Forward)?.getStateEvents('m.space.child') ?? []
  return childEvents
    .map((event) => {
      const roomId = event.getStateKey()
      if (!roomId) return null
      const content = event.getContent() as { via?: string[]; suggested?: boolean; order?: string }
      return {
        space_id: spaceId,
        room_id: roomId,
        via_servers: content.via || [],
        is_suggested: content.suggested ?? false,
        order: content.order
      } as SdkSpaceChild
    })
    .filter((child): child is SdkSpaceChild => child !== null)
}
