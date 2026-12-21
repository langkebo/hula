/**
 * 路由集: desktop
 * 依据：`/fileManager` 为无入口路由，已从桌面路由集下线，访问应落回 404 且不渲染上传入口；
 * 移动路由集（5210）没有该路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
import { expect, test } from '@playwright/test'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'
import { bootstrapDesktopHarness } from './support/session'

const DESKTOP_RUNTIME_ISSUE_OPTIONS = {
  componentResolveErrorMessage: '已下线路由不应出现桌面端组件解析失败'
}

test.describe('Removed File Manager Route', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '路由下线走查仅在桌面项目下运行')
    await bootstrapDesktopHarness(page)
  })

  test('renders not-found and no upload toolbar for /fileManager', async ({ page }) => {
    const runtimeIssues = createRuntimeIssueCollector(page)

    await page.goto('/fileManager')

    await expect(page.locator('.not-found-page')).toBeVisible()
    await expect(page.locator('[data-testid="file-manager-upload-toolbar"]')).toHaveCount(0)

    expectNoRuntimeIssues(runtimeIssues, DESKTOP_RUNTIME_ISSUE_OPTIONS)
  })
})
