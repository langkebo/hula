/**
 * 路由集: desktop
 * 依据：新设备密码登录后 E2EE bootstrap 自动初始化交叉签名（K-22），
 *       通过服务端 `/keys/query` 断言 `master_keys` / `self_signing_keys` 已上传。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 的 DESKTOP_ONLY_SPECS 逐条比对）。
 */
/**
 * 交叉签名自动 bootstrap 回归守卫（live，K-22）。
 *
 * 每次运行自注册一个全新账号（尚无任何交叉签名密钥），走应用真实密码登录入口，
 * 待 E2EE bootstrap 完成后由 Node 侧直接查询服务端 `/keys/query`：
 * 必须出现账号级 `master_keys` 与 `self_signing_keys`。
 *
 * 运行：`MATRIX_LIVE_E2E=1 MATRIX_LIVE_HOMESERVER_URL=http://127.0.0.1:8008 CI= pnpm playwright test e2e/cross-signing-live.spec.ts --project=desktop-chromium`
 */
import { expect, test } from '@playwright/test'
import {
  buildLiveEnv,
  getLiveAccountSkipReason,
  queryLiveAccountCrossSigningKeys,
  readLiveHomeserverUrl,
  registerLiveAccount
} from './support/liveAccount'
import { bootstrapMatrixLivePage, loginToMatrixLive } from './support/matrixLive'

const DEFAULT_LOCAL_UNLOCK_PASSWORD = 'TjgE2ELocalUnlock!123'

test.describe('交叉签名自动初始化（live）', () => {
  test.skip(!process.env.MATRIX_LIVE_E2E, getLiveAccountSkipReason() ?? '')

  test('new device password login bootstraps cross-signing keys', async ({ page }) => {
    expect(test.info().project.name, '此用例断言桌面端登录流程').toContain('desktop')

    const homeserverUrl = readLiveHomeserverUrl()
    const account = await registerLiveAccount(homeserverUrl, { prefix: 'xsign' })
    const env = buildLiveEnv({ account })
    env.localUnlockPassword =
      env.localUnlockPassword || process.env.MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD?.trim() || DEFAULT_LOCAL_UNLOCK_PASSWORD

    await bootstrapMatrixLivePage(page, env)
    await loginToMatrixLive(page, env)

    await expect
      .poll(async () => queryLiveAccountCrossSigningKeys(homeserverUrl, account.accessToken, account.userId), {
        timeout: 90_000,
        intervals: [1000, 2000, 3000]
      })
      .toEqual({ masterKey: true, selfSigningKey: true })
  })
})
