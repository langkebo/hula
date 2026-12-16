#!/usr/bin/env node
/**
 * 跨平台前端构建回归（K-06）。
 *
 * 本机依次以 `TAURI_ENV_PLATFORM=windows|linux|android|ios` 执行 Vite 生产构建，
 * 验证各平台前端入口均可产出；移动端（android / ios）额外执行 R2 产物审计，
 * 确认 admin / AI 路由与入口 chunk 零残留。
 *
 * 说明：Windows / Linux / Android / iOS 的原生安装包仍需各自宿主系统与工具链
 * （Windows 上打 msi/nsis、Linux 上打 deb/AppImage/rpm、Android SDK/NDK、Xcode），
 * 本脚本负责单机可验证的前端构建回归，不替代各平台宿主的原生打包回归。
 *
 * 用法：
 *   node scripts/check-platform-builds.mjs
 *   node scripts/check-platform-builds.mjs --platforms android,ios
 *   node scripts/check-platform-builds.mjs --keep
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditMobileBundle } from './audit-mobile-bundle.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SUPPORTED = ['windows', 'linux', 'android', 'ios']
const MOBILE = new Set(['android', 'ios'])

const argv = process.argv.slice(2)
const keep = argv.includes('--keep')
const platformsIndex = argv.indexOf('--platforms')
const platformsArg = platformsIndex >= 0 ? argv[platformsIndex + 1] : undefined
const platforms = (platformsArg ? platformsArg.split(',') : SUPPORTED).map((item) => item.trim()).filter(Boolean)

const invalid = platforms.filter((platform) => !SUPPORTED.includes(platform))
if (invalid.length > 0) {
  console.error(`[check:platform-builds] 不支持的平台：${invalid.join(', ')}（可选 ${SUPPORTED.join(' / ')}）`)
  process.exit(2)
}

const workRoot = mkdtempSync(path.join(os.tmpdir(), 'tjg-platform-builds-'))
const results = []

for (const platform of platforms) {
  const outDir = path.join(workRoot, platform)
  const startedAt = Date.now()
  const build = spawnSync('pnpm', ['exec', 'vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 10 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, TAURI_ENV_PLATFORM: platform }
  })
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  if (build.status !== 0) {
    const tail = `${build.stdout ?? ''}${build.stderr ?? ''}`.trim().split('\n').slice(-12).join('\n')
    results.push({ platform, ok: false, detail: `vite build 失败（exit=${build.status}）\n${tail}` })
    console.error(`❌ [${platform}] 前端构建失败（${seconds}s）`)
    continue
  }

  if (MOBILE.has(platform)) {
    const { violations } = auditMobileBundle(outDir)
    if (violations.length > 0) {
      results.push({ platform, ok: false, detail: `移动端产物审计发现 ${violations.length} 项残留` })
      console.error(`❌ [${platform}] 前端构建成功，但 R2 产物审计失败：${violations.length} 项残留`)
      for (const violation of violations.slice(0, 10)) {
        console.error(`   - [${violation.rule}] ${violation.file} ${violation.detail}`)
      }
      continue
    }
    results.push({ platform, ok: true, detail: '前端构建成功；移动端 R2 产物审计 0 残留' })
    console.log(`✅ [${platform}] 前端构建成功，R2 产物审计通过（${seconds}s）`)
  } else {
    results.push({ platform, ok: true, detail: '前端构建成功' })
    console.log(`✅ [${platform}] 前端构建成功（${seconds}s）`)
  }
}

if (!keep) rmSync(workRoot, { recursive: true, force: true })

const failed = results.filter((result) => !result.ok)
console.log(`\n[check:platform-builds] ${results.length - failed.length}/${results.length} 平台通过${keep ? `（产物保留于 ${workRoot}）` : ''}`)
if (failed.length > 0) {
  for (const result of failed) console.error(`\n❌ ${result.platform}: ${result.detail}`)
  process.exit(1)
}
