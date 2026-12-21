import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { UserVerificationResult } from '@/services/matrix/crypto/cryptoAdapterTypes'

const mocks = vi.hoisted(() => ({
  getUserVerificationStatus: vi.fn()
}))

vi.mock('@/services/matrix/crypto/MatrixCryptoService', () => ({
  matrixCryptoService: { getUserVerificationStatus: mocks.getUserVerificationStatus }
}))

const { resolveUserVerificationState, useUserVerification } = await import('../useUserVerification')

const makeResult = (overrides: Partial<UserVerificationResult> = {}): UserVerificationResult => ({
  verified: false,
  wasCrossSigningVerified: false,
  needsUserApproval: false,
  ...overrides
})

describe('resolveUserVerificationState', () => {
  it('查询失败（null）映射为 unavailable，绝不冒充未验证', () => {
    expect(resolveUserVerificationState(null)).toBe('unavailable')
  })

  it('已验证映射为 verified', () => {
    expect(resolveUserVerificationState(makeResult({ verified: true, wasCrossSigningVerified: true }))).toBe('verified')
  })

  it('曾验证但需要用户确认映射为 needs-approval', () => {
    expect(resolveUserVerificationState(makeResult({ needsUserApproval: true }))).toBe('needs-approval')
    expect(resolveUserVerificationState(makeResult({ wasCrossSigningVerified: true }))).toBe('needs-approval')
  })

  it('从未验证映射为 unverified', () => {
    expect(resolveUserVerificationState(makeResult())).toBe('unverified')
  })
})

describe('useUserVerification', () => {
  beforeEach(() => {
    mocks.getUserVerificationStatus.mockReset()
  })

  it('立即查询并映射已通过验证的用户', async () => {
    mocks.getUserVerificationStatus.mockResolvedValue(makeResult({ verified: true }))

    const { state, loading } = useUserVerification(ref('@alice:example.com'))
    expect(mocks.getUserVerificationStatus).toHaveBeenCalledWith('@alice:example.com')
    expect(loading.value).toBe(true)

    await flushPromises()

    expect(state.value).toBe('verified')
    expect(loading.value).toBe(false)
  })

  it('服务层降级返回 null 时展示 unavailable', async () => {
    mocks.getUserVerificationStatus.mockResolvedValue(null)

    const { state } = useUserVerification(ref('@alice:example.com'))
    await flushPromises()

    expect(state.value).toBe('unavailable')
  })

  it('查询抛错时降级为 unavailable，不向上抛出', async () => {
    mocks.getUserVerificationStatus.mockRejectedValue(new Error('boom'))

    const { state, loading } = useUserVerification(ref('@alice:example.com'))
    await flushPromises()

    expect(state.value).toBe('unavailable')
    expect(loading.value).toBe(false)
  })

  it('userId 为空时保持 unavailable 且不发请求', async () => {
    const { state } = useUserVerification(ref(null))
    await flushPromises()

    expect(mocks.getUserVerificationStatus).not.toHaveBeenCalled()
    expect(state.value).toBe('unavailable')
  })

  it('切换 userId 时先重置为 unavailable，并丢弃过期响应', async () => {
    let resolveFirst!: (value: UserVerificationResult | null) => void
    mocks.getUserVerificationStatus.mockImplementationOnce(
      () =>
        new Promise<UserVerificationResult | null>((resolve) => {
          resolveFirst = resolve
        })
    )
    mocks.getUserVerificationStatus.mockResolvedValueOnce(makeResult({ verified: true }))

    const userId = ref('@alice:example.com')
    const { state } = useUserVerification(userId)

    userId.value = '@bob:example.com'
    expect(state.value).toBe('unavailable')
    await flushPromises()
    expect(state.value).toBe('verified')

    // 上一个用户的响应迟到，不允许覆盖当前用户状态
    resolveFirst(makeResult())
    await flushPromises()
    expect(state.value).toBe('verified')
  })
})
