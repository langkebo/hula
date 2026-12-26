import { isMac } from '@/utils/PlatformConstants'

export type AppShortcutAction = 'new-session' | 'close-session'

/**
 * 解析桌面端应用快捷键（I4）：
 * - Mod+N：新建会话（打开新建私聊弹窗）
 * - Mod+W：关闭当前会话（清空当前会话选中并回到消息首页）
 *
 * Mod 在 macOS 为 Cmd，其他平台为 Ctrl；带 Alt/Shift 的组合不拦截。
 * 独立导出便于单测，不依赖 DOM 事件绑定与路由。
 */
export function resolveAppShortcut(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  isMacPlatform: boolean = isMac()
): AppShortcutAction | null {
  if (event.altKey || event.shiftKey) return null
  const mod = isMacPlatform ? event.metaKey : event.ctrlKey
  if (!mod) return null
  const key = typeof event.key === 'string' ? event.key.toLowerCase() : ''
  if (key === 'n') return 'new-session'
  if (key === 'w') return 'close-session'
  return null
}
