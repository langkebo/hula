/**
 * Task15 测试夹具公共库（仅本地测试环境使用，不进入生产路径）。
 *
 * 提供：Matrix 本地 API / DB / CDP 辅助、临时管理员、状态文件读写、脱敏、
 * 清理目标筛选与 observed/blocked/not-run 证据模板。纯函数导出供单测覆盖。
 * 约束：任何函数都不得把 access token、账号口令、恢复密钥写入命令输出、状态文件或文档。
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export const REDACTED = '[REDACTED]'
export const DEFAULT_BASE = 'http://127.0.0.1:8008'
export const DEFAULT_SERVER_NAME = 'matrix.test'
export const DEFAULT_USER_A = '@r28v06791ym:matrix.test'
export const DEFAULT_USER_B = '@s04dmain4e77ec:matrix.test'
export const DEFAULT_STATE_FILE = '/tmp/task15-fixture-state.json'
export const STATE_VERSION = 1
/** 默认仅匹配 Task15 临时账号前缀（t15s0/t15p0x/t15oN），不触碰 @t15peer 等历史未知账号。 */
export const DEFAULT_TEMP_USER_PATTERN = '^@t15(?:s\\d|p\\d|o\\d)'
export const EVIDENCE_STATUSES = ['observed', 'blocked', 'not-run']

const SENSITIVE_KEY = /(token|password|passwd|secret|recovery.?key|private.?key|authorization|cookie|mfa)/i

const LEAK_PATTERNS = [
  { kind: 'bearer-token', regex: /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/i },
  { kind: 'matrix-access-token', regex: /\bsyt_[A-Za-z0-9_-]{8,}\b/ },
  { kind: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/ },
  {
    kind: 'key-value-secret',
    regex:
      /\b(?:access_token|refresh_token|password|recovery_key|recoveryKey|ADMIN_SHARED_SECRET)\b\s*[:=]\s*["']?(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{6,}/i
  },
  { kind: 'recovery-key', regex: /\b(?:[A-Z2-7]{4}-){5,}[A-Z2-7]{4}\b/ }
]

export function redactString(input) {
  if (typeof input !== 'string') return input
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsyt_[A-Za-z0-9_-]{8,}\b/g, 'syt_[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
    .replace(
      /\b(access_token|refresh_token|password|recovery_key|recoveryKey|ADMIN_SHARED_SECRET)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1$2[REDACTED]'
    )
}

export function redactValue(value) {
  if (Array.isArray(value)) return value.map(redactValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? REDACTED : redactValue(item)])
    )
  }
  if (typeof value === 'string') return redactString(value)
  return value
}

/** 扫描文本中的疑似密钥泄漏；只返回类型与行号，不回显密文。 */
export function findSensitiveLeaks(text) {
  const findings = []
  const lines = String(text ?? '').split('\n')
  lines.forEach((line, index) => {
    for (const { kind, regex } of LEAK_PATTERNS) {
      if (regex.test(line)) findings.push({ kind, line: index + 1 })
    }
  })
  return findings
}

export function resolveStatePath(env = process.env) {
  const raw = env.T15_STATE_FILE?.trim() || DEFAULT_STATE_FILE
  const resolved = path.resolve(raw)
  if (resolved === REPO_ROOT || resolved.startsWith(`${REPO_ROOT}${path.sep}`)) {
    throw new Error(`测试状态文件不得放在仓库内: ${resolved}`)
  }
  return resolved
}

export function createFixtureState({
  serverName = DEFAULT_SERVER_NAME,
  prefix = 'T15-S0',
  userA = DEFAULT_USER_A,
  userB = DEFAULT_USER_B,
  now = new Date()
} = {}) {
  const stamp = now.toISOString()
  return {
    version: STATE_VERSION,
    createdAt: stamp,
    updatedAt: stamp,
    serverName,
    prefix,
    accounts: { A: userA, B: userB },
    tempUsers: [],
    rooms: {}
  }
}

export function normalizeFixtureState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('状态文件格式非法：应为对象')
  if (raw.version !== STATE_VERSION) throw new Error(`状态文件版本不支持: ${raw.version}`)
  const accounts = raw.accounts ?? {}
  for (const key of ['A', 'B']) {
    if (typeof accounts[key] !== 'string' || !accounts[key].startsWith('@') || !accounts[key].includes(':')) {
      throw new Error(`状态文件账号字段非法: ${key}`)
    }
  }
  if (typeof raw.serverName !== 'string' || !raw.serverName) throw new Error('状态文件缺少 serverName')
  if (typeof raw.prefix !== 'string' || !raw.prefix) throw new Error('状态文件缺少 prefix')
  if (!Array.isArray(raw.tempUsers)) throw new Error('状态文件缺少 tempUsers 数组')
  const tempUsers = raw.tempUsers.map((entry) => {
    if (!entry || typeof entry.userId !== 'string' || !entry.userId.startsWith('@')) {
      throw new Error('状态文件 tempUsers 条目非法')
    }
    return { userId: entry.userId, role: typeof entry.role === 'string' ? entry.role : 'temp' }
  })
  if (!raw.rooms || typeof raw.rooms !== 'object' || Array.isArray(raw.rooms)) {
    throw new Error('状态文件缺少 rooms 映射')
  }
  const rooms = {}
  for (const [key, entry] of Object.entries(raw.rooms)) {
    if (!entry || typeof entry.roomId !== 'string' || !entry.roomId.startsWith('!')) {
      throw new Error(`状态文件房间条目非法: ${key}`)
    }
    rooms[key] = {
      roomId: entry.roomId,
      name: typeof entry.name === 'string' ? entry.name : '',
      kind: typeof entry.kind === 'string' ? entry.kind : 'room'
    }
  }
  return {
    version: STATE_VERSION,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    serverName: raw.serverName,
    prefix: raw.prefix,
    accounts: { A: accounts.A, B: accounts.B },
    tempUsers,
    rooms
  }
}

export function hasFixtureState(filePath) {
  return existsSync(filePath)
}

export function loadFixtureState(filePath) {
  if (!existsSync(filePath)) return null
  let parsed
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch (err) {
    throw new Error(`状态文件解析失败 ${filePath}: ${err.message}`)
  }
  return normalizeFixtureState(parsed)
}

export function saveFixtureState(filePath, state) {
  const normalized = normalizeFixtureState(state)
  normalized.updatedAt = new Date().toISOString()
  const serialized = `${JSON.stringify(normalized, null, 2)}\n`
  const leaks = findSensitiveLeaks(serialized)
  if (leaks.length > 0) {
    throw new Error(`状态文件包含疑似密钥字段，已拒绝写入: ${leaks.map((item) => item.kind).join(', ')}`)
  }
  writeFileSync(filePath, serialized, { encoding: 'utf8', mode: 0o600 })
  return normalized
}

export function removeFixtureState(filePath) {
  rmSync(filePath, { force: true })
}

export function isFixtureStateEmpty(state) {
  return state.tempUsers.length === 0 && Object.keys(state.rooms).length === 0
}

export function isTempUserId(userId, patternSource = DEFAULT_TEMP_USER_PATTERN) {
  try {
    return new RegExp(patternSource, 'i').test(String(userId ?? ''))
  } catch {
    return false
  }
}

function isUserId(value) {
  return typeof value === 'string' && /^@[^:\s]+:[^\s]+$/.test(value)
}

/** 分类并去重临时账号：保护账号永不进入清理列表，非临时前缀账号记录为 skipped。 */
export function selectCleanupUsers({ candidates = [], protectedUsers = [], userPattern = DEFAULT_TEMP_USER_PATTERN } = {}) {
  const protectedSet = new Set(protectedUsers.filter(Boolean))
  const users = []
  const seen = new Set()
  const skipped = []
  for (const candidate of candidates) {
    const userId = typeof candidate === 'string' ? candidate : candidate?.userId
    const source = typeof candidate === 'string' ? 'unknown' : (candidate?.source ?? 'unknown')
    if (!isUserId(userId)) {
      skipped.push({ kind: 'user', id: String(userId ?? ''), reason: 'invalid-user-id', source })
      continue
    }
    if (seen.has(userId)) continue
    seen.add(userId)
    if (protectedSet.has(userId)) {
      skipped.push({ kind: 'user', id: userId, reason: 'protected', source })
      continue
    }
    if (!isTempUserId(userId, userPattern)) {
      skipped.push({ kind: 'user', id: userId, reason: 'not-temp-user', source })
      continue
    }
    users.push({ userId, source })
  }
  return { users, skipped }
}

/** 去重并校验房间目标：仅允许 Matrix 房间 ID（`!` 前缀），受保护房间跳过。 */
export function selectCleanupRooms({ candidates = [], protectedRooms = [] } = {}) {
  const protectedSet = new Set(protectedRooms.filter(Boolean))
  const rooms = []
  const seen = new Set()
  const skipped = []
  for (const candidate of candidates) {
    const roomId = typeof candidate === 'string' ? candidate : candidate?.roomId
    const name = typeof candidate === 'string' ? '' : (candidate?.name ?? '')
    const source = typeof candidate === 'string' ? 'unknown' : (candidate?.source ?? 'unknown')
    if (typeof roomId !== 'string' || !roomId.startsWith('!')) {
      skipped.push({ kind: 'room', id: String(roomId ?? ''), reason: 'invalid-room-id', source })
      continue
    }
    if (seen.has(roomId)) continue
    seen.add(roomId)
    if (protectedSet.has(roomId)) {
      skipped.push({ kind: 'room', id: roomId, reason: 'protected', source })
      continue
    }
    rooms.push({ roomId, name, source })
  }
  return { rooms, skipped }
}

/** 解析 `--flag value`、`--flag=value`、布尔 `--apply` 与可重复参数。 */
export function parseCliArgs(argv, { repeatable = [], booleans = [] } = {}) {
  const repeat = new Set(repeatable)
  const bool = new Set(booleans)
  const flags = {}
  const lists = {}
  const positionals = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const key = eq > 0 ? arg.slice(2, eq) : arg.slice(2)
    let value = eq > 0 ? arg.slice(eq + 1) : undefined
    if (value === undefined) {
      const next = argv[i + 1]
      if (!bool.has(key) && next !== undefined && !next.startsWith('--')) {
        value = next
        i += 1
      } else {
        value = true
      }
    }
    if (repeat.has(key)) {
      lists[key] ??= []
      lists[key].push(String(value))
    } else {
      flags[key] = value
    }
  }
  return { flags, lists, positionals }
}

function normalizeEvidenceSteps(steps) {
  const list = Array.isArray(steps) ? steps : String(steps ?? '').split('\n')
  const normalized = list.map((item) => String(item ?? '').trim()).filter(Boolean)
  if (normalized.length === 0) throw new Error('证据记录缺少操作步骤')
  return normalized
}

export function normalizeEvidenceFields(fields = {}) {
  const id = String(fields.id ?? '').trim()
  const status = String(fields.status ?? '').trim()
  if (!id) throw new Error('证据记录缺少用例编号')
  if (!EVIDENCE_STATUSES.includes(status)) {
    throw new Error(`证据状态非法: ${status || '<空>'}（仅允许 ${EVIDENCE_STATUSES.join('/')}）`)
  }
  const precondition = String(fields.precondition ?? '').trim()
  const actual = String(fields.actual ?? '').trim()
  const evidence = String(fields.evidence ?? '').trim()
  if (!precondition) throw new Error('证据记录缺少前置条件')
  if (!actual) throw new Error('证据记录缺少实际结果')
  if (!evidence) throw new Error('证据记录缺少证据位置')
  return {
    id,
    title: String(fields.title ?? '').trim(),
    precondition,
    steps: normalizeEvidenceSteps(fields.steps),
    actual,
    evidence,
    status,
    unblock: String(fields.unblock ?? '').trim(),
    notes: String(fields.notes ?? '').trim()
  }
}

export function renderEvidenceRecord(fields) {
  const record = normalizeEvidenceFields(fields)
  const clean = (value) => redactString(value)
  const lines = [`### ${clean(record.id)}${record.title ? ` ${clean(record.title)}` : ''}`]
  lines.push(`- 前置条件：${clean(record.precondition)}`)
  lines.push('- 操作步骤：')
  record.steps.forEach((step, index) => lines.push(`  ${index + 1}. ${clean(step)}`))
  lines.push(`- 实际结果：${clean(record.actual)}`)
  lines.push(`- 证据位置（脱敏）：${clean(record.evidence)}`)
  lines.push(`- 状态：${record.status}`)
  if (record.status === 'blocked') {
    lines.push(`- 解阻条件：${record.unblock ? clean(record.unblock) : '<未填写>'}`)
  } else if (record.unblock) {
    lines.push(`- 解阻条件：${clean(record.unblock)}`)
  }
  if (record.notes) lines.push(`- 备注：${clean(record.notes)}`)
  return lines.join('\n')
}

export function renderEvidenceReport({ title, date, records = [] }) {
  const heading = String(title ?? '').trim()
  if (!heading) throw new Error('证据报告缺少标题')
  if (!Array.isArray(records) || records.length === 0) throw new Error('证据报告至少需要一条用例记录')
  const body = records.map((record) => renderEvidenceRecord(record)).join('\n\n')
  const markdown = [
    `# ${redactString(heading)}`,
    '',
    `> 日期：${redactString(String(date ?? '').trim() || new Date().toISOString().slice(0, 10))}`,
    '> 状态口径：observed（有证据）/ blocked（写明解阻条件）/ not-run（未执行）；未测项不记通过。',
    '> 报告由 `scripts/task15-evidence.mjs` 生成，字段内容已脱敏；默认不含账号口令、token、恢复密钥。',
    '',
    body,
    ''
  ].join('\n')
  const leaks = findSensitiveLeaks(markdown)
  if (leaks.length > 0) {
    throw new Error(`证据报告仍包含疑似密钥（${leaks.map((item) => item.kind).join(', ')}），已拒绝输出`)
  }
  return markdown
}

/** 检查报告中显式写出的状态值是否属于 observed/blocked/not-run（模板占位行跳过）。 */
export function findInvalidEvidenceStatuses(text) {
  const findings = []
  String(text ?? '')
    .split('\n')
    .forEach((line, index) => {
      const match = line.match(/^\s*[-*]\s*状态\s*[:：]\s*(.+?)\s*$/)
      if (!match) return
      const raw = match[1].replace(/[`*]/g, '').trim()
      if (raw.includes('|') || raw.includes('/')) return
      if (!EVIDENCE_STATUSES.includes(raw)) findings.push({ line: index + 1, value: raw })
    })
  return findings
}

export function renderEvidenceTemplate() {
  return [
    '### <用例编号> <标题>',
    '- 前置条件：<账号/房间/环境/数据前置>',
    '- 操作步骤：',
    '  1. <步骤 1>',
    '  2. <步骤 2>',
    '- 实际结果：<界面/接口/DB 的实际观察值，不含 token 与口令>',
    '- 证据位置（脱敏）：<截图路径 / 日志摘要 / 接口响应摘要>',
    '- 状态：observed | blocked | not-run',
    '- 解阻条件：<仅 blocked 必填：缺什么、谁来解阻>',
    ''
  ].join('\n')
}

export function createFixtureContext(env = process.env) {
  return {
    base: (env.T15_BASE ?? DEFAULT_BASE).replace(/\/$/, ''),
    cdpUrl: `http://${env.CDP_HOST ?? '127.0.0.1'}:${env.CDP_PORT ?? 9222}`,
    serverName: env.T15_SERVER_NAME ?? DEFAULT_SERVER_NAME,
    userA: env.T15_USER_A ?? DEFAULT_USER_A,
    userB: env.T15_USER_B ?? DEFAULT_USER_B,
    prefix: env.T15_PREFIX ?? 'T15-S0'
  }
}

export function pg(sql) {
  return execFileSync('docker', ['exec', '-i', 'synapse-app', 'sh', '-c', 'psql "$DATABASE_URL" -At'], {
    input: sql,
    encoding: 'utf8'
  }).trim()
}

function escapeSqlLiteral(value) {
  return String(value).replaceAll("'", "''")
}

function escapeLikePrefix(value) {
  return escapeSqlLiteral(String(value).replace(/[\\%_]/g, '\\$&'))
}

export async function matrixRequest(base, { method = 'GET', path: apiPath, token, body, headers = {} } = {}) {
  const res = await fetch(`${base}${apiPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    const err = new Error(`${method} ${apiPath} -> HTTP ${res.status} ${data?.errcode ?? ''} ${data?.error ?? ''}`)
    err.status = res.status
    err.data = data
    throw err
  }
  return data
}

async function cdpEvaluate(cdpUrl, expression) {
  const pages = await (await fetch(`${cdpUrl}/json/list`)).json()
  const page = pages.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
  if (!page) throw new Error('Android WebView CDP 无 page target')
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    let id = 0
    const pending = new Map()
    ws.addEventListener('open', () => {
      id += 1
      pending.set(id, { resolve, reject })
      ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true, userGesture: true }
        })
      )
    })
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      if (!msg.id || !pending.has(msg.id)) return
      const { resolve: done, reject: fail } = pending.get(msg.id)
      pending.delete(msg.id)
      ws.close()
      if (msg.result?.exceptionDetails) {
        fail(new Error(msg.result.exceptionDetails.exception?.description ?? 'CDP evaluate failed'))
      } else {
        done(msg.result?.result?.value)
      }
    })
    ws.addEventListener('error', () => reject(new Error('Android WebView CDP 连接失败')))
  })
}

async function tokenFromDb(base, userId) {
  const rows = pg(
    `select token from access_tokens where user_id='${escapeSqlLiteral(userId)}' and not is_revoked and token is not null order by last_used_ts desc nulls last, created_ts desc limit 12;`
  )
    .split('\n')
    .filter(Boolean)
  for (const token of rows) {
    try {
      const who = await matrixRequest(base, { path: '/_matrix/client/v3/account/whoami', token })
      if (who?.user_id === userId) return token
    } catch {
      // 尝试下一个历史会话
    }
  }
  return null
}

/** 优先从 Android WebView 内存读取账号会话 token，失败时回退本地 DB 中的有效会话；结果不落盘、不打印。 */
export async function resolveUserToken({ base, cdpUrl, userId }) {
  try {
    const result = await cdpEvaluate(
      cdpUrl,
      `(()=>{const a=window.__TJG_MATRIX_CLIENT_ACCESSOR__; const c=a?.getClient?.(); return {token:a?.getAccessToken?.() ?? c?.getAccessToken?.() ?? null, userId:c?.getUserId?.() ?? null};})()`
    )
    if (result?.token && result.userId === userId) return result.token
  } catch {
    // CDP 不可用时回退 DB 有效会话
  }
  const dbToken = await tokenFromDb(base, userId)
  if (dbToken) return dbToken
  throw new Error(`无法获取 ${userId} 的有效会话（Android 未登录且 DB 无有效 token）`)
}

function containerSecret(name) {
  return execFileSync('docker', ['exec', '-i', 'synapse-app', 'sh', '-c', `printenv ${name}`], {
    encoding: 'utf8'
  }).trim()
}

function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const clean = input.toUpperCase().replace(/=+$/, '')
  let bits = ''
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch)
    if (idx < 0) throw new Error('invalid base32 secret')
    bits += idx.toString(2).padStart(5, '0')
  }
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

function adminTotp() {
  const b32 = containerSecret('ADMIN_MFA_SHARED_SECRET')
  const key = base32Decode(b32)
  const counter = Math.floor(Date.now() / 1000 / 30)
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const digest = crypto.createHmac('sha1', key).update(buf).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000
  return String(code).padStart(6, '0')
}

async function adminRequest({ base, adminToken, method, path: apiPath, body }) {
  return matrixRequest(base, {
    method,
    path: apiPath,
    token: adminToken,
    body,
    headers: { 'x-admin-mfa-code': adminTotp() }
  })
}

/** 现场注册一次性管理员（默认 super_admin 角色以便清理历史临时管理员），返回内存 token，不落盘。 */
export async function createEphemeralAdmin({ base, namePrefix = 't15s0admin', role = 'super_admin' }) {
  const secret = containerSecret('ADMIN_SHARED_SECRET')
  if (!secret) throw new Error('ADMIN_SHARED_SECRET 为空')
  const { nonce } = await matrixRequest(base, { path: '/_synapse/admin/v1/register/nonce' })
  const username = `${namePrefix}${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
  const password = `${crypto.randomBytes(24).toString('base64url')}!Aa9`
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${nonce}\0${username}\0${password}\0admin\0\0\0\0${role}`)
    .digest('hex')
  const reg = await matrixRequest(base, {
    method: 'POST',
    path: '/_synapse/admin/v1/register',
    body: { nonce, username, password, admin: true, user_type: role, mac }
  })
  return { userId: reg.user_id, token: reg.access_token, username }
}

export async function deleteEphemeralAdmin({ base, admin }) {
  try {
    await adminRequest({
      base,
      adminToken: admin.token,
      method: 'DELETE',
      path: `/_synapse/admin/v1/users/${encodeURIComponent(admin.userId)}`
    })
    return true
  } catch (err) {
    if (err.status === 404) return true
    return false
  }
}

export async function loginAsUser({ base, adminToken, userId }) {
  const res = await adminRequest({
    base,
    adminToken,
    method: 'POST',
    path: `/_synapse/admin/v1/users/${encodeURIComponent(userId)}/login`,
    body: {}
  })
  return res.access_token
}

export async function registerTempUser({ base, namePrefix = 't15s0peer', password }) {
  const username = `${namePrefix}${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
  let lastError = ''
  for (let i = 0; i < 4; i += 1) {
    try {
      const res = await matrixRequest(base, {
        method: 'POST',
        path: '/_matrix/client/v3/register',
        body: { username, password, auth: { type: 'm.login.dummy' } }
      })
      if (res?.access_token) return { userId: res.user_id, token: res.access_token }
    } catch (err) {
      lastError = err.message
    }
    await new Promise((resolve) => setTimeout(resolve, 1200))
  }
  throw new Error(`注册一次性测试成员失败: ${redactString(lastError)}`)
}

export function discoverTempUsersFromDb(pattern = DEFAULT_TEMP_USER_PATTERN) {
  const raw = pg(
    `select coalesce(json_agg(user_id order by user_id), '[]'::json) from users where user_id ~ '${escapeSqlLiteral(pattern)}';`
  )
  return JSON.parse(raw || '[]')
}

export function discoverRoomsByPrefixFromDb(prefix) {
  if (!prefix) return []
  const raw = pg(
    `select coalesce(json_agg(json_build_object('roomId', room_id, 'name', coalesce(name, ''), 'creator', coalesce(creator, '')) order by created_ts), '[]'::json) from rooms where name like '${escapeLikePrefix(prefix)}%';`
  )
  return JSON.parse(raw || '[]')
}

export function discoverRoomsByCreatorsFromDb(userIds = []) {
  if (userIds.length === 0) return []
  const list = userIds.map((id) => `'${escapeSqlLiteral(id)}'`).join(',')
  const raw = pg(
    `select coalesce(json_agg(json_build_object('roomId', room_id, 'name', coalesce(name, ''), 'creator', coalesce(creator, '')) order by created_ts), '[]'::json) from rooms where creator in (${list});`
  )
  return JSON.parse(raw || '[]')
}

export function countExistingUsers(userIds = []) {
  if (userIds.length === 0) return 0
  const list = userIds.map((id) => `'${escapeSqlLiteral(id)}'`).join(',')
  return Number(pg(`select count(*) from users where user_id in (${list});`) || 0)
}

export function countExistingRooms(roomIds = []) {
  if (roomIds.length === 0) return 0
  const list = roomIds.map((id) => `'${escapeSqlLiteral(id)}'`).join(',')
  return Number(pg(`select count(*) from rooms where room_id in (${list});`) || 0)
}

/** 按清理计划执行：先删房间再删临时账号，最后自删临时管理员；404 视为已清理（幂等）。 */
export async function applyCleanupPlan({ base, plan, adminPrefix = 't15s0cleanup' }) {
  const result = {
    deletedRooms: [],
    alreadyGoneRooms: [],
    deletedUsers: [],
    alreadyGoneUsers: [],
    ephemeralAdminDeleted: null,
    failed: []
  }
  if (plan.rooms.length === 0 && plan.users.length === 0) return result
  const admin = await createEphemeralAdmin({ base, namePrefix: adminPrefix, role: 'super_admin' })
  try {
    for (const room of plan.rooms) {
      try {
        await adminRequest({
          base,
          adminToken: admin.token,
          method: 'DELETE',
          path: `/_synapse/admin/v1/rooms/${encodeURIComponent(room.roomId)}`
        })
        result.deletedRooms.push(room.roomId)
      } catch (err) {
        if (err.status === 404) result.alreadyGoneRooms.push(room.roomId)
        else
          result.failed.push({
            kind: 'room',
            id: room.roomId,
            status: err.status ?? null,
            detail: redactString(err.message)
          })
      }
    }
    for (const user of plan.users) {
      try {
        await adminRequest({
          base,
          adminToken: admin.token,
          method: 'DELETE',
          path: `/_synapse/admin/v1/users/${encodeURIComponent(user.userId)}`
        })
        result.deletedUsers.push(user.userId)
      } catch (err) {
        if (err.status === 404) result.alreadyGoneUsers.push(user.userId)
        else
          result.failed.push({
            kind: 'user',
            id: user.userId,
            status: err.status ?? null,
            detail: redactString(err.message)
          })
      }
    }
  } finally {
    result.ephemeralAdminDeleted = await deleteEphemeralAdmin({ base, admin })
    if (!result.ephemeralAdminDeleted) {
      result.failed.push({ kind: 'admin', id: admin.userId, status: null, detail: '临时管理员自删失败' })
    }
  }
  return result
}

/** 按清理结果从状态文件移除已清理条目；状态清空时删除状态文件。 */
export function pruneStateAfterCleanup(state, result) {
  const removedRooms = new Set([...result.deletedRooms, ...result.alreadyGoneRooms])
  const removedUsers = new Set([...result.deletedUsers, ...result.alreadyGoneUsers])
  const next = {
    ...state,
    tempUsers: state.tempUsers.filter((entry) => !removedUsers.has(entry.userId)),
    rooms: Object.fromEntries(Object.entries(state.rooms).filter(([, entry]) => !removedRooms.has(entry.roomId)))
  }
  return normalizeFixtureState(next)
}
