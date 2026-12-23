import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useWindowSessionReady } from '@/composables/common/useWindowSessionReady'
import { clearMobileLastChatRoom, rememberMobileLastChatRoom } from '@/mobile/platform/lastChatRoomStorage'
import router from '@/router'
import { sessionOrchestrator } from '@/services/matrix/auth/SessionOrchestrator'
import { useChatSession } from '@/shared/composables/useChatSession'
import { useChatStore } from '@/stores/domains/chat/chat'
import { createLogger } from '@/utils/Logger'

/** 冷启动深链等待初始 sync 就绪的超时 */
const ROUTE_SESSION_SYNC_TIMEOUT_MS = 10_000
/** sync 就绪后 Sliding Sync 房间列表仍可能异步投递，短暂重试次数与间隔 */
const ROUTE_SESSION_RETRY_COUNT = 4
const ROUTE_SESSION_RETRY_INTERVAL_MS = 500

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function useMobileChatRouteSession() {
  const logger = createLogger('MobileChatMain')
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()
  const chatStore = useChatStore()
  // 只取 switchSession（写当前会话 / 标已读 / 同步群成员）。
  // 不要在这里引 `useMessage()`：它会把矩阵客户端初始化链路拖进 setup，
  // 组件测试与首屏都因此变慢（实测单测从 1s 涨到 52s）。
  const { switchSession } = useChatSession()

  /**
   * 解析路由参数到房间号。
   *
   * 正常情况直接就是 roomId；历史推送/收藏里的旧深链带的是对端 uid（`@peer:server`），
   * 这时按 session.detailId/account 反查一次，避免旧链接 404 到空聊天页。
   */
  const resolveRoomId = (raw?: string): string | null => {
    const value = raw?.trim()
    if (!value) return null
    if (value.startsWith('!')) return value
    const matched = chatStore.sessionList.find((item) => item.detailId === value || item.account === value)
    return matched?.roomId ?? null
  }

  /** 仅保留最新一次路由选房流程，防止切房/卸载后旧的异步流程覆盖结果 */
  let routeOpenAttempt = 0

  /**
   * 打开路由指定的会话（深链 / 刷新 / 进程重建的唯一入口）。
   *
   * 此前移动端进会话完全靠列表页把 `currentSessionRoomId` 写进内存，路由参数形同虚设：
   * 刷新或系统回收后落在 `/mobile/chatRoom/chatMain`，房间丢了就是空白聊天页。
   *
   * 冷启动直达深链时（通知点击 / 外部链接），本窗口的 client 可能尚未恢复、初始 sync
   * 也未完成，此时直接查 `chatStore.getSession` 必然为空并误跳消息列表。必须先等待窗口
   * 会话就绪与 sync PREPARED 后再刷新列表，避免把「尚未同步」误判成「房间不存在」。
   */
  const openRoomFromRoute = async (raw?: string) => {
    const attempt = ++routeOpenAttempt
    if (!raw?.trim()) return

    const findRouteSession = () => {
      const roomId = resolveRoomId(raw)
      return roomId ? chatStore.getSession(roomId) : undefined
    }

    let session = findRouteSession()
    if (!session) {
      const readyState = await useWindowSessionReady().ensureSessionReady()
      if (attempt !== routeOpenAttempt) return
      if (readyState === 'ready') {
        await sessionOrchestrator.waitSyncPrepared(ROUTE_SESSION_SYNC_TIMEOUT_MS)
        if (attempt !== routeOpenAttempt) return
      }
      // 失败反馈统一交给会话列表的错误态（`getSessionList` 不 reject，错误落在 store 的
      // `loadError` 上；回落消息列表后按同一套分级文案展示），此处不再单独弹 toast。
      await chatStore.getSessionList(true)
      session = findRouteSession()
      for (let i = 0; readyState === 'ready' && !session && i < ROUTE_SESSION_RETRY_COUNT; i++) {
        await sleep(ROUTE_SESSION_RETRY_INTERVAL_MS)
        if (attempt !== routeOpenAttempt) return
        await chatStore.getSessionList(true)
        session = findRouteSession()
      }
    }
    if (attempt !== routeOpenAttempt) return
    if (!session) {
      const roomId = resolveRoomId(raw)
      logger.warn('route session not found, falling back to message list:', roomId ?? raw, raw)
      showFeedback(t('mobile_chat.room_unavailable'), 'warning')
      clearMobileLastChatRoom()
      await router.replace('/mobile/message')
      return
    }
    rememberMobileLastChatRoom(session.roomId)
    // 与列表点击同一套语义：写当前会话 + 标已读 + 同步群成员
    await switchSession(session)
  }

  /** 取消防路由选房流程（切房/卸载时令旧流程失效） */
  const cancelRouteOpen = () => {
    routeOpenAttempt += 1
  }

  return { resolveRoomId, openRoomFromRoute, cancelRouteOpen }
}
