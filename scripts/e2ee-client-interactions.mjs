#!/usr/bin/env node
/**
 * E2EE 客户端交互验收（Task15 矩阵自动化扩展）
 *
 * 双账号双浏览器上下文（A 发送端 / B 接收端），真实 homeserver + 真实 matrix-js-sdk：
 *   - E3  非加密房对照：SDK 发送后服务端事件必须是 m.room.message（证明 J2 有分辨力）
 *   - D2  长文本 / 换行 / emoji：密文落库、无明文泄露、对端解密内容逐字一致
 *   - D9  链接消息：链接明文不落服务端（服务端仅有密文），对端可解出链接
 *   - D10 回复（m.in_reply_to）：关系字段随密文加密、对端解出关系与正文
 *   - D13 编辑（m.replace + m.new_content）：编辑落库为密文、对端解出新内容
 *   - D14 撤回（redactEvent）：服务端 m.room.redaction、对端原事件 isRedacted()、无明文残留
 *   - D16 reaction（m.annotation）：记录服务端实际加密形态，并核对对端可见
 *
 * 用法：
 *   node scripts/e2ee-client-interactions.mjs
 *   E2EE_JSON=1 node scripts/e2ee-client-interactions.mjs   # 仅输出 JSON 汇总
 */

import { chromium } from 'playwright'

const BASE = (process.env.E2EE_BASE ?? 'http://127.0.0.1:8008').replace(/\/$/, '')
const APP = (process.env.E2EE_APP ?? 'http://127.0.0.1:5210').replace(/\/$/, '')
const PASSWORD = process.env.E2EE_PASSWORD ?? 'E2ee!probe9x8y7z'
const UNLOCK_PW = process.env.E2EE_UNLOCK_PW ?? 'DevUnlock!2026'
const JSON_ONLY = process.env.E2EE_JSON === '1'

const results = []
const record = (stage, name, level, detail, evidence) => {
  results.push({ stage, name, level, detail, evidence: evidence ?? null })
  if (!JSON_ONLY) {
    const tag = { pass: '[PASS]', fail: '[FAIL]', skip: '[SKIP]', info: '[INFO]' }[level] ?? '-'
    console.log(`${tag} [${stage}] ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const log = (...a) => {
  if (!JSON_ONLY) console.log(...a)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function rest(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000)
  })
  const text = await res.text()
  let parsed = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    /* keep raw */
  }
  return { status: res.status, body: parsed, raw: text }
}

const rand = (n) => {
  const cs = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  for (let i = 0; i < n; i += 1) s += cs[Math.floor(Math.random() * cs.length)]
  return s
}

async function register(label) {
  const username = `e2e${label}${Date.now().toString(36)}${rand(3)}`
  for (let i = 0; i < 6; i += 1) {
    const r = await rest('POST', '/_matrix/client/v3/register', {
      body: { username, password: PASSWORD, auth: { type: 'm.login.dummy' } }
    })
    if (r.status === 200) return { username, userId: r.body.user_id, token: r.body.access_token, deviceId: r.body.device_id }
    if (r.status === 429) {
      await sleep(1200)
      continue
    }
    throw new Error(`register ${username}: ${r.status} ${r.raw.slice(0, 150)}`)
  }
  throw new Error('register 限流')
}

const LOGIN_FN = (username, password, unlockPw) => `
  (async () => {
    const lock = await import('/src/services/secure/localUnlockKey.ts');
    if (!lock.isLocalUnlockConfigured()) await lock.configureLocalUnlock(${JSON.stringify(unlockPw)});
    else if (!lock.isLocalUnlockUnlocked()) await lock.unlockLocalUnlock(${JSON.stringify(unlockPw)});
    const setVal = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const inputs = [...document.querySelectorAll('input')];
    const byPh = (ph) => inputs.find((i) => (i.placeholder || '').includes(ph));
    const server = byPh('服务器地址');
    const account = byPh('账号');
    const pwd = inputs.find((i) => i.type === 'password');
    if (server) setVal(server, ${JSON.stringify(BASE)});
    if (!account || !pwd) return { ok: false, reason: 'no-inputs', ph: inputs.map(i => i.placeholder) };
    setVal(account, ${JSON.stringify(username)});
    setVal(pwd, ${JSON.stringify(password)});
    const cb = document.querySelector('.van-checkbox__icon:not(.van-checkbox__icon--checked)');
    if (cb) cb.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    const btn = [...document.querySelectorAll('button, .van-button')].find(
      (b) => (b.innerText || '').trim() === '登录' && !b.classList.contains('login-tab')
    );
    if (!btn) return { ok: false, reason: 'no-login-button' };
    btn.click();
    return { ok: true };
  })()
`

async function waitDeviceKeys(userId, token, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const q = await rest('POST', '/_matrix/client/v3/keys/query', { token, body: { device_keys: { [userId]: [] } } })
    const devices = q.body?.device_keys?.[userId] ?? {}
    const withKeys = Object.entries(devices).filter(([, d]) => d?.keys)
    last = { count: Object.keys(devices).length, withKeys: withKeys.length }
    if (withKeys.length) return { ok: true, ...last, deviceId: withKeys[0][0] }
    await sleep(2000)
  }
  return { ok: false, ...(last ?? {}) }
}

/** 打开一个独立浏览器上下文并登录，返回 page */
async function loginPage(browser, account) {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } })
  const page = await context.newPage()
  const logs = []
  const requests = []
  page.on('console', (m) => logs.push({ type: m.type(), text: m.text().slice(0, 200) }))
  page.on('request', (req) => {
    if (req.url().includes('/sendToDevice/')) {
      let postData = null
      try {
        postData = req.postData()
      } catch {
        /* ignore */
      }
      requests.push({ url: req.url(), postData })
    }
  })
  await page.goto(`${APP}/mobile/login?platform=mobile`, { waitUntil: 'domcontentloaded' })
  for (let i = 0; i < 30; i += 1) {
    const n = await page.evaluate(() => document.querySelectorAll('input').length)
    if (n >= 2) break
    await sleep(1000)
  }
  const login = await page.evaluate(LOGIN_FN(account.username, PASSWORD, UNLOCK_PW))
  for (let i = 0; i < 25; i += 1) {
    await sleep(1000)
    if (!page.url().includes('/login')) break
  }
  return { context, page, logs, requests, login, ok: !page.url().includes('/login'), url: page.url() }
}

async function waitRoomReady(page, roomId, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await page.evaluate(async (rid) => {
      const m = await import('/src/services/matrix/index.ts')
      const c = m.matrixClientService.getClient()
      if (!c) return { ok: false, reason: 'no-client' }
      const room = c.getRoom?.(rid)
      if (!room) return { ok: false, reason: 'no-room', sync: c.getSyncState?.() }
      return {
        ok: true,
        membership: room.getMyMembership?.(),
        count: room.getLiveTimeline?.()?.getEvents?.()?.length ?? 0,
        sync: c.getSyncState?.()
      }
    }, roomId)
    if (last?.ok && last.membership === 'join') return last
    await sleep(1500)
  }
  return last ?? { ok: false, reason: 'timeout' }
}

async function sendEventOnPage(page, roomId, type, content) {
  return page.evaluate(
    async ({ rid, type, content }) => {
      const m = await import('/src/services/matrix/index.ts')
      const c = m.matrixClientService.getClient()
      if (!c) return { ok: false, reason: 'no-client' }
      try {
        const r = await c.sendEvent(rid, type, content)
        return { ok: true, eventId: r.event_id }
      } catch (e) {
        return { ok: false, err: String(e).slice(0, 300) }
      }
    },
    { rid: roomId, type, content }
  )
}

async function redactOnPage(page, roomId, targetEventId) {
  return page.evaluate(
    async ({ rid, target }) => {
      const m = await import('/src/services/matrix/index.ts')
      const c = m.matrixClientService.getClient()
      if (!c) return { ok: false, reason: 'no-client' }
      try {
        const r = await c.redactEvent(rid, target)
        return { ok: true, eventId: r.event_id }
      } catch (e) {
        return { ok: false, err: String(e).slice(0, 300) }
      }
    },
    { rid: roomId, target: targetEventId }
  )
}

/** 等页面 timeline 中出现指定事件（读取 SDK 解密后的 MatrixEvent） */
async function waitEvent(page, roomId, eventId, timeoutMs = 30000, predicate) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await page.evaluate(
      async ({ rid, eventId }) => {
        const m = await import('/src/services/matrix/index.ts')
        const c = m.matrixClientService.getClient()
        const evs = c?.getRoom?.(rid)?.getLiveTimeline?.()?.getEvents?.() ?? []
        const e = evs.find((x) => x.getId() === eventId)
        if (!e) return null
        return {
          id: e.getId(),
          type: e.getType(),
          content: e.getContent(),
          redacted: Boolean(e.isRedacted?.()),
          utd: Boolean(e.isDecryptionFailure?.()),
          wire: e.getWireContent?.() ?? null,
          ts: e.getTs?.()
        }
      },
      { rid: roomId, eventId }
    )
    if (last && (!predicate || predicate(last))) return last
    await sleep(1000)
  }
  return last
}

async function roomChunk(token, roomId, limit = 100) {
  const r = await rest('GET', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=${limit}`, {
    token
  })
  return { chunk: r.body?.chunk ?? [], raw: r.raw }
}

async function main() {
  const started = Date.now()
  log(`\n== E2EE 客户端交互验收（双 Chromium 上下文）base=${BASE} ==\n`)
  let browser = null
  const ctx = {}

  try {
    // 1) 账号 + 两个房间：加密房 / 明文房（E3 对照）
    const a = await register('a')
    const b = await register('b')
    ctx.a = a
    ctx.b = b

    const encCreate = await rest('POST', '/_matrix/client/v3/createRoom', {
      token: a.token,
      body: {
        name: `e2ee-int-enc-${Date.now().toString(36)}`,
        preset: 'private_chat',
        invite: [b.userId],
        initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }]
      }
    })
    if (encCreate.status !== 200) throw new Error(`createRoom(enc) ${encCreate.status} ${encCreate.raw.slice(0, 150)}`)
    const roomId = encCreate.body.room_id
    await rest('POST', `/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, { token: b.token, body: {} })

    const plainCreate = await rest('POST', '/_matrix/client/v3/createRoom', {
      token: a.token,
      body: { name: `e2ee-int-plain-${Date.now().toString(36)}`, preset: 'private_chat', invite: [b.userId] }
    })
    if (plainCreate.status !== 200) throw new Error(`createRoom(plain) ${plainCreate.status} ${plainCreate.raw.slice(0, 150)}`)
    const plainRoomId = plainCreate.body.room_id
    await rest('POST', `/_matrix/client/v3/join/${encodeURIComponent(plainRoomId)}`, { token: b.token, body: {} })
    ctx.roomId = roomId
    ctx.plainRoomId = plainRoomId
    record('S0', '账号与房间（加密房 + 明文房）', 'pass', `enc=${roomId} plain=${plainRoomId}`, {
      a: a.userId,
      b: b.userId
    })

    // 2) 双端登录（串行：先 B 后 A，确保设备密钥上报齐全后再发消息）
    browser = await chromium.launch({ headless: true })
    const pageB = await loginPage(browser, b)
    record('S1', 'B 端（接收端）登录', pageB.ok ? 'pass' : 'fail', `${pageB.login?.reason ?? 'ok'} → ${pageB.url}`, pageB.login)
    if (!pageB.ok) throw new Error('B 端登录失败')
    const keysB = await waitDeviceKeys(b.userId, b.token)
    record(
      'S1',
      'B 端 crypto 就绪（上报 device_keys）',
      keysB.ok ? 'pass' : 'fail',
      keysB.ok ? `device=${keysB.deviceId}` : '60s 未上报',
      keysB
    )

    const pageA = await loginPage(browser, a)
    record('S1', 'A 端（发送端）登录', pageA.ok ? 'pass' : 'fail', `${pageA.login?.reason ?? 'ok'} → ${pageA.url}`, pageA.login)
    if (!pageA.ok) throw new Error('A 端登录失败')
    const keysA = await waitDeviceKeys(a.userId, a.token)
    record(
      'S1',
      'A 端 crypto 就绪（上报 device_keys）',
      keysA.ok ? 'pass' : 'fail',
      keysA.ok ? `device=${keysA.deviceId}` : '60s 未上报',
      keysA
    )

    // 等两端都同步到两个房间
    const readyAEnc = await waitRoomReady(pageA.page, roomId)
    const readyBEnc = await waitRoomReady(pageB.page, roomId)
    const readyAPlain = await waitRoomReady(pageA.page, plainRoomId)
    const readyBPlain = await waitRoomReady(pageB.page, plainRoomId)
    record(
      'S1',
      '双端同步到加密房 / 明文房',
      readyAEnc?.ok && readyBEnc?.ok && readyAPlain?.ok && readyBPlain?.ok ? 'pass' : 'fail',
      `A(enc)=${readyAEnc?.ok} B(enc)=${readyBEnc?.ok} A(plain)=${readyAPlain?.ok} B(plain)=${readyBPlain?.ok}`,
      { readyAEnc, readyBEnc, readyAPlain, readyBPlain }
    )

    const tag = `${Date.now().toString(36)}${rand(4)}`
    const secrets = {}

    // ── E3 非加密房对照 ───────────────────────────────────────────
    {
      const token = `plain-${tag}`
      secrets.plain = token
      const sent = await sendEventOnPage(pageA.page, plainRoomId, 'm.room.message', {
        msgtype: 'm.text',
        body: `明文对照 ${token}`
      })
      record('E3', '明文房 SDK 发送', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        const { chunk } = await roomChunk(a.token, plainRoomId)
        const ev = chunk.find((e) => e.event_id === sent.eventId)
        const isPlain = ev?.type === 'm.room.message' && String(ev?.content?.body ?? '').includes(token)
        record(
          'E3',
          '明文房服务端事件为 m.room.message',
          isPlain ? 'pass' : 'fail',
          ev ? `type=${ev.type}` : '服务端未找到该事件',
          ev ? { event_id: ev.event_id, type: ev.type, body: ev.content?.body } : null
        )
        const onB = await waitEvent(pageB.page, plainRoomId, sent.eventId)
        const bPlain = onB?.type === 'm.room.message' && String(onB?.content?.body ?? '').includes(token) && !onB?.utd
        record(
          'E3',
          '明文房 B 端 timeline 解出原文',
          bPlain ? 'pass' : 'fail',
          onB ? `type=${onB.type} body=${String(onB.content?.body ?? '').slice(0, 40)}` : 'B 端 timeline 未出现',
          onB
        )
      }
    }

    // ── D2 长文本 / 换行 / emoji ──────────────────────────────────
    let d2EventId = null
    {
      const token = `d2-${tag}`
      secrets.d2 = token
      const body = `交互验收-${token}\n第一行：中文与 English mixed\n第二行：emoji 😀🎉👍\n第三行：${'超长文本'.repeat(40)}`
      const sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', { msgtype: 'm.text', body })
      record('D2', '加密房长文本发送', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        d2EventId = sent.eventId
        const { chunk, raw } = await roomChunk(a.token, roomId)
        const ev = chunk.find((e) => e.event_id === sent.eventId)
        const isEnc = ev?.type === 'm.room.encrypted' && ev?.content?.algorithm === 'm.megolm.v1.aes-sha2'
        record(
          'D2',
          '服务端落库为 m.room.encrypted（megolm）',
          isEnc ? 'pass' : 'fail',
          ev ? `type=${ev.type} algo=${ev.content?.algorithm}` : '服务端未找到该事件',
          ev ? { event_id: ev.event_id, type: ev.type, algorithm: ev.content?.algorithm } : null
        )
        const leak = raw.includes(token) || raw.includes('emoji') || raw.includes('超长文本')
        record(
          'D2',
          '密文与事件 JSON 不含明文片段',
          !leak ? 'pass' : 'fail',
          leak ? '服务端 messages JSON 出现明文片段' : 'token/中文/emoji 均未出现在服务端消息 JSON 中'
        )
        const onB = await waitEvent(pageB.page, roomId, sent.eventId)
        const match = onB && !onB.utd && onB.type === 'm.room.message' && onB.content?.body === body
        record(
          'D2',
          'B 端解密内容逐字一致（含换行/emoji）',
          match ? 'pass' : 'fail',
          onB ? `utd=${onB.utd} bodyLen=${String(onB.content?.body ?? '').length} vs ${body.length}` : 'B 端 timeline 未出现',
          onB ? { utd: onB.utd, bodyPreview: String(onB.content?.body ?? '').slice(0, 80) } : null
        )
      }
    }

    // ── D9 链接消息：链接明文不落服务端 ───────────────────────────
    {
      const token = `link-${tag}`
      secrets.link = token
      const link = `https://example.com/t15/${token}`
      const body = `查看链接 ${link}`
      const sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', { msgtype: 'm.text', body })
      record('D9', '加密房链接消息发送', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        const { chunk, raw } = await roomChunk(a.token, roomId)
        const ev = chunk.find((e) => e.event_id === sent.eventId)
        const isEnc = ev?.type === 'm.room.encrypted'
        const leak = raw.includes(token) || raw.includes('example.com')
        record(
          'D9',
          '服务端仅密文且链接明文未落库',
          isEnc && !leak ? 'pass' : 'fail',
          ev ? `type=${ev.type} leak=${leak}` : '服务端未找到该事件',
          ev ? { event_id: ev.event_id, type: ev.type } : null
        )
        const onB = await waitEvent(pageB.page, roomId, sent.eventId)
        const ok = onB && !onB.utd && String(onB.content?.body ?? '').includes(link)
        record(
          'D9',
          'B 端解出链接原文',
          ok ? 'pass' : 'fail',
          onB ? `utd=${onB.utd}` : 'B 端 timeline 未出现',
          onB ? { bodyPreview: String(onB.content?.body ?? '').slice(0, 80) } : null
        )
      }
    }

    // 后续关系用例都挂到 D2 消息上
    if (!d2EventId) throw new Error('D2 未产出可引用的消息事件，后续 D10/D13/D16 无法执行')

    // ── D10 回复（m.in_reply_to）─────────────────────────────────
    {
      const token = `reply-${tag}`
      secrets.reply = token
      const sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
        msgtype: 'm.text',
        body: `> 引用回退行\n\n回复正文 ${token}`,
        'm.relates_to': { 'm.in_reply_to': { event_id: d2EventId } }
      })
      record('D10', '加密房回复消息发送', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        const { chunk, raw } = await roomChunk(a.token, roomId)
        const ev = chunk.find((e) => e.event_id === sent.eventId)
        const isEnc = ev?.type === 'm.room.encrypted' && !raw.includes(token)
        record(
          'D10',
          '回复事件落库为密文且无明文',
          isEnc ? 'pass' : 'fail',
          ev ? `type=${ev.type} leak=${raw.includes(token)}` : '服务端未找到该事件',
          ev ? { event_id: ev.event_id, type: ev.type } : null
        )
        const onB = await waitEvent(pageB.page, roomId, sent.eventId)
        const replyTo = onB?.content?.['m.relates_to']?.['m.in_reply_to']?.event_id
        const ok = onB && !onB.utd && replyTo === d2EventId && String(onB.content?.body ?? '').includes(token)
        record(
          'D10',
          'B 端解出回复关系与正文',
          ok ? 'pass' : 'fail',
          onB
            ? `utd=${onB.utd} in_reply_to=${replyTo ?? 'missing'}${replyTo === d2EventId ? '' : ' ≠ 目标'}`
            : 'B 端 timeline 未出现',
          onB ? { relatesTo: onB.content?.['m.relates_to'] } : null
        )
      }
    }

    // ── D13 编辑（m.replace + m.new_content）────────────────────
    {
      const token = `edit-${tag}`
      secrets.edit = token
      const edited = `已编辑正文 ${token}`
      const sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
        msgtype: 'm.text',
        body: `* ${edited}`,
        'm.new_content': { msgtype: 'm.text', body: edited },
        'm.relates_to': { rel_type: 'm.replace', event_id: d2EventId }
      })
      record('D13', '加密房编辑事件发送', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        const { chunk, raw } = await roomChunk(a.token, roomId)
        const ev = chunk.find((e) => e.event_id === sent.eventId)
        const isEnc = ev?.type === 'm.room.encrypted' && !raw.includes(token)
        record(
          'D13',
          '编辑事件落库为密文且无明文',
          isEnc ? 'pass' : 'fail',
          ev ? `type=${ev.type} leak=${raw.includes(token)}` : '服务端未找到该事件',
          ev ? { event_id: ev.event_id, type: ev.type } : null
        )
        const onB = await waitEvent(
          pageB.page,
          roomId,
          sent.eventId,
          45000,
          (e) => e.utd === false && Boolean(e.content?.['m.new_content']?.body)
        )
        const rel = onB?.content?.['m.relates_to']
        const newBody = onB?.content?.['m.new_content']?.body
        const ok =
          onB && !onB.utd && rel?.rel_type === 'm.replace' && rel?.event_id === d2EventId && String(newBody ?? '').includes(token)
        record(
          'D13',
          'B 端解出编辑关系与新内容',
          ok ? 'pass' : 'fail',
          onB
            ? `utd=${onB.utd} rel_type=${rel?.rel_type ?? 'missing'} target_ok=${rel?.event_id === d2EventId} new_body=${newBody ? 'ok' : 'missing'}`
            : 'B 端 timeline 未出现',
          onB ? { relatesTo: rel, newContent: onB.content?.['m.new_content'] } : null
        )
      }
    }

    // ── D14 撤回（redactEvent）───────────────────────────────────
    {
      const token = `redact-${tag}`
      secrets.redact = token
      const target = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
        msgtype: 'm.text',
        body: `待撤回 ${token}`
      })
      record('D14', '待撤回消息发送', target?.ok ? 'pass' : 'fail', target?.ok ? target.eventId : target?.err, target)
      if (target?.ok) {
        const pre = await waitEvent(pageB.page, roomId, target.eventId)
        record(
          'D14',
          '撤回前 B 端可见原文',
          pre && !pre.utd && String(pre.content?.body ?? '').includes(token) ? 'pass' : 'fail',
          pre ? `utd=${pre.utd} redacted=${pre.redacted}` : 'B 端 timeline 未出现',
          pre ? { bodyPreview: String(pre.content?.body ?? '').slice(0, 40) } : null
        )

        const red = await redactOnPage(pageA.page, roomId, target.eventId)
        record('D14', '调用 redactEvent', red?.ok ? 'pass' : 'fail', red?.ok ? red.eventId : red?.err, red)
        if (red?.ok) {
          const { chunk, raw } = await roomChunk(a.token, roomId)
          const redEv = chunk.find((e) => e.event_id === red.eventId)
          const isRedaction =
            redEv?.type === 'm.room.redaction' && (redEv?.redacts === target.eventId || redEv?.content?.redacts === target.eventId)
          record(
            'D14',
            '服务端存在 m.room.redaction 且指向目标事件',
            isRedaction ? 'pass' : 'fail',
            redEv
              ? `type=${redEv.type} redacts=${redEv.redacts ?? redEv.content?.redacts}`
              : '服务端未找到 redaction 事件',
            redEv ? { event_id: redEv.event_id, type: redEv.type, redacts: redEv.redacts ?? redEv.content?.redacts } : null
          )
          record(
            'D14',
            '服务端消息 JSON 无残留明文',
            !raw.includes(token) ? 'pass' : 'fail',
            raw.includes(token) ? 'messages JSON 仍包含明文 token' : 'token 未出现在服务端消息 JSON 中'
          )
          const onB = await waitEvent(pageB.page, roomId, target.eventId, 30000, (e) => e.redacted)
          record(
            'D14',
            'B 端原事件标记为已撤回（isRedacted）',
            onB?.redacted ? 'pass' : 'fail',
            onB ? `redacted=${onB.redacted}` : 'B 端 timeline 未出现',
            onB ? { redacted: onB.redacted, content: onB.content } : null
          )
        }
      }
    }

    // ── D16 reaction（m.annotation）─────────────────────────────
    {
      const sent = await sendEventOnPage(pageA.page, roomId, 'm.reaction', {
        'm.relates_to': { rel_type: 'm.annotation', event_id: d2EventId, key: '👍' }
      })
      record('D16', '加密房 reaction 发送', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        const { chunk, raw } = await roomChunk(a.token, roomId)
        const ev = chunk.find((e) => e.event_id === sent.eventId)
        const encrypted = ev?.type === 'm.room.encrypted'
        record(
          'D16',
          'reaction 服务端实际形态',
          'info',
          ev
            ? encrypted
              ? `已加密（m.room.encrypted / ${ev.content?.algorithm}）`
              : `未加密（${ev.type}，content 含 m.relates_to；需在问题记录中登记）`
            : '服务端未找到该事件',
          ev ? { event_id: ev.event_id, type: ev.type, algorithm: ev.content?.algorithm ?? null } : null
        )
        if (!encrypted && raw.includes('m.annotation')) {
          record('D16', 'reaction 明文泄露提示', 'info', '服务端 m.reaction 事件为明文（emote key 等不会受影响，但关系元数据可见）')
        }
        const onB = await waitEvent(pageB.page, roomId, sent.eventId)
        const rel = onB?.content?.['m.relates_to']
        const ok =
          onB &&
          !onB.utd &&
          rel?.rel_type === 'm.annotation' &&
          rel?.event_id === d2EventId &&
          rel?.key === '👍'
        record(
          'D16',
          'B 端收到 reaction 关系',
          ok ? 'pass' : 'fail',
          onB
            ? `utd=${onB.utd} rel_type=${rel?.rel_type ?? 'missing'} event_ok=${rel?.event_id === d2EventId} key=${rel?.key ?? 'missing'}`
            : 'B 端 timeline 未出现',
          onB ? { type: onB.type, relatesTo: rel } : null
        )
      }
    }

    // ── 全量明文回扫：加密房所有消息 JSON 不得出现任何明文 token ──
    {
      const { chunk, raw } = await roomChunk(a.token, roomId)
      const leaked = Object.entries(secrets).filter(([, t]) => raw.includes(t))
      const types = chunk.reduce((acc, e) => {
        acc[e.type] = (acc[e.type] ?? 0) + 1
        return acc
      }, {})
      record(
        'S9',
        '加密房服务端事件全量回扫',
        leaked.length === 0 ? 'pass' : 'fail',
        `事件数=${chunk.length} 类型=${JSON.stringify(types)} 明文泄露=${leaked.length}`,
        { leaked: leaked.map(([k]) => k) }
      )
    }

    // ── S6 新设备 UTD → 标准 m.room_key_request → 旧设备转发 → 自愈解密 ──
    {
      const utdBody = `新设备历史消息 ${tag}`
      const sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', { msgtype: 'm.text', body: utdBody })
      record('S6', 'A 端发送待新设备解密的消息', sent?.ok ? 'pass' : 'fail', sent?.ok ? sent.eventId : sent?.err, sent)
      if (sent?.ok) {
        const b2 = await loginPage(browser, b)
        ctx.b2 = { userId: b.userId, deviceId: null }
        record('S6', 'B 新设备登录', b2.ok ? 'pass' : 'fail', `${b2.login?.reason ?? 'ok'} → ${b2.url}`, b2.login)
        if (!b2.ok) throw new Error('B 新设备登录失败')

        const dev2 = await b2.page.evaluate(async () => {
          const m = await import('/src/services/matrix/index.ts')
          const c = m.matrixClientService.getClient()
          return { deviceId: c?.getDeviceId?.() ?? null, userId: c?.getUserId?.() ?? null }
        })
        ctx.b2.deviceId = dev2.deviceId
        record('S6', 'B 新设备身份', dev2.deviceId ? 'pass' : 'fail', `device=${dev2.deviceId} userId=${dev2.userId}`, dev2)

        const ready = await waitRoomReady(b2.page, roomId)
        record('S6', 'B 新设备同步到加密房', ready?.ok ? 'pass' : 'fail', JSON.stringify(ready ?? {}), ready)

        const utdEvent = await waitEvent(b2.page, roomId, sent.eventId, 45000)
        const isUtd = utdEvent?.utd === true
        record(
          'S6',
          'B 新设备历史消息为 UTD（isDecryptionFailure）',
          isUtd ? 'pass' : 'fail',
          utdEvent ? `utd=${utdEvent.utd} type=${utdEvent.type}` : '新设备 timeline 未出现该消息',
          utdEvent ? { utd: utdEvent.utd, wire: utdEvent.wire } : null
        )

        if (isUtd) {
          const sessionId = utdEvent.wire?.session_id ?? null
          const senderKey = utdEvent.wire?.sender_key ?? null

          // 触发应用真实入口：与 DecryptionFailureCard「请求密钥」按钮一致
          const keyReqsBefore = b2.requests.filter((r) => r.url.includes('/sendToDevice/m.room_key_request')).length
          const trigger1 = await b2.page.evaluate(
            async ({ rid, eventId }) => {
              const mod = await import('/src/services/matrix/messaging/MatrixMessageService.ts')
              try {
                const res = await mod.matrixMessageService.retryDecryptAndRequestKey(rid, eventId)
                return { res: res ?? null }
              } catch (e) {
                return { err: String(e).slice(0, 300) }
              }
            },
            { rid: roomId, eventId: sent.eventId }
          )

          let req = null
          const deadline = Date.now() + 20000
          while (Date.now() < deadline) {
            const keyReqs = b2.requests.filter((r) => r.url.includes('/sendToDevice/m.room_key_request'))
            if (keyReqs.length > keyReqsBefore) {
              req = keyReqs[keyReqs.length - 1]
              break
            }
            await sleep(500)
          }
          let payload = null
          if (req?.postData) {
            try {
              payload = JSON.parse(req.postData)
            } catch {
              /* keep null */
            }
          }
          const targetDevices = payload?.messages?.[b.userId] ?? {}
          const firstMsg = Object.values(targetDevices)[0] ?? null
          const sessionMatch = Boolean(sessionId) && firstMsg?.body?.session_id === sessionId
          const senderKeyMatch = Boolean(senderKey) && firstMsg?.body?.sender_key === senderKey
          const reqOk = Boolean(req) && firstMsg?.action === 'request' && sessionMatch && senderKeyMatch
          record(
            'S6',
            '新设备经标准 to-device 发送 m.room_key_request',
            reqOk ? 'pass' : 'fail',
            req
              ? `action=${firstMsg?.action} devices=${Object.keys(targetDevices).join(',')} session_match=${sessionMatch} sender_key_match=${senderKeyMatch}`
              : `20s 未观察到 sendToDevice/m.room_key_request（trigger=${JSON.stringify(trigger1)}）`,
            req ? { url: req.url, action: firstMsg?.action, devices: Object.keys(targetDevices) } : { trigger1 }
          )

          // 同账号设备互信（rust-crypto 双向验证模型，需两侧各写一次本地信任）
          const trust = async (page, targetUserId, targetDeviceId) => {
            const end = Date.now() + 90000
            let lastErr = null
            while (Date.now() < end) {
              const r = await page.evaluate(
                async ({ uid, did }) => {
                  const mod = await import('/src/services/matrix/crypto/MatrixCryptoService.ts')
                  try {
                    await mod.matrixCryptoService.verifyDevice(uid, did)
                    return { ok: true }
                  } catch (e) {
                    return { ok: false, err: String(e).slice(0, 200) }
                  }
                },
                { uid: targetUserId, did: targetDeviceId }
              )
              if (r.ok) return r
              lastErr = r.err
              await sleep(2000)
            }
            return { ok: false, err: lastErr }
          }
          const diag = async (page) =>
            page.evaluate(
              async (uid) => {
                const m = await import('/src/services/matrix/index.ts')
                const c = m.matrixClientService.getClient()
                const crypto = c?.getCrypto?.() ?? null
                let deviceIds = null
                let keysErr = null
                if (crypto?.getUserDeviceInfo) {
                  try {
                    const map = await crypto.getUserDeviceInfo([uid], true)
                    deviceIds = map?.get?.(uid)?.keys?.() ? [...map.get(uid).keys()] : null
                  } catch (e) {
                    keysErr = String(e).slice(0, 200)
                  }
                }
                return {
                  crypto: Boolean(crypto),
                  deviceId: c?.getDeviceId?.() ?? null,
                  sync: c?.getSyncState?.() ?? null,
                  localDevices: deviceIds,
                  keysErr
                }
              },
              b.userId
            )
          const d1Before = await diag(pageB.page)
          const d2Before = await diag(b2.page)
          const [t1, t2] = await Promise.all([
            trust(pageB.page, b.userId, dev2.deviceId),
            trust(b2.page, b.userId, keysB.deviceId)
          ])
          record(
            'S6',
            '同账号设备互信（应用 verifyDevice 入口）',
            t1.ok && t2.ok ? 'pass' : 'fail',
            `B1→B2=${t1.ok}${t1.ok ? '' : `(${t1.err})`} B2→B1=${t2.ok}${t2.ok ? '' : `(${t2.err})`} dev2Keys=${JSON.stringify(d2Before.localDevices)} dev1Keys=${JSON.stringify(d1Before.localDevices)}`,
            { t1, t2, d1Before, d2Before }
          )

          const trigger2 = await b2.page.evaluate(
            async ({ rid, eventId }) => {
              const mod = await import('/src/services/matrix/messaging/MatrixMessageService.ts')
              try {
                await mod.matrixMessageService.retryDecryptAndRequestKey(rid, eventId)
                return { ok: true }
              } catch (e) {
                return { ok: false, err: String(e).slice(0, 200) }
              }
            },
            { rid: roomId, eventId: sent.eventId }
          )
          const healed = await waitEvent(
            b2.page,
            roomId,
            sent.eventId,
            90000,
            (e) => e.utd === false && e.content?.body === utdBody
          )
          const healedOk = Boolean(healed) && healed.utd === false && healed.content?.body === utdBody
          record(
            'S6',
            '旧设备转发密钥后新设备自愈解密',
            healedOk ? 'pass' : 'fail',
            healed
              ? `utd=${healed.utd} bodyMatch=${healed.content?.body === utdBody}`
              : `新设备 timeline 未出现（trigger2=${JSON.stringify(trigger2)}）`,
            healed ? { utd: healed.utd, bodyPreview: String(healed.content?.body ?? '').slice(0, 60) } : { trigger2 }
          )
          if (!healedOk) {
            const reqSummary = (reqs) =>
              reqs.map((r) => `${(r.url.split('/sendToDevice/')[1] ?? r.url).split('?')[0]}(${(r.postData ?? '').length})`)
            const keyLogs = (logs) =>
              logs
                .filter((l) => /room_key|forward|olm|megolm|decrypt|key request/i.test(l.text))
                .slice(-6)
                .map((l) => `${l.type}:${l.text}`)
            record(
              'S6',
              '自愈失败诊断（to-device 与日志）',
              'info',
              `trigger2=${JSON.stringify(trigger2)} B1send=${JSON.stringify(reqSummary(pageB.requests))} B2send=${JSON.stringify(reqSummary(b2.requests))}`,
              {
                trigger2,
                b1Send: reqSummary(pageB.requests),
                b2Send: reqSummary(b2.requests),
                b1KeyLogs: keyLogs(pageB.logs),
                b2KeyLogs: keyLogs(b2.logs)
              }
            )
          }
        }
        const errB2 = b2.logs.filter((l) => l.type === 'error')
        record('S6', 'B 新设备页面错误日志', errB2.length ? 'info' : 'pass', `B2 errors=${errB2.length}`, {
          b2: errB2.slice(-4)
        })
      }
    }

    const errB = pageB.logs.filter((l) => l.type === 'error')
    const errA = pageA.logs.filter((l) => l.type === 'error')
    record('S9', '页面错误日志', errA.length + errB.length ? 'info' : 'pass', `A=${errA.length} B=${errB.length}`, {
      a: errA.slice(-4),
      b: errB.slice(-4)
    })
  } catch (error) {
    record('XX', '流程中断', 'fail', error instanceof Error ? error.message : String(error))
  } finally {
    if (browser) await browser.close()
  }

  const summary = {
    durationMs: Date.now() - started,
    pass: results.filter((r) => r.level === 'pass').length,
    fail: results.filter((r) => r.level === 'fail').length,
    skip: results.filter((r) => r.level === 'skip').length,
    info: results.filter((r) => r.level === 'info').length,
    context: ctx,
    results
  }
  if (JSON_ONLY) console.log(JSON.stringify(summary, null, 2))
  else {
    log(
      `\n== 汇总：${summary.pass} passed / ${summary.fail} failed / ${summary.skip} skipped / ${summary.info} info，${(summary.durationMs / 1000).toFixed(1)}s ==`
    )
    if (ctx.a) log(`复现信息：账号 ${ctx.a.username} / ${ctx.b.username}（密码 ${PASSWORD}），房间 ${ctx.roomId} / ${ctx.plainRoomId}`)
  }
  process.exitCode = summary.fail === 0 ? 0 : 1
}

main().catch((e) => {
  console.error('脚本异常:', e)
  process.exitCode = 2
})
