#!/usr/bin/env node
/**
 * Task15 脱敏证据报告工具（仅本地使用）。
 *
 * 模板字段：用例编号、前置条件、操作步骤、实际结果、证据位置（脱敏）、状态（observed/blocked/not-run）。
 * 能力：
 * - `--template`：输出统一记录模板；
 * - `--check <file.md>`：检查报告是否含疑似 token/口令/恢复密钥，以及状态值是否合法；
 * - `--input <cases.json> [--out <report.md>] [--title ...] [--date ...]`：渲染脱敏报告（字段自动脱敏，泄漏则拒绝输出）。
 *
 * 运行示例：
 *   node scripts/task15-evidence.mjs --template
 *   node scripts/task15-evidence.mjs --check docs/testing/Task15-双端验收执行记录-2026-12-22.md
 *   node scripts/task15-evidence.mjs --input /tmp/cases.json --out /tmp/report.md --title "T15 回归报告"
 */
import { readFileSync, writeFileSync } from 'node:fs'
import {
  findInvalidEvidenceStatuses,
  findSensitiveLeaks,
  parseCliArgs,
  redactValue,
  renderEvidenceReport,
  renderEvidenceTemplate
} from './lib/task15-fixture.mjs'

const USAGE = `用法:
  node scripts/task15-evidence.mjs --template
  node scripts/task15-evidence.mjs --check <file.md> [--check <file2.md>]
  node scripts/task15-evidence.mjs --input <cases.json> [--out <report.md>] [--title <标题>] [--date <YYYY-MM-DD>]

选项:
  --template  输出 observed/blocked/not-run 统一模板
  --check     扫描报告疑似密钥泄漏与非法状态值（不回显密文）
  --input     JSON 用例文件：数组或 { title, date, records: [...] }
  --out       输出 Markdown 路径（缺省打印到 stdout）
  --title     报告标题（缺省取输入 JSON 的 title 或“Task15 脱敏证据摘要”）
  --date      报告日期（缺省取输入 JSON 的 date 或当天）`

function runCheck(files) {
  if (files.length === 0) throw new Error('--check 需要至少一个文件路径')
  const results = []
  let ok = true
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const leaks = findSensitiveLeaks(text)
    const invalidStatuses = findInvalidEvidenceStatuses(text)
    if (leaks.length > 0) ok = false
    results.push({ file, ok: leaks.length === 0 && invalidStatuses.length === 0, leaks, invalidStatuses })
  }
  console.log(JSON.stringify(redactValue({ ok, checked: files.length, results }), null, 2))
  if (!ok) process.exitCode = 1
}

function runRender(flags, inputPath) {
  const raw = JSON.parse(readFileSync(inputPath, 'utf8'))
  const payload = Array.isArray(raw) ? { records: raw } : raw
  const title = typeof flags.title === 'string' ? flags.title : (payload.title ?? 'Task15 脱敏证据摘要')
  const date = typeof flags.date === 'string' ? flags.date : payload.date
  const markdown = renderEvidenceReport({ title, date, records: payload.records ?? [] })
  if (typeof flags.out === 'string') {
    writeFileSync(flags.out, markdown, 'utf8')
    console.log(JSON.stringify({ ok: true, out: flags.out, records: (payload.records ?? []).length }, null, 2))
  } else {
    process.stdout.write(markdown)
  }
}

function main() {
  const { flags, lists, positionals } = parseCliArgs(process.argv.slice(2), {
    repeatable: ['check'],
    booleans: ['template', 'help']
  })
  if (flags.help || flags.h) {
    console.log(USAGE)
    return
  }
  if (flags.template) {
    process.stdout.write(renderEvidenceTemplate())
    return
  }
  if (lists.check?.length) {
    runCheck(lists.check)
    return
  }
  if (typeof flags.input === 'string') {
    runRender(flags, flags.input)
    return
  }
  if (positionals[0] === 'check') {
    runCheck(positionals.slice(1))
    return
  }
  console.log(USAGE)
}

main()
