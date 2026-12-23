import { ref } from 'vue'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixRoomActionFacade, matrixRoomReadFacade } from '@/services/matrix/room/RoomFacade'
import type { MatrixClient, MatrixEvent } from '@/services/matrix/sdk'
import { RoomStateEvent } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('PrivateRoomRegistry')

/**
 * 私密房间本地投影缓存（方案 P0-0-a / P0-3）。
 *
 * 唯一事实源是服务端可见的房间状态 `com.hula.privacy.is_private`；
 * 本模块只提供**同步判定**用的本地投影：
 * - `loadPrivateRoomRegistry()` 从本地已同步的房间状态重建投影并写入 localStorage；
 * - `syncPrivateRoomProjection()` 供 `useRoomPrivacy` 在读到权威状态后回填。
 *
 * 不再读写账号数据 `com.hula.private_rooms`：那是跨设备第二事实源，
 * 会与服务端状态分叉，已在 P0-3 中降级删除。
 *
 * localStorage（按 userId 隔离）仅做冷启动兜底：`isPrivateRoom()` 会在 computed 里
 * 被高频调用，不能等异步拉取，否则私密房间会先闪进普通列表再消失（信息泄漏）。
 */

/** localStorage key 前缀（按 userId 隔离，避免换账号串味）。 */
const STORAGE_PREFIX = 'tjg:privateRooms:'

let cachedUserId: string | null = null
let cachedRoomIds = new Set<string>()
let loaded = false
/**
 * 响应式版本号：Set 本身不是响应式的，而 `isPrivateRoom()` 会在 computed 里被调用。
 * 每次投影变更后递增，令依赖它的 computed 失效重算。
 */
const registryVersion = ref(0)

function bumpVersion(): void {
  registryVersion.value += 1
}

function storageKey(userId: string | null): string {
  return `${STORAGE_PREFIX}${userId ?? 'anonymous'}`
}

function readCache(userId: string | null): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as { roomIds?: unknown }
    if (!Array.isArray(parsed.roomIds)) return new Set()
    return new Set(parsed.roomIds.filter((id): id is string => typeof id === 'string'))
  } catch {
    return new Set()
  }
}

function writeCache(userId: string | null, roomIds: Set<string>): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify({ roomIds: [...roomIds] }))
  } catch (err) {
    logger.warn('写入私密房间本地缓存失败（不影响内存态）:', err)
  }
}

function currentUserId(): string | null {
  try {
    return matrixClientService.getUserId() ?? null
  } catch {
    return null
  }
}

function ensureLoaded(): void {
  const userId = currentUserId()
  if (loaded && cachedUserId === userId) return
  cachedUserId = userId
  cachedRoomIds = readCache(userId)
  loaded = true
}

/** 同步判定某房间是否为私密房间（供 computed / 模板使用）。 */
export function isPrivateRoom(roomId: string | undefined | null): boolean {
  if (!roomId) return false
  // 读取版本号建立响应式依赖，投影变更后 computed 才会重算
  registryVersion.value
  ensureLoaded()
  return cachedRoomIds.has(roomId)
}

/**
 * 用权威状态回填本地投影（`useRoomPrivacy` 读到 `com.hula.privacy` 后调用）。
 *
 * 其它端修改私密标记时，本端不一定立刻重跑 `loadPrivateRoomRegistry()`；
 * 打开房间读到服务端状态后同步纠正投影，保证列表过滤与门禁口径一致。
 */
export function syncPrivateRoomProjection(roomId: string, isPrivate: boolean): void {
  ensureLoaded()
  if (cachedRoomIds.has(roomId) === isPrivate) return
  const next = new Set(cachedRoomIds)
  if (isPrivate) next.add(roomId)
  else next.delete(roomId)
  cachedRoomIds = next
  writeCache(cachedUserId, next)
  bumpVersion()
  logger.info(`${isPrivate ? '标记' : '取消'}私密房间投影: ${roomId}`)
}

/** 本地投影标记为私密（服务端状态写入成功后调用）；幂等。 */
export function markRoomPrivate(roomId: string): void {
  syncPrivateRoomProjection(roomId, true)
}

/** 本地投影取消私密（服务端状态写入成功后调用）；幂等。 */
export function unmarkRoomPrivate(roomId: string): void {
  syncPrivateRoomProjection(roomId, false)
}

let privacyStateClient: MatrixClient | null = null

/**
 * 监听 `com.hula.privacy` 状态事件：状态后到达（SlidingSync 增量）或其它端修改私密标记时，
 * 自动重建投影，避免私密房漏进普通列表/搜索（K-49）。
 */
const privacyStateHandler = (event: MatrixEvent): void => {
  if (event.getType?.() !== 'com.hula.privacy') return
  void loadPrivateRoomRegistry()
}

function ensurePrivacyStateListener(client: MatrixClient): void {
  if (privacyStateClient === client) return
  if (privacyStateClient && typeof privacyStateClient.off === 'function') {
    privacyStateClient.off(RoomStateEvent.Events, privacyStateHandler)
  }
  privacyStateClient = null
  if (typeof client.on !== 'function') return
  client.on(RoomStateEvent.Events, privacyStateHandler)
  privacyStateClient = client
}

/**
 * 从本地已同步的房间状态重建私密房间投影（登录后 / 解锁私密页 / 列表首次渲染时调用）。
 *
 * 房间已有 `com.hula.privacy` 状态事件时以其 `is_private` 为准；
 * 尚未同步到该状态事件的房间**保留旧投影**，避免同步未完成时私密房漏进普通列表。
 *
 * @returns 是否已应用本次重建结果（client 未就绪或期间切换账号返回 false，调用方可重试）
 */
export async function loadPrivateRoomRegistry(): Promise<boolean> {
  const client = matrixClientService.getClient()
  if (!client) return false
  ensurePrivacyStateListener(client)
  ensureLoaded()
  const userId = cachedUserId

  const next = new Set(cachedRoomIds)
  for (const room of client.getRooms()) {
    const event = room.currentState?.getStateEvents('com.hula.privacy', '')
    if (!event) continue
    const content = event.getContent?.() as { is_private?: unknown } | undefined
    if (content?.is_private === true) next.add(room.roomId)
    else next.delete(room.roomId)
  }

  // 重建期间账号已切换：丢弃本次结果，避免用旧账号投影覆盖新账号缓存。
  if (cachedUserId !== userId) return false

  const changed = next.size !== cachedRoomIds.size || [...next].some((id) => !cachedRoomIds.has(id))
  cachedRoomIds = next
  loaded = true
  if (changed) {
    writeCache(userId, next)
    bumpVersion()
    logger.info(`私密房间投影已重建: ${next.size} 个`)
  }
  return true
}

let readyPromise: Promise<void> | null = null

/**
 * 确保投影已按**当前账号**从房间状态重建完毕（幂等，路由守卫冷启动深链时使用）。
 *
 * 冷启动时 `localStorage` 里的缓存可能还是上一个账号或空的，若此时直接判定私密房，
 * 会把私密房当普通房放行。因此这里等客户端就绪后重建一次。
 * 失败时**清空 promise**，让后续导航可以重试（一次性失败不该永久失去门禁）。
 */
export function ensurePrivateRoomRegistryReady(): Promise<void> {
  if (readyPromise) return readyPromise
  readyPromise = (async () => {
    let settled = false
    try {
      if (!matrixClientService.getClient()) {
        await matrixClientService.waitForClientReady({ timeoutMs: 8000 })
      }
      settled = await loadPrivateRoomRegistry()
    } catch (err) {
      logger.warn('确保私密房间投影就绪失败，沿用本地缓存:', err)
    }
    if (!settled) {
      readyPromise = null
    }
  })()
  return readyPromise
}

/**
 * 将房间从私密恢复为普通会话。
 *
 * 以服务端 `com.hula.privacy.is_private` 为权威：为 true 时写回 false，再同步本地投影；
 * 房间原本不是私密房时只清理本地投影，不产生服务端写入。
 *
 * 用于两类场景：历史误标私密的好友 DM（旧客户端默认 `isPrivate: true` 造成），
 * 以及未配置私密密码时用户显式选择「移出私密并打开」。
 *
 * @returns 房间是否原本处于私密标记（服务端或本地投影）
 */
export async function restoreRoomToNormal(roomId: string): Promise<boolean> {
  if (!roomId) return false
  const privacy = await matrixRoomReadFacade.getRoomPrivacy(roomId)
  const markedPrivate = privacy ? privacy.is_private : isPrivateRoom(roomId)
  if (markedPrivate) {
    await matrixRoomActionFacade.setRoomPrivacy(roomId, false)
    logger.info(`已清除房间私密标记: ${roomId}`)
  }
  unmarkRoomPrivate(roomId)
  return markedPrivate
}

/**
 * 发起普通私聊前调用：若既有 DM 仍带历史私密标记，恢复为普通会话，
 * 避免普通发起私聊被私密门禁拦截。失败只记录告警，不阻断打开会话（路由门禁会兜底）。
 */
export async function ensureRoomNormalForDirectChat(roomId: string): Promise<void> {
  try {
    await restoreRoomToNormal(roomId)
  } catch (err) {
    logger.warn(`清除房间私密标记失败，继续按普通会话处理: ${roomId} — ${err}`)
  }
}
