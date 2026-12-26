import { describe, expect, it } from 'vitest'
import { resolveAppShortcut } from '@/composables/common/appShortcutKeys'

function keyEvent(
  overrides: Partial<KeyboardEvent> = {}
): Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> {
  return {
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides
  }
}

describe('resolveAppShortcut', () => {
  it('macOS 下 Cmd+N 映射为新建会话', () => {
    expect(resolveAppShortcut(keyEvent({ key: 'n', metaKey: true }), true)).toBe('new-session')
  })

  it('macOS 下 Ctrl+N 不触发（Mod 为 Cmd）', () => {
    expect(resolveAppShortcut(keyEvent({ key: 'n', ctrlKey: true }), true)).toBeNull()
  })

  it('Windows/Linux 下 Ctrl+N 映射为新建会话', () => {
    expect(resolveAppShortcut(keyEvent({ key: 'N', ctrlKey: true }), false)).toBe('new-session')
  })

  it('Mod+W 映射为关闭当前会话', () => {
    expect(resolveAppShortcut(keyEvent({ key: 'w', metaKey: true }), true)).toBe('close-session')
    expect(resolveAppShortcut(keyEvent({ key: 'W', ctrlKey: true }), false)).toBe('close-session')
  })

  it('带 Shift/Alt 的组合不拦截', () => {
    expect(resolveAppShortcut(keyEvent({ key: 'n', metaKey: true, shiftKey: true }), true)).toBeNull()
    expect(resolveAppShortcut(keyEvent({ key: 'w', ctrlKey: true, altKey: true }), false)).toBeNull()
  })

  it('非快捷键按键返回 null', () => {
    expect(resolveAppShortcut(keyEvent({ key: 'f', metaKey: true }), true)).toBeNull()
    expect(resolveAppShortcut(keyEvent({ key: 'n' }), true)).toBeNull()
  })
})
