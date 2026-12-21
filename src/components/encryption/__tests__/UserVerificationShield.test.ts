import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserVerificationResult } from '@/services/matrix/crypto/cryptoAdapterTypes'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

const mocks = vi.hoisted(() => ({
  getUserVerificationStatus: vi.fn()
}))

vi.mock('@/services/matrix/crypto/MatrixCryptoService', () => ({
  matrixCryptoService: { getUserVerificationStatus: mocks.getUserVerificationStatus }
}))

const { default: UserVerificationShield } = await import('../UserVerificationShield.vue')

const makeResult = (overrides: Partial<UserVerificationResult> = {}): UserVerificationResult => ({
  verified: false,
  wasCrossSigningVerified: false,
  needsUserApproval: false,
  ...overrides
})

const mountShield = (userId = '@alice:example.com') =>
  mount(UserVerificationShield, {
    props: { userId }
  })

describe('UserVerificationShield', () => {
  beforeEach(() => {
    mocks.getUserVerificationStatus.mockReset()
  })

  it('已验证时渲染 verified 盾牌与无障碍文案', async () => {
    mocks.getUserVerificationStatus.mockResolvedValue(makeResult({ verified: true }))
    const wrapper = mountShield()
    await flushPromises()

    expect(wrapper.classes()).toContain('verified')
    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.attributes('role')).toBe('img')
    expect(wrapper.attributes('aria-label')).toBe(resolveMessage('home.chat_header.user_verification.verified'))
    expect(wrapper.attributes('title')).toBe(resolveMessage('home.chat_header.user_verification.verified_tooltip'))
  })

  it('身份变更需确认时渲染 needs-approval 状态', async () => {
    mocks.getUserVerificationStatus.mockResolvedValue(makeResult({ needsUserApproval: true }))
    const wrapper = mountShield()
    await flushPromises()

    expect(wrapper.classes()).toContain('needs-approval')
    expect(wrapper.attributes('aria-label')).toBe(resolveMessage('home.chat_header.user_verification.needs_approval'))
  })

  it('未验证时渲染 unverified 状态', async () => {
    mocks.getUserVerificationStatus.mockResolvedValue(makeResult())
    const wrapper = mountShield()
    await flushPromises()

    expect(wrapper.classes()).toContain('unverified')
    expect(wrapper.attributes('aria-label')).toBe(resolveMessage('home.chat_header.user_verification.unverified'))
  })

  it('服务端不可用时渲染 unavailable 状态', async () => {
    mocks.getUserVerificationStatus.mockResolvedValue(null)
    const wrapper = mountShield()
    await flushPromises()

    expect(wrapper.classes()).toContain('unavailable')
    expect(wrapper.attributes('aria-label')).toBe(resolveMessage('home.chat_header.user_verification.unavailable'))
    expect(wrapper.attributes('title')).toBe(resolveMessage('home.chat_header.user_verification.unavailable_tooltip'))
  })
})
