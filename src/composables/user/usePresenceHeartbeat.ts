/**
 * Presence 心跳
 *
 * synapse-rust 默认 5 分钟未收到 presence 上报就会把用户降级为 `unavailable`,
 * 前端挂机不动时在自己和好友侧都会显示成灰色 (见 useOnlineStatus / buildPresenceStorePatch).
 *
 * 本 hook 提供固定间隔的 presence 心跳：每 45 秒刷新一次 (远小于 server idle 阈值),
 * 保证在线状态稳定。初始 online 由登录引导流程 (SessionBootstrapService) 负责,
 * 登出时由 SessionLogoutService 负责 stop 并设置 unavailable, 这里不做任何
 * 事件触发的额外上报, 避免在房间切换/用户交互/sync 时重复发送产生噪音日志。
 *
 * 「允许其他用户看到您的在线状态」关闭时心跳不上报 online, 而是下发一次 offline
 * 降级 (见 pushOfflineDowngrade), 让对端在一个心跳周期内同步为离线。
 *
 * K-74 生命周期口径：应用退到后台（Android HOME 原生 system-backgrounded / 页面不可见）
 * 立即上报 offline 并暂停心跳；回到前台恢复心跳并立即补发 online。强杀无法上报时，
 * 由 homeserver 按 `server.idle_timeout`（默认 300s，可配置）把超时的 online 判为离线。
 *
 * 由 SessionBootstrapService 在登录成功后调用 startPresenceHeartbeat(),
 * 登出或 onUnmounted 调用 stopPresenceHeartbeat().
 */

import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixPresenceService, type PresenceState } from '@/services/matrix/user/MatrixPresenceService'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useUserStore } from '@/stores/domains/user/user'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'
import { mapPresenceToOnlineStatus } from '@/utils/presenceStatus'
import { getLastSentPresence, resetSentPresence } from '@/utils/userStatus'

const logger = createLogger('usePresenceHeartbeat')

/** 固定心跳间隔：45 秒（Matrix 规范建议的 presence 心跳周期） */
export const PRESENCE_HEARTBEAT_INTERVAL_MS = 45 * 1000

let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let heartbeatRunning = false
let appInBackground = false
let lifecycleGeneration = 0
let unlistenLifecycle: Array<() => void> = []
let visibilityListener: (() => void) | null = null

/**
 * 用服务返回的生效值镜像本地 activeStatus，避免本地显示在线而对端看不到。
 */
function mirrorLocalActiveStatus(effective: PresenceState): void {
  const userStore = useUserStore()
  if (!userStore.userInfo) return

  userStore.userInfo.activeStatus = mapPresenceToOnlineStatus(effective)
  userStore.userInfo.lastOptTime = Date.now()
}

async function pushOfflineDowngrade(): Promise<void> {
  // 只有「最近一次成功上报的是 online（或本会话尚未成功上报）」时才需要降级：
  // offline / unavailable（用户显式选择的 away/busy）都不是「在线」，既不需要重复
  // 发送，也不该被心跳改写成 offline。用最近一次实际上报值判断，而不是一次性布尔量，
  // 所以「关→开（选择器直报 online）→关」后仍能重新降级，不会被永久抑制。
  const lastSent = getLastSentPresence()
  if (lastSent === 'offline' || lastSent === 'unavailable') return

  // client 未初始化时静默跳过，避免登录时序竞态产生噪音日志
  if (!matrixClientService.getClient()) return
  try {
    // 记账由 presence 服务统一负责
    const effective = await matrixPresenceService.setPresence('offline')
    mirrorLocalActiveStatus(effective)
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    logger.warn(`[PresenceHeartbeat] setPresence(offline) 降级失败: ${errMsg}`)
  }
}

async function pushOnline(): Promise<void> {
  // 开关关闭时不再心跳上报 online，而是主动走一次性离线降级，让对端在一个
  // 心跳周期内停止看到在线。这只是「避免每 45s 重复下发同一个 offline」的去重分支：
  // 真正的门控在 matrixPresenceService.setPresence 内，任何遗漏都会被它兜住。
  if (!useSettingStore().showOnlineStatusEnabled) {
    await pushOfflineDowngrade()
    return
  }

  // client 未初始化时静默跳过，避免登录时序竞态产生噪音日志
  if (!matrixClientService.getClient()) return
  try {
    // online 心跳必须每 45s 重复（对抗服务端 idle 降级），因此这里不做去重
    const effective = await matrixPresenceService.setPresence('online')
    mirrorLocalActiveStatus(effective)
  } catch (err) {
    // 请求被中止（页面关闭/导航）或 client 未就绪，降级为 warn 避免噪音
    const errMsg = err instanceof Error ? err.message : String(err)
    const isAbort = errMsg.includes('Failed to fetch') || errMsg.includes('Abort')
    if (isAbort) {
      logger.warn(`[PresenceHeartbeat] setPresence(online) 中止: ${errMsg}`)
    } else {
      logger.error(`[PresenceHeartbeat] setPresence(online) 失败: ${err}`)
    }
  }
}

/**
 * 仅供测试：绕过 45 秒定时器直接触发一次心跳（开关开启时上报 online，
 * 关闭时执行 offline 降级）。生产路径只经由 startPresenceHeartbeat 的定时器调用 pushOnline。
 */
export async function pushOnlineForTest(): Promise<void> {
  await pushOnline()
}

async function pushBackgroundOffline(): Promise<void> {
  if (!matrixClientService.getClient()) return
  try {
    const effective = await matrixPresenceService.setPresence('offline')
    mirrorLocalActiveStatus(effective)
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    logger.warn(`[PresenceHeartbeat] 后台切换 setPresence(offline) 失败: ${errMsg}`)
  }
}

function clearHeartbeatTimer(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
}

function scheduleHeartbeatTimer(): void {
  clearHeartbeatTimer()
  heartbeatTimer = setInterval(() => {
    void pushOnline()
  }, PRESENCE_HEARTBEAT_INTERVAL_MS)
}

/**
 * 应用退到后台（Android HOME / 页面不可见）：立即上报 offline 并停掉心跳，
 * 避免后台期间仍被好友看到在线。
 */
export function handleAppBackgrounded(): void {
  if (!heartbeatRunning || appInBackground) return
  appInBackground = true
  clearHeartbeatTimer()
  void pushBackgroundOffline()
}

/**
 * 应用回到前台：恢复心跳定时器并立即补一次 online 上报，减少恢复延迟。
 */
export function handleAppResumed(): void {
  if (!heartbeatRunning || !appInBackground) return
  appInBackground = false
  scheduleHeartbeatTimer()
  void pushOnline()
}

function registerLifecycleListeners(): void {
  lifecycleGeneration += 1
  const generation = lifecycleGeneration

  if (typeof document !== 'undefined') {
    visibilityListener = () => {
      if (document.visibilityState === 'hidden') {
        handleAppBackgrounded()
      } else {
        handleAppResumed()
      }
    }
    document.addEventListener('visibilitychange', visibilityListener)
  }

  if (!hasTauriRuntime()) return

  import('@tauri-apps/api/event')
    .then(({ listen }) => {
      const registrations = [
        listen('system-backgrounded', () => handleAppBackgrounded()),
        listen('system-resumed', () => handleAppResumed())
      ]
      void Promise.all(registrations)
        .then((fns) => {
          if (generation !== lifecycleGeneration) {
            fns.forEach((unlisten) => unlisten())
            return
          }
          unlistenLifecycle = fns
        })
        .catch((err) => {
          logger.warn('注册 presence 生命周期事件失败:', err)
        })
    })
    .catch((err) => {
      logger.warn('加载 Tauri 事件模块失败:', err)
    })
}

function unregisterLifecycleListeners(): void {
  lifecycleGeneration += 1
  if (visibilityListener && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityListener)
  }
  visibilityListener = null
  unlistenLifecycle.forEach((unlisten) => unlisten())
  unlistenLifecycle = []
}

export function startPresenceHeartbeat(): void {
  stopPresenceHeartbeat()

  heartbeatRunning = true
  scheduleHeartbeatTimer()
  registerLifecycleListeners()
}

export function stopPresenceHeartbeat(): void {
  heartbeatRunning = false
  appInBackground = false
  clearHeartbeatTimer()
  unregisterLifecycleListeners()
  // 登出（或重新登录）后若开关仍关闭，需要重新下发一次 offline 降级
  resetSentPresence()
}
