/**
 * 路由集: desktop
 * 依据：断言桌面次级路由 DOM（`/window/chat/:roomId`），以及已下线的无入口路由
 * （`/addGroupVerify`、`/trendradar`、`/fileManager`、`/dynamic*`）落回 404。
 * 移动 dev server（5210）没有这些路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
import { expect, test } from '@playwright/test'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'
import { bootstrapDesktopHarness } from './support/session'

const DESKTOP_RUNTIME_ISSUE_OPTIONS = {
  componentResolveErrorMessage: '次级路由不应出现桌面端组件解析失败'
}

const REMOVED_DESKTOP_ROUTES = ['/addGroupVerify', '/trendradar', '/fileManager', '/dynamic', '/dynamicDetail']

test.describe('Desktop Secondary Routes', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '次级路由走查仅在桌面项目下运行')
    await bootstrapDesktopHarness(page)
  })

  test('renders not-found for removed legacy routes without product entry', async ({ page }) => {
    const runtimeIssues = createRuntimeIssueCollector(page)

    for (const route of REMOVED_DESKTOP_ROUTES) {
      await page.goto(route)
      await expect(page.locator('.not-found-page')).toBeVisible()
    }

    expectNoRuntimeIssues(runtimeIssues, DESKTOP_RUNTIME_ISSUE_OPTIONS)
  })

  test('renders independent chat window shell', async ({ page }) => {
    const runtimeIssues = createRuntimeIssueCollector(page)

    await page.goto('/window/chat/e2e-room')

    // 私密聊天门禁在冷启动深链会先等 client 就绪（最长 8s）再判定私密房；
    // mock 会话没有 client，路由导航会等满超时才放行，因此这里放宽等待上限。
    await expect(page.locator('.window-chat-container')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.window-chat-container__header')).toBeVisible()

    expectNoRuntimeIssues(runtimeIssues, DESKTOP_RUNTIME_ISSUE_OPTIONS)
  })
})
