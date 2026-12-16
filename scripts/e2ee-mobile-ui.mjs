#!/usr/bin/env node
/**
 * E2EE 移动端 UI 渲染边界验收（真实 Android WebView + CDP）
 *
 * 双端：A（Chromium 发送端）/ B（Chromium 旧设备 B1 + Android 新设备 B2）
 *   - U1  Android B2 登录并进入加密房
 *   - UTD Android 端 DecryptionFailureCard 渲染（标题/描述/无明文）+ 查看/隐藏原始事件
 *   - UTD 真实点击重试按钮 → 标准 to-device m.room_key_request → 同账号互信 → 旧设备转发 → 卡片卸载正文自愈
 *   - D2  长文本 / 换行 / emoji 渲染且气泡无横向溢出
 *   - D9  链接消息渲染（复制图标与链接卡片）
 *   - D10 回复引用块
 *   - D13 编辑后正文替换 + 已编辑标记
 *   - D14 撤回后原文消失
 *   - D16 reaction 芯片
 *
 * 用法：
 *   node scripts/e2ee-mobile-ui.mjs
 *   E2EE_JSON=1 node scripts/e2ee-mobile-ui.mjs
 * 依赖：Android 模拟器已运行且 WebView 已 `adb forward tcp:9222`，移动端 vite 5210 已启动。
 */

import { chromium } from 'playwright'

const BASE = (process.env.E2EE_BASE ?? 'http://127.0.0.1:8008').replace(/\/$/, '')
const APP = (process.env.E2EE_APP ?? 'http://127.0.0.1:5210').replace(/\/$/, '')
const PASSWORD = process.env.E2EE_PASSWORD ?? 'E2ee!probe9x8y7z'
const UNLOCK_PW = process.env.E2EE_UNLOCK_PW ?? 'DevUnlock!2026'
const CDP_PORT = process.env.CDP_PORT ?? '9222'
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

/** 打开 Android WebView CDP 会话（Runtime + Network + Input） */
async function openAndroidClient() {
  const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
  const page = list.find((t) => t.type === 'page' && t.url.includes('tauri.localhost'))
  if (!page) throw new Error('没有 tauri WebView target（确认 adb forward tcp:9222）')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', () => res())
    ws.addEventListener('error', () => rej(new Error('CDP connect failed')))
  })
  let id = 0
  const pending = new Map()
  const toDeviceRequests = []
  const consoleLogs = []
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
      return
    }
    if (m.method === 'Network.requestWillBeSent' && m.params?.request?.url?.includes('/sendToDevice/')) {
      toDeviceRequests.push({
        url: m.params.request.url,
        postData: m.params.request.postData ?? null,
        requestId: m.params.requestId,
        at: Date.now()
      })
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = (m.params?.args ?? [])
        .map((a) => (typeof a.value === 'string' ? a.value : a.description ?? ''))
        .join(' ')
      if (text) consoleLogs.push({ type: m.params.type, text: text.slice(0, 200) })
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  await send('Runtime.enable')
  await send('Network.enable')
  const evaluate = async (expression) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const r = await send('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true
        })
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
        return r.result?.value
      } catch (e) {
        if (attempt < 2 && /context was destroyed|Cannot find context|Inspected target navigated/i.test(String(e))) {
          await sleep(1000)
          continue
        }
        throw e
      }
    }
    return undefined
  }
  /**
   * 在 Android 端真实点击选择器（滚动到视口中心 + 等布局稳定 + elementFromPoint 命中校验 +
   * Input.dispatchMouseEvent）。若点击点被其它元素遮挡或滚动动画未结束，重新取坐标重试。
   */
  const clickSelector = async (selector) => {
    let rect = null
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const info = await evaluate(`
        (async () => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { found: false };
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const read = () => {
            const r = el.getBoundingClientRect();
            return {
              x: Math.round(r.left + r.width / 2),
              y: Math.round(r.top + r.height / 2),
              w: Math.round(r.width),
              h: Math.round(r.height),
              disabled: Boolean(el.disabled),
              text: (el.innerText || '').trim().slice(0, 40)
            };
          };
          let prev = read();
          let stable = false;
          for (let i = 0; i < 25; i += 1) {
            await new Promise((res) => setTimeout(res, 60));
            const cur = read();
            if (cur.x === prev.x && cur.y === prev.y && cur.w === prev.w && cur.h === prev.h) {
              prev = cur;
              stable = true;
              break;
            }
            prev = cur;
          }
          const hit = document.elementFromPoint(prev.x, prev.y);
          const hitOk = Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el)));
          return {
            found: true,
            ...prev,
            stable,
            hitOk,
            hitTag: hit ? hit.tagName + (typeof hit.className === 'string' && hit.className ? '.' + hit.className.split(' ')[0] : '') : null
          };
        })()
      `)
      if (!info?.found) return { ok: false, reason: 'not-found', selector }
      if (info.w <= 0 || info.h <= 0) return { ok: false, reason: 'zero-size', rect: info }
      if (info.disabled) return { ok: false, reason: 'disabled', rect: info }
      if (!info.hitOk) {
        await sleep(250)
        continue
      }
      rect = info
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none', clickCount: 0 })
      await sleep(60)
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
      await sleep(80)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
      return { ok: true, rect }
    }
    return { ok: false, reason: 'not-hittable', rect }
  }
  return {
    send,
    evaluate,
    clickSelector,
    toDeviceRequests,
    consoleLogs,
    close: () => {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 读取 Android 端指定消息行的 DOM 断言快照。
 * data-message-id 同时出现在列表项外层、内部组件根与 ContextMenu 上，取「最外层匹配元素」作为 row。
 */
function rowExpr(eventId) {
  return `
    (() => {
      const id = ${JSON.stringify(eventId)};
      const all = [...document.querySelectorAll('[data-message-id]')].filter(
        (e) => e.getAttribute('data-message-id') === id
      );
      if (!all.length) return { found: false, bodyPreview: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 240) };
      const row = all.find((e) => !all.some((o) => o !== e && o.contains(e))) || all[0];
      const card = row.querySelector('[data-testid="decryption-failure-card"]');
      const raw = row.querySelector('[data-testid="decryption-failure-raw"]');
      const bubble = row.querySelector('.bubble, .bubble-oneself');
      const reply = row.querySelector('.reply-bubble');
      const pill = row.querySelector('.edited-pill');
      const chips = [...row.querySelectorAll('.reaction-chips .reaction-chip')].map((c) => ({
        aria: c.getAttribute('aria-label') || '',
        emoji: (c.querySelector('.chip-emoji')?.textContent || '').trim(),
        text: (c.querySelector('.chip-text')?.textContent || '').trim(),
        count: (c.querySelector('.chip-count')?.textContent || '').trim(),
        mine: c.classList.contains('mine')
      }));
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
      };
      const overflow = (el) => (el ? el.scrollWidth - el.clientWidth : null);
      return {
        found: true,
        text: row.innerText,
        hasCard: Boolean(card),
        cardTitle: (card?.querySelector('.decryption-failure-card__title')?.textContent || '').trim(),
        cardDesc: (card?.querySelector('.decryption-failure-card__desc')?.textContent || '').trim(),
        cardRole: card?.getAttribute('role') || null,
        retryButton: Boolean(card?.querySelector('[data-testid="decryption-retry"]')),
        toggleButton: Boolean(card?.querySelector('[data-testid="decryption-toggle-raw"]')),
        rawVisible: Boolean(raw),
        rawText: raw ? raw.textContent || '' : '',
        pillText: pill ? (pill.innerText || '').trim() : null,
        hasReply: Boolean(reply),
        replyBody: reply ? (reply.querySelector('.content-span')?.textContent || '').trim() : null,
        replyText: reply ? (reply.innerText || '').trim() : null,
        chips,
        copyIcon: Boolean(row.querySelector('svg use[href="#copy"]')),
        textCard: Boolean(row.querySelector('.text-card')),
        textCardTitle: row.querySelector('.text-card .text-card-link-content span')?.textContent || null,
        bubbleRect: rect(bubble),
        bubbleOverflow: overflow(bubble),
        rowOverflow: overflow(row),
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        viewport: { w: window.innerWidth, h: window.innerHeight }
      };
    })()
  `
}

async function readAndroidRow(android, eventId) {
  return android.evaluate(rowExpr(eventId))
}

/** 轮询直到 predicate(row) 为真，返回 { ok, row, lastErr } */
async function waitAndroidRow(android, eventId, predicate, timeoutMs = 30000, intervalMs = 800) {
  const deadline = Date.now() + timeoutMs
  let last = null
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      last = await readAndroidRow(android, eventId)
      if (last?.found && predicate(last)) return { ok: true, row: last }
    } catch (e) {
      lastErr = String(e).slice(0, 200)
    }
    await sleep(intervalMs)
  }
  return { ok: false, row: last, lastErr }
}

/** Android 端信任另一设备（verifyDevice 单飞轮询） */
async function waitAndroidTrust(android, userId, deviceId, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    const raw = await android
      .evaluate(`(async () => {
        const mod = await import('/src/services/matrix/crypto/MatrixCryptoService.ts');
        try {
          await mod.matrixCryptoService.verifyDevice(${JSON.stringify(userId)}, ${JSON.stringify(deviceId)});
          return JSON.stringify({ ok: true });
        } catch (e) {
          return JSON.stringify({ ok: false, err: String(e).slice(0, 200) });
        }
      })()`)
      .catch((e) => JSON.stringify({ ok: false, err: String(e).slice(0, 200) }))
    let parsed = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = { ok: false, err: String(raw).slice(0, 200) }
    }
    if (parsed?.ok) return parsed
    lastErr = parsed?.err
    await sleep(2000)
  }
  return { ok: false, err: lastErr }
}

async function androidLoginState(android) {
  const raw = await android
    .evaluate(`JSON.stringify({
      href: location.href,
      inputs: document.querySelectorAll('input').length,
      loginButton: [...document.querySelectorAll('button, .van-button')].some((b) => {
        const t = (b.innerText || '').trim();
        return t === '登录' && !b.classList.contains('login-tab');
      }),
      unlockDialog: Boolean(document.querySelector('.local-unlock-dialog')),
      unlockInput: Boolean(document.querySelector('[data-test="local-unlock-input"] input')),
      submit: Boolean(document.querySelector('[data-test="local-unlock-submit"]')),
      unlockError: document.querySelector('[data-test="local-unlock-error"]')?.innerText || null,
      submitDisabled: Boolean(document.querySelector('[data-test="local-unlock-submit"]')?.disabled)
    })`)
    .catch(() => null)
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

async function logoutAndroid(android) {
  let last = null
  for (let i = 0; i < 3; i += 1) {
    // 走真实登出清理（SessionOrchestrator.logoutCurrentSession），会清除 Rust 安全存储里的 token；
    // 仅调 matrix store 的 logout 不会清 Tauri 侧凭证，整页重载后会恢复旧会话。
    const raw = await android
      .evaluate(`(async () => {
        try {
          const platform = await import('/src/services/matrix/matrixClientPlatform.ts');
          await platform.logoutExpiredSession();
          const app = document.querySelector('#app')?.__vue_app__;
          const p = app?.config?.globalProperties?.$pinia ?? window.$pinia;
          const s = p?._s?.get?.('matrix');
          return JSON.stringify({ ok: true, isLoggedIn: Boolean(s?.isLoggedIn), userId: s?.userId ?? null });
        } catch (e) {
          return JSON.stringify({ ok: false, err: String(e).slice(0, 200) });
        }
      })()`)
      .catch((e) => JSON.stringify({ ok: false, err: String(e).slice(0, 200) }))
    try {
      last = JSON.parse(raw)
    } catch {
      last = { ok: false, raw: String(raw).slice(0, 200) }
    }
    if (last?.ok && last.isLoggedIn === false) return last
    await sleep(1500)
  }
  return last ?? { ok: false }
}

async function waitAndroidLoginReady(android, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  let unlockClicks = 0
  while (Date.now() < deadline) {
    const s = await androidLoginState(android)
    last = s
    if (s?.unlockDialog && s.unlockInput) {
      // 输入后给 Vue v-model 一个微任务/渲染周期再点提交；提交中按钮 disabled 时不重复点击
      if (!s.submitDisabled && !s.unlockError && unlockClicks < 3) {
        unlockClicks += 1
        await android
          .evaluate(`(async () => {
            const input = document.querySelector('[data-test="local-unlock-input"] input');
            if (!input) return false;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, ${JSON.stringify(UNLOCK_PW)});
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 250));
            const btn = document.querySelector('[data-test="local-unlock-submit"]');
            if (btn && !btn.disabled) btn.click();
            return true;
          })()`)
          .catch(() => null)
      }
      await sleep(1500)
      continue
    }
    if (s && s.href.includes('/login') && s.inputs >= 2 && s.loginButton) {
      // 连续两次确认，避免路由守卫尚未跳走时误判
      await sleep(700)
      const again = await androidLoginState(android)
      if (again?.href.includes('/login') && again.inputs >= 2 && again.loginButton && !again.unlockDialog) {
        return { ok: true, ...again }
      }
      continue
    }
    if (s && !s.href.includes('/login') && s.inputs < 2) {
      await android.evaluate(`location.href = '/mobile/login?platform=mobile'`).catch(() => null)
      await sleep(2000)
      continue
    }
    await sleep(800)
  }
  return { ok: false, last }
}

async function androidLogin(android, account, timeoutMs = 90000) {
  // 若当前有会话/不在登录页，先登出（经 Vue app 注入的 pinia，window.$pinia 不一定存在）再跳登录
  const href = await android.evaluate(`location.href`)
  if (!String(href).includes('/login')) {
    const logout = await logoutAndroid(android)
    log(`[Android] logout=${JSON.stringify(logout)}`)
    await android
      .evaluate(`(() => {
        try {
          sessionStorage.clear();
        } catch {}
        location.replace('/mobile/login?platform=mobile');
        return true;
      })()`)
      .catch(() => null)
    await sleep(4000)
  }
  const ready = await waitAndroidLoginReady(android)
  if (!ready.ok) return { ok: false, stage: 'login-ready', ready }
  const login = await android.evaluate(LOGIN_FN(account.username, PASSWORD, UNLOCK_PW))
  if (!login?.ok) return { ok: false, stage: 'submit', login }
  const deadline = Date.now() + timeoutMs
  let lastHref = ''
  while (Date.now() < deadline) {
    await sleep(1200)
    lastHref = String(await android.evaluate(`location.href`).catch(() => ''))
    if (lastHref && !lastHref.includes('/login')) {
      // 关闭可能出现的验证提示/引导弹窗
      await android
        .evaluate(`(() => {
          const texts = ['关闭', '知道了', '我知道了', '跳过'];
          for (const b of [...document.querySelectorAll('button, .van-button')]) {
            const t = (b.innerText || '').trim();
            if (texts.includes(t) && b.getBoundingClientRect().width > 0) { b.click(); return t; }
          }
          return null;
        })()`)
        .catch(() => null)
      return { ok: true, href: lastHref }
    }
  }
  return { ok: false, stage: 'after-submit', href: lastHref }
}

async function androidIdentity(android) {
  const raw = await android.evaluate(`(async () => {
    try {
      const m = await import('/src/services/matrix/index.ts');
      const c = m.matrixClientService.getClient();
      if (!c) return JSON.stringify({ ok: false, reason: 'no-client' });
      return JSON.stringify({
        ok: true,
        userId: c.getUserId?.() || null,
        deviceId: c.getDeviceId?.() || null,
        sync: c.getSyncState?.() || null
      });
    } catch (e) {
      return JSON.stringify({ ok: false, err: String(e).slice(0, 200) });
    }
  })()`)
  try {
    return JSON.parse(raw)
  } catch {
    return { ok: false, raw: String(raw).slice(0, 200) }
  }
}

async function androidOpenRoom(android, roomId) {
  const ok = await android
    .evaluate(`(async () => {
      try {
        const app = document.querySelector('#app')?.__vue_app__;
        const router = app?.config?.globalProperties?.$router;
        if (!router) return JSON.stringify({ ok: false, reason: 'no-router' });
        await router.push({ name: 'mobileChatMain', params: { roomId: ${JSON.stringify(roomId)} } });
        return JSON.stringify({ ok: true, href: location.href });
      } catch (e) {
        return JSON.stringify({ ok: false, err: String(e).slice(0, 200) });
      }
    })()`)
    .catch((e) => JSON.stringify({ ok: false, err: String(e).slice(0, 200) }))
  try {
    return JSON.parse(ok)
  } catch {
    return { ok: false, raw: String(ok).slice(0, 200) }
  }
}

async function pageIdentity(page) {
  return page.evaluate(async () => {
    const m = await import('/src/services/matrix/index.ts')
    const c = m.matrixClientService.getClient()
    return { userId: c?.getUserId?.() ?? null, deviceId: c?.getDeviceId?.() ?? null, sync: c?.getSyncState?.() ?? null }
  })
}

async function trustOnPage(page, userId, deviceId, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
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
      { uid: userId, did: deviceId }
    )
    if (r.ok) return r
    lastErr = r.err
    await sleep(2000)
  }
  return { ok: false, err: lastErr }
}

async function refreshDevicesOnPage(page, userId) {
  return page
    .evaluate(async (uid) => {
      try {
        const m = await import('/src/services/matrix/index.ts')
        const c = m.matrixClientService.getClient()
        const crypto = c?.getCrypto?.()
        if (!crypto?.getUserDeviceInfo) return { ok: false, reason: 'no-crypto' }
        const map = await crypto.getUserDeviceInfo([uid], true)
        return { ok: true, devices: map?.get?.(uid)?.keys ? [...map.get(uid).keys()] : [] }
      } catch (e) {
        return { ok: false, err: String(e).slice(0, 200) }
      }
    }, userId)
    .catch((e) => ({ ok: false, err: String(e).slice(0, 200) }))
}

async function waitServerDevice(userId, token, deviceId, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const q = await rest('POST', '/_matrix/client/v3/keys/query', { token, body: { device_keys: { [userId]: [] } } })
    const devices = q.body?.device_keys?.[userId] ?? {}
    last = Object.keys(devices)
    if (devices[deviceId]?.keys) return { ok: true, devices: last }
    await sleep(1500)
  }
  return { ok: false, devices: last }
}

/**
 * 在 Android 页面内包装 SDK 的 DeviceKeysManager.sendToDevice，记录实际发出的 to-device 载荷。
 * Tauri 运行时 Matrix HTTP 走 nativeFetch，不经过 WebView 网络栈，CDP Network 域捕获不到。
 * 包装是在测试页运行时完成的，不修改产品代码。
 */
async function installKeyReqSpy(android) {
  const raw = await android
    .evaluate(`(async () => {
      try {
        const mod = await import('/src/services/matrix/crypto/CryptoSDKAdapter.ts');
        const adapter = mod.cryptoSDKAdapter;
        window.__tjgKeyReqLog = window.__tjgKeyReqLog || [];
        if (!adapter.__tjgKeyReqSpyPatched) {
          const origRequire = adapter.requireSDKDeviceKeysManager.bind(adapter);
          adapter.requireSDKDeviceKeysManager = () => {
            const manager = origRequire();
            if (manager && !manager.__tjgKeyReqSpy) {
              const origSend = manager.sendToDevice.bind(manager);
              manager.sendToDevice = async (eventType, batchId, messages) => {
                try {
                  window.__tjgKeyReqLog.push({
                    eventType,
                    batchId,
                    messages: JSON.parse(JSON.stringify(messages || {})),
                    at: Date.now()
                  });
                } catch {}
                return origSend(eventType, batchId, messages);
              };
              manager.__tjgKeyReqSpy = true;
            }
            return manager;
          };
          adapter.__tjgKeyReqSpyPatched = true;
        }
        // 立即触发一次取用，确保当前 manager 实例已挂上 spy
        adapter.requireSDKDeviceKeysManager();
        return JSON.stringify({ ok: true, start: window.__tjgKeyReqLog.length });
      } catch (e) {
        return JSON.stringify({ ok: false, err: String(e).slice(0, 200) });
      }
    })()`)
    .catch((e) => JSON.stringify({ ok: false, err: String(e).slice(0, 200) }))
  try {
    return JSON.parse(raw)
  } catch {
    return { ok: false, raw: String(raw).slice(0, 200) }
  }
}

async function waitKeyReq(android, startIndex, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const raw = await android
      .evaluate(`JSON.stringify((window.__tjgKeyReqLog || []).slice(${Number(startIndex)}))`)
      .catch(() => null)
    let entries = []
    try {
      entries = raw ? JSON.parse(raw) : []
    } catch {
      entries = []
    }
    const hit = entries.find((e) => e?.eventType === 'm.room_key_request')
    if (hit) return { ok: true, entry: hit, count: entries.length }
    await sleep(500)
  }
  return { ok: false, entry: null }
}

async function waitAndroidIdentity(android, expectUserId, expectDeviceNot, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await androidIdentity(android)
    if (last?.ok && last.userId === expectUserId && last.deviceId && last.deviceId !== expectDeviceNot) return last
    await sleep(1200)
  }
  return last ?? { ok: false }
}

async function waitAndroidRoomJoined(android, roomId, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const raw = await android
      .evaluate(`(async () => {
        try {
          const m = await import('/src/services/matrix/index.ts');
          const c = m.matrixClientService.getClient();
          if (!c) return JSON.stringify({ ok: false, reason: 'no-client' });
          const room = c.getRoom?.(${JSON.stringify(roomId)});
          if (!room) return JSON.stringify({ ok: false, reason: 'no-room', sync: c.getSyncState?.() });
          return JSON.stringify({
            ok: true,
            membership: room.getMyMembership?.() || null,
            events: room.getLiveTimeline?.()?.getEvents?.()?.length ?? 0,
            sync: c.getSyncState?.() || null
          });
        } catch (e) {
          return JSON.stringify({ ok: false, err: String(e).slice(0, 200) });
        }
      })()`)
      .catch((e) => JSON.stringify({ ok: false, err: String(e).slice(0, 200) }))
    try {
      last = JSON.parse(raw)
    } catch {
      last = { ok: false, raw: String(raw).slice(0, 200) }
    }
    if (last?.ok && last.membership === 'join') return last
    await sleep(1500)
  }
  return last ?? { ok: false }
}

async function androidBodyText(android) {
  return android.evaluate(`document.body.innerText`)
}

async function main() {
  const started = Date.now()
  const TAG = rand(6)
  let browser = null
  let android = null
  const ctx = { tag: TAG }
  try {
    const a = await register('a')
    const b = await register('b')
    ctx.a = a
    ctx.b = b
    const encCreate = await rest('POST', '/_matrix/client/v3/createRoom', {
      token: a.token,
      body: {
        name: `e2ee-mob-${TAG}`,
        preset: 'private_chat',
        invite: [b.userId],
        initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }]
      }
    })
    if (encCreate.status !== 200) throw new Error(`createRoom ${encCreate.status} ${encCreate.raw.slice(0, 150)}`)
    const roomId = encCreate.body.room_id
    ctx.roomId = roomId
    await rest('POST', `/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, { token: b.token, body: {} })
    record('M0', '账号与加密房', 'pass', `room=${roomId} tag=${TAG}`)

    // 双 Chromium：B1 旧设备（接收端）+ A 发送端
    browser = await chromium.launch({ headless: true })
    const pageB = await loginPage(browser, b)
    if (!pageB.ok) throw new Error(`B1 登录失败: ${JSON.stringify(pageB.login)}`)
    const keysB = await waitDeviceKeys(b.userId, b.token)
    const pageA = await loginPage(browser, a)
    if (!pageA.ok) throw new Error(`A 登录失败: ${JSON.stringify(pageA.login)}`)
    const keysA = await waitDeviceKeys(a.userId, a.token)
    const readyA = await waitRoomReady(pageA.page, roomId)
    const readyB = await waitRoomReady(pageB.page, roomId)
    const idA = await pageIdentity(pageA.page)
    const idB = await pageIdentity(pageB.page)
    ctx.deviceA = idA.deviceId
    ctx.deviceB1 = idB.deviceId
    record(
      'M1',
      '双端登录与同步（A / B1）',
      keysA.ok && keysB.ok && readyA?.ok && readyB?.ok ? 'pass' : 'fail',
      `A=${idA.deviceId} B1=${idB.deviceId} roomA=${readyA?.membership} roomB=${readyB?.membership}`
    )

    // A 发送 UTD 候选消息：B1 先确认可解密（持有 megolm 会话），随后 Android B2 才登录
    const utdBody = `新设备不可解消息 utd-${TAG}`
    const sentUtd = await sendEventOnPage(pageA.page, roomId, 'm.room.message', { msgtype: 'm.text', body: utdBody })
    if (!sentUtd.ok) throw new Error(`发送 UTD 候选消息失败: ${JSON.stringify(sentUtd)}`)
    const utdId = sentUtd.eventId
    ctx.utdEventId = utdId
    const b1Decrypted = await waitEvent(pageB.page, roomId, utdId, 30000, (e) => e.utd === false && e.content?.body === utdBody)
    record(
      'M2',
      'A 发送消息 B1 正常解密（确保 B1 持有会话密钥）',
      b1Decrypted?.utd === false && b1Decrypted?.content?.body === utdBody ? 'pass' : 'fail',
      b1Decrypted ? `utd=${b1Decrypted.utd} bodyMatch=${b1Decrypted.content?.body === utdBody}` : 'timeline 未出现'
    )

    // Android B2：登录新设备
    android = await openAndroidClient()
    const login = await androidLogin(android, b)
    record('U1', 'Android B2 登录（账号 B 新设备）', login.ok ? 'pass' : 'fail', JSON.stringify(login).slice(0, 220))
    if (!login.ok) throw new Error(`Android 登录失败: ${JSON.stringify(login)}`)
    const dev2 = await waitAndroidIdentity(android, b.userId, idB.deviceId, 60000)
    ctx.deviceB2 = dev2?.deviceId ?? null
    record(
      'U1',
      'Android B2 crypto 身份就绪',
      dev2?.ok && dev2.userId === b.userId && dev2.deviceId && dev2.deviceId !== idB.deviceId ? 'pass' : 'fail',
      `userId=${dev2?.userId} deviceId=${dev2?.deviceId} sync=${dev2?.sync}`
    )
    const srvDev = await waitServerDevice(b.userId, b.token, dev2?.deviceId, 60000)
    record(
      'U1',
      '服务端出现 B2 device_keys',
      srvDev.ok ? 'pass' : 'fail',
      `devices=${JSON.stringify(srvDev.devices)} expect=${dev2?.deviceId}`
    )
    const andRoom = await waitAndroidRoomJoined(android, roomId, 60000)
    record('U1', 'Android B2 同步到加密房', andRoom?.ok && andRoom.membership === 'join' ? 'pass' : 'fail', JSON.stringify(andRoom))
    if (!(andRoom?.ok && andRoom.membership === 'join')) throw new Error('Android 未加入房间')

    const openRoom = await androidOpenRoom(android, roomId)
    await sleep(1500)
    const cardWait = await waitAndroidRow(android, utdId, (r) => r.hasCard, 60000, 1000)
    if (!cardWait.ok) {
      const bodyText = await androidBodyText(android).catch(() => '')
      record('UTD', 'Android UTD 卡片出现', 'fail', `openRoom=${JSON.stringify(openRoom)}`, {
        row: cardWait.row,
        body: bodyText.slice(0, 400)
      })
    } else {
      const r0 = cardWait.row
      const noPlain = !r0.text.includes(utdBody)
      record(
        'UTD',
        'UTD 卡片渲染（标题/描述/无明文）',
        r0.cardTitle && r0.cardDesc && noPlain && r0.cardRole === 'note' ? 'pass' : 'fail',
        `title=${r0.cardTitle} descLen=${r0.cardDesc.length} noPlain=${noPlain} role=${r0.cardRole}`
      )
      record(
        'UTD',
        'UTD 卡片操作按钮（重试/查看原始事件）',
        r0.retryButton && r0.toggleButton ? 'pass' : 'fail',
        `retry=${r0.retryButton} toggle=${r0.toggleButton}`
      )

      // 查看原始事件：真实点击展开 → 原始 JSON 不含明文；再次点击收起
      const rowSel = `[data-message-id="${utdId}"]`
      const clickRaw = await android.clickSelector(`${rowSel} [data-testid="decryption-toggle-raw"]`)
      const rawWait = await waitAndroidRow(
        android,
        utdId,
        (r) => r.rawVisible && r.rawText.length > 0,
        15000,
        600
      )
      const rawText = rawWait.row?.rawText ?? ''
      // SDK getEffectiveEvent() 对解密失败事件返回 m.bad.encrypted 占位内容（并主动剔除
      // algorithm/ciphertext/device_id/sender_key/session_id），因此断言原始事件 JSON 含
      // event_id 与密文/失败标记，且不泄露明文。
      const rawHasCipherMarker =
        rawText.includes('m.room.encrypted') || rawText.includes('m.bad.encrypted') || rawText.includes('ciphertext')
      const rawOk = rawWait.ok && rawText.includes(utdId) && rawHasCipherMarker && !rawText.includes(utdBody)
      record(
        'UTD',
        '查看原始事件（展开原始密文 JSON、无明文）',
        rawOk ? 'pass' : 'fail',
        `click=${JSON.stringify(clickRaw)} rawLen=${rawText.length} preview=${rawText.replace(/\s+/g, ' ').slice(0, 140)}`
      )
      const clickHide = await android.clickSelector(`${rowSel} [data-testid="decryption-toggle-raw"]`)
      const hideWait = await waitAndroidRow(android, utdId, (r) => !r.rawVisible, 8000, 500)
      record('UTD', '再次点击隐藏原始事件', hideWait.ok ? 'pass' : 'fail', `click=${JSON.stringify(clickHide)}`)

      // 真实点击重试 → 标准 to-device m.room_key_request
      // Tauri 运行时 Matrix HTTP 走 nativeFetch，不经过 WebView 网络栈（CDP Network 捕获不到），
      // 因此包装 SDK DeviceKeysManager.sendToDevice，断言实际发出的协议载荷。
      const reqSpy = await installKeyReqSpy(android)
      const reqStart = reqSpy?.start ?? 0
      const clickRetry1 = await android.clickSelector(`${rowSel} [data-testid="decryption-retry"]`)
      const reqWait = await waitKeyReq(android, reqStart, 20000)
      const reqEntry = reqWait.entry
      const reqDevices = reqEntry?.messages?.[b.userId] ?? {}
      const reqDeviceIds = Object.keys(reqDevices)
      const firstMsg = reqDeviceIds.length ? reqDevices[reqDeviceIds[0]] : null
      const keyBody = firstMsg?.body ?? {}
      const reqOk =
        reqSpy?.ok &&
        reqWait.ok &&
        firstMsg?.action === 'request' &&
        typeof keyBody.session_id === 'string' &&
        keyBody.session_id.length > 0 &&
        typeof keyBody.sender_key === 'string' &&
        keyBody.sender_key.length > 0 &&
        keyBody.room_id === roomId &&
        reqDeviceIds.includes(idB.deviceId) &&
        !reqDeviceIds.includes(dev2.deviceId)
      record(
        'UTD',
        '点击重试发出标准 m.room_key_request',
        reqOk ? 'pass' : 'fail',
        reqWait.ok
          ? `clicked=${clickRetry1.ok} action=${firstMsg?.action} devices=${reqDeviceIds.join(',')} request_id=${String(firstMsg?.request_id ?? 'missing')} session_id=${keyBody.session_id ? 'ok' : 'missing'} sender_key=${keyBody.sender_key ? 'ok' : 'missing'} room=${keyBody.room_id === roomId}`
          : `spy=${JSON.stringify(reqSpy)} clicked=${JSON.stringify(clickRetry1)} 20s 未捕获 m.room_key_request`,
        reqOk
          ? { action: firstMsg.action, devices: reqDeviceIds, request_id: firstMsg.request_id }
          : { reqSpy, clickRetry1, reqWait, console: android.consoleLogs.filter((l) => /room_key|密钥|key request/i.test(l.text)).slice(-5) }
      )

      // 同账号设备互信：B1 ↔ B2
      await refreshDevicesOnPage(pageB.page, b.userId)
      await refreshDevicesOnPage(pageA.page, a.userId)
      const andRefresh = await android
        .evaluate(`(async () => {
          try {
            const m = await import('/src/services/matrix/index.ts');
            const c = m.matrixClientService.getClient();
            const map = await c.getCrypto().getUserDeviceInfo([${JSON.stringify(b.userId)}], true);
            return JSON.stringify({ ok: true, devices: map?.get?.(${JSON.stringify(b.userId)})?.keys ? [...map.get(${JSON.stringify(b.userId)}).keys()] : [] });
          } catch (e) { return JSON.stringify({ ok: false, err: String(e).slice(0, 120) }); }
        })()`)
        .catch((e) => String(e).slice(0, 120))
      const [t1, t2] = await Promise.all([
        trustOnPage(pageB.page, b.userId, dev2.deviceId),
        waitAndroidTrust(android, b.userId, idB.deviceId)
      ])
      record(
        'UTD',
        '同账号设备互信（B1↔B2 verifyDevice）',
        t1.ok && t2.ok ? 'pass' : 'fail',
        `B1→B2=${t1.ok}${t1.ok ? '' : `(${t1.err})`} B2→B1=${t2.ok}${t2.ok ? '' : `(${t2.err})`} androidDevices=${andRefresh}`
      )

      // 互信后：先观察是否自动自愈，否则再次真实点击重试
      const autoHeal = await waitAndroidRow(android, utdId, (r) => !r.hasCard && r.text.includes(utdBody), 12000, 1000)
      let retry2 = null
      let heal = autoHeal
      if (!autoHeal.ok) {
        retry2 = await android.clickSelector(`${rowSel} [data-testid="decryption-retry"]`)
        heal = await waitAndroidRow(android, utdId, (r) => !r.hasCard && r.text.includes(utdBody), 90000, 1000)
      }
      record(
        'UTD',
        '互信后重试触发旧设备转发密钥并自愈（卡片卸载、正文出现）',
        heal.ok ? 'pass' : 'fail',
        heal.ok
          ? `auto=${autoHeal.ok} retry2=${JSON.stringify(retry2)} bodyPreview=${String(heal.row?.text ?? '').replace(/\s+/g, ' ').slice(0, 80)}`
          : `auto=${autoHeal.ok} retry2=${JSON.stringify(retry2)} row=${JSON.stringify(heal.row).slice(0, 300)}`
      )
      if (!heal.ok) {
        const keyLogs = android.consoleLogs
          .filter((l) => /room_key|forward|olm|megolm|decrypt|key request/i.test(l.text))
          .slice(-6)
        record('UTD', '自愈失败诊断', 'info', `androidLogs=${JSON.stringify(keyLogs)}`, {
          toDevice: android.toDeviceRequests.slice(-4).map((r) => r.url)
        })
      }
    }

    // A 刷新 B 设备列表，确保后续新消息覆盖 B2 新设备
    const refreshed = await refreshDevicesOnPage(pageA.page, b.userId)
    record(
      'M3',
      'A 刷新 B 设备列表',
      'info',
      `devices=${JSON.stringify(refreshed.devices)} containsB2=${Boolean(refreshed.devices?.includes(dev2?.deviceId))}`
    )

    // D2 长文本 / 换行 / emoji 渲染与横向溢出边界
    const d2Token = `长文本-${TAG}`
    const d2Body = `第一行 ${d2Token} 😀🎉\n第二行 emoji 👍\n${'超长中文用于换行与溢出边界验证'.repeat(6)}${'W'.repeat(120)}`
    const d2Sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', { msgtype: 'm.text', body: d2Body })
    const d2Wait = d2Sent.ok
      ? await waitAndroidRow(android, d2Sent.eventId, (r) => r.text.includes(d2Token), 45000, 1000)
      : { ok: false, row: null }
    const d2Row = d2Wait.row
    const d2ContentOk =
      d2Wait.ok &&
      d2Row.text.includes('第一行') &&
      d2Row.text.includes('第二行') &&
      d2Row.text.includes('😀') &&
      d2Row.text.includes('🎉') &&
      d2Row.text.includes('👍') &&
      /第一行[\s\S]*\n[\s\S]*第二行/.test(d2Row.text)
    record(
      'D2',
      '长文本/换行/emoji 渲染',
      d2ContentOk ? 'pass' : 'fail',
      d2Wait.ok
        ? `len=${d2Row.text.length} emoji=${d2Row.text.includes('😀') && d2Row.text.includes('👍')} newline=${/第一行[\s\S]*\n[\s\S]*第二行/.test(d2Row.text)}`
        : `未渲染（sent=${JSON.stringify(d2Sent)}）`
    )
    const d2BubbleOk =
      Boolean(d2Row?.bubbleRect) &&
      d2Row.bubbleRect.right <= d2Row.viewport.w + 1 &&
      d2Row.bubbleRect.left >= -1 &&
      d2Row.bubbleOverflow !== null &&
      d2Row.bubbleOverflow <= 1 &&
      d2Row.docOverflow <= 1
    record(
      'D2',
      '长文本气泡与页面无横向溢出',
      d2BubbleOk ? 'pass' : 'fail',
      d2Row
        ? `bubble=${JSON.stringify(d2Row.bubbleRect)} viewport=${JSON.stringify(d2Row.viewport)} bubbleOverflow=${d2Row.bubbleOverflow} rowOverflow=${d2Row.rowOverflow} docOverflow=${d2Row.docOverflow}`
        : '无行数据'
    )

    // D9 链接渲染：复制图标 + 链接卡片
    const linkUrl = `https://example.com/tjg-${TAG}`
    const d9Sent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
      msgtype: 'm.text',
      body: `链接渲染 ${linkUrl}`
    })
    const d9Wait = d9Sent.ok
      ? await waitAndroidRow(
          android,
          d9Sent.eventId,
          (r) => r.text.includes(linkUrl) && r.copyIcon && r.textCard,
          45000,
          1000
        )
      : { ok: false, row: null }
    const d9Row = d9Wait.row
    const d9Ok =
      d9Wait.ok &&
      d9Row.copyIcon &&
      d9Row.textCard &&
      String(d9Row.textCardTitle ?? '').includes(linkUrl)
    record(
      'D9',
      '链接渲染（复制图标 + 链接卡片）',
      d9Ok ? 'pass' : 'fail',
      d9Row
        ? `url=${d9Row.text.includes(linkUrl)} copyIcon=${d9Row.copyIcon} textCard=${d9Row.textCard} title=${String(d9Row.textCardTitle ?? '').slice(0, 60)}`
        : `未渲染（sent=${JSON.stringify(d9Sent)}）`
    )

    // D10 回复引用块
    const replySrcToken = `被回复的消息 ${TAG}`
    const srcSent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
      msgtype: 'm.text',
      body: replySrcToken
    })
    if (srcSent.ok) {
      await waitAndroidRow(android, srcSent.eventId, (r) => r.text.includes(replySrcToken), 45000, 1000)
    }
    const replyToken = `回复正文 ${TAG}`
    const replySent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
      msgtype: 'm.text',
      body: `> ${replySrcToken}\n\n${replyToken}`,
      'm.relates_to': { 'm.in_reply_to': { event_id: srcSent.eventId } }
    })
    const d10Wait = replySent.ok
      ? await waitAndroidRow(
          android,
          replySent.eventId,
          (r) => r.hasReply && r.replyBody && r.replyBody.includes(replySrcToken) && r.text.includes(replyToken),
          45000,
          1000
        )
      : { ok: false, row: null }
    const d10Row = d10Wait.row
    record(
      'D10',
      '回复引用块渲染',
      d10Wait.ok && d10Row.hasReply && d10Row.replyBody.includes(replySrcToken) && d10Row.text.includes(replyToken) ? 'pass' : 'fail',
      d10Row
        ? `hasReply=${d10Row.hasReply} replyBody=${String(d10Row.replyBody ?? '').slice(0, 80)} body=${d10Row.text.includes(replyToken)}`
        : `未渲染（sent=${JSON.stringify(replySent)}）`
    )

    // D13 编辑：正文替换 + 已编辑标记
    const editBeforeToken = `原始内容 ${TAG}`
    const editedToken = `已编辑正文 ${TAG}`
    const origSent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
      msgtype: 'm.text',
      body: editBeforeToken
    })
    if (origSent.ok) {
      await waitAndroidRow(android, origSent.eventId, (r) => r.text.includes(editBeforeToken), 45000, 1000)
    }
    const editSent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
      msgtype: 'm.text',
      body: `* ${editedToken}`,
      'm.new_content': { msgtype: 'm.text', body: editedToken },
      'm.relates_to': { rel_type: 'm.replace', event_id: origSent.eventId }
    })
    const d13Wait = editSent.ok
      ? await waitAndroidRow(
          android,
          origSent.eventId,
          (r) => r.text.includes(editedToken) && !r.text.includes(editBeforeToken) && Boolean(r.pillText),
          45000,
          1000
        )
      : { ok: false, row: null }
    const d13Row = d13Wait.row
    const d13Ok =
      d13Wait.ok &&
      d13Row.text.includes(editedToken) &&
      !d13Row.text.includes(editBeforeToken) &&
      Boolean(d13Row.pillText)
    record(
      'D13',
      '编辑正文替换 + 已编辑标记',
      d13Ok ? 'pass' : 'fail',
      d13Row
        ? `edited=${d13Row.text.includes(editedToken)} oldGone=${!d13Row.text.includes(editBeforeToken)} pill=${JSON.stringify(d13Row.pillText)}`
        : `未渲染（sent=${JSON.stringify(editSent)}）`
    )

    // D16 reaction 芯片（key 使用中文「点赞」，展示映射为 👍）
    const reactionKey = '点赞'
    const reactSent = await sendEventOnPage(pageA.page, roomId, 'm.reaction', {
      'm.relates_to': { rel_type: 'm.annotation', event_id: d2Sent.eventId, key: reactionKey }
    })
    const d16Wait = reactSent.ok
      ? await waitAndroidRow(
          android,
          d2Sent.eventId,
          (r) => r.chips.length > 0 && r.chips.some((c) => c.count === '1'),
          45000,
          1000
        )
      : { ok: false, row: null }
    const d16Row = d16Wait.row
    const chip = d16Row?.chips?.[0] ?? null
    const d16Ok = d16Wait.ok && chip && chip.emoji === '👍' && chip.count === '1'
    record(
      'D16',
      'reaction 芯片渲染（👍 计数 1）',
      d16Ok ? 'pass' : 'fail',
      d16Row
        ? `chips=${JSON.stringify(d16Row.chips)}`
        : `未渲染（sent=${JSON.stringify(reactSent)}）`
    )

    // D14 撤回：原文消失且显示撤回态
    const redactToken = `这条会被撤回 ${TAG}`
    const redactSent = await sendEventOnPage(pageA.page, roomId, 'm.room.message', {
      msgtype: 'm.text',
      body: redactToken
    })
    if (redactSent.ok) {
      await waitAndroidRow(android, redactSent.eventId, (r) => r.text.includes(redactToken), 45000, 1000)
    }
    const redact = redactSent.ok ? await redactOnPage(pageA.page, roomId, redactSent.eventId) : { ok: false }
    const redDeadline = Date.now() + 30000
    let redRow = null
    let redBody = ''
    let redGone = false
    while (Date.now() < redDeadline) {
      redRow = await readAndroidRow(android, redactSent.eventId).catch(() => null)
      redBody = await androidBodyText(android).catch(() => '')
      if (!redBody.includes(redactToken) && (!redRow?.found || !redRow.text.includes(redactToken))) {
        redGone = true
        break
      }
      await sleep(1000)
    }
    const recallUi = redRow?.found ? /撤回|recall/i.test(redRow.text) : true
    record(
      'D14',
      '撤回后原文消失且显示撤回态',
      redGone && recallUi ? 'pass' : 'fail',
      `redact=${JSON.stringify(redact)} gone=${redGone} rowFound=${Boolean(redRow?.found)} recallUi=${recallUi} rowText=${String(redRow?.text ?? '').replace(/\s+/g, ' ').slice(0, 80)}`
    )

    const errAnd = android.consoleLogs.filter((l) => l.type === 'error')
    const errA = pageA.logs.filter((l) => l.type === 'error')
    const errB = pageB.logs.filter((l) => l.type === 'error')
    record(
      'M9',
      '页面错误日志',
      errAnd.length + errA.length + errB.length ? 'info' : 'pass',
      `A=${errA.length} B1=${errB.length} Android=${errAnd.length}`,
      { a: errA.slice(-3), b1: errB.slice(-3), android: errAnd.slice(-3) }
    )
  } catch (error) {
    record('XX', '流程中断', 'fail', error instanceof Error ? error.message : String(error))
  } finally {
    if (android) android.close()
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
    if (ctx.a) log(`复现信息：账号 ${ctx.a.username} / ${ctx.b.username}（密码 ${PASSWORD}），房间 ${ctx.roomId}`)
  }
  process.exitCode = summary.fail === 0 ? 0 : 1
}

main().catch((e) => {
  console.error('脚本异常:', e)
  process.exitCode = 2
})
