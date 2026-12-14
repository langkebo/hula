/**
 * 路由集: desktop
 * 依据：只断言桌面路由 DOM（`.login-box` / `/settings` / `/message` …）；移动 dev server（5210）没有这些路由。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 名单逐条比对）。
 */
/**
 * §20.3 KPI #2 scenario #30 — Capability missing → fallback UI.
 *
 * 覆盖设置页能力降级链路（`useSettingsShell.matchesCapability`）：
 *   - 能力表为空（服务端不声明 voip / friend-list / admin-api / burn-after-read）
 *     ⇒ 依赖这些能力的页签从导航中消失，而不是渲染成可点但报错的假入口。
 *   - `encryption` 页签保留；CAP-08 后 E2EE 只读只认本地 crypto 初始化失败
 *     （`cryptoInitFailed`），服务端不宣告 `m.room.encryption` 不再触发只读兜底；
 *     初始化失败时才挂出 `[data-testid="e2ee-unsupported"]`。
 *   - 能力恢复（`m.voice: { enabled: true }`）后 voiceVideo 页签重新出现。
 *
 * 能力探测在 mock 会话下不会发生（没有 matrix client），
 * 因此用 `markCapabilitiesLoaded` 直接写入 capability store，见 support/session.ts。
 */
import { expect, test } from '@playwright/test'
import { bootstrapDesktopHarness, markCapabilitiesLoaded } from './support/session'

const PREFERENCES_PATH = '/settings?tab=preferences'

test.describe('§20.3 #30 Capability missing → fallback UI', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '能力降级链路仅在桌面项目下运行')
    await bootstrapDesktopHarness(page)
  })

  test('hides capability-gated tabs and keeps encryption available until crypto init fails', async ({ page }) => {
    await page.goto(PREFERENCES_PATH)
    await page.waitForLoadState('networkidle')
    // E2EE 属客户端能力（CAP-08），服务端 `m.room.encryption: { enabled: false }` 不再触发只读降级。
    await markCapabilitiesLoaded(page, { capabilities: { 'm.room.encryption': { enabled: false } } })

    // 无能力依赖的页签正常渲染，侧栏不再停留在骨架屏
    await expect(page.locator('#settings-tab-preferences')).toBeVisible()
    await expect(page.locator('[data-testid="settings-sidebar-skeleton"]')).toHaveCount(0)

    // 依赖 voip / friend-list / admin-api / burn-after-read 的页签全部隐藏
    await expect(page.locator('#settings-tab-voiceVideo')).toHaveCount(0)
    await expect(page.locator('#settings-tab-friends')).toHaveCount(0)
    await expect(page.locator('#settings-tab-mjolnir')).toHaveCount(0)
    await expect(page.locator('#settings-tab-burnAfterRead')).toHaveCount(0)

    // encryption 页签保留，且不因服务端能力声明降级为只读
    await expect(page.locator('#settings-tab-encryption')).toBeVisible()
    await page.locator('#settings-tab-encryption').click()
    await expect(page).toHaveURL(/tab=encryption/)
    await expect(page.locator('[data-testid="e2ee-unsupported"]')).toHaveCount(0)
    // 等待挂载期的加密状态加载结束，否则它稍后调用 loadCryptoInitStatus 会覆盖注入的状态
    await expect(page.locator('.encryption-settings [role="alert"]')).toBeVisible()

    // 本地 crypto 尝试初始化且失败时，整页降级为只读并挂出兜底提示
    await page.evaluate(async () => {
      const modulePath = '/src/stores/domains/settings/encryption.ts'
      const { useEncryptionStore } = (await import(/* @vite-ignore */ modulePath)) as {
        useEncryptionStore: (pinia?: unknown) => { cryptoInitFailed: boolean }
      }
      useEncryptionStore((window as Window & { pinia?: unknown }).pinia).cryptoInitFailed = true
    })
    await expect(page.locator('[data-testid="e2ee-unsupported"]')).toBeVisible()
  })

  test('restores capability-gated tab once the server declares m.voice', async ({ page }) => {
    await page.goto(PREFERENCES_PATH)
    await page.waitForLoadState('networkidle')
    await markCapabilitiesLoaded(page, { capabilities: { 'm.voice': { enabled: true } } })

    await expect(page.locator('#settings-tab-voiceVideo')).toBeVisible()
    // 未被声明为可用的能力仍然按缺失处理
    await expect(page.locator('#settings-tab-friends')).toHaveCount(0)

    await page.locator('#settings-tab-voiceVideo').click()
    await expect(page).toHaveURL(/tab=voiceVideo/)
    await expect(page.locator('#settings-tab-voiceVideo')).toHaveAttribute('aria-selected', 'true')
  })
})
