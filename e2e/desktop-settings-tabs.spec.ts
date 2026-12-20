/**
 * 路由集: desktop
 * 依据：逐一点击桌面 /settings 侧栏页签并断言 `#settings-tab-panel` 面板与 `aria-selected`；移动 dev server（5210）没有该路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
import { expect, test } from '@playwright/test'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'
import { bootstrapDesktopHarness, markCapabilitiesLoaded } from './support/session'

const DESKTOP_RUNTIME_ISSUE_OPTIONS = {
  componentResolveErrorMessage: '设置页签不应出现桌面端组件解析失败'
}

test.describe('Desktop Settings Tabs', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '设置页签走查仅在桌面项目下运行')
    await bootstrapDesktopHarness(page)
  })

  test('renders every available settings tab panel with aria-selected in sync', async ({ page }) => {
    const runtimeIssues = createRuntimeIssueCollector(page)

    await page.goto('/settings?tab=account')
    await page.waitForLoadState('networkidle')
    await markCapabilitiesLoaded(page)

    const tabButtons = page.locator('[role="tablist"] [role="tab"]')
    await expect(tabButtons.first()).toBeVisible()

    const tabIds = await tabButtons.evaluateAll((nodes) => nodes.map((node) => node.id))
    expect(tabIds.length).toBeGreaterThanOrEqual(8)

    for (const tabId of tabIds) {
      const tab = page.locator(`#${tabId}`)
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      await expect(tab).toHaveAttribute('aria-controls', 'settings-tab-panel')
      await expect(page.locator('#settings-tab-panel')).toBeVisible()
    }

    expectNoRuntimeIssues(runtimeIssues, DESKTOP_RUNTIME_ISSUE_OPTIONS)
  })
})
