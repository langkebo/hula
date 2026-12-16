/**
 * 路由集: desktop
 * 依据：只断言桌面路由 DOM（`.login-box` / `/settings` / `/message` …）；移动 dev server（5210）没有这些路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
import { test } from '@playwright/test'
import {
  bootstrapMatrixLivePage,
  getMatrixLiveRoomSkipReason,
  getMatrixLiveSkipReason,
  loginToMatrixLive,
  openConfiguredRoom,
  openMessageWorkspace,
  readMatrixLiveEnv,
  waitForLiveSessions
} from './support/matrixLive'

const env = readMatrixLiveEnv()

test.describe
  .serial('Debug Phase 3', () => {
    test.beforeEach(async ({ page }) => {
      // 这是 live 调试用例：没有 MATRIX_LIVE_* 环境时必须跳过，
      // 否则会在空 homeserver 上走 loginWithPassword → 'Invalid base url'
      const skipReason = getMatrixLiveSkipReason(env)
      test.skip(Boolean(skipReason), skipReason ?? '')
      const roomSkipReason = getMatrixLiveRoomSkipReason(env)
      test.skip(Boolean(roomSkipReason), roomSkipReason ?? '')
      await bootstrapMatrixLivePage(page, env)
    })

    test('debug: open room and check state', async ({ page }) => {
      await loginToMatrixLive(page, env)
      await openMessageWorkspace(page)
      await waitForLiveSessions(page)

      console.log('URL before openConfiguredRoom:', page.url())
      await openConfiguredRoom(page, env)
      console.log('URL after openConfiguredRoom:', page.url())

      await page.waitForTimeout(3000)
      console.log('URL after 3s wait:', page.url())

      const bodyText = await page.locator('body').innerText()
      console.log('Has "No chat selected":', bodyText.includes('No chat selected'))
      console.log('Has "未选择会话":', bodyText.includes('未选择会话'))

      // Check for room detail pane or settings button
      const settingsBtn = page.locator('[data-testid="room-detail-action-settings"]')
      const drawerSettingsBtn = page.locator('[data-testid="room-drawer-settings"]')
      console.log('room-detail-action-settings count:', await settingsBtn.count())
      console.log('room-drawer-settings count:', await drawerSettingsBtn.count())
    })
  })
