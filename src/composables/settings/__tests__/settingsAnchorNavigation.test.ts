import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  locateSettingsAnchor,
  SETTINGS_ANCHOR_HIGHLIGHT_CLASS,
  SETTINGS_ANCHOR_HIGHLIGHT_MS,
  SETTINGS_ANCHOR_WAIT_TIMEOUT_MS,
  scrollToSettingsAnchor
} from '../settingsAnchorNavigation'

function stubReducedMotion(reducedMotion: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    }))
  )
}

function mountAnchor(anchorId: string) {
  const anchor = document.createElement('div')
  anchor.dataset.settingsAnchor = anchorId
  const scrollIntoView = vi.fn()
  anchor.scrollIntoView = scrollIntoView
  document.body.appendChild(anchor)
  return { anchor, scrollIntoView }
}

describe('settingsAnchorNavigation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('常规模式使用平滑滚动并保留 2s 高亮', () => {
    stubReducedMotion(false)
    const { anchor, scrollIntoView } = mountAnchor('appearance-theme')

    expect(scrollToSettingsAnchor('appearance-theme')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })
    expect(anchor.classList.contains(SETTINGS_ANCHOR_HIGHLIGHT_CLASS)).toBe(true)

    vi.advanceTimersByTime(SETTINGS_ANCHOR_HIGHLIGHT_MS)
    expect(anchor.classList.contains(SETTINGS_ANCHOR_HIGHLIGHT_CLASS)).toBe(false)
  })

  it('reduced motion 下退化为即时滚动', () => {
    stubReducedMotion(true)
    const { scrollIntoView } = mountAnchor('appearance-theme')

    expect(scrollToSettingsAnchor('appearance-theme')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' })
  })

  it('锚点不存在时返回 false 且不抛错', async () => {
    stubReducedMotion(false)

    expect(scrollToSettingsAnchor('missing-anchor')).toBe(false)
    const pending = locateSettingsAnchor('missing-anchor', { timeoutMs: 100, intervalMs: 20 })
    await vi.advanceTimersByTimeAsync(100)
    await expect(pending).resolves.toBe(false)
  })

  it('锚点在异步挂载后才出现时轮询等待并成功定位', async () => {
    stubReducedMotion(false)

    const pending = locateSettingsAnchor('notifications-desktop', { timeoutMs: 200, intervalMs: 20 })
    await vi.advanceTimersByTimeAsync(40)
    const { anchor, scrollIntoView } = mountAnchor('notifications-desktop')

    await vi.advanceTimersByTimeAsync(20)
    await expect(pending).resolves.toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })
    expect(anchor.classList.contains(SETTINGS_ANCHOR_HIGHLIGHT_CLASS)).toBe(true)

    vi.advanceTimersByTime(SETTINGS_ANCHOR_HIGHLIGHT_MS)
    expect(anchor.classList.contains(SETTINGS_ANCHOR_HIGHLIGHT_CLASS)).toBe(false)
  })

  it('默认超时时间内锚点仍未出现则返回 false', async () => {
    stubReducedMotion(false)

    const pending = locateSettingsAnchor('missing-anchor')
    await vi.advanceTimersByTimeAsync(SETTINGS_ANCHOR_WAIT_TIMEOUT_MS)
    await expect(pending).resolves.toBe(false)
  })
})
