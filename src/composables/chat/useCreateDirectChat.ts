import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { matrixFriendService } from '@/services/matrix/friends/MatrixFriendService'
import { markRoomPrivate } from '@/services/matrix/privateChat/privateRoomRegistry'
import { ensureRoomNormalForDirectChat } from '@/services/matrix/privateChat/roomPrivacyRestore'
import { matrixDirectMessageService } from '@/services/matrix/room/MatrixDirectMessageService'
import { loadDmPrivacyPreferences, resolveDmEncryption } from '@/services/matrix/user/dmPrivacyPreferences'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('CreateDirectChat')

export interface CreateDirectChatOptions {
  /** 创建前开关：勾选即为服务端可验证的私密房间（仅好友可用）。 */
  isPrivate?: boolean
  /** 对方是否为好友：只有好友才能创建带 com.hula.privacy 的私密房间。 */
  isFriend?: boolean
  /** 加密偏好；未传时按用户 DM 隐私偏好解析。 */
  encrypted?: boolean
}

/**
 * 统一建 DM 链路（桌面与移动端共用）。
 *
 * - 好友优先走服务端端点：服务端统一写 `m.room.encryption` / Megolm 轮换参数，
 *   私密房间还会合并写 `com.hula.privacy.is_private` 与 `history_visibility=invited`。
 * - 私密创建失败**不允许降级**：返回 null 并提示，避免产出「看起来私密」的房间。
 * - 普通 DM 在服务端不可用时按偏好回落客户端建聊（不涉及私密承诺）。
 */
export function useCreateDirectChat() {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()

  const createDirectChat = async (userId: string, options: CreateDirectChatOptions = {}): Promise<string | null> => {
    const isPrivate = options.isPrivate ?? false

    if (isPrivate) {
      if (!options.isFriend) {
        showFeedback(t('dm.create.private_requires_friend'), 'error')
        return null
      }
      const roomId = await matrixFriendService.createFriendDmRoom(userId, { isPrivate: true })
      if (!roomId) {
        // 私密承诺依赖服务端状态写入，失败必须显式失败，禁止回落成假私密房。
        showFeedback(t('dm.create.private_failed'), 'error')
        return null
      }
      try {
        await markRoomPrivate(roomId)
      } catch (err) {
        // registry 只是可重建的离线投影：投影失败不回滚已生效的服务端私密状态。
        logger.warn(`私密房间登记表投影失败，等待下次同步: ${roomId}`, err)
      }
      return roomId
    }

    if (options.isFriend) {
      const roomId = await matrixFriendService.createFriendDmRoom(userId, { isPrivate: false })
      if (roomId) {
        // 历史误标私密的好友 DM 会被服务端原样复用（不清理 is_private），
        // 普通发起私聊前先解除私密标记，避免落到密码门禁。
        await ensureRoomNormalForDirectChat(roomId)
        return roomId
      }
    }

    const shouldEncrypt = resolveDmEncryption(options.encrypted, loadDmPrivacyPreferences())
    const roomId = await matrixDirectMessageService.getOrCreateDmRoom(userId, shouldEncrypt)
    await ensureRoomNormalForDirectChat(roomId)
    return roomId
  }

  return { createDirectChat }
}
