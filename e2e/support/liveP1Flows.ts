/**
 * P1 live 验证夹具：需 UIA 的密钥备份删除 + 跨设备 SAS 验证。
 *
 * 仅用于 e2e 取证（审计报告 §0.3 第 12 条 / §5.2 P1），不进入生产代码；
 * 浏览器侧动作全部走应用服务层与真实 composable 入口。
 */
import type { Page } from '@playwright/test'

const CLIENT_MODULE_PATH = '/src/services/matrix/MatrixClientService.ts'
const CREDENTIAL_MODULE_PATH = '/src/services/matrix/crypto/crossSigningLoginCredential.ts'
const KEY_BACKUP_MODULE_PATH = '/src/services/matrix/crypto/MatrixKeyBackupService.ts'
const CRYPTO_MODULE_PATH = '/src/services/matrix/crypto/MatrixCryptoService.ts'
const BACKUP_UIA_COMPOSABLE_PATH = '/src/composables/encryption/useBackupDeleteWithUia.ts'
const VERIFICATION_MODULE_PATH = '/src/services/matrix/crypto/MatrixVerificationService.ts'

export interface LiveBrowserSession {
  userId: string
  deviceId: string
  cryptoReady: boolean
}

/** 读取当前浏览器页面的登录身份、设备 ID 与 crypto 是否就绪。 */
export const readLiveBrowserSession = (page: Page): Promise<LiveBrowserSession> =>
  page.evaluate(async (clientPath) => {
    const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
      matrixClientService: {
        getClient: () => {
          getUserId: () => string | null
          getDeviceId: () => string | null
          getCrypto?: () => unknown
        } | null
      }
    }
    const client = matrixClientService.getClient()
    return {
      userId: client?.getUserId?.() ?? '',
      deviceId: client?.getDeviceId?.() ?? '',
      cryptoReady: Boolean(client?.getCrypto?.())
    }
  }, CLIENT_MODULE_PATH)

interface CryptoDeviceShape {
  getDeviceVerificationStatus: (userId: string, deviceId: string) => Promise<unknown>
}

/**
 * 等待当前页的 crypto 知道对端设备。
 * 先通过应用加密服务触发 SDK 重新拉取被跟踪用户的设备密钥（`refreshTrackedDeviceKeys`），
 * 再轮询本地设备验证状态；SDK 在下一次 sync 完成后发送 `/keys/query`，故按周期重新触发。
 */
export const waitLiveBrowserDeviceKnown = (
  page: Page,
  userId: string,
  deviceId: string,
  timeoutMs = 120_000
): Promise<boolean> =>
  page.evaluate(
    async ({ clientPath, cryptoPath, targetUserId, targetDeviceId, timeout }) => {
      const readCrypto = async (): Promise<CryptoDeviceShape | null> => {
        const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
          matrixClientService: {
            getClient: () => { getCrypto?: () => CryptoDeviceShape | null } | null
          }
        }
        return matrixClientService.getClient()?.getCrypto?.() ?? null
      }
      const refreshTrackedDeviceKeys = async (): Promise<void> => {
        const { matrixCryptoService } = (await import(/* @vite-ignore */ cryptoPath)) as {
          matrixCryptoService: { refreshTrackedDeviceKeys: () => Promise<boolean> }
        }
        await matrixCryptoService.refreshTrackedDeviceKeys()
      }

      let lastRefreshAt = 0
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        if (Date.now() - lastRefreshAt >= 5_000) {
          lastRefreshAt = Date.now()
          try {
            await refreshTrackedDeviceKeys()
          } catch {
            // 加密未就绪时忽略，下一轮重试
          }
        }
        const crypto = await readCrypto()
        if (crypto) {
          try {
            const status = await crypto.getDeviceVerificationStatus(targetUserId, targetDeviceId)
            if (status) return true
          } catch {
            // 设备密钥尚未同步，继续轮询
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      return false
    },
    {
      clientPath: CLIENT_MODULE_PATH,
      cryptoPath: CRYPTO_MODULE_PATH,
      targetUserId: userId,
      targetDeviceId: deviceId,
      timeout: timeoutMs
    }
  )

/** 通过应用验证服务向指定设备发起 SAS 验证，返回 transactionId。 */
export const startLiveSasVerification = (page: Page, deviceId: string): Promise<string> =>
  page.evaluate(
    async ({ modulePath, targetDeviceId }) => {
      const { matrixVerificationService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixVerificationService: {
          startSasVerificationWithCurrentUser: (deviceId: string) => Promise<string>
        }
      }
      return matrixVerificationService.startSasVerificationWithCurrentUser(targetDeviceId)
    },
    { modulePath: VERIFICATION_MODULE_PATH, targetDeviceId: deviceId }
  )

/** 等待当前页的验证服务收到指定 transactionId 的待处理请求。 */
export const waitLivePendingVerification = (page: Page, transactionId: string, timeoutMs = 60_000): Promise<boolean> =>
  page.evaluate(
    async ({ modulePath, targetTransactionId, timeout }) => {
      const { matrixVerificationService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixVerificationService: {
          getPendingVerifications: () => Promise<Array<{ transactionId: string }>>
        }
      }
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        try {
          const pending = await matrixVerificationService.getPendingVerifications()
          if (pending.some((item) => item.transactionId === targetTransactionId)) {
            return true
          }
        } catch {
          // reconcile 可能短暂失败，继续轮询
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
      return false
    },
    { modulePath: VERIFICATION_MODULE_PATH, targetTransactionId: transactionId, timeout: timeoutMs }
  )

/** 接收入站验证请求。 */
export const acceptLiveVerification = (page: Page, transactionId: string): Promise<void> =>
  page.evaluate(
    async ({ modulePath, targetTransactionId }) => {
      const { matrixVerificationService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixVerificationService: { acceptVerification: (transactionId: string) => Promise<void> }
      }
      await matrixVerificationService.acceptVerification(targetTransactionId)
    },
    { modulePath: VERIFICATION_MODULE_PATH, targetTransactionId: transactionId }
  )

export interface LiveSasSnapshot {
  emoji: string[][]
  decimal: number[] | null
}

/** 等待本端 SAS 视图就绪，返回可序列化的 emoji/decimal 快照。 */
export const waitLiveSasView = (page: Page, transactionId: string, timeoutMs = 90_000): Promise<LiveSasSnapshot> =>
  page.evaluate(
    async ({ modulePath, targetTransactionId, timeout }) => {
      const { matrixVerificationService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixVerificationService: {
          waitForSasView: (
            transactionId: string,
            options?: { timeoutMs?: number; intervalMs?: number }
          ) => Promise<{ emoji: ReadonlyArray<readonly [string, string]>; decimal: readonly number[] | null }>
        }
      }
      const view = await matrixVerificationService.waitForSasView(targetTransactionId, {
        timeoutMs: timeout,
        intervalMs: 300
      })
      return {
        emoji: view.emoji.map(([glyph, name]) => [glyph, name]),
        decimal: view.decimal ? [...view.decimal] : null
      }
    },
    { modulePath: VERIFICATION_MODULE_PATH, targetTransactionId: transactionId, timeout: timeoutMs }
  )

/** 确认 SAS 短认证串一致。 */
export const confirmLiveSas = (page: Page, transactionId: string): Promise<void> =>
  page.evaluate(
    async ({ modulePath, targetTransactionId }) => {
      const { matrixVerificationService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixVerificationService: { confirmSas: (transactionId: string) => Promise<void> }
      }
      await matrixVerificationService.confirmSas(targetTransactionId)
    },
    { modulePath: VERIFICATION_MODULE_PATH, targetTransactionId: transactionId }
  )

/** 等待本端把对端设备标记为已验证。 */
export const waitLiveDeviceVerified = (
  page: Page,
  userId: string,
  deviceId: string,
  timeoutMs = 90_000
): Promise<boolean> =>
  page.evaluate(
    async ({ modulePath, targetUserId, targetDeviceId, timeout }) => {
      const { matrixVerificationService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixVerificationService: {
          waitForDeviceVerified: (
            userId: string,
            deviceId: string,
            options?: { timeoutMs?: number; intervalMs?: number }
          ) => Promise<boolean>
        }
      }
      return matrixVerificationService.waitForDeviceVerified(targetUserId, targetDeviceId, {
        timeoutMs: timeout,
        intervalMs: 1000
      })
    },
    { modulePath: VERIFICATION_MODULE_PATH, targetUserId: userId, targetDeviceId: deviceId, timeout: timeoutMs }
  )

/** 通过应用密钥备份服务创建一个备份版本，返回 version。 */
export const createLiveKeyBackupVersion = (page: Page, publicKey: string): Promise<string> =>
  page.evaluate(
    async ({ modulePath, backupPublicKey }) => {
      const { matrixKeyBackupService } = (await import(/* @vite-ignore */ modulePath)) as {
        matrixKeyBackupService: {
          createKeyBackupVersion: (request: {
            algorithm: string
            auth_data: { public_key: string }
          }) => Promise<{ version: string }>
        }
      }
      const res = await matrixKeyBackupService.createKeyBackupVersion({
        algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2',
        auth_data: { public_key: backupPublicKey }
      })
      return res?.version ?? ''
    },
    { modulePath: KEY_BACKUP_MODULE_PATH, backupPublicKey: publicKey }
  )

/** 清除会话级 UIA 密码，强制删除请求走服务端 UIA 挑战。 */
export const clearLiveSessionUiaPassword = (page: Page): Promise<void> =>
  page.evaluate(async (modulePath) => {
    const mod = (await import(/* @vite-ignore */ modulePath)) as { clearSessionUiaPassword: () => void }
    mod.clearSessionUiaPassword()
  }, CREDENTIAL_MODULE_PATH)

/** 写入会话级 UIA 密码（模拟密码登录后会话凭据可用的状态）。 */
export const setLiveSessionUiaPassword = (page: Page, password: string): Promise<void> =>
  page.evaluate(
    async ({ modulePath, value }) => {
      const mod = (await import(/* @vite-ignore */ modulePath)) as {
        setSessionUiaPassword: (password: string) => void
      }
      mod.setSessionUiaPassword(value)
    },
    { modulePath: CREDENTIAL_MODULE_PATH, value: password }
  )

export interface LiveBackupDeleteRequestResult {
  deleted: boolean
  needsUia: boolean
  hasError: boolean
  dialogVisible: boolean
}

/** 走真实 `useBackupDeleteWithUia().requestDelete` 发起删除，返回挑战态。 */
export const requestLiveBackupDelete = (page: Page, version: string): Promise<LiveBackupDeleteRequestResult> =>
  page.evaluate(
    async ({ composablePath, targetVersion }) => {
      const { useBackupDeleteWithUia } = (await import(/* @vite-ignore */ composablePath)) as {
        useBackupDeleteWithUia: (options?: { onDeleted?: () => void | Promise<void> }) => {
          uiaDialogVisible: { value: boolean }
          uiaPassword: { value: string }
          requestDelete: (version: string) => Promise<{ deleted: boolean; needsUia: boolean; error?: unknown }>
          confirmUia: () => Promise<boolean>
        }
      }
      const flow = useBackupDeleteWithUia()
      const runtimeWindow = window as Window & { __tjgBackupDeleteUiaFlow?: typeof flow }
      runtimeWindow.__tjgBackupDeleteUiaFlow = flow
      const result = await flow.requestDelete(targetVersion)
      return {
        deleted: result.deleted,
        needsUia: result.needsUia,
        hasError: Boolean(result.error),
        dialogVisible: Boolean(flow.uiaDialogVisible.value)
      }
    },
    { composablePath: BACKUP_UIA_COMPOSABLE_PATH, targetVersion: version }
  )

export interface LiveBackupDeleteConfirmResult {
  confirmed: boolean
  dialogVisible: boolean
}

/** 在 UIA 弹窗中输入密码并 `confirmUia` 重试删除。 */
export const confirmLiveBackupDeleteUia = (page: Page, password: string): Promise<LiveBackupDeleteConfirmResult> =>
  page.evaluate(async (value) => {
    const runtimeWindow = window as Window & {
      __tjgBackupDeleteUiaFlow?: {
        uiaDialogVisible: { value: boolean }
        uiaPassword: { value: string }
        confirmUia: () => Promise<boolean>
      }
    }
    const flow = runtimeWindow.__tjgBackupDeleteUiaFlow
    if (!flow) throw new Error('未找到备份删除 UIA 流程实例')
    flow.uiaPassword.value = value
    const confirmed = await flow.confirmUia()
    return { confirmed, dialogVisible: Boolean(flow.uiaDialogVisible.value) }
  }, password)
