#!/usr/bin/env node
/**
 * macOS 签名 / 公证校验与构建前预检（K-04）。
 *
 * ## 两种用法
 *
 * 构建前预检（校验凭据齐全度，不要求已有产物）：
 *   node scripts/verify-macos-signing.mjs --preflight
 *   MACOS_RELEASE_SIGNING=1 node scripts/verify-macos-signing.mjs --preflight
 *
 * 构建后校验（对 .app / .dmg 执行 codesign / spctl / stapler）：
 *   node scripts/verify-macos-signing.mjs [产物路径] [--expect adhoc|release]
 *
 * 默认本地自用构建走 ad-hoc 签名，预检只提示不阻断；
 * 设置 `MACOS_RELEASE_SIGNING=1`（或 `--expect release`）表示分发构建，缺少
 * Developer ID 证书或公证凭据时提前失败，避免把 ad-hoc 产物当发布包交付。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const hasFlag = (name) => argv.includes(name)

const readOption = (name, fallback) => {
  const index = argv.indexOf(name)
  if (index === -1) return fallback
  const value = argv[index + 1]
  return value && !value.startsWith('--') ? value : fallback
}

const positional = argv.filter((arg, index) => {
  if (arg.startsWith('--')) return false
  const prev = argv[index - 1]
  return prev !== '--expect'
})

const run = (cmd, cmdArgs, options = {}) => {
  const result = spawnSync(cmd, cmdArgs, { encoding: 'utf8', ...options })
  return {
    ok: result.status === 0,
    status: result.status,
    signal: result.signal ?? null,
    out: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    error: result.error
  }
}

const readConfigSigningIdentity = () => {
  const configPath = path.join(ROOT, 'src-tauri', 'tauri.macos.conf.json')
  if (!existsSync(configPath)) return undefined
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8'))
    return config?.bundle?.macOS?.signingIdentity
  } catch {
    return undefined
  }
}

function collectPreflightState(env = process.env) {
  const envIdentity = env.APPLE_SIGNING_IDENTITY
  const configIdentity = readConfigSigningIdentity()
  const effectiveIdentity = envIdentity || configIdentity || '-'
  const isAdhocIdentity = !effectiveIdentity || effectiveIdentity === '-'
  const appleIdAuth = Boolean(env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID)
  const apiKeyAuth = Boolean(env.APPLE_API_ISSUER && env.APPLE_API_KEY && env.APPLE_API_KEY_PATH)
  const hasNotarizationCreds = appleIdAuth || apiKeyAuth
  const hasImportedCertificate = Boolean(env.APPLE_CERTIFICATE && env.APPLE_CERTIFICATE_PASSWORD)
  const keychain = run('security', ['find-identity', '-v', '-p', 'codesigning'])
  const developerIdIdentities = keychain.out
    .split('\n')
    .filter((line) => /Developer ID Application/.test(line))
    .map((line) => line.trim())

  const problems = []
  const warnings = []

  if (isAdhocIdentity) {
    problems.push('未设置 APPLE_SIGNING_IDENTITY（且 config 仅 ad-hoc 占位 "-"），只能产出 ad-hoc 签名包')
  } else if (!/Developer ID Application/.test(effectiveIdentity)) {
    warnings.push(`APPLE_SIGNING_IDENTITY 不是 Developer ID Application 证书：${effectiveIdentity}`)
  }
  if (!developerIdIdentities.length && !hasImportedCertificate) {
    problems.push('钥匙串未找到 Developer ID Application 证书（security find-identity -v -p codesigning），且未提供 APPLE_CERTIFICATE')
  }
  if (!hasNotarizationCreds) {
    problems.push('未提供公证凭据：需要 APPLE_ID+APPLE_PASSWORD+APPLE_TEAM_ID 或 APPLE_API_ISSUER+APPLE_API_KEY+APPLE_API_KEY_PATH')
  }

  return {
    effectiveIdentity,
    isAdhocIdentity,
    notarizationAuth: appleIdAuth ? 'apple-id' : apiKeyAuth ? 'api-key' : 'none',
    hasImportedCertificate,
    developerIdIdentities,
    problems,
    warnings
  }
}

function runPreflight() {
  const state = collectPreflightState()
  const requireRelease = hasFlag('--preflight-release') || process.env.MACOS_RELEASE_SIGNING === '1'

  console.log('[verify:macos-signing] 构建前预检')
  console.log(`  签名身份：${state.isAdhocIdentity ? 'ad-hoc（本地自用）' : state.effectiveIdentity}`)
  console.log(`  公证凭据：${state.notarizationAuth === 'none' ? '无（将跳过 notarization）' : state.notarizationAuth}`)
  console.log(`  钥匙串 Developer ID 证书：${state.developerIdIdentities.length} 个${state.hasImportedCertificate ? '（含 APPLE_CERTIFICATE 导入）' : ''}`)

  for (const warning of state.warnings) console.warn(`  ⚠️  ${warning}`)
  for (const problem of state.problems) {
    console.log(`  ${requireRelease ? '❌' : 'ℹ️ '} ${problem}`)
  }

  if (!requireRelease) {
    console.log('  ℹ️  当前为本地构建模式：允许 ad-hoc + 跳过公证；分发前请按 docs/TJG-macOS-签名公证配置指南-2026-11-19.md 配置凭据并设置 MACOS_RELEASE_SIGNING=1。')
    return 0
  }

  if (state.problems.length > 0) {
    console.error('\n[verify:macos-signing] 分发构建预检失败：缺少签名 / 公证凭据，已阻止继续构建。')
    return 1
  }
  console.log('\n[verify:macos-signing] 分发构建预检通过。')
  return 0
}

function findLatestMatch(directory, predicate) {
  if (!existsSync(directory)) return null
  const matches = readdirSync(directory)
    .map((name) => path.join(directory, name))
    .filter((fullPath) => {
      try {
        return predicate(fullPath)
      } catch {
        return false
      }
    })
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return matches[0] ?? null
}

function locateArtifact() {
  if (positional[0]) return path.resolve(positional[0])

  const targetDir = path.join(ROOT, 'src-tauri', 'target')
  if (existsSync(targetDir)) {
    for (const profile of ['release', 'debug']) {
      const app = findLatestMatch(path.join(targetDir, 'aarch64-apple-darwin', profile, 'bundle', 'macos'), (p) => p.endsWith('.app'))
      if (app) return app
      const dmg = findLatestMatch(path.join(targetDir, 'aarch64-apple-darwin', profile, 'bundle', 'dmg'), (p) => p.endsWith('.dmg'))
      if (dmg) return dmg
      const genericApp = findLatestMatch(path.join(targetDir, profile, 'bundle', 'macos'), (p) => p.endsWith('.app'))
      if (genericApp) return genericApp
      const genericDmg = findLatestMatch(path.join(targetDir, profile, 'bundle', 'dmg'), (p) => p.endsWith('.dmg'))
      if (genericDmg) return genericDmg
    }
  }
  const installed = '/Applications/Tjg.app'
  return existsSync(installed) ? installed : null
}

function inspectApp(appPath) {
  const codesignDetail = run('codesign', ['-dv', '--verbose=4', appPath])
  if (codesignDetail.error) {
    return { ok: false, reason: `无法执行 codesign：${codesignDetail.error.message}` }
  }
  const verify = run('codesign', ['--verify', '--deep', '--strict', appPath])
  const authorities = [...codesignDetail.out.matchAll(/^Authority=(.+)$/gm)].map((match) => match[1].trim())
  const adhoc = /^Signature=adhoc$/m.test(codesignDetail.out) || authorities.length === 0
  const kind = adhoc ? 'adhoc' : authorities.some((authority) => /Developer ID Application/i.test(authority)) ? 'developer-id' : 'other'
  const spctl = run('spctl', ['-a', '-vvv', '-t', 'install', appPath])
  const sourceMatch = /^source=(.+)$/m.exec(spctl.out)
  const source = sourceMatch ? sourceMatch[1].trim() : null
  const rejected = /rejected/i.test(spctl.out)

  return {
    ok: true,
    codesignDetail: codesignDetail.out.trim(),
    codesignVerified: verify.ok,
    authorities,
    kind,
    spctlAccepted: spctl.ok && !rejected,
    spctlSource: source,
    spctlNotarized: Boolean(source && /Notarized/i.test(source))
  }
}

function inspectArtifact(targetPath, expect) {
  if (!existsSync(targetPath)) {
    console.error(`[verify:macos-signing] 产物不存在：${targetPath}`)
    return 1
  }
  if (process.platform !== 'darwin') {
    console.error('[verify:macos-signing] 仅支持在 macOS 上执行签名校验')
    return 1
  }

  let appPath = targetPath
  let mounted = false
  let mountPoint = null

  if (targetPath.endsWith('.dmg')) {
    mountPoint = mkdtempSync(path.join(os.tmpdir(), 'tjg-dmg-verify-'))
    const attach = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mountPoint, targetPath])
    if (!attach.ok) {
      rmSync(mountPoint, { recursive: true, force: true })
      console.error(`[verify:macos-signing] 无法挂载 DMG：${attach.out.trim() || attach.error?.message}`)
      return 1
    }
    mounted = true
    const appName = readdirSync(mountPoint).find((name) => name.endsWith('.app'))
    if (!appName) {
      run('hdiutil', ['detach', '-force', mountPoint])
      rmSync(mountPoint, { recursive: true, force: true })
      console.error(`[verify:macos-signing] DMG 内未找到 .app：${targetPath}`)
      return 1
    }
    appPath = path.join(mountPoint, appName)
  }

  let exitCode = 0
  try {
    const report = inspectApp(appPath)
    if (!report.ok) {
      console.error(`[verify:macos-signing] ${report.reason}`)
      return 1
    }

    const stapler = run('xcrun', ['stapler', 'validate', targetPath])
    const staplerValid = stapler.ok
    const notarized = report.spctlNotarized || staplerValid

    console.log(`[verify:macos-signing] 目标：${targetPath}`)
    console.log(`  签名类型：${report.kind}${report.kind === 'adhoc' ? '（本地自用，未公证）' : ''}`)
    for (const authority of report.authorities) console.log(`  Authority：${authority}`)
    console.log(`  codesign 校验：${report.codesignVerified ? '通过' : '失败'}`)
    console.log(`  Gatekeeper：${report.spctlAccepted ? `通过（source=${report.spctlSource ?? 'unknown'}）` : '未通过'}`)
    console.log(`  公证票据：${staplerValid ? '已 staple（stapler validate 通过）' : '无 / 未通过'}`)

    if (!report.codesignVerified) {
      console.error('  ❌ codesign --verify 失败')
      exitCode = 1
    }

    const effectiveExpect = expect ?? (process.env.MACOS_RELEASE_SIGNING === '1' ? 'release' : 'auto')
    if (effectiveExpect === 'release') {
      const releaseProblems = []
      if (report.kind !== 'developer-id') releaseProblems.push('签名不是 Developer ID Application')
      if (!report.codesignVerified) releaseProblems.push('codesign 校验失败')
      if (!notarized) releaseProblems.push('未公证（spctl 未显示 Notarized 且 stapler validate 未通过）')
      if (releaseProblems.length > 0) {
        console.error(`  ❌ 分发版校验未通过：${releaseProblems.join('；')}`)
        exitCode = 1
      } else {
        console.log('  ✅ 分发版签名与公证校验通过')
      }
    } else if (effectiveExpect === 'adhoc') {
      if (report.kind !== 'adhoc') {
        console.error(`  ❌ 期望 ad-hoc 签名，实际为 ${report.kind}`)
        exitCode = 1
      } else {
        console.log('  ✅ 本地 ad-hoc 签名校验通过')
      }
    } else {
      console.log('  ℹ️  未指定 --expect，仅报告结果；发布前请使用 --expect release 或 MACOS_RELEASE_SIGNING=1 复验。')
    }
  } finally {
    if (mounted && mountPoint) {
      run('hdiutil', ['detach', '-force', mountPoint])
      rmSync(mountPoint, { recursive: true, force: true })
    }
  }
  return exitCode
}

if (hasFlag('--preflight')) {
  process.exit(runPreflight())
} else {
  const targetPath = locateArtifact()
  if (!targetPath) {
    console.error('[verify:macos-signing] 未找到可校验的 .app / .dmg 产物，请传入路径或先执行 macOS 构建')
    process.exit(1)
  }
  process.exit(inspectArtifact(targetPath, readOption('--expect', undefined)))
}
