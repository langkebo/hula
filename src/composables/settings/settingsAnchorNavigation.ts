import { nextTick } from 'vue'

export const SETTINGS_ANCHOR_HIGHLIGHT_CLASS = 'settings-anchor-highlight'
/** 锚点高亮保留时长（见 UI 优化方案 §5.4） */
export const SETTINGS_ANCHOR_HIGHLIGHT_MS = 2000
/** 等待页签异步组件挂载并定位锚点的最长时长（D-11） */
export const SETTINGS_ANCHOR_WAIT_TIMEOUT_MS = 1000
/** 轮询查询锚点的间隔（D-11） */
export const SETTINGS_ANCHOR_POLL_INTERVAL_MS = 50

export interface LocateSettingsAnchorOptions {
  timeoutMs?: number
  intervalMs?: number
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function queryAnchor(anchorId: string): HTMLElement | null {
  // anchorId 来自静态注册表，不含引号等需要转义的字符
  return document.querySelector<HTMLElement>(`[data-settings-anchor="${anchorId}"]`)
}

/**
 * 滚动到设置页二级锚点并短暂高亮。
 *
 * @returns 锚点是否存在；不存在时调用方应降级为仅切换页签
 */
export function scrollToSettingsAnchor(anchorId: string): boolean {
  const target = queryAnchor(anchorId)
  if (!target) return false

  target.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  target.classList.add(SETTINGS_ANCHOR_HIGHLIGHT_CLASS)
  window.setTimeout(() => {
    target.classList.remove(SETTINGS_ANCHOR_HIGHLIGHT_CLASS)
  }, SETTINGS_ANCHOR_HIGHLIGHT_MS)
  return true
}

/**
 * 等待页签异步组件挂载后再定位锚点：在有界超时内轮询查询，找到即滚动高亮。
 *
 * 异步组件挂载、路由 query 同步与数据加载的完成时机都不确定，固定查询两次会误判；
 * 因此改为按固定间隔轮询直到超时，避免误判后放弃定位（D-11）。
 */
export async function locateSettingsAnchor(
  anchorId: string,
  options: LocateSettingsAnchorOptions = {}
): Promise<boolean> {
  const timeoutMs = Math.max(0, options.timeoutMs ?? SETTINGS_ANCHOR_WAIT_TIMEOUT_MS)
  const intervalMs = Math.max(1, options.intervalMs ?? SETTINGS_ANCHOR_POLL_INTERVAL_MS)
  const deadline = Date.now() + timeoutMs

  for (;;) {
    if (scrollToSettingsAnchor(anchorId)) return true
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, Math.min(intervalMs, remaining))
    })
    await nextTick()
  }
}
