/**
 * 路由集: desktop
 * 依据：验证应用真实入口 `useEncryption().resetCrossSigning({ password })` 调用 SDK
 *       `resetEncryption` 后，在 synapse-rust 环境重置服务端加密状态仍能恢复登录与解密
 *       （审计报告 §0.3 第 11 条 / §6 L463 运行时验证欠账）。
 * 校验：`tests/lint/e2e-route-sets.test.ts`（与 `e2e/specRouteSets.ts` 的 DESKTOP_ONLY_SPECS 逐条比对）。
 */
/**
 * resetEncryption 重置后恢复登录与解密（live，synapse-rust）。
 *
 * 链路：自注册全新账号 → 密码登录并自动 bootstrap 交叉签名 → 创建加密房间并发送
 * 加密消息（基线可解密）→ 通过真实 composable 入口执行 resetCrossSigning（密码 UIA）
 * → 断言服务端交叉签名公钥更新、旧备份删除且新备份创建、4S 清空 → 同会话继续加密/解密
 * → 整页重载清掉登录态后重新密码登录 → 再次发送加密消息并解密成功。
 *
 * 运行：`MATRIX_LIVE_E2E=1 MATRIX_LIVE_HOMESERVER_URL=http://127.0.0.1:8008 CI= pnpm playwright test e2e/reset-encryption-live.spec.ts --project=desktop-chromium`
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
  clientEncryptionReady,
  clientHasRoom,
  createEncryptedRoomViaClient,
  readEventDecryptionState,
  readLiveAccountDataContent,
  readLiveCrossSigningPublicKeys,
  readLiveKeyBackupVersion,
  readLiveKeyBackupVersionExists,
  resetEncryptionViaApp,
  sendEncryptedMessage
} from './support/liveEncryption'
import { bootstrapMatrixLivePage, loginToMatrixLive } from './support/matrixLive'
import { createRuntimeIssueCollector, expectNoRuntimeIssues } from './support/runtimeIssues'

const DEFAULT_LOCAL_UNLOCK_PASSWORD = 'TjgE2ELocalUnlock!123'

test.describe('resetEncryption 重置后恢复登录与解密（live）', () => {
  test.skip(!process.env.MATRIX_LIVE_E2E, getLiveAccountSkipReason() ?? '')
  test.setTimeout(600_000)

  test('重置后服务端密钥更新，且可继续加密、重新登录并解密', async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', '该用例仅在桌面 Chromium 项目下运行')

    const issues = createRuntimeIssueCollector(page)
    const homeserverUrl = readLiveHomeserverUrl()
    const account = await registerLiveAccount(homeserverUrl, { prefix: 'resetenc' })
    const env = buildLiveEnv({ account })
    env.localUnlockPassword =
      env.localUnlockPassword || process.env.MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD?.trim() || DEFAULT_LOCAL_UNLOCK_PASSWORD

    // 1. 密码登录并等待 E2EE bootstrap 自动建立交叉签名
    await bootstrapMatrixLivePage(page, env)
    await loginToMatrixLive(page, env)
    await expect
      .poll(() => queryLiveAccountCrossSigningKeys(homeserverUrl, account.accessToken, account.userId), {
        timeout: 90_000,
        intervals: [1000, 2000, 3000]
      })
      .toEqual({ masterKey: true, selfSigningKey: true })

    // 2. 创建加密房间并发送首条加密消息，确认重置前 E2EE 基线
    const roomId = await createEncryptedRoomViaClient(page, `resetenc-${Date.now()}`)
    const markerBefore = `__e2e_reset_before_${Date.now()}__`
    const beforeMessage = await sendEncryptedMessage(page, roomId, markerBefore)
    expect(beforeMessage.sessionId, '重置前的加密消息应带 Megolm session_id').not.toBe('')
    await expect
      .poll(() => readEventDecryptionState(page, roomId, beforeMessage.eventId), {
        timeout: 30_000,
        intervals: [500, 1000, 2000]
      })
      .toMatchObject({ found: true, decryptionFailure: false })
    const beforeDecrypted = await readEventDecryptionState(page, roomId, beforeMessage.eventId)
    expect(beforeDecrypted.body).toContain(markerBefore)

    // 3. 记录重置前服务端状态
    const beforeKeys = await readLiveCrossSigningPublicKeys(homeserverUrl, account.accessToken, account.userId)
    expect(beforeKeys.masterKey, '重置前应存在主签名公钥').not.toBe('')
    expect(beforeKeys.selfSigningKey, '重置前应存在自签名公钥').not.toBe('')
    const beforeBackup = await readLiveKeyBackupVersion(homeserverUrl, account.accessToken)

    // 4. 走应用真实入口执行 resetEncryption（密码 UIA）
    await resetEncryptionViaApp(page, account.password)

    // 5. 服务端状态：交叉签名公钥已更新（三把均存在且主/自签名公钥变化）
    await expect
      .poll(
        async () => {
          const keys = await readLiveCrossSigningPublicKeys(homeserverUrl, account.accessToken, account.userId)
          return Boolean(
            keys.masterKey &&
              keys.selfSigningKey &&
              keys.userSigningKey &&
              keys.masterKey !== beforeKeys.masterKey &&
              keys.selfSigningKey !== beforeKeys.selfSigningKey
          )
        },
        { timeout: 60_000, intervals: [1000, 2000, 3000], message: '重置后服务端应出现新的交叉签名公钥' }
      )
      .toBe(true)
    const afterKeys = await readLiveCrossSigningPublicKeys(homeserverUrl, account.accessToken, account.userId)
    expect(afterKeys.masterKey).not.toBe(beforeKeys.masterKey)
    expect(afterKeys.selfSigningKey).not.toBe(beforeKeys.selfSigningKey)
    expect(afterKeys.userSigningKey, '重置后应存在用户签名公钥').not.toBe('')

    // 6. 服务端状态：旧密钥备份删除、新密钥备份创建
    await expect
      .poll(
        async () => {
          const backup = await readLiveKeyBackupVersion(homeserverUrl, account.accessToken)
          return Boolean(backup?.version && backup.version !== beforeBackup?.version)
        },
        { timeout: 60_000, intervals: [1000, 2000, 3000], message: '重置后应创建新的密钥备份版本' }
      )
      .toBe(true)
    const afterBackup = await readLiveKeyBackupVersion(homeserverUrl, account.accessToken)
    expect(afterBackup?.version, '重置后应存在密钥备份版本').toBeTruthy()
    const oldBackupVersion = beforeBackup?.version
    if (oldBackupVersion) {
      expect(afterBackup?.version).not.toBe(oldBackupVersion)
      await expect
        .poll(() => readLiveKeyBackupVersionExists(homeserverUrl, account.accessToken, oldBackupVersion), {
          timeout: 30_000,
          message: '重置后旧密钥备份版本应被删除'
        })
        .toBe(false)
    }

    // 7. 服务端状态：4S 已清空（默认 key 指针与交叉签名密文均被置空）
    const defaultKey = await readLiveAccountDataContent(
      homeserverUrl,
      account.accessToken,
      account.userId,
      'm.secret_storage.default_key'
    )
    expect(defaultKey ?? {}, '重置后 4S 默认密钥指针应为空').not.toHaveProperty('key')
    const masterSecret = await readLiveAccountDataContent(
      homeserverUrl,
      account.accessToken,
      account.userId,
      'm.cross_signing.master'
    )
    expect(masterSecret ?? {}, '重置后 4S 交叉签名密文应被清空').not.toHaveProperty('encrypted')

    // 8. 重置后同会话继续加密/解密
    const markerAfter = `__e2e_reset_after_${Date.now()}__`
    const afterMessage = await sendEncryptedMessage(page, roomId, markerAfter)
    expect(afterMessage.sessionId, '重置后的加密消息应带 Megolm session_id').not.toBe('')
    await expect
      .poll(() => readEventDecryptionState(page, roomId, afterMessage.eventId), {
        timeout: 60_000,
        intervals: [500, 1000, 2000],
        message: '重置后同会话发送的加密消息应能正常解密'
      })
      .toMatchObject({ found: true, decryptionFailure: false })
    const afterDecrypted = await readEventDecryptionState(page, roomId, afterMessage.eventId)
    expect(afterDecrypted.body).toContain(markerAfter)

    // 9. 整页重载清掉仅存内存的登录态；持久化自动解锁脚本按标记重新武装后执行密码登录
    await page.addInitScript(() => {
      ;(window as Window & { __TJG_AUTO_UNLOCK_ENABLED__?: boolean }).__TJG_AUTO_UNLOCK_ENABLED__ = true
    })
    await page.reload()
    await loginToMatrixLive(page, env)

    // 10. 重新登录后仍可同步加密房间并继续加密/解密
    await expect
      .poll(() => clientHasRoom(page, roomId), {
        timeout: 90_000,
        intervals: [1000, 2000, 3000],
        message: '重新登录后应重新同步到加密房间'
      })
      .toBe(true)
    await expect
      .poll(() => clientEncryptionReady(page, roomId), {
        timeout: 90_000,
        intervals: [1000, 2000, 3000],
        message: '重新登录后应完成客户端 E2EE 初始化'
      })
      .toBe(true)
    const markerRelogin = `__e2e_reset_relogin_${Date.now()}__`
    const reloginMessage = await sendEncryptedMessage(page, roomId, markerRelogin)
    expect(reloginMessage.sessionId, '重新登录后的加密消息应带 Megolm session_id').not.toBe('')
    await expect
      .poll(() => readEventDecryptionState(page, roomId, reloginMessage.eventId), {
        timeout: 60_000,
        intervals: [500, 1000, 2000],
        message: '重新登录后发送的加密消息应能正常解密'
      })
      .toMatchObject({ found: true, decryptionFailure: false })
    const reloginDecrypted = await readEventDecryptionState(page, roomId, reloginMessage.eventId)
    expect(reloginDecrypted.body).toContain(markerRelogin)

    expectNoRuntimeIssues(issues)
  })
})
