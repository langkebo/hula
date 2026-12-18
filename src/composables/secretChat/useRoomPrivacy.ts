import { computed, type MaybeRef, onScopeDispose, ref, unref, watch } from 'vue'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'
import { matrixFriendService } from '@/services/matrix/friends/MatrixFriendService'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { isPrivateRoom, syncPrivateRoomProjection } from '@/services/matrix/privateChat/privateRoomRegistry'
import { matrixRoomActionFacade, matrixRoomReadFacade } from '@/services/matrix/room/RoomFacade'
import { findDmCounterpart } from '@/services/matrix/room/roomTypeUtils'
import { type MatrixClient, type MatrixEvent, RoomStateEvent } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('RoomPrivacy')

/**
 * 房间隐私状态统一读取入口（方案 P0-2 / P0-5）。
 *
 * 唯一事实源是服务端可见的房间状态 `com.hula.privacy.is_private`；
 * 本地投影缓存（`privateRoomRegistry`）仅作离线回退与历史房间的懒升级信号。
 * 任何 UI 门禁都只允许消费本 composable，禁止各自组合判定。
 *
 * 准入相关状态（私密标记 / 加密 / 成员 / 好友关系）可能在会话停留期间变化，
 * 因此除 `roomId` 变化外，还会在相关房间状态事件与应用回到前台时防抖重算，
 * 避免「刚设为私密却仍看不到入口」。
 */
export function useRoomPrivacy(roomIdSource: MaybeRef<string | null | undefined>) {
  const roomId = computed(() => unref(roomIdSource) ?? null)

  // 同步用本地投影播种，避免服务端状态拉取前私密房短暂显示为普通房间。
  const isPrivate = ref(isPrivateRoom(roomId.value))
  const antiScreenshot = ref(false)
  const isMutualFriend = ref(false)
  const peer = ref<string | null>(null)
  const memberCount = ref(0)
  const encrypted = ref(false)
  const loading = ref(false)
  /** 历史 registry-only 私密房尚未在服务端确认：此状态禁止开启阅后即焚。 */
  const needsUpgrade = ref(false)

  let generation = 0
  let disposed = false

  // ── 准入状态变化重算（防抖 300ms，避免 sync 批量事件放大网络请求） ──
  const RELEVANT_STATE_TYPES = new Set(['com.hula.privacy', 'm.room.encryption', 'm.room.member'])
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let stateClient: MatrixClient | null = null

  const scheduleRefresh = () => {
    if (disposed) return
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh()
    }, 300)
  }

  const onRoomStateChanged = (event: MatrixEvent) => {
    const id = roomId.value
    if (!id) return
    if (event.getRoomId?.() !== id) return
    if (!RELEVANT_STATE_TYPES.has(event.getType?.() ?? '')) return
    scheduleRefresh()
  }

  /** 绑定当前 client 的房间状态监听；换账号 / 重连后 client 实例变化时自动改绑。 */
  const bindClientStateListener = (client: MatrixClient) => {
    if (client === stateClient) return
    if (stateClient && typeof stateClient.off === 'function') {
      stateClient.off(RoomStateEvent.Events, onRoomStateChanged)
    }
    stateClient = client
    if (typeof client.on === 'function') client.on(RoomStateEvent.Events, onRoomStateChanged)
  }

  const onWindowFocus = () => scheduleRefresh()
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') scheduleRefresh()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  /** 历史 toggle 私密房间只有本地登记表记录：懒补写服务端标记。返回是否成功。 */
  const upgradeLegacyPrivateRoom = async (id: string): Promise<boolean> => {
    try {
      await matrixRoomActionFacade.setRoomPrivacy(id, true)
      logger.info(`已补写历史私密房间的服务端标记: ${id}`)
      return true
    } catch (err) {
      // 失败保留「待升级」状态：本次仍按登记表显示为私密，下次进入再试。
      logger.warn(`补写私密标记失败，保留本地状态: ${id} — ${err}`)
      return false
    }
  }

  const refresh = async (): Promise<void> => {
    const id = roomId.value
    const current = ++generation
    if (disposed) return

    if (!id) {
      isPrivate.value = false
      antiScreenshot.value = false
      isMutualFriend.value = false
      peer.value = null
      memberCount.value = 0
      encrypted.value = false
      needsUpgrade.value = false
      loading.value = false
      return
    }

    // 先置 loading：peer / 互为好友判定是异步的，若等它完成再置 loading，
    // 中间态会以 isMutualFriend=false 得出 not-friend，入口瞬时闪烁。
    loading.value = true

    const client = matrixClientService.getClient()
    const room = client?.getRoom(id)
    if (client) bindClientStateListener(client)

    peer.value = findDmCounterpart(room, matrixClientService.getUserId()) ?? null
    memberCount.value = room?.getJoinedMemberCount?.() ?? 0
    // 先用本地登记表兜底（服务端状态尚未返回时不泄漏私密标记）
    const registryPrivate = isPrivateRoom(id)
    if (registryPrivate) isPrivate.value = true

    // 互为好友判定与服务端 burn 准入同口径（are_friends），
    // 不再要求房间是好友记录里的 `dm_room_id` —— 服务端 方案 A 不要求 direct。
    if (peer.value) {
      try {
        const mutual = await matrixFriendService.isMutualFriend(peer.value)
        if (current !== generation || disposed) return
        isMutualFriend.value = mutual
      } catch (err) {
        logger.warn(`互为好友判定失败，沿用上次结果: ${id} — ${err}`)
      }
    } else {
      isMutualFriend.value = false
    }

    try {
      const [privacy, encryptedState, anti] = await Promise.all([
        matrixRoomReadFacade.getRoomPrivacy(id),
        matrixCryptoService.isRoomEncrypted(id),
        matrixRoomReadFacade.getAntiScreenshot(id)
      ])
      if (current !== generation || disposed) return

      encrypted.value = encryptedState
      antiScreenshot.value = anti.enabled

      if (privacy) {
        // 服务端权威；历史投影-only 房间懒补写一次。
        if (!privacy.is_private && registryPrivate) {
          isPrivate.value = true
          needsUpgrade.value = true
          const upgraded = await upgradeLegacyPrivateRoom(id)
          if (current !== generation || disposed) return
          needsUpgrade.value = !upgraded
        } else {
          isPrivate.value = privacy.is_private
          needsUpgrade.value = false
          // 服务端状态已确认：回填本地投影，列表过滤与冷启动兜底保持一致。
          syncPrivateRoomProjection(id, privacy.is_private)
        }
      } else {
        // 房间未加载：离线回退到本地投影，且无法验证服务端状态
        isPrivate.value = registryPrivate
        needsUpgrade.value = registryPrivate
      }
    } catch (err) {
      logger.warn(`读取房间隐私状态失败，沿用本地投影: ${id} — ${err}`)
    } finally {
      if (current === generation && !disposed) loading.value = false
    }
  }

  watch(roomId, () => void refresh(), { immediate: true })

  onScopeDispose(() => {
    disposed = true
    generation += 1
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    if (stateClient && typeof stateClient.off === 'function') {
      stateClient.off(RoomStateEvent.Events, onRoomStateChanged)
    }
    stateClient = null
  })

  return {
    roomId,
    isPrivate,
    antiScreenshot,
    isMutualFriend,
    peer,
    memberCount,
    encrypted,
    loading,
    needsUpgrade,
    refresh
  }
}
