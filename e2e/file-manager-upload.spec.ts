/**
 * 路由集: desktop
 * 依据：断言桌面独立文件管理器窗口（`/fileManager`）上传入口 DOM；移动路由集（5210）没有该路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
import { expect, type Page, test } from '@playwright/test'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'
import { bootstrapDesktopHarness } from './support/session'

const DESKTOP_RUNTIME_ISSUE_OPTIONS = {
  componentResolveErrorMessage: '文件管理器不应出现桌面端组件解析失败'
}

const installFileManagerStubs = async (page: Page) => {
  await page.addInitScript(() => {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> }).__TAURI_INTERNALS__
    if (!internals || typeof internals.invoke !== 'function') return
    const originalInvoke = internals.invoke as (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
    internals.invoke = async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'query_files') return { timeGroupedFiles: [], userList: [] }
      if (cmd === 'get_navigation_items') return []
      return originalInvoke(cmd, args)
    }
  })
}

test.describe('File Manager Upload Entry', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '文件管理器上传入口走查仅在桌面项目下运行')
    await bootstrapDesktopHarness(page)
    await installFileManagerStubs(page)
  })

  test('renders upload toolbar with target selector and disabled button', async ({ page }) => {
    const runtimeIssues = createRuntimeIssueCollector(page)

    await page.goto('/fileManager')

    const toolbar = page.locator('[data-testid="file-manager-upload-toolbar"]')
    await expect(toolbar).toBeVisible()

    const button = page.locator('[data-testid="file-manager-upload-button"]')
    await expect(button).toBeVisible()
    await expect(button).toBeDisabled()
    await expect(button).toContainText('上传文件')

    const input = page.locator('[data-testid="file-manager-upload-input"]')
    await expect(input).toHaveCount(1)
    await expect(input).toHaveAttribute('type', 'file')

    expectNoRuntimeIssues(runtimeIssues, DESKTOP_RUNTIME_ISSUE_OPTIONS)
  })
})
