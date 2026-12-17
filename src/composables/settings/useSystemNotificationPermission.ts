import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useI18nGlobal } from '@/services/i18n'
import {
  canOpenSystemNotificationSettings,
  getSystemNotificationPermissionStatus,
  openSystemNotificationSettings,
  requestSystemNotificationPermission,
  type SystemNotificationPermissionStatus
} from '@/services/matrix/notifications/systemNotificationPermission'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('SystemNotificationPermission')

/**
 * 系统通知权限状态（C-12）。
 *
 * 权限只能从 Tauri 插件 API 读取真实状态，浏览器 `Notification.permission`
 * 在桌面端与系统实际授权不一致，因此统一收敛到这里。
 */
export const useSystemNotificationPermission = () => {
  const { t } = useI18nGlobal()
  const { showFeedback } = useActionFeedback()

  const permissionStatus = ref<SystemNotificationPermissionStatus>('unsupported')
  const canOpenSystemSettings = canOpenSystemNotificationSettings()
  const permissionStatusText = computed(() => {
    if (permissionStatus.value === 'granted') return t('setting.notification.desktop.permission_granted')
    if (permissionStatus.value === 'denied') return t('setting.notification.desktop.permission_denied')
    return t('setting.notification.desktop.permission_unsupported')
  })

  const refresh = async () => {
    permissionStatus.value = await getSystemNotificationPermissionStatus()
  }

  /** 请求权限并刷新状态；返回是否已授权。 */
  const request = async (): Promise<boolean> => {
    const granted = await requestSystemNotificationPermission()
    await refresh()
    return granted
  }

  const openSystemSettings = async () => {
    const opened = await openSystemNotificationSettings()
    if (!opened) {
      showFeedback(t('setting.notification.desktop.open_system_settings_failed'), 'warning')
    }
  }

  let disposed = false
  let unlistenSystemResumed: UnlistenFn | null = null

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void refresh()
    }
  }

  const handleSystemResumed = () => {
    void refresh()
  }

  onMounted(() => {
    void refresh()
    // 从系统设置返回时窗口重新获得焦点 / 页面重新可见，刷新一次以反映真实状态
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    // 移动端跳系统设置授权后切回，WebView 不一定派发 focus/visibilitychange，
    // 用 Tauri 的 system-resumed（移动端由 WindowEvent::Resumed 转发）兜底，避免要重启页面才刷新权限状态
    if (hasTauriRuntime()) {
      void listen('system-resumed', handleSystemResumed)
        .then((unlisten) => {
          if (disposed) {
            unlisten()
            return
          }
          unlistenSystemResumed = unlisten
        })
        .catch((error) => {
          logger.warn('[notification] Failed to listen system-resumed for permission refresh', error)
        })
    }
  })

  onUnmounted(() => {
    disposed = true
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    unlistenSystemResumed?.()
    unlistenSystemResumed = null
  })

  return { permissionStatus, canOpenSystemSettings, permissionStatusText, refresh, request, openSystemSettings }
}
