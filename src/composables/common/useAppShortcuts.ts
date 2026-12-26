import { onMounted, onUnmounted } from 'vue'
import { resolveAppShortcut } from '@/composables/common/appShortcutKeys'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'
import router from '@/router'

export type { AppShortcutAction } from '@/composables/common/appShortcutKeys'
export { resolveAppShortcut } from '@/composables/common/appShortcutKeys'

/**
 * 桌面端全局应用快捷键（Mod+N / Mod+W）。
 * 与 `useSearchShortcut`（Mod+F）配合，在布局层挂载即生效；
 * 全窗口视图（设置页）内不劫持，避免与系统/窗口默认快捷键冲突。
 */
export function useAppShortcuts() {
  const handleKeydown = (event: KeyboardEvent) => {
    if (router.currentRoute.value.meta?.fullWindow) return
    const action = resolveAppShortcut(event)
    if (!action) return
    event.preventDefault()
    if (action === 'new-session') {
      useMitt.emit(MittEnum.OPEN_CREATE_DM)
    } else {
      useMitt.emit(MittEnum.CLOSE_CURRENT_SESSION)
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', handleKeydown)
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', handleKeydown)
  })
}
