/**
 * 路由集: desktop
 * 依据：只断言桌面路由 DOM（`.login-box` / `/settings` / `/message` …）；移动 dev server（5210）没有这些路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
import { expect, test } from '@playwright/test'
import { provisionLivePeerPair, readLiveHomeserverUrl } from './support/liveAccount'
import {
  bootstrapMatrixLivePage,
  collectMatrixLiveSessionDebugSnapshot,
  createLiveProbeMessage,
  getMatrixLivePeerSkipReason,
  getMatrixLiveRoomSkipReason,
  getMatrixLiveSkipReason,
  loginToMatrixLive,
  type MatrixLiveEnv,
  openConfiguredRoom,
  openMessageWorkspace,
  readMatrixLiveEnv,
  resolveLiveTimelineTextCandidate,
  roomContainsMessage,
  sendTextMessageToRoom,
  waitForLiveSessions
} from './support/matrixLive'

const matrixLiveEnv = readMatrixLiveEnv()

test.describe('Matrix Live Desktop Flows', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(180_000)

  test.beforeEach(async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', 'matrix-live 仅在桌面 Chromium 项目下运行')

    const skipReason = getMatrixLiveSkipReason(matrixLiveEnv)
    test.skip(Boolean(skipReason), skipReason ?? '')

    await bootstrapMatrixLivePage(page, matrixLiveEnv)
  })

  test('logs in against a live homeserver and opens the message workspace', async ({ page }) => {
    await loginToMatrixLive(page, matrixLiveEnv)
    await openMessageWorkspace(page)
    await waitForLiveSessions(page)

    await expect(page.locator('.message-list-page')).toBeVisible()
    await expect(page.locator('.message-session-toolbar')).toBeVisible()
  })

  /**
   * SDK-1 回归（2026-11-05）：`mxc://` 只能在解析后以 http(s) 形式出现在 DOM 里。
   *
   * 历史上 `MatrixClient` 没有 `mxcUrlToHttp`，调用方拿到 undefined 后把原始
   * `mxc://` 写进 `img.src`，webview 静默加载失败（头像/图片全白）。
   * 这里做**否定式断言**：登录后的消息工作区里不允许出现 `img[src^="mxc://"]`。
   * 不需要上传文件，只要有可登录的 live 后端即可跑。
   */
  test('渲染层不得残留裸 mxc:// 的图片地址', async ({ page }) => {
    await loginToMatrixLive(page, matrixLiveEnv)
    await openMessageWorkspace(page)
    await waitForLiveSessions(page)

    // 等一次列表渲染，把懒加载的头像也带出来
    await expect(page.locator('.message-list-page')).toBeVisible()
    const rawMxcImages = page.locator('img[src^="mxc://"]')
    await expect(rawMxcImages).toHaveCount(0)

    // 背景图同理（部分头像用 CSS background-image）
    const rawMxcBackgrounds = await page.evaluate(() => {
      const hits: string[] = []
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
        const bg = getComputedStyle(el).backgroundImage
        if (bg.includes('mxc://')) hits.push(el.className || el.tagName)
      }
      return hits
    })
    expect(rawMxcBackgrounds, `以下元素仍在使用裸 mxc://：${rawMxcBackgrounds.join(' | ')}`).toEqual([])
  })

  test('sends a probe message into the configured encrypted room', async ({ page }) => {
    const roomSkipReason = getMatrixLiveRoomSkipReason(matrixLiveEnv)
    test.skip(Boolean(roomSkipReason), roomSkipReason ? `发送探针消息需要目标房间：${roomSkipReason}` : '')

    await loginToMatrixLive(page, matrixLiveEnv)
    await openMessageWorkspace(page)
    await waitForLiveSessions(page)
    const targetRoomId = await openConfiguredRoom(page, matrixLiveEnv)

    const probeText = createLiveProbeMessage(matrixLiveEnv)
    const eventId = await sendTextMessageToRoom(page, targetRoomId, probeText)

    expect(eventId).toBeTruthy()
    await expect
      .poll(() => roomContainsMessage(page, targetRoomId, probeText), {
        timeout: 120_000,
        message: '等待探针消息回写到已登录用户的加密时间线'
      })
      .toBe(true)
  })

  test('loads the configured decrypted timeline sample from the encrypted room', async ({ page }) => {
    const roomSkipReason = getMatrixLiveRoomSkipReason(matrixLiveEnv)
    test.skip(Boolean(roomSkipReason), roomSkipReason ? `校验解密时间线需要目标房间：${roomSkipReason}` : '')
    await loginToMatrixLive(page, matrixLiveEnv)
    await openMessageWorkspace(page)
    await waitForLiveSessions(page)
    const targetRoomId = await openConfiguredRoom(page, matrixLiveEnv)
    let expectedTimelineText: string | null = null
    try {
      await expect
        .poll(
          async () => {
            expectedTimelineText = await resolveLiveTimelineTextCandidate(
              page,
              targetRoomId,
              matrixLiveEnv.expectedTimelineText
            )
            return expectedTimelineText
          },
          {
            timeout: 30_000,
            message: '等待目标房间出现可用于解密校验的明文时间线样本'
          }
        )
        .not.toBeNull()
    } catch {
      expectedTimelineText = `${createLiveProbeMessage(matrixLiveEnv)} [timeline-sample]`
      const eventId = await sendTextMessageToRoom(page, targetRoomId, expectedTimelineText)
      expect(eventId).toBeTruthy()
    }
    if (!expectedTimelineText) {
      throw new Error('未能解析出可用于解密校验的明文时间线样本')
    }
    const resolvedExpectedTimelineText = expectedTimelineText

    await expect
      .poll(() => roomContainsMessage(page, targetRoomId, resolvedExpectedTimelineText), {
        timeout: 120_000,
        message: '等待已配置的加密消息完成同步与解密'
      })
      .toBe(true)
  })

  test('delivers a probe message across two live Matrix accounts', async ({ browser, page }) => {
    let env: MatrixLiveEnv = matrixLiveEnv
    const peerSkipReason = getMatrixLivePeerSkipReason(env)
    if (peerSkipReason) {
      test.skip(env.authStrategy === 'restore-token', peerSkipReason)
      const provisioned = await provisionLivePeerPair(readLiveHomeserverUrl(), {
        username: env.username,
        password: env.password
      })
      env = {
        ...env,
        peerUsername: provisioned.peer.username,
        peerPassword: provisioned.peer.password,
        peerUserId: provisioned.peer.userId,
        peerAccessToken: provisioned.peer.accessToken,
        peerRefreshToken: provisioned.peer.refreshToken,
        peerDisplayName: provisioned.peer.displayName,
        roomId: provisioned.roomId,
        roomName: ''
      }
    } else {
      const roomSkipReason = getMatrixLiveRoomSkipReason(env)
      test.skip(Boolean(roomSkipReason), roomSkipReason ? `双账号收发需要目标房间：${roomSkipReason}` : '')
    }

    const receiverContext = await browser.newContext()
    const receiverPage = await receiverContext.newPage()

    try {
      await bootstrapMatrixLivePage(receiverPage, env)

      await Promise.all([loginToMatrixLive(page, env, 'primary'), loginToMatrixLive(receiverPage, env, 'peer')])

      await Promise.all([openMessageWorkspace(page), openMessageWorkspace(receiverPage)])
      await Promise.all([waitForLiveSessions(page), waitForLiveSessions(receiverPage)])
      const [senderRoomId, receiverRoomId] = await Promise.all([
        openConfiguredRoom(page, env),
        openConfiguredRoom(receiverPage, env)
      ])

      const probeText = createLiveProbeMessage(matrixLiveEnv)
      const eventId = await sendTextMessageToRoom(page, senderRoomId, probeText)

      expect(eventId).toBeTruthy()
      try {
        await expect
          .poll(() => roomContainsMessage(receiverPage, receiverRoomId, probeText), {
            timeout: 120_000,
            message: '等待第二个账号同步并解密发送端发出的消息'
          })
          .toBe(true)
      } catch (error) {
        const [senderSnapshot, receiverSnapshot] = await Promise.all([
          collectMatrixLiveSessionDebugSnapshot(page, senderRoomId),
          collectMatrixLiveSessionDebugSnapshot(receiverPage, receiverRoomId)
        ])
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(
          `${message}\nsender snapshot: ${JSON.stringify(senderSnapshot)}\nreceiver snapshot: ${JSON.stringify(receiverSnapshot)}`
        )
      }
    } finally {
      await receiverContext.close()
    }
  })
})
