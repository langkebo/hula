/**
 * SVG sprite symbol 完整性守护。
 *
 * 项目图标由 `public/icon.js` 注入 SVG symbol 精灵，组件用
 * `<svg><use href="#id" /></svg>` 引用；若 symbol 不存在，`<use>` 不会渲染任何内容，
 * 图标会静默空白（2026-12-20 定位到聊天输入区位置共享 / 上传文件按钮不可见）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '..', '..')
const spriteSource = readFileSync(resolve(repoRoot, 'public/icon.js'), 'utf8')
const definedSymbols = new Set(
  [...spriteSource.matchAll(/<symbol\b[^>]*\bid=["']([^"']+)["']/g)].map((match) => match[1])
)

const SOURCE_EXTENSIONS = new Set(['.vue', '.ts', '.tsx', '.html'])

function collectSourceFiles(dir: string, result: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry)
    const stat = statSync(fullPath)
    if (stat.isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules' || entry === 'dist') continue
      collectSourceFiles(fullPath, result)
      continue
    }
    if (!SOURCE_EXTENSIONS.has(entry.slice(entry.lastIndexOf('.')))) continue
    if (entry.endsWith('.test.ts') || entry.endsWith('.spec.ts')) continue
    result.push(fullPath)
  }
  return result
}

const sourceFiles = [...collectSourceFiles(resolve(repoRoot, 'src')), resolve(repoRoot, 'index.html')]

const missingReferences = new Map<string, Set<string>>()

function recordMissing(symbolId: string, filePath: string): void {
  if (definedSymbols.has(symbolId)) return
  const existing = missingReferences.get(symbolId) ?? new Set<string>()
  existing.add(relative(repoRoot, filePath))
  missingReferences.set(symbolId, existing)
}

for (const filePath of sourceFiles) {
  const content = readFileSync(filePath, 'utf8')
  for (const useTag of content.matchAll(/<use\b[^>]*>/g)) {
    for (const literal of useTag[0].matchAll(/['"]#([A-Za-z][\w-]*)['"]/g)) {
      recordMissing(literal[1], filePath)
    }
  }
}

/**
 * 动态 `<use :href="`#${item.icon}`" />` 的数据源无法静态知晓，
 * 这里对确认会喂给 sprite `<use>` 的图标配置做显式扫描。
 */
const DYNAMIC_ICON_SOURCES = [
  'src/components/friend/composables/useFriendContextMenu.ts',
  'src/composables/chat/useMessage.ts',
  'src/composables/chat/contextMessageMenus.ts',
  'src/composables/chat/useMsgInput.ts',
  'src/components/rightBox/renderMessage/MessageActionBar.vue',
  'src/components/rightBox/renderMessage/MessageActionMenu.vue',
  'src/mobile/layout/tabBar/navItems.ts',
  'src/views/trendradar/TrendRadarView.vue'
]

for (const relativePath of DYNAMIC_ICON_SOURCES) {
  const filePath = resolve(repoRoot, relativePath)
  const content = readFileSync(filePath, 'utf8')
  for (const literal of content.matchAll(/\b(?:icon|iconAction|actionIcon)\s*:\s*['"]([A-Za-z][\w-]*)['"]/g)) {
    recordMissing(literal[1], filePath)
  }
}

/** 消息操作菜单通过 ACTION_ICON 映射表给 `<use>` 提供 icon id。 */
const ACTION_ICON_MAP_SOURCES = ['src/components/rightBox/renderMessage/MessageActionMenu.vue']

for (const relativePath of ACTION_ICON_MAP_SOURCES) {
  const filePath = resolve(repoRoot, relativePath)
  const content = readFileSync(filePath, 'utf8')
  const mapBlock = content.match(/const ACTION_ICON\b[^=]*=\s*\{([\s\S]*?)\}/)
  if (!mapBlock) continue
  for (const literal of mapBlock[1].matchAll(/:\s*['"]([A-Za-z][\w-]*)['"]/g)) {
    recordMissing(literal[1], filePath)
  }
}

describe('SVG sprite symbol 完整性', () => {
  it('public/icon.js 的 symbol id 唯一', () => {
    const allIds = [...spriteSource.matchAll(/<symbol\b[^>]*\bid=["']([^"']+)["']/g)].map((match) => match[1])
    const duplicates = allIds.filter((id, index) => allIds.indexOf(id) !== index)
    expect(duplicates).toEqual([])
  })

  it('所有 <use> 引用的 symbol 都已在 public/icon.js 定义', () => {
    const report = [...missingReferences.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, files]) => `#${id}: ${[...files].sort().join(', ')}`)

    expect(report).toEqual([])
  })
})
