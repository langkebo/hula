# SDK 能力审计与重构实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让恢复登录/密钥恢复等流程直接复用 matrix-js-sdk 成熟能力（`bootstrapCrossSigning({ setupNewCrossSigning: false })` 等），系统性识别并替换前端平行实现，输出完整体检清单。

**Architecture:** 以 `CryptoSDKAdapter` 三个子适配器（Device/KeyBackup/Security）为唯一 SDK 能力出口；新增共享 `crossSigningRecovery` 纯函数，供登录引导与备份恢复共同调用。所有恢复路径必须先判定“4S 有私钥”，再调用 SDK `bootstrapCrossSigning({ setupNewCrossSigning: false })`，并用拒绝回调兜底防止 SDK 在无密钥分支误建新交叉签名身份。

**Tech Stack:** Vue 3 + TypeScript + Pinia + matrix-js-sdk（vendored tarball）+ Vitest。

## Global Constraints

- 简体中文回复；禁止 emoji；日志/文档不得回显恢复密钥、密码、access_token。
- 不修改 `node_modules/matrix-js-sdk` / vendored SDK；不修改 `.rules`；未获授权不 commit/push。
- R1 SDK 优先：能在 `CryptoApi`/SDK 管理器/现有服务层实现的，不得前端自研；自研处须写明检索过的 SDK API 与不可复用原因。
- R2 移动端 admin/AI 零残留；R3 每次提交回答三项校验清单。
- 门禁：`pnpm vue-tsc --noEmit`、`pnpm test:run`、`pnpm check:ratchet`、`pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch`、`pnpm check`。
- 不得以 `setupNewCrossSigning: true` 覆盖账号已有交叉签名身份；恢复路径必须保留拒绝 `authUploadDeviceSigningKeys` 的保护。

---

### Task 1: 登录恢复流程接入 SDK 交叉签名恢复

**Files:**
- Create: `src/services/matrix/crypto/crossSigningRecovery.ts`
- Modify: `src/services/matrix/crypto/cryptoSecurityAdapter.ts`（实际文件名 `CryptoSecurityAdapter.ts`）
- Modify: `src/services/matrix/crypto/CryptoKeyBackupAdapter.ts`
- Modify: `src/services/matrix/crypto/CryptoSDKAdapter.ts`
- Modify: `src/services/matrix/crypto/MatrixE2EEBootstrapService.ts`
- Test: `src/services/matrix/crypto/__tests__/MatrixE2EEBootstrapService.test.ts`

**Interfaces:**
- Produces: `restoreCrossSigningFromSecretStorage(crypto: CryptoApi | null, log?: (msg: string) => void): Promise<'restored' | 'skipped' | 'failed'>`
- Produces: `CryptoSDKAdapter.restoreCrossSigningFromSecretStorage(): Promise<'restored' | 'skipped' | 'failed'>`
- Consumes: `CryptoApi.getCrossSigningStatus()`, `CryptoApi.bootstrapCrossSigning({ setupNewCrossSigning: false, authUploadDeviceSigningKeys })`

- [ ] Step 1: 在 `MatrixE2EEBootstrapService.test.ts` 将“私钥仅在 4S 时跳过自动新建”用例改为断言调用 SDK 恢复（`bootstrapCrossSigning` 收到 `setupNewCrossSigning: false`，`authUploadDeviceSigningKeys` 拒绝，且不调用 `setupCrossSigning({ setupNewCrossSigning: true })`，结果仍为 `secret-storage-recovery`）。
- [ ] Step 2: 运行 `pnpm vitest run src/services/matrix/crypto/__tests__/MatrixE2EEBootstrapService.test.ts`，确认新用例失败。
- [ ] Step 3: 实现共享 helper 并接入 `CryptoSecurityAdapter`/`CryptoSDKAdapter`/`CryptoKeyBackupAdapter`；`autoBootstrapCrossSigning` 调整优先级：`privateKeysInSecretStorage` 判定先于 `publicKeysOnDevice`；4S 有私钥即调用恢复并提前返回。`validateAndSetupE2EE` 在 `privateKeysInSecretStorage && !privateKeysCachedLocally` 时也进入恢复，不因 `crossSigningReady` 为真而跳过。
- [ ] Step 4: 运行定向测试至全绿。
- [ ] Step 5:（不执行 commit，工作区保留）

### Task 2: 备份设置分支与恢复入口统一

**Files:**
- Modify: `src/services/matrix/crypto/CryptoKeyBackupAdapter.ts`（`_doSetupKeyBackup` 分支 1 补交叉签名恢复；复用共享 helper）

- [ ] Step 1: 分支 1（已提供 recoveryKey）在 `crypto.restoreKeyBackup()` 成功后调用共享 helper。
- [ ] Step 2: 运行 `pnpm vitest run src/services/matrix/crypto/__tests__` 验证。

### Task 3: 平行实现审计与替换（R1）

**Files:**
- Audit: `auth/authHelpers.ts`、`auth/MatrixQrLoginSdkService.ts`、`MatrixHttpClient.ts`、`MatrixRawUploadChannel.ts`、`MatrixClientLifecycle.ts`、`crypto/ssssKeyDescription.ts`、`crypto/keyBackupSetupHelpers.ts`、`crypto/MatrixAttachmentEncryptionService.ts`、`crypto/MatrixCryptoService.ts`、`crypto/MatrixKeyBackupService.ts`、`MatrixCapabilityService.ts`、`user/MatrixAccountDataMethods.ts`、`media/mediaUploadHelpers.ts`、`media/mediaDownloadHelpers.ts`、`MatrixOidcService.ts`、`paths/sdkRouteTable*.ts`

- [ ] Step 1: 逐项核对 SDK 导出与服务层封装，判定“可替换 / 需保留兜底 / vendor 端点合法”。
- [ ] Step 2: 仅替换行为等价且可测的项（登录/注册 REST 优先走 SDK `loginRequest`/`registerRequest`/`requestRegisterEmailToken`/`requestPasswordEmailToken`/`setPassword`；`whoami` 走 SDK；能力探测走 `getVersions`/`getCapabilities`/`doesServerSupportUnstableFeature`）。
- [ ] Step 3: 删除被替换的旧逻辑；不可复用项在文档中写明原因（如 sliding sync echo 挂起保护、synapse vendor 端点）。

### Task 4: SDK 能力清单与未集成清单

**Files:**
- Modify: `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md`（或新增同目录审计报告）

- [ ] Step 1: 汇总 `CryptoApi` 全量方法清单与项目集成状态（已集成/未集成/不适用）。
- [ ] Step 2: 列出未集成项及建议动作与优先级。

### Task 5: 回归验证与门禁

- [ ] Step 1: `pnpm vitest run src/services/matrix/crypto/__tests__`
- [ ] Step 2: 依次运行 `pnpm vue-tsc --noEmit`、`pnpm check`、`pnpm check:ratchet`、`pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch`、`pnpm test:run`
- [ ] Step 3: 记录已验证范围与未验证（实机/后端联调）范围，不 commit/push。
