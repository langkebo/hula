import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { restoreRoomToNormal } from '@/services/matrix/privateChat/privateRoomRegistry'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('RestorePrivateRoom')

/**
 * 未配置私密密码时的恢复动作：用户显式选择把目标房间移出私密、作为普通会话打开。
 *
 * 桌面与移动端解锁弹窗共用，保证「清除服务端私密标记 + 本地投影 + 反馈」口径一致。
 */
export function useRestorePrivateRoom() {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()
  const restoring = ref(false)

  const restoreToNormal = async (roomId: string): Promise<boolean> => {
    if (!roomId || restoring.value) return false
    restoring.value = true
    try {
      await restoreRoomToNormal(roomId)
      showFeedback(t('home.secret_chat.restore_to_normal_success'), 'success')
      return true
    } catch (err) {
      logger.error('恢复私密会话为普通会话失败:', err)
      showFeedback(t('home.secret_chat.restore_to_normal_failed'), 'error')
      return false
    } finally {
      restoring.value = false
    }
  }

  return { restoring, restoreToNormal }
}
