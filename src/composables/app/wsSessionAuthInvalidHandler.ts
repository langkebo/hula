import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useMitt } from '@/composables/common/useMitt'
import { isDesktop } from '@/composables/usePlatform'
import { MittEnum } from '@/enums'
import { getSessionEventStrategy } from '@/platform/sessionEventStrategy'
import { isSessionLogoutInFlight } from '@/services/matrix/auth/sessionLogoutState'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('WsEventHandler')

/** 会话失效处理中的幂等标记：一次 401 风暴只触发一次登出流程。 */
let sessionAuthInvalidHandling = false

/**
 * 注册 REST 兜底：access token 被服务端吊销时，WS 的 TOKEN_EXPIRED 未必送达
 *（如重启后 sync 尚未建立），`runtimeFetch` 会在 401 M_UNKNOWN_TOKEN 时广播该事件。
 * 桌面端多窗口共用 App.vue，仅 home 窗口负责登出，避免重复清理。
 *
 * @param onLoggedOut 远程登录失效完成后的本地登出回调
 */
export const registerSessionAuthInvalidHandler = (onLoggedOut: () => void): void => {
  useMitt.on(MittEnum.SESSION_AUTH_INVALID, async (payload?: { accessToken?: string | null }) => {
    if (sessionAuthInvalidHandling) return
    if (isDesktop() && hasTauriRuntime() && WebviewWindow.getCurrent().label !== 'home') return
    // 用户主动登出期间（清 token → /logout → stopClient），旧 client 的在途请求必然带回 401。
    // 这是预期结果，不是「异地登录 / 会话被吊销」；丢弃以免二次 logout 并弹异地登录提醒。
    if (isSessionLogoutInFlight()) {
      logger.info('登出进行中，忽略 401 会话失效广播')
      return
    }
    sessionAuthInvalidHandling = true
    try {
      const { isLoginInFlight } = await import('@/shared/composables/useLoginFlow')
      // 登录换新 token 期间，旧会话遗留请求的 401 不能打断正在进行的新登录
      if (isLoginInFlight()) {
        logger.warn('登录进行中，忽略旧会话的 401 失效广播')
        return
      }

      const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
      const currentToken = matrixClientService.getAccessToken()
      // 请求 token 与当前会话不一致 → 旧账号/旧 token 的残留 401，不登出当前会话
      if (payload?.accessToken && currentToken && payload.accessToken !== currentToken) {
        logger.warn('忽略非当前会话 token 的 401 失效广播')
        return
      }

      const { sessionOrchestrator } = await import('@/services/matrix/auth/SessionOrchestrator')
      if (!(await sessionOrchestrator.hasAuthenticatedSession())) return
      const { useLoginFlow } = await import('@/shared/composables/useLoginFlow')
      const { logout } = useLoginFlow()
      await getSessionEventStrategy().handleRemoteLoginExpired({
        logout,
        onLoggedOut
      })
    } catch (error) {
      logger.error(`处理会话失效失败: ${error}`)
    } finally {
      sessionAuthInvalidHandling = false
    }
  })
}
