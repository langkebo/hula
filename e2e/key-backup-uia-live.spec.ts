/**
 * 路由集: desktop
 * 依据：验证需 UIA（用户交互式认证）的密钥备份删除在 synapse-rust 环境下的真实运行时链路
 *       （审计报告 §0.3 第 12 条 / §5.2 P1「需 UIA 的备份删除」live 验证欠账）。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 的 DESKTOP_ONLY_SPECS 逐条比对）。
 */
/**
 * 需 UIA 的密钥备份删除（live，synapse-rust）。
 *
 * 链路：自注册全新账号 → 密码登录并等待交叉签名就绪 → 通过应用密钥备份服务创建备份版本
 * → 清除会话 UIA 密码后走真实 `useBackupDeleteWithUia().requestDelete`：服务端 401 挑战
 * 打开密码弹窗（无凭据时目标版本仍存在）→ 弹窗输入密码 `confirmUia` 重试成功，服务端版本消失
 * → 写入会话 UIA 密码后再次创建版本并直接删除（会话凭据路径），服务端版本消失。
 *
 * 运行：`MATRIX_LIVE_E2E=1 MATRIX_LIVE_HOMESERVER_URL=http://127.0.0.1:8008 CI= pnpm playwright test e2e/key-backup-uia-live.spec.ts --project=desktop-chromium`
 */
import { expect, test } from '@playwright/test'
import {
  buildLiveEnv,
  getLiveAccountSkipReason,
  queryLiveAccountCrossSigningKeys,
  readLiveHomeserverUrl,
  registerLiveAccount
} from './support/liveAccount'
import { readLiveKeyBackupVersionExists } from './support/liveEncryption'
import {
  clearLiveSessionUiaPassword,
  confirmLiveBackupDeleteUia,
  createLiveKeyBackupVersion,
  readLiveBrowserSession,
  requestLiveBackupDelete,
  setLiveSessionUiaPassword
} from './support/liveP1Flows'
import { bootstrapMatrixLivePage, loginToMatrixLive } from './support/matrixLive'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'

const DEFAULT_LOCAL_UNLOCK_PASSWORD = 'TjgE2ELocalUnlock!123'

test.describe('需 UIA 的密钥备份删除（live）', () => {
  test.skip(!process.env.MATRIX_LIVE_E2E, getLiveAccountSkipReason() ?? '')
  test.setTimeout(600_000)

  test('无凭据触发 UIA 挑战并经弹窗密码重试删除，会话凭据路径直接删除', async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '该用例仅在桌面 Chromium 项目下运行')

    const issues = createRuntimeIssueCollector(page)
    const homeserverUrl = readLiveHomeserverUrl()
    const account = await registerLiveAccount(homeserverUrl, { prefix: 'backupuia' })
    const env = buildLiveEnv({ account })
    env.localUnlockPassword =
      env.localUnlockPassword || process.env.MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD?.trim() || DEFAULT_LOCAL_UNLOCK_PASSWORD

    // 1. 密码登录并等待 E2EE bootstrap（交叉签名 + crypto）就绪
    await bootstrapMatrixLivePage(page, env)
    await loginToMatrixLive(page, env)
    await expect
      .poll(() => queryLiveAccountCrossSigningKeys(homeserverUrl, account.accessToken, account.userId), {
        timeout: 90_000,
        intervals: [1000, 2000, 3000]
      })
      .toEqual({ masterKey: true, selfSigningKey: true })
    await expect
      .poll(async () => (await readLiveBrowserSession(page)).cryptoReady, {
        timeout: 90_000,
        intervals: [500, 1000, 2000]
      })
      .toBe(true)

    // 2. 通过应用服务层创建一个备份版本
    const challengeVersion = await createLiveKeyBackupVersion(page, `live-uia-pubkey-${Date.now()}`)
    expect(challengeVersion, '创建备份版本应返回 version').not.toBe('')
    expect(await readLiveKeyBackupVersionExists(homeserverUrl, account.accessToken, challengeVersion)).toBe(true)

    // 3. 无凭据路径：清除会话 UIA 密码 → 删除被服务端 UIA 挑战拦截并打开密码弹窗
    await clearLiveSessionUiaPassword(page)
    const requested = await requestLiveBackupDelete(page, challengeVersion)
    expect(requested).toEqual({ deleted: false, needsUia: true, hasError: false, dialogVisible: true })
    expect(
      await readLiveKeyBackupVersionExists(homeserverUrl, account.accessToken, challengeVersion),
      '未通过 UIA 时服务端不应删除备份版本'
    ).toBe(true)

    // 4. 弹窗输入密码重试：删除成功且弹窗关闭，服务端版本消失
    const confirmed = await confirmLiveBackupDeleteUia(page, account.password)
    expect(confirmed).toEqual({ confirmed: true, dialogVisible: false })
    await expect
      .poll(() => readLiveKeyBackupVersionExists(homeserverUrl, account.accessToken, challengeVersion), {
        timeout: 30_000,
        intervals: [500, 1000, 2000]
      })
      .toBe(false)

    // 5. 会话凭据路径：写入会话 UIA 密码后再次创建版本并直接删除成功
    const sessionVersion = await createLiveKeyBackupVersion(page, `live-uia-pubkey-${Date.now()}-2`)
    expect(sessionVersion, '第二次创建备份版本应返回 version').not.toBe('')
    expect(await readLiveKeyBackupVersionExists(homeserverUrl, account.accessToken, sessionVersion)).toBe(true)
    await setLiveSessionUiaPassword(page, account.password)
    const direct = await requestLiveBackupDelete(page, sessionVersion)
    expect(direct).toEqual({ deleted: true, needsUia: false, hasError: false, dialogVisible: false })
    await expect
      .poll(() => readLiveKeyBackupVersionExists(homeserverUrl, account.accessToken, sessionVersion), {
        timeout: 30_000,
        intervals: [500, 1000, 2000]
      })
      .toBe(false)

    expectNoRuntimeIssues(issues)
  })
})
