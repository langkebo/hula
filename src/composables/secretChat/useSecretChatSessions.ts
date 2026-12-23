import { storeToRefs } from 'pinia'
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  isPrivateRoom,
  loadPrivateRoomRegistry,
  restoreRoomToNormal
} from '@/services/matrix/privateChat/privateRoomRegistry'
import { type SessionItem, useSessionStore } from '@/stores/domains/chat/chat/session'
import { useSecretChatSession } from '@/stores/domains/settings/secretChatSession'
import { createLogger } from '@/utils/Logger'
import { usePrivateRoomEncryption } from './usePrivateRoomEncryption'

const logger = createLogger('SecretChatSessions')

/**
 * 私密会话列表视图模型（桌面 `SecretChatPage` 与移动端 `secretChat/SecretChatPage` 共用）。
 *
 * 之所以单独抽出来：两端此前各写了一份「锁定态清空 + isPrivateRoom 过滤 + 加密状态批量刷新」，
 * 规则调整要改两处，已经出现漂移风险。事实源是服务端房间状态 `com.hula.privacy`，
 * `privateRoomRegistry` 只做本地投影；本 composable 只做视图层聚合，不新增协议/存储实现。
 */
export const useSecretChatSessions = () => {
  const { t } = useI18n()
  const sessionStore = useSessionStore()
  const { sessionList } = storeToRefs(sessionStore)

  /**
   * 解锁态取自单例的响应式 computed（`isUnlocked`），不用事件：
   * 自动锁 / 重启 / 其它窗口上锁都能立刻反映到锁定态。
   */
  const { isUnlocked } = useSecretChatSession()
  const locked = computed(() => !isUnlocked.value)

  const hiddenSessions = computed(() => {
    // 锁定态一律返回空数组：即使模板被改坏，也不可能把会话名泄漏出去
    if (locked.value) return []
    // 数据源是房间级私密投影（不再依赖 session.hide —— 那只代表展示态）
    return sessionList.value.filter((session: SessionItem) => isPrivateRoom(session.roomId))
  })

  const { refresh: refreshEncryption, isEncrypted } = usePrivateRoomEncryption()

  /** 列表变化时批量刷新加密状态；锁定态列表为空，快照随之清空。 */
  watch(
    // map() 每次求值都返回新数组，直接 watch 会因引用变化在无关更新时重复整批查询；
    // 用 join 后的字符串做稳定 key，只有房间集合真正变化才触发。
    () => hiddenSessions.value.map((session: SessionItem) => session.roomId).join('\n'),
    () => {
      void refreshEncryption(hiddenSessions.value.map((session: SessionItem) => session.roomId))
    },
    { immediate: true }
  )

  /** 行内容的无障碍描述（含未读）。文案走 i18n，避免模板里堆中文。 */
  const sessionAriaLabel = (session: SessionItem) =>
    session.unreadCount > 0
      ? `${session.name} ${t('home.secret_chat.unread_badge', { count: session.unreadCount })}`
      : session.name

  /**
   * 按服务端房间状态重建私密房间投影。
   *
   * 只在**已解锁**时执行：投影内容本身也算私密信息（哪些房间被标记），
   * 锁定态下不该去读取。
   */
  const refreshPrivateSessions = () => {
    void loadPrivateRoomRegistry()
  }

  /**
   * 移出私密：以服务端 `com.hula.privacy.is_private=false` 为权威，再清理本地投影。
   *
   * 只清本地投影会导致下次 `loadPrivateRoomRegistry()` 从服务端状态重建时重新变回私密，
   * 私密 DM 再次从普通会话列表消失（T15P-02）。
   *
   * 两端此前各写一份「调 unmarkRoomPrivate + 失败提示」，提示方式不同
   * （桌面 dialog / 移动 toast）由平台层决定，这里只返回是否成功。
   */
  const unmarkSession = async (roomId: string): Promise<boolean> => {
    try {
      await restoreRoomToNormal(roomId)
      return true
    } catch (err) {
      logger.warn(`移出私密失败: ${roomId} — ${err}`)
      return false
    }
  }

  // 原地解锁后要补一次投影重建：页面 onMounted 在锁定态会直接 return
  watch(isUnlocked, (value) => {
    if (value) refreshPrivateSessions()
  })

  return { locked, hiddenSessions, isEncrypted, sessionAriaLabel, refreshPrivateSessions, unmarkSession }
}
