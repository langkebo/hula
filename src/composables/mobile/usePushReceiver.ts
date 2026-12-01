// src/composables/mobile/usePushReceiver.ts

import { isPermissionGranted, requestPermission as requestTauriPermission } from '@tauri-apps/plugin-notification'
import { getCurrentScope, onScopeDispose, ref } from 'vue'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'

export interface NotificationItem {
  id: string
  title: string
  body: string
  timestamp: number
  data?: Record<string, unknown>
}

export function usePushReceiver() {
  const notifications = ref<NotificationItem[]>([])
  const hasPermission = ref(false)

  isPermissionGranted()
    .then((granted) => {
      hasPermission.value = granted
    })
    .catch(() => {
      // F-2 修复：权限检查失败时静默降级为无权限，避免 unhandledrejection
      hasPermission.value = false
    })

  function receivePush(item: Omit<NotificationItem, 'timestamp'> & { timestamp?: number }) {
    notifications.value = [...notifications.value, { ...item, timestamp: item.timestamp || Date.now() }]
  }

  function removeNotification(id: string) {
    notifications.value = notifications.value.filter((n) => n.id !== id)
  }

  function clearAll() {
    notifications.value = []
  }

  async function requestPermission() {
    const result = await requestTauriPermission()
    hasPermission.value = result === 'granted'
    return result
  }

  // 焚毁消息清理完成后，按 eventId 剔除本组件持有的通知副本。
  // 系统通知中心已发布的通知无法撤回（平台限制），这里只清理应用内列表。
  const removeBurnListener = useMitt.on<{ eventIds: string[] }>(MittEnum.BURN_PURGED, (payload) => {
    const ids = new Set(payload?.eventIds ?? [])
    if (ids.size === 0) return
    notifications.value = notifications.value.filter((item) => {
      const eventId = String(item.data?.eventId ?? '')
      return !ids.has(eventId) && !ids.has(item.id)
    })
  })
  if (getCurrentScope()) onScopeDispose(removeBurnListener)

  return {
    notifications,
    hasPermission,
    receivePush,
    removeNotification,
    clearAll,
    requestPermission
  }
}
