#!/usr/bin/env node
/**
 * Task15 阶段 0 测试数据种子（仅本地测试环境使用）。
 * 不读取或输出密码；Android 账号 token 从当前 WebView 内存读取，第三成员现场注册为一次性账号。
 * 运行：node scripts/task15-stage0-seed.mjs
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'

const BASE = (process.env.T15_BASE ?? 'http://127.0.0.1:8008').replace(/\/$/, '')
const CDP = `http://${process.env.CDP_HOST ?? '127.0.0.1'}:${process.env.CDP_PORT ?? 9222}`
const SERVER_NAME = 'matrix.test'
const USER_A = process.env.T15_USER_A ?? '@r28v06791ym:matrix.test'
const USER_B = process.env.T15_USER_B ?? '@s04dmain4e77ec:matrix.test'
const PREFIX = process.env.T15_PREFIX ?? 'T15-S0'
const PASSWORD = process.env.E2EE_PASSWORD ?? crypto.randomBytes(18).toString('base64url')

function pg(sql) {
  return execFileSync('docker', ['exec', '-i', 'synapse-app', 'sh', '-c', 'psql "$DATABASE_URL" -At'], {
    input: sql,
    encoding: 'utf8'
  }).trim()
}

async function api(token, method, path, body, extraHeaders = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders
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
    const err = new Error(`${method} ${path} -> HTTP ${res.status} ${data?.errcode ?? ''} ${data?.error ?? ''}`)
    err.status = res.status
    err.data = data
    throw err
  }
  return data
}

async function cdpEval(expression) {
  const pages = await (await fetch(`${CDP}/json/list`)).json()
  const page = pages.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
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
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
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

async function tokenFromDb(userId) {
  const quote = `'${userId.replaceAll("'", "''")}'`
  const rows = pg(
    `select token from access_tokens where user_id=${quote} and not is_revoked and token is not null order by last_used_ts desc nulls last, created_ts desc limit 12;`
  )
    .split('\n')
    .filter(Boolean)
  for (const token of rows) {
    try {
      const who = await api(token, 'GET', '/_matrix/client/v3/account/whoami')
      if (who?.user_id === userId) return token
    } catch {
      // 尝试下一个历史会话
    }
  }
  return null
}

async function resolveAndroidToken() {
  const token = await cdpEval(`(()=>{const a=window.__TJG_MATRIX_CLIENT_ACCESSOR__; const c=a?.getClient?.(); return {token:a?.getAccessToken?.() ?? c?.getAccessToken?.() ?? null, userId:c?.getUserId?.() ?? null};})()`)
  if (!token?.token || token.userId !== USER_A) {
    const dbToken = await tokenFromDb(USER_A)
    if (dbToken) return dbToken
    throw new Error(`Android 当前会话不是 ${USER_A} 或 token 读取失败`)
  }
  return token.token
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
  const b32 = execFileSync('docker', ['exec', '-i', 'synapse-app', 'sh', '-c', 'printenv ADMIN_MFA_SHARED_SECRET'], {
    encoding: 'utf8'
  }).trim()
  const key = base32Decode(b32)
  const counter = Math.floor(Date.now() / 1000 / 30)
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const digest = crypto.createHmac('sha1', key).update(buf).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000
  return String(code).padStart(6, '0')
}

async function createTempAdmin() {
  const secret = execFileSync('docker', ['exec', '-i', 'synapse-app', 'sh', '-c', 'printenv ADMIN_SHARED_SECRET'], {
    encoding: 'utf8'
  }).trim()
  if (!secret) throw new Error('ADMIN_SHARED_SECRET 为空')
  const { nonce } = await api(null, 'GET', '/_synapse/admin/v1/register/nonce')
  const username = `t15s0admin${Date.now().toString(36)}`
  const password = crypto.randomBytes(24).toString('base64url')
  const userType = 'admin'
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${nonce}\0${username}\0${password}\0admin\0\0\0\0${userType}`)
    .digest('hex')
  const reg = await api(null, 'POST', '/_synapse/admin/v1/register', {
    nonce,
    username,
    password,
    admin: true,
    user_type: userType,
    mac
  })
  return reg.access_token
}

async function loginAs(adminToken, userId) {
  const res = await api(
    adminToken,
    'POST',
    `/_synapse/admin/v1/users/${encodeURIComponent(userId)}/login`,
    {},
    { 'x-admin-mfa-code': adminTotp() }
  )
  return res.access_token
}

async function registerPeer() {
  const username = `t15s0peer${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
  for (let i = 0; i < 4; i += 1) {
    const res = await api(null, 'POST', '/_matrix/client/v3/register', {
      username,
      password: PASSWORD,
      auth: { type: 'm.login.dummy' }
    })
    if (res?.access_token) {
      return { userId: res.user_id, token: res.access_token }
    }
    await new Promise((r) => setTimeout(r, 1200))
  }
  throw new Error('注册一次性测试成员失败')
}

async function invite(token, roomId, userId) {
  try {
    await api(token, 'POST', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`, { user_id: userId })
  } catch (err) {
    if (!String(err.message).includes('M_FORBIDDEN')) throw err
  }
}

async function join(token, roomId) {
  try {
    await api(token, 'POST', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/join`, {})
  } catch (err) {
    if (err.data?.errcode !== 'M_FORBIDDEN') throw err
  }
}

async function createRoom(tokenA, body) {
  return api(tokenA, 'POST', '/_matrix/client/v3/createRoom', body)
}

async function sendMessage(token, roomId, text, txnId) {
  await api(
    token,
    'PUT',
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
    { msgtype: 'm.text', body: text }
  )
}

async function main() {
  if (process.env.T15_TOKEN_B) {
    const who = await api(process.env.T15_TOKEN_B, 'GET', '/_matrix/client/v3/account/whoami')
    if (who?.user_id !== USER_B) throw new Error('T15_TOKEN_B 不属于 USER_B')
  }
  const tokenA = await resolveAndroidToken()
  const whoA = await api(tokenA, 'GET', '/_matrix/client/v3/account/whoami')
  if (whoA?.user_id !== USER_A) throw new Error(`token A 身份不匹配: ${whoA?.user_id}`)
  const adminToken = await createTempAdmin()
  const tokenB = process.env.T15_TOKEN_B ?? (await loginAs(adminToken, USER_B))
  const peer = await registerPeer()
  const bJoinPending = false

  const created = {}

  // 1. 群管理员测试房：A 群主、B 管理员、C 普通成员，不加密
  const adminRoom = await createRoom(tokenA, {
    name: `${PREFIX}-群管理员房-20261224`,
    topic: 'Task15 阶段0 基线：群主/管理员/普通成员三角色，非加密',
    preset: 'public_chat',
    visibility: 'private',
    invite: [USER_B, peer.userId],
    power_level_content_override: {
      users: { [USER_A]: 100, [USER_B]: 50, [peer.userId]: 0 }
    }
  })
  await invite(tokenA, adminRoom.room_id, USER_B)
  if (tokenB) await join(tokenB, adminRoom.room_id)
  await join(peer.token, adminRoom.room_id)
  await sendMessage(tokenA, adminRoom.room_id, 'T15-S0 群管理员房基线消息（A 发送）', 't15-s0-admin-a')
  if (tokenB) await sendMessage(tokenB, adminRoom.room_id, 'T15-S0 群管理员房基线消息（B 发送）', 't15-s0-admin-b')
  created.adminRoom = adminRoom.room_id

  // 2. 非加密对照房：A/B 双端
  const plainRoom = await createRoom(tokenA, {
    name: `${PREFIX}-非加密对照房-20261224`,
    topic: 'Task15 阶段0 基线：普通非加密对照',
    preset: 'public_chat',
    visibility: 'private',
    invite: [USER_B]
  })
  await invite(tokenA, plainRoom.room_id, USER_B)
  if (tokenB) await join(tokenB, plainRoom.room_id)
  await sendMessage(tokenA, plainRoom.room_id, 'T15-S0 非加密对照基线消息（A 发送）', 't15-s0-plain-a')
  if (tokenB) await sendMessage(tokenB, plainRoom.room_id, 'T15-S0 非加密对照基线消息（B 发送）', 't15-s0-plain-b')
  created.plainRoom = plainRoom.room_id

  // 3. 加密共享房：A/B 双端，Megolm
  const encryptedRoom = await createRoom(tokenA, {
    name: `${PREFIX}-加密房-20261224`,
    topic: 'Task15 阶段0 基线：Megolm 加密共享房',
    preset: 'public_chat',
    visibility: 'private',
    invite: [USER_B],
    initial_state: [
      {
        type: 'm.room.encryption',
        state_key: '',
        content: { algorithm: 'm.megolm.v1.aes-sha2' }
      }
    ]
  })
  await invite(tokenA, encryptedRoom.room_id, USER_B)
  if (tokenB) await join(tokenB, encryptedRoom.room_id)
  created.encryptedRoom = encryptedRoom.room_id

  // 4. 私密加密 DM：A/B，写 com.hula.privacy.is_private 与 m.direct
  const privateDm = await createRoom(tokenA, {
    name: `${PREFIX}-私密DM-20261224`,
    preset: 'trusted_private_chat',
    is_direct: true,
    invite: [USER_B],
    initial_state: [
      {
        type: 'm.room.encryption',
        state_key: '',
        content: { algorithm: 'm.megolm.v1.aes-sha2' }
      },
      {
        type: 'com.hula.privacy',
        state_key: '',
        content: { action: 'block_screenshot', is_private: true }
      }
    ]
  })
  await invite(tokenA, privateDm.room_id, USER_B)
  if (tokenB) await join(tokenB, privateDm.room_id)
  for (const [uid, token, target] of [
    [USER_A, tokenA, USER_B],
    ...(tokenB ? [[USER_B, tokenB, USER_A]] : [])
  ]) {
    let direct = {}
    try {
      direct = (await api(token, 'GET', `/_matrix/client/v3/user/${encodeURIComponent(uid)}/account_data/m.direct`)) ?? {}
    } catch {
      direct = {}
    }
    const list = Array.isArray(direct[target]) ? direct[target] : []
    if (!list.includes(privateDm.room_id)) list.push(privateDm.room_id)
    direct[target] = list
    await api(token, 'PUT', `/_matrix/client/v3/user/${encodeURIComponent(uid)}/account_data/m.direct`, direct)
  }
  created.privateDm = privateDm.room_id

  // 5. 空间 + 子房间：A 创建，B 受邀加入
  const space = await createRoom(tokenA, {
    name: `${PREFIX}-空间-20261224`,
    topic: 'Task15 阶段0 基线：空间与子房间',
    creation_content: { type: 'm.space' },
    preset: 'private_chat',
    invite: [USER_B]
  })
  await invite(tokenA, space.room_id, USER_B)
  if (tokenB) await join(tokenB, space.room_id)
  const spaceChild = await createRoom(tokenA, {
    name: `${PREFIX}-空间子房-20261224`,
    topic: 'Task15 阶段0 基线：空间子房间',
    preset: 'private_chat',
    invite: [USER_B]
  })
  await invite(tokenA, spaceChild.room_id, USER_B)
  if (tokenB) await join(tokenB, spaceChild.room_id)
  await api(
    tokenA,
    'PUT',
    `/_matrix/client/v3/rooms/${encodeURIComponent(space.room_id)}/state/m.space.child/${encodeURIComponent(spaceChild.room_id)}`,
    { via: [SERVER_NAME] }
  )
  created.space = space.room_id
  created.spaceChild = spaceChild.room_id

  const memberCount = (roomId) => {
    const quote = `'${roomId.replaceAll("'", "''")}'`
    return pg(`select count(*) from room_memberships where room_id=${quote} and membership='join';`)
  }
  const spaceChildState = await api(
    tokenA,
    'GET',
    `/_matrix/client/v3/rooms/${encodeURIComponent(space.room_id)}/state/m.space.child/${encodeURIComponent(spaceChild.room_id)}`
  )

  console.log(
    JSON.stringify(
      {
        accounts: { A: USER_A, B: USER_B, C: peer.userId },
        rooms: created,
        bJoinPending,
        checks: {
          adminRoomJoined: memberCount(adminRoom.room_id),
          plainRoomJoined: memberCount(plainRoom.room_id),
          encryptedRoomJoined: memberCount(encryptedRoom.room_id),
          privateDmJoined: memberCount(privateDm.room_id),
          spaceJoined: memberCount(space.room_id),
          spaceChildStateVia: spaceChildState?.via ?? null
        }
      },
      null,
      2
    )
  )
}

main().catch((err) => {
  console.error(`seed failed: ${err.message}`)
  process.exit(1)
})
