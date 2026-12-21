/**
 * 构建期环境变量暴露守护：Vite 默认只把 VITE_ 前缀的变量注入 import.meta.env。
 *
 * 2026-12-20 定位实测踩坑：`import.meta.env.TAURI_ENV_PLATFORM` 在 `pnpm tauri build`
 * 产物里被常量折叠成 undefined，导致 macOS 桌面端 `isMacDesktopNativeGeolocation()`
 * 恒为 false，位置请求回落到 WKWebView 的 `navigator.geolocation` 并瞬间 PERMISSION_DENIED。
 * Tauri CLI 会把 TAURI_ENV_PLATFORM 注入构建进程环境，必须在 envPrefix 中放行。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '..', '..')
const read = (relative: string) => readFileSync(resolve(repoRoot, relative), 'utf8')

describe('Vite envPrefix 暴露 TAURI_ENV_PLATFORM', () => {
  it('baseConfig.envPrefix 包含 TAURI_ENV_', () => {
    const baseConfig = read('build/config/vite.config.base.ts')

    expect(baseConfig).toMatch(/envPrefix:\s*\[\s*'VITE_'\s*,\s*'TAURI_ENV_'\s*\]/)
  })
})
