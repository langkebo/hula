/**
 * 房间 state event 写权限判定（power levels）。
 *
 * 从 `RoomOperations` 抽出：该文件不得增长（`check:file-size` 基线 593），
 * 而这段判定本身是**纯逻辑**，单独放更便于测试与复用。
 *
 * 规则与服务端 `synapse-services/src/auth/power_levels.rs`（`get_user_power_level`
 * / `get_required_state_event_power_level`）逐条对齐：
 * - 创建者集合 = `m.room.create` 的 sender ∪ `content.creator` ∪
 *   `content.additional_creators`（MSC4289；与 `synapse-common::room_creator` 一致）
 * - v12+ 创建者 power 无限（不可被 power_levels 降级），先于 power_levels 判定
 * - 其余用户 power = `users[userId] ?? users_default`；无匹配时创建者回落 100，其余 0
 * - 所需 power = `events[eventType] ?? state_default ?? 50`；无 power_levels 事件时
 *   `m.room.power_levels` 特例 100
 * - 可写当且仅当 userPower >= requiredPower
 *
 * UI 用它决定「隐藏还是禁用」——目前统一选择**隐藏**：
 * 展示一个必定 403 的开关只会制造困惑。
 */

/** 仅需 power_levels 的 content 与当前用户，便于单测 */
export interface PowerLevelsContent {
  users?: Record<string, number>
  users_default?: number
  events?: Record<string, number>
  state_default?: number
}

/** `m.room.create` 中与创建者/版本相关的字段 */
interface CreateEventContent {
  creator?: unknown
  additional_creators?: unknown
  room_version?: unknown
}

/** 最小事件面：取 content 与 sender */
interface StateEventLike {
  getContent: () => unknown
  getSender?: () => string | null
}

/** 最小客户端面：只要能取到 room 与 userId */
interface PowerLevelsClient {
  getUserId: () => string | null
  getRoom: (roomId: string) => {
    // SDK 的 getStateEvents 是重载方法（单参数返回数组），这里只关心取了 stateKey 的形态
    currentState: { getStateEvents: (type: string, stateKey: string) => unknown }
  } | null
}

/** 把 getStateEvents 的返回值收敛为单事件（数组取末项，非法值返回 null） */
function normalizeStateEvent(value: unknown): StateEventLike | null {
  const candidate = Array.isArray(value) ? value[value.length - 1] : value
  if (!candidate || typeof candidate !== 'object') return null
  if (typeof (candidate as StateEventLike).getContent !== 'function') return null
  return candidate as StateEventLike
}

/** v12（MSC4289）起创建者拥有无限 power */
const UNLIMITED_CREATOR_ROOM_VERSION = 12

/** 收集房间创建者集合（sender ∪ content.creator ∪ additional_creators） */
export function collectRoomCreators(content: unknown, sender?: string | null): Set<string> {
  const creators = new Set<string>()
  const createContent = (content ?? {}) as CreateEventContent
  if (typeof createContent.creator === 'string' && createContent.creator) {
    creators.add(createContent.creator)
  }
  if (typeof sender === 'string' && sender) {
    creators.add(sender)
  }
  if (Array.isArray(createContent.additional_creators)) {
    for (const entry of createContent.additional_creators) {
      if (typeof entry === 'string' && entry) {
        creators.add(entry)
      }
    }
  }
  return creators
}

/**
 * 房间版本是否 >= minimum。
 *
 * 只接受纯数字版本号（与服务端 `version.parse::<u32>()` 一致）：create 事件
 * 未声明版本或版本非数字时一律视为「不满足」，避免未知版本被误判为 v12+。
 */
export function isRoomVersionAtLeast(version: unknown, minimum: number): boolean {
  if (typeof version !== 'string' || !/^\d+$/.test(version)) return false
  return Number(version) >= minimum
}

/** 解析用户 power（镜像服务端 `get_user_power_level`） */
function resolveUserPowerLevel(
  content: PowerLevelsContent | null,
  userId: string,
  creators: Set<string>,
  unlimitedCreator: boolean
): number {
  if (unlimitedCreator && creators.has(userId)) {
    return Number.POSITIVE_INFINITY
  }
  if (content) {
    const users = content.users ?? {}
    if (typeof users[userId] === 'number') {
      return users[userId]
    }
    if (typeof content.users_default === 'number') {
      return content.users_default
    }
  }
  if (creators.has(userId)) {
    return 100
  }
  return 0
}

/** 解析写某 state event 所需 power（镜像服务端 `get_required_state_event_power_level`） */
function resolveRequiredStatePowerLevel(content: PowerLevelsContent | null, eventType: string): number {
  if (content) {
    const events = content.events ?? {}
    if (typeof events[eventType] === 'number') {
      return events[eventType]
    }
    if (typeof content.state_default === 'number') {
      return content.state_default
    }
  }
  if (eventType === 'm.room.power_levels') {
    return 100
  }
  return 50
}

/**
 * 纯判定：给定 power_levels 内容（可为 null，表示房间尚无 power_levels 事件）、
 * 创建者集合与 v12+ 标记，当前用户能否写 `eventType`。
 */
export function canWriteStateEventFromContent(
  content: PowerLevelsContent | null,
  userId: string,
  eventType: string,
  creators: Set<string> = new Set(),
  unlimitedCreator = false
): boolean {
  const userPower = resolveUserPowerLevel(content, userId, creators, unlimitedCreator)
  const requiredPower = resolveRequiredStatePowerLevel(content, eventType)
  return userPower >= requiredPower
}

/**
 * 读取房间当前 power_levels / create 事件并判定写权限。
 *
 * 无 client / 未登录 / 无房间时返回 false：权限判定拿不到依据时必须按
 * 「不可写」处理，否则 UI 会给出必被 403 的入口。
 * 注意：v12+ 创建者的无限 power 先于 power_levels 判定（即使 power_levels
 * 事件缺失或以 `users` 声明降级也不影响），与上面的服务端实现一致。
 */
export function canWriteStateEventInRoom(
  client: PowerLevelsClient | null | undefined,
  roomId: string,
  eventType: string
): boolean {
  if (!client) return false
  const userId = client.getUserId()
  if (!userId) return false
  const room = client.getRoom(roomId)
  if (!room) return false
  const createEvent = normalizeStateEvent(room.currentState.getStateEvents('m.room.create', ''))
  const createContent = (createEvent?.getContent() ?? {}) as CreateEventContent
  const creators = collectRoomCreators(createContent, createEvent?.getSender?.())
  const unlimitedCreator = isRoomVersionAtLeast(createContent.room_version, UNLIMITED_CREATOR_ROOM_VERSION)
  const powerEvent = normalizeStateEvent(room.currentState.getStateEvents('m.room.power_levels', ''))
  const powerContent = powerEvent ? (powerEvent.getContent() as PowerLevelsContent) : null
  return canWriteStateEventFromContent(powerContent, userId, eventType, creators, unlimitedCreator)
}
