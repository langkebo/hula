#!/usr/bin/env node
/**
 * 移动端 admin / AI 裁剪产物审计（K-06，R2 落地校验）。
 *
 * 静态门禁只检查 src/mobile/** 的 import；本脚本进一步校验：
 * 1. 源码层：src/mobile/** 不得 import 桌面 admin / AI 模块；
 * 2. 产物层：移动端生产构建目录中不得出现 admin / AI 路由定义、入口 chunk 或组件符号。
 *
 * 用法：
 *   node scripts/audit-mobile-bundle.mjs [distDir]
 *   node scripts/audit-mobile-bundle.mjs --dist dist
 *   node scripts/audit-mobile-bundle.mjs --source-only
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_DIR = path.join(ROOT, 'src', 'mobile')

const SOURCE_IMPORT_RULES = [
  {
    label: 'mobile-imports-admin-views',
    pattern: /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@\/views\/admin(?:\/|['"])/g
  },
  {
    label: 'mobile-imports-robot-plugin',
    pattern: /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@\/plugins\/robot(?:\/|['"])/g
  },
  {
    label: 'mobile-imports-matrix-ai',
    pattern: /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@\/services\/matrix\/ai(?:\/|['"])/g
  },
  {
    label: 'mobile-imports-siliconflow',
    pattern: /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@\/services\/siliconflow(?:\/|['"])/g
  },
  {
    label: 'mobile-imports-trendradar',
    pattern: /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@\/services\/trendradar(?:\/|['"])/g
  }
]

// 移动端故意保留的空替身 chunk（见 vite.config.ts 第 4 节移动端生产构建裁剪）
const ALLOWED_CHUNKS = [/^adminBridge-[A-Za-z0-9_-]+\.js$/, /^empty-locale-[A-Za-z0-9_-]+\.js$/]

const CHUNK_RULES = [
  { label: 'admin-chunk', pattern: /^admin(?:[-.][A-Za-z0-9_-]+)?\.[cm]?js$/ },
  { label: 'admin-view-chunk', pattern: /^Admin[A-Z][A-Za-z0-9_-]*\.[cm]?js$/ },
  { label: 'robot-chunk', pattern: /^[Rr]obot(?:[-.][A-Za-z0-9_-]+)?\.[cm]?js$/ },
  { label: 'trendradar-chunk', pattern: /^TrendRadar[A-Za-z0-9_-]*\.[cm]?js$/ },
  { label: 'siliconflow-chunk', pattern: /^[Ss]iliconFlow[A-Za-z0-9_-]*\.[cm]?js$/ }
]

const CONTENT_RULES = [
  { label: 'admin-route-path', pattern: /path:\s*["']\/admin(?:\/[^"']*)?["']/g },
  { label: 'robot-route-path', pattern: /path:\s*["']\/robot(?:\/[^"']*)?["']/g },
  { label: 'trendradar-route-path', pattern: /path:\s*["']\/trendradar(?:\/[^"']*)?["']/g },
  {
    label: 'admin-ai-route-name',
    pattern: /name:\s*["'](?:Admin[A-Za-z0-9]*|robot|trendradar)["']/g
  },
  {
    label: 'admin-view-symbol',
    pattern: /\bAdmin(?:Dashboard|Layout|Users|Rooms|Federation|Notices|Security|ServerConfig|Modules|AppServices)\b/g
  },
  { label: 'trendradar-view-symbol', pattern: /\bTrendRadarView\b/g },
  { label: 'ai-provider-symbol', pattern: /\buseAiProviderConfig\b/g },
  { label: 'siliconflow-service-symbol', pattern: /\bSiliconFlowService\b/g },
  {
    label: 'admin-ai-module-path',
    pattern:
      /(?:views\/admin|plugins\/robot|services\/matrix\/ai|services\/siliconflow|services\/trendradar)(?=["'\/])/g
  },
  {
    label: 'admin-subroute-literal',
    pattern:
      /["']admin\/(?:dashboard|users|registration-tokens|guests|rooms|spaces|federation|federation-monitor|notices|notifications|audit|security|moderation|server-config|account-policy|stat|telemetry|callbacks|saml|cas|maintenance|media|push|retention|background-updates|external-services|invite-policy|cleanup|server-logs)\b/g
  }
]

const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue'])

function walkFiles(dir, predicate) {
  if (!existsSync(dir)) return []
  const files = []
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile() && predicate(fullPath)) {
        files.push(fullPath)
      }
    }
  }
  return files
}

function snippetAround(content, index, length) {
  const start = Math.max(0, index - 60)
  const end = Math.min(content.length, index + length + 60)
  return content.slice(start, end).replace(/\s+/g, ' ').trim()
}

export function auditMobileSource(sourceDir = SOURCE_DIR) {
  const violations = []
  const files = walkFiles(sourceDir, (file) => SCAN_EXTENSIONS.has(path.extname(file)))
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    for (const rule of SOURCE_IMPORT_RULES) {
      rule.pattern.lastIndex = 0
      let match = rule.pattern.exec(content)
      while (match) {
        const line = content.slice(0, match.index).split('\n').length
        violations.push({
          rule: rule.label,
          file: path.relative(ROOT, file),
          detail: `L${line}: ${match[0].replace(/\s+/g, ' ').trim()}`
        })
        match = rule.pattern.exec(content)
      }
    }
  }
  return { files: files.length, violations }
}

export function auditMobileBundle(distDir, { skipSource = false } = {}) {
  const violations = []
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    violations.push({ rule: 'dist-missing', file: distDir, detail: '移动端构建产物目录不存在，请先执行移动端生产构建' })
    return { violations, source: null }
  }

  const source = skipSource ? null : auditMobileSource()
  if (source) violations.push(...source.violations)

  const allFiles = walkFiles(distDir, () => true)
  const jsFiles = allFiles.filter((file) => /\.(?:[cm]?js|html)$/.test(file))

  for (const file of allFiles) {
    const baseName = path.basename(file)
    if (!/\.(?:[cm]?js|css|html)$/.test(baseName)) continue
    if (ALLOWED_CHUNKS.some((pattern) => pattern.test(baseName))) continue
    for (const rule of CHUNK_RULES) {
      if (rule.pattern.test(baseName)) {
        violations.push({
          rule: rule.label,
          file: path.relative(distDir, file),
          detail: `禁止的入口 chunk：${baseName}`
        })
      }
    }
  }

  for (const file of jsFiles) {
    const content = readFileSync(file, 'utf8')
    for (const rule of CONTENT_RULES) {
      rule.pattern.lastIndex = 0
      let match = rule.pattern.exec(content)
      while (match) {
        violations.push({
          rule: rule.label,
          file: path.relative(distDir, file),
          detail: snippetAround(content, match.index, match[0].length)
        })
        match = rule.pattern.exec(content)
      }
    }
  }

  return { violations, source }
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectRun()) {
  const argv = process.argv.slice(2)
  const sourceOnly = argv.includes('--source-only')
  const distFlagIndex = argv.indexOf('--dist')
  const positional = argv.find((arg, index) => !arg.startsWith('--') && argv[index - 1] !== '--dist')
  const distDir = sourceOnly
    ? null
    : path.resolve(process.cwd(), distFlagIndex >= 0 ? (argv[distFlagIndex + 1] ?? 'dist') : (positional ?? 'dist'))

  if (sourceOnly) {
    const { files, violations } = auditMobileSource()
    console.log(`[audit:mobile-bundle] 源码层扫描 ${files} 个文件，违规 ${violations.length} 项`)
    for (const violation of violations) console.log(`  ❌ [${violation.rule}] ${violation.file} ${violation.detail}`)
    process.exit(violations.length === 0 ? 0 : 1)
  }

  const { violations, source } = auditMobileBundle(distDir)
  console.log(`[audit:mobile-bundle] 产物目录：${distDir}`)
  if (source) console.log(`  源码层扫描：${source.files} 个文件，违规 ${source.violations.length} 项`)
  if (violations.length === 0) {
    console.log('  ✅ 未发现 admin / AI 路由、入口 chunk 或组件符号残留')
    process.exit(0)
  }
  console.error(`  ❌ 发现 ${violations.length} 项 admin / AI 残留：`)
  for (const violation of violations) {
    console.error(`  - [${violation.rule}] ${violation.file}\n      ${violation.detail}`)
  }
  process.exit(1)
}
