import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCrossSigningInfo } from '@/services/matrix/crypto/__tests__/fixtures/encryption'
import CrossSigningDialog from '../CrossSigningDialog.vue'

type CrossSigningDialogVm = {
  isSetup: boolean
  keysLost: boolean
  masterKeyDisplay: string
  selfSigningKeyDisplay: string
  userSigningKeyDisplay: string
  handleSetup: () => Promise<void>
  handleReset: () => Promise<void>
  handleCopyKeys: () => Promise<void>
  handleClose: () => void
}

const {
  getCrossSigningInfoMock,
  setupCrossSigningMock,
  resetCrossSigningMock,
  messageSuccessMock,
  messageErrorMock,
  writeTextMock,
  showFeedbackMock
} = vi.hoisted(() => ({
  getCrossSigningInfoMock: vi.fn(),
  setupCrossSigningMock: vi.fn(),
  resetCrossSigningMock: vi.fn(),
  messageSuccessMock: vi.fn(),
  messageErrorMock: vi.fn(),
  writeTextMock: vi.fn(),
  showFeedbackMock: vi.fn()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('naive-ui', async () => {
  const { defineComponent } = await import('vue')

  return {
    NModal: defineComponent({
      name: 'NModal',
      props: {
        show: { type: Boolean, default: false },
        title: { type: String, default: '' }
      },
      emits: ['update:show'],
      template: '<div v-if="show" data-test="modal"><span>{{ title }}</span><slot /><slot name="footer" /></div>'
    }),
    NButton: defineComponent({
      name: 'NButton',
      template: '<button type="button"><slot /></button>'
    }),
    NTag: defineComponent({
      name: 'NTag',
      template: '<span data-test="tag"><slot /></span>'
    }),
    NInput: defineComponent({
      name: 'NInput',
      props: { value: { type: String, default: '' } },
      emits: ['update:value'],
      template:
        '<input data-test="password-input" :value="value" @input="$emit(\'update:value\', $event.target.value)" />'
    }),
    NDivider: defineComponent({
      name: 'NDivider',
      template: '<hr />'
    }),
    NSpin: defineComponent({
      name: 'NSpin',
      template: '<div data-test="spin"><slot /></div>'
    }),
    NFlex: defineComponent({
      name: 'NFlex',
      template: '<div data-test="flex"><slot /></div>'
    }),
    useMessage: () => ({
      success: messageSuccessMock,
      error: messageErrorMock
    })
  }
})

vi.mock('@iconify/vue', () => ({
  Icon: {
    name: 'Icon',
    template: '<i data-test="icon" />'
  }
}))

vi.mock('@/services/matrix/crypto/MatrixEncryptionService', () => ({
  matrixEncryptionService: {
    getCrossSigningInfo: getCrossSigningInfoMock,
    setupCrossSigning: setupCrossSigningMock,
    resetCrossSigning: resetCrossSigningMock
  }
}))

vi.mock('@/composables/encryption', () => ({
  useEncryption: () => ({
    getCrossSigningInfo: getCrossSigningInfoMock,
    setupCrossSigning: setupCrossSigningMock,
    resetCrossSigning: resetCrossSigningMock
  })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn()
  })
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: showFeedbackMock
  })
}))

describe('CrossSigningDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    getCrossSigningInfoMock.mockResolvedValue(makeCrossSigningInfo())
    setupCrossSigningMock.mockResolvedValue(undefined)
    resetCrossSigningMock.mockResolvedValue(undefined)

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: writeTextMock
      },
      writable: true,
      configurable: true
    })
  })

  const mountComponent = (show = true) =>
    mount(CrossSigningDialog, {
      props: {
        show
      }
    })

  it('在首次挂载且 show=true 时立即加载交叉签名信息', async () => {
    getCrossSigningInfoMock.mockResolvedValueOnce(
      makeCrossSigningInfo({
        isSetup: true,
        masterPublicKey: '1234567890abcdef1234567890abcdef',
        selfSigningPublicKey: 'self-signing-key',
        userSigningPublicKey: 'user-signing-key'
      })
    )

    const wrapper = mountComponent(true)

    await flushPromises()

    expect(getCrossSigningInfoMock).toHaveBeenCalled()
    expect((wrapper.vm as unknown as CrossSigningDialogVm).isSetup).toBe(true)
    expect((wrapper.vm as unknown as CrossSigningDialogVm).masterKeyDisplay).toBe('12345678...90abcdef')
    expect((wrapper.vm as unknown as CrossSigningDialogVm).selfSigningKeyDisplay).toBe('self-signing-key')
    expect((wrapper.vm as unknown as CrossSigningDialogVm).userSigningKeyDisplay).toBe('user-signing-key')
    expect(wrapper.text()).toContain('encryption.cross_signing.setup')
  })

  it('支持设置和重置交叉签名并刷新状态', async () => {
    getCrossSigningInfoMock
      .mockResolvedValueOnce(makeCrossSigningInfo())
      .mockResolvedValueOnce(
        makeCrossSigningInfo({
          isSetup: true,
          masterPublicKey: 'master-key',
          selfSigningPublicKey: 'self-key',
          userSigningPublicKey: 'user-key'
        })
      )
      .mockResolvedValueOnce(makeCrossSigningInfo())

    const wrapper = mountComponent(true)

    await flushPromises()
    ;(wrapper.vm as unknown as { setupPassword: string }).setupPassword = 'pass'
    ;(wrapper.vm as unknown as { resetPassword: string }).resetPassword = 'reset-pass'
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleSetup()
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleReset()

    expect(setupCrossSigningMock).toHaveBeenCalled()
    expect(resetCrossSigningMock).toHaveBeenCalledWith({ password: 'reset-pass' })
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.setup_success', 'success')
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.reset_success', 'success')
    expect(getCrossSigningInfoMock).toHaveBeenCalledTimes(3)
  })

  it('O-6：公钥存在但私钥丢失时提示重置并展示轮换与信任重建警告', async () => {
    getCrossSigningInfoMock.mockResolvedValue(
      makeCrossSigningInfo({
        isSetup: false,
        publicKeysOnDevice: true,
        privateKeysInSecretStorage: false,
        privateKeysCachedLocally: false
      })
    )

    const wrapper = mountComponent(true)
    await flushPromises()

    const vm = wrapper.vm as unknown as CrossSigningDialogVm
    expect(vm.keysLost).toBe(true)
    expect(vm.isSetup).toBe(false)
    expect(wrapper.find('[data-test="cross-signing-status-title"]').text()).toBe('encryption.cross_signing.keys_lost')
    expect(wrapper.find('[data-test="cross-signing-status-desc"]').text()).toBe(
      'encryption.cross_signing.keys_lost_desc'
    )
    expect(wrapper.find('[data-test="cross-signing-reset-warning"]').text()).toContain(
      'encryption.cross_signing.keys_lost_warning'
    )
    expect(wrapper.find('[data-test="cross-signing-submit"]').text()).toBe('encryption.cross_signing.keys_lost_action')

    ;(wrapper.vm as unknown as { setupPassword: string }).setupPassword = 'pass'
    await vm.handleSetup()
    await flushPromises()

    expect(setupCrossSigningMock).toHaveBeenCalledWith({ password: 'pass' })
    expect(resetCrossSigningMock).not.toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.keys_lost_success', 'success')
  })

  it('设置交叉签名必须携带 UIA 密码（否则适配层抛「需要认证参数」）', async () => {
    getCrossSigningInfoMock.mockResolvedValue(makeCrossSigningInfo())

    const wrapper = mountComponent(true)
    await flushPromises()

    ;(wrapper.vm as unknown as { setupPassword: string }).setupPassword = 'correct horse'
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleSetup()
    await flushPromises()

    expect(setupCrossSigningMock).toHaveBeenCalledWith({ password: 'correct horse' })
  })

  it('未输入密码时不得发起设置请求（避免必然失败的调用）', async () => {
    getCrossSigningInfoMock.mockResolvedValue(makeCrossSigningInfo())

    const wrapper = mountComponent(true)
    await flushPromises()

    ;(wrapper.vm as unknown as { setupPassword: string }).setupPassword = ''
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleSetup()
    await flushPromises()

    expect(setupCrossSigningMock).not.toHaveBeenCalled()
  })

  it('重置交叉签名必须携带 UIA 密码', async () => {
    getCrossSigningInfoMock.mockResolvedValue(
      makeCrossSigningInfo({
        isSetup: true,
        masterPublicKey: 'm',
        selfSigningPublicKey: 's',
        userSigningPublicKey: 'u'
      })
    )

    const wrapper = mountComponent(true)
    await flushPromises()

    ;(wrapper.vm as unknown as { resetPassword: string }).resetPassword = 'correct horse'
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleReset()
    await flushPromises()

    expect(resetCrossSigningMock).toHaveBeenCalledWith({ password: 'correct horse' })
  })

  it('未输入密码时不得发起重置请求（避免必然失败或部分清理）', async () => {
    getCrossSigningInfoMock.mockResolvedValue(
      makeCrossSigningInfo({
        isSetup: true,
        masterPublicKey: 'm',
        selfSigningPublicKey: 's',
        userSigningPublicKey: 'u'
      })
    )

    const wrapper = mountComponent(true)
    await flushPromises()

    ;(wrapper.vm as unknown as { resetPassword: string }).resetPassword = ''
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleReset()
    await flushPromises()

    expect(resetCrossSigningMock).not.toHaveBeenCalled()
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.password_required', 'error')
  })

  it('重置失败时不得提示成功（禁止假成功）', async () => {
    getCrossSigningInfoMock.mockResolvedValue(
      makeCrossSigningInfo({
        isSetup: true,
        masterPublicKey: 'm',
        selfSigningPublicKey: 's',
        userSigningPublicKey: 'u'
      })
    )
    resetCrossSigningMock.mockRejectedValueOnce(new Error('密码错误，请重新输入'))

    const wrapper = mountComponent(true)
    await flushPromises()

    ;(wrapper.vm as unknown as { resetPassword: string }).resetPassword = 'wrong'
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleReset()
    await flushPromises()

    expect(showFeedbackMock).not.toHaveBeenCalledWith('encryption.cross_signing.reset_success', 'success')
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.reset_failed', 'error')
  })

  it('支持复制公钥并在失败时给出提示', async () => {
    writeTextMock.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('copy failed'))
    getCrossSigningInfoMock.mockResolvedValueOnce(
      makeCrossSigningInfo({
        isSetup: true,
        masterPublicKey: 'master-key',
        selfSigningPublicKey: 'self-key',
        userSigningPublicKey: 'user-key'
      })
    )

    const wrapper = mountComponent(true)

    await flushPromises()
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleCopyKeys()
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleCopyKeys()

    expect(writeTextMock).toHaveBeenCalledWith(
      'Master Key: master-key\nSelf-Signing Key: self-key\nUser-Signing Key: user-key'
    )
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.copied', 'success')
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.copy_failed', 'error')
  })

  it('在设置、重置和加载失败时保留兜底状态', async () => {
    getCrossSigningInfoMock.mockRejectedValueOnce(new Error('load failed'))

    const wrapper = mountComponent(true)

    await flushPromises()
    expect((wrapper.vm as unknown as CrossSigningDialogVm).isSetup).toBe(false)

    setupCrossSigningMock.mockRejectedValueOnce(new Error('setup failed'))
    resetCrossSigningMock.mockRejectedValueOnce(new Error('reset failed'))

    ;(wrapper.vm as unknown as { setupPassword: string }).setupPassword = 'pass'
    ;(wrapper.vm as unknown as { resetPassword: string }).resetPassword = 'pass'
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleSetup()
    await (wrapper.vm as unknown as CrossSigningDialogVm).handleReset()

    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.setup_failed', 'error')
    expect(showFeedbackMock).toHaveBeenCalledWith('encryption.cross_signing.reset_failed', 'error')
  })

  it('支持关闭弹窗', async () => {
    const wrapper = mountComponent(true)

    await flushPromises()
    ;(wrapper.vm as unknown as CrossSigningDialogVm).handleClose()

    expect(wrapper.emitted('update:show')).toEqual([[false]])
  })
})
