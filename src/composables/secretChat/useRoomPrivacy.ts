import { computed, type MaybeRef, onScopeDispose, ref, unref, watch } from 'vue'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'
import { matrixFriendService } from '@/services/matrix/friends/MatrixFriendService'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { isPrivateRoom, syncPrivateRoomProjection } from '@/services/matrix/privateChat/privateRoomRegistry'
import { matrixRoomActionFacade, matrixRoomReadFacade } from '@/services/matrix/room/RoomFacade'
import { findDmCounterpart, isDirectMessageRoom } from '@/services/matrix/room/roomTypeUtils'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('RoomPrivacy')

/**
 * 房间隐私状态统一读取入口（方案 P0-2 / P0-5）。
 *
 * 唯一事实源是服务端可见的房间状态 `com.hula.privacy.is_private`；
 * 本地投影缓存（`privateRoomRegistry`）仅作离线回退与历史房间的懒升级信号。
 * 任何 UI 门禁都只允许消费本 composable，禁止各自组合判定。
 */
export function useRoomPrivacy(roomIdSource: MaybeRef<string | null | undefined>) {
  const roomId = computed(() => unref(roomIdSource) ?? null)

  // 同步用本地投影播种，避免服务端状态拉取前私密房短暂显示为普通房间。
  const isPrivate = ref(isPrivateRoom(roomId.value))
  const antiScreenshot = ref(false)
  const isFriendDm = ref(false)
  const peer = ref<string | null>(null)
  const memberCount = ref(0)
  const encrypted = ref(false)
  const loading = ref(false)
  /** 历史 registry-only 私密房尚未在服务端确认：此状态禁止开启阅后即焚。 */
  const needsUpgrade = ref(false)

  let generation = 0
  let disposed = false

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
      isFriendDm.value = false
      peer.value = null
      memberCount.value = 0
      encrypted.value = false
      needsUpgrade.value = false
      return
    }

    const client = matrixClientService.getClient()
    const room = client?.getRoom(id)

    peer.value = findDmCounterpart(room, matrixClientService.getUserId()) ?? null
    memberCount.value = room?.getJoinedMemberCount?.() ?? 0
    // 先用本地登记表兜底（服务端状态尚未返回时不泄漏私密标记）
    const registryPrivate = isPrivateRoom(id)
    if (registryPrivate) isPrivate.value = true

    loading.value = true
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

      const direct = isDirectMessageRoom(client, id)
      let friend = false
      if (direct && peer.value) {
        try {
          friend = await matrixFriendService.isFriend(peer.value)
        } catch (err) {
          logger.warn(`好友关系无法确认，按非好友处理: ${peer.value} — ${err}`)
        }
      }
      if (current !== generation || disposed) return
      isFriendDm.value = direct && friend && peer.value !== null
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
  })

  return {
    roomId,
    isPrivate,
    antiScreenshot,
    isFriendDm,
    peer,
    memberCount,
    encrypted,
    loading,
    needsUpgrade,
    refresh
  }
}
