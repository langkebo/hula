import { deleteSecureSecret, getSecureSecret, setSecureSecret } from '@/services/secure/secureStorage'
import { createLogger } from '@/utils/Logger'
import { computeAdminMfaCode, isValidTotpSecret, normalizeTotpSecret } from './adminMfaTotp'

const logger = createLogger('AdminMfaSecret')

/** 安全存储中的管理员 TOTP 密钥键名 */
export const ADMIN_MFA_SECRET_STORAGE_KEY = 'admin_mfa_totp_secret'

/**
 * 管理员 TOTP 密钥管理服务（AD-03）。
 *
 * 密钥只保存在系统安全存储（secureStorage），内存中保留归一化副本供
 * matrix-js-sdk 的同步 `adminMfaCodeProvider` 取码；不得写入 localStorage。
 */
export class AdminMfaSecretService {
  private secret: string | null = null
  private loaded = false
  private loadingPromise: Promise<void> | null = null

  /** 注册 matrix-js-sdk 的管理员 MFA 取码器（需在首次 getAdminManager 前调用） */
  async registerProvider(extendMatrixClient: (opts: { adminMfaCodeProvider: () => string }) => void): Promise<void> {
    await this.ensureLoaded()
    extendMatrixClient({ adminMfaCodeProvider: () => this.getCode() })
    logger.info(`管理员 MFA 取码器已注册: configured=${this.isConfigured()}`)
  }

  /** 从安全存储加载密钥（幂等，并发调用共享同一次加载） */
  async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (!this.loadingPromise) {
      this.loadingPromise = (async () => {
        try {
          const stored = await getSecureSecret(ADMIN_MFA_SECRET_STORAGE_KEY)
          if (stored && isValidTotpSecret(stored)) {
            this.secret = normalizeTotpSecret(stored)
          } else {
            this.secret = null
          }
        } catch (error) {
          logger.warn('加载管理员 MFA 密钥失败', error)
        } finally {
          this.loaded = true
          this.loadingPromise = null
        }
      })()
    }
    await this.loadingPromise
  }

  /** 是否已配置密钥（需先 ensureLoaded 或 setSecret） */
  isConfigured(): boolean {
    return this.secret !== null
  }

  /**
   * 同步生成当前敏感请求应使用的 6 位验证码；未配置密钥时返回空字符串。
   * SDK 会在每个管理员请求上调用 provider 并附加 `x-admin-mfa-code` 请求头。
   */
  getCode(timeMs: number = Date.now()): string {
    if (!this.secret) return ''
    try {
      return computeAdminMfaCode(this.secret, timeMs)
    } catch (error) {
      logger.warn('生成管理员 MFA 验证码失败', error)
      return ''
    }
  }

  /** 校验并保存密钥；返回是否写入安全存储成功 */
  async setSecret(rawSecret: string): Promise<boolean> {
    if (!isValidTotpSecret(rawSecret)) return false
    const normalized = normalizeTotpSecret(rawSecret)
    const saved = await setSecureSecret(ADMIN_MFA_SECRET_STORAGE_KEY, normalized)
    if (!saved) return false
    this.secret = normalized
    this.loaded = true
    return true
  }

  /** 清除密钥（安全存储 + 内存） */
  async clearSecret(): Promise<boolean> {
    this.secret = null
    this.loaded = true
    const removed = await deleteSecureSecret(ADMIN_MFA_SECRET_STORAGE_KEY)
    return removed
  }

  /** 仅测试用：重置内存态 */
  resetForTesting(): void {
    this.secret = null
    this.loaded = false
    this.loadingPromise = null
  }
}

export const adminMfaSecretService = new AdminMfaSecretService()
