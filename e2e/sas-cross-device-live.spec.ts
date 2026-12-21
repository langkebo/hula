/**
 * 路由集: desktop
 * 依据：验证跨设备 SAS 验证在 synapse-rust 环境下的真实运行时链路（审计报告 §0.3 第 12 条 /
 *       §5.2 P1「跨设备 SAS」live 验证欠账）。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 的 DESKTOP_ONLY_SPECS 逐条比对）。
 */
/**
 * 跨设备 SAS 验证（live，synapse-rust）。
 *
 * 链路：自注册全新账号 → 同一账号在两个独立浏览器上下文各做一次密码登录（生成两台不同设备）
 * → 两端等待交叉签名与设备目录就绪 → 设备 A 通过应用验证服务向设备 B 发起 SAS 验证
 * → 设备 B 从待处理列表接收入站请求 → 两端等待 SAS 视图并比对 emoji/decimal 完全一致
 * → 两端并行确认 → 断言双向设备均进入已验证状态，且全程无运行时错误。
 *
 * 运行：`MATRIX_LIVE_E2E=1 MATRIX_LIVE_HOMESERVER_URL=http://127.0.0.1:8008 CI= pnpm playwright test e2e/sas-cross-device-live.spec.ts --project=desktop-chromium`
 */
import { expect, test } from '@playwright/test'
import {
  buildLiveEnv,
  getLiveAccountSkipReason,
  queryLiveAccountCrossSigningKeys,
  readLiveHomeserverUrl,
  registerLiveAccount
} from './support/liveAccount'
import {
  acceptLiveVerification,
  confirmLiveSas,
  readLiveBrowserSession,
  startLiveSasVerification,
  waitLiveBrowserDeviceKnown,
  waitLiveDeviceVerified,
  waitLivePendingVerification,
  waitLiveSasView
} from './support/liveP1Flows'
import { bootstrapMatrixLivePage, loginToMatrixLive } from './support/matrixLive'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'

const DEFAULT_LOCAL_UNLOCK_PASSWORD = 'TjgE2ELocalUnlock!123'

test.describe('跨设备 SAS 验证（live）', () => {
  test.skip(!process.env.MATRIX_LIVE_E2E, getLiveAccountSkipReason() ?? '')
  test.setTimeout(600_000)

  test('两台设备完成 SAS 验证并互相标记为已验证', async ({ browser }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '该用例仅在桌面 Chromium 项目下运行')

    const homeserverUrl = readLiveHomeserverUrl()
    const account = await registerLiveAccount(homeserverUrl, { prefix: 'saslive' })
    const env = buildLiveEnv({ account })
    env.localUnlockPassword =
      env.localUnlockPassword || process.env.MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD?.trim() || DEFAULT_LOCAL_UNLOCK_PASSWORD

    const contextA = await browser.newContext()
    const contextB = await browser.newContext()
    try {
      const pageA = await contextA.newPage()
      const pageB = await contextB.newPage()
      const issuesA = createRuntimeIssueCollector(pageA)
      const issuesB = createRuntimeIssueCollector(pageB)

      // 1. 两个独立上下文各登录一次（无 device_id → 同一账号生成两台设备）
      await bootstrapMatrixLivePage(pageA, env)
      await loginToMatrixLive(pageA, env)
      await expect
        .poll(() => queryLiveAccountCrossSigningKeys(homeserverUrl, account.accessToken, account.userId), {
          timeout: 90_000,
          intervals: [1000, 2000, 3000]
        })
        .toEqual({ masterKey: true, selfSigningKey: true })

      await bootstrapMatrixLivePage(pageB, env)
      await loginToMatrixLive(pageB, env)

      // 2. 两端 crypto 就绪并取到各自设备 ID
      await expect
        .poll(async () => (await readLiveBrowserSession(pageA)).cryptoReady, {
          timeout: 90_000,
          intervals: [500, 1000, 2000]
        })
        .toBe(true)
      await expect
        .poll(async () => (await readLiveBrowserSession(pageB)).cryptoReady, {
          timeout: 90_000,
          intervals: [500, 1000, 2000]
        })
        .toBe(true)

      const sessionA = await readLiveBrowserSession(pageA)
      const sessionB = await readLiveBrowserSession(pageB)
      expect(sessionA.userId).toBe(account.userId)
      expect(sessionB.userId).toBe(account.userId)
      expect(sessionA.deviceId, '设备 A 应有 deviceId').not.toBe('')
      expect(sessionB.deviceId, '设备 B 应有 deviceId').not.toBe('')
      expect(sessionA.deviceId, '两次登录应落在不同设备上').not.toBe(sessionB.deviceId)

      // 3. 两端设备目录互相同步到对方设备
      const [aKnowsB, bKnowsA] = await Promise.all([
        waitLiveBrowserDeviceKnown(pageA, account.userId, sessionB.deviceId),
        waitLiveBrowserDeviceKnown(pageB, account.userId, sessionA.deviceId)
      ])
      expect(aKnowsB, '设备 A 应能感知设备 B').toBe(true)
      expect(bKnowsA, '设备 B 应能感知设备 A').toBe(true)

      // 4. 设备 A 发起 SAS 验证，设备 B 收到入站请求并接受
      const transactionId = await startLiveSasVerification(pageA, sessionB.deviceId)
      expect(transactionId, '发起 SAS 应返回 transactionId').not.toBe('')
      expect(await waitLivePendingVerification(pageB, transactionId), '设备 B 应收到待处理验证请求').toBe(true)
      await acceptLiveVerification(pageB, transactionId)

      // 5. 两端等待 SAS 视图，断言双方短认证串完全一致
      const [viewA, viewB] = await Promise.all([
        waitLiveSasView(pageA, transactionId),
        waitLiveSasView(pageB, transactionId)
      ])
      expect(viewA.emoji.length, 'SAS 应产出 emoji 短认证串').toBeGreaterThan(0)
      expect(viewA.emoji).toEqual(viewB.emoji)
      expect(viewA.decimal).toEqual(viewB.decimal)

      // 6. 两端并行确认（避免一端等待对端 MAC 抖动）
      await Promise.all([confirmLiveSas(pageA, transactionId), confirmLiveSas(pageB, transactionId)])

      // 7. 双向设备进入已验证状态
      const [aVerifiedB, bVerifiedA] = await Promise.all([
        waitLiveDeviceVerified(pageA, account.userId, sessionB.deviceId),
        waitLiveDeviceVerified(pageB, account.userId, sessionA.deviceId)
      ])
      expect(aVerifiedB, '设备 A 应将设备 B 标记为已验证').toBe(true)
      expect(bVerifiedA, '设备 B 应将设备 A 标记为已验证').toBe(true)

      expectNoRuntimeIssues(issuesA)
      expectNoRuntimeIssues(issuesB)
    } finally {
      await contextA.close()
      await contextB.close()
    }
  })
})
