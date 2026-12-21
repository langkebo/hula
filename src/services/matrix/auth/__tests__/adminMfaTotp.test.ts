import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_MFA_SECRET_STORAGE_KEY, AdminMfaSecretService, adminMfaSecretService } from '../AdminMfaSecretService'
import {
  base32Decode,
  computeAdminMfaCode,
  computeTotp,
  isValidTotpSecret,
  normalizeTotpSecret,
  resolveTotpStep
} from '../adminMfaTotp'

const secureStorageMock = vi.hoisted(() => ({
  getSecureSecret: vi.fn(),
  setSecureSecret: vi.fn(),
  deleteSecureSecret: vi.fn()
}))

vi.mock('@/services/secure/secureStorage', () => secureStorageMock)

// RFC 6238 测试密钥：ASCII "12345678901234567890"
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('adminMfaTotp 纯算法', () => {
  it('Base32 解码与归一化', () => {
    expect(normalizeTotpSecret(' gezd gnbv-gy3t qojq==== ')).toBe('GEZDGNBVGY3TQOJQ')
    expect(Array.from(base32Decode('GEZDGNBVGY3TQOJQ'))).toEqual(Array.from(new TextEncoder().encode('1234567890')))
    expect(() => base32Decode('INVALID1')).toThrow()
  })

  it('校验密钥格式', () => {
    expect(isValidTotpSecret(RFC_SECRET)).toBe(true)
    expect(isValidTotpSecret('')).toBe(false)
    expect(isValidTotpSecret('ABC0')).toBe(false)
  })

  it('RFC 6238 标准向量（6 位截断）', () => {
    expect(computeTotp(RFC_SECRET, 1, 6)).toBe('287082')
    expect(computeTotp(RFC_SECRET, 37037036, 6)).toBe('081804')
    expect(computeTotp(RFC_SECRET, 41152263, 6)).toBe('005924')
    expect(computeTotp(RFC_SECRET, 1, 8)).toBe('94287082')
  })

  it('管理员敏感请求取码固定领先当前步 1 步', () => {
    const timeMs = 59_000
    expect(resolveTotpStep(timeMs)).toBe(1)
    expect(computeAdminMfaCode(RFC_SECRET, timeMs)).toBe(computeTotp(RFC_SECRET, 2, 6))
  })
})

describe('AdminMfaSecretService', () => {
  let service: AdminMfaSecretService

  beforeEach(() => {
    vi.clearAllMocks()
    service = new AdminMfaSecretService()
  })

  it('未配置密钥时取码为空字符串', () => {
    expect(service.isConfigured()).toBe(false)
    expect(service.getCode(59_000)).toBe('')
  })

  it('ensureLoaded 从安全存储加载并缓存', async () => {
    secureStorageMock.getSecureSecret.mockResolvedValueOnce(' gezd gnbv gy3t qojq gezd gnbv gy3t qojq ')
    await service.ensureLoaded()
    expect(secureStorageMock.getSecureSecret).toHaveBeenCalledWith(ADMIN_MFA_SECRET_STORAGE_KEY)
    expect(service.isConfigured()).toBe(true)
    expect(service.getCode(59_000)).toBe(computeAdminMfaCode(RFC_SECRET, 59_000))

    await service.ensureLoaded()
    expect(secureStorageMock.getSecureSecret).toHaveBeenCalledTimes(1)
  })

  it('setSecret 拒绝非法密钥且不写入安全存储', async () => {
    await expect(service.setSecret('bad-secret')).resolves.toBe(false)
    expect(secureStorageMock.setSecureSecret).not.toHaveBeenCalled()
    expect(service.isConfigured()).toBe(false)
  })

  it('setSecret 写入归一化密钥，clearSecret 清除', async () => {
    secureStorageMock.setSecureSecret.mockResolvedValueOnce(true)
    await expect(service.setSecret('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).resolves.toBe(true)
    expect(secureStorageMock.setSecureSecret).toHaveBeenCalledWith(ADMIN_MFA_SECRET_STORAGE_KEY, RFC_SECRET)
    expect(service.getCode(59_000)).toBe(computeAdminMfaCode(RFC_SECRET, 59_000))

    secureStorageMock.deleteSecureSecret.mockResolvedValueOnce(true)
    await expect(service.clearSecret()).resolves.toBe(true)
    expect(secureStorageMock.deleteSecureSecret).toHaveBeenCalledWith(ADMIN_MFA_SECRET_STORAGE_KEY)
    expect(service.isConfigured()).toBe(false)
    expect(service.getCode(59_000)).toBe('')
  })

  it('安全存储不可用时 setSecret 返回 false 且不污染内存态', async () => {
    secureStorageMock.setSecureSecret.mockResolvedValueOnce(false)
    await expect(service.setSecret(RFC_SECRET)).resolves.toBe(false)
    expect(service.isConfigured()).toBe(false)
  })
})

describe('adminMfaSecretService 单例', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    adminMfaSecretService.resetForTesting()
  })

  it('ensureLoaded 并发调用共享同一次加载', async () => {
    secureStorageMock.getSecureSecret.mockResolvedValueOnce(RFC_SECRET)
    await Promise.all([adminMfaSecretService.ensureLoaded(), adminMfaSecretService.ensureLoaded()])
    expect(secureStorageMock.getSecureSecret).toHaveBeenCalledTimes(1)
    expect(adminMfaSecretService.isConfigured()).toBe(true)
  })
})
