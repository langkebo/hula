import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import MobileDeviceVerifyDialog from '../MobileDeviceVerifyDialog.vue'

// Shared reactive state used by the composable mock so tests can manipulate it
const mockStep = ref<string>('intro')
const mockEmojis = ref<Array<{ emoji: string; description: string }>>([])
const mockSasDecimal = ref<string[]>([])
const mockPendingRequests = ref<
  Array<{ transactionId: string; userId: string; deviceId: string; methods: string[]; timestamp: number }>
>([])
const mockErrorMessage = ref<string | null>(null)
const mockCanRetry = ref(false)
const mockStartSas = vi.fn()
const mockConfirmSas = vi.fn()
const mockRetry = vi.fn()
const mockCancelVerification = vi.fn()
const mockAcceptVerification = vi.fn()
const mockRefreshPendingRequests = vi.fn()
const mockReset = vi.fn()

vi.mock('@/composables/encryption/useDeviceVerifyFlow', () => ({
  useDeviceVerifyFlow: () => ({
    step: mockStep,
    emojis: mockEmojis,
    sasDecimal: mockSasDecimal,
    pendingRequests: mockPendingRequests,
    errorMessage: mockErrorMessage,
    canRetry: mockCanRetry,
    startSas: mockStartSas,
    confirmSas: mockConfirmSas,
    retry: mockRetry,
    cancelVerification: mockCancelVerification,
    acceptVerification: mockAcceptVerification,
    refreshPendingRequests: mockRefreshPendingRequests,
    reset: mockReset
  })
}))

vi.mock('@/services/matrix/crypto/MatrixVerificationService', () => ({
  matrixVerificationService: {
    cancelVerification: vi.fn()
  }
}))

function createStubs() {
  return {
    'van-dialog': {
      name: 'VanDialog',
      template: '<div class="van-dialog-stub"><slot /></div>',
      props: {
        show: { type: Boolean, default: false },
        modelValue: { type: Boolean, default: false }
      }
    },
    'van-button': {
      name: 'VanButton',
      template: '<button class="van-button-stub" @click="$emit(\'click\')"><slot /></button>',
      props: ['to', 'block', 'plain', 'size', 'type'],
      emits: ['click']
    },
    'van-loading': {
      name: 'VanLoading',
      template: '<div class="van-loading-stub"><slot /></div>'
    },
    'van-icon': {
      name: 'VanIcon',
      template: '<span class="van-icon-stub"><slot /></span>',
      props: ['name', 'size', 'color']
    }
  }
}

function createWrapper(props = {}) {
  return mount(MobileDeviceVerifyDialog, {
    props: {
      modelValue: true,
      userId: '@user:localhost',
      deviceId: 'DEVICE1',
      ...props
    },
    global: {
      stubs: createStubs(),
      mocks: { $t: (key: string) => key }
    }
  })
}

describe('MobileDeviceVerifyDialog', () => {
  beforeEach(() => {
    mockStep.value = 'intro'
    mockEmojis.value = []
    mockSasDecimal.value = []
    mockPendingRequests.value = []
    mockErrorMessage.value = null
    mockCanRetry.value = false
    // 默认确认成功：P0-2 之后 match() 会检查返回值，默认 undefined 会被判为失败
    mockConfirmSas.mockResolvedValue(true)
    vi.clearAllMocks()
    mockConfirmSas.mockResolvedValue(true)
  })

  it('renders intro state with the SAS action button', () => {
    const wrapper = createWrapper()
    expect(wrapper.find('.van-dialog-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain('verification.methods.sas')
  })

  it('accepts userId and deviceId props', () => {
    const wrapper = createWrapper({ userId: '@test:server', deviceId: 'TESTDEV' })
    expect(wrapper.props('userId')).toBe('@test:server')
    expect(wrapper.props('deviceId')).toBe('TESTDEV')
  })

  it('calls startSas when SAS verification button is clicked', async () => {
    const wrapper = createWrapper()
    const buttons = wrapper.findAll('.van-button-stub')
    // First button is the SAS verification button
    await buttons[0].trigger('click')
    expect(mockStartSas).toHaveBeenCalledTimes(1)
    // K-35：点击事件对象不得被当作方法参数透传
    expect(mockStartSas.mock.calls[0]).toEqual([])
  })

  it('transitions to showKey state and displays emoji grid', () => {
    mockStep.value = 'showKey'
    mockEmojis.value = [
      { emoji: '🐶', description: 'Dog' },
      { emoji: '🐱', description: 'Cat' }
    ]
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('verification.sas.match')
    expect(wrapper.text()).toContain('verification.sas.mismatch')
    expect(wrapper.text()).toContain('Dog')
    expect(wrapper.text()).toContain('Cat')
  })

  it('展示 SAS 十进制数字（用于跨端核对）', () => {
    mockStep.value = 'showKey'
    mockSasDecimal.value = ['1234', '5678', '9012']
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('setting.encryption.device_verify_dialog.sas_decimal_label')
    expect(wrapper.text()).toContain('1234 5678 9012')
  })

  it('emits verified event when match button is clicked', async () => {
    mockStep.value = 'showKey'
    const wrapper = createWrapper()
    // Find the "Match" button (primary type) and click it
    const buttons = wrapper.findAll('.van-button-stub')
    const matchButton = buttons.find((b) => b.text().includes('verification.sas.match'))
    expect(matchButton).toBeDefined()
    await matchButton!.trigger('click')
    expect(wrapper.emitted('verified')).toHaveLength(1)
    expect(mockConfirmSas).toHaveBeenCalledWith(true)
  })

  it('confirmSas 失败时不得 emit verified（P0-2 回归）', async () => {
    mockStep.value = 'showKey'
    mockConfirmSas.mockResolvedValue(false)
    const wrapper = createWrapper()
    const buttons = wrapper.findAll('.van-button-stub')
    const matchButton = buttons.find((b) => b.text().includes('verification.sas.match'))
    expect(matchButton).toBeDefined()
    await matchButton!.trigger('click')
    expect(mockConfirmSas).toHaveBeenCalledWith(true)
    expect(wrapper.emitted('verified')).toBeFalsy()
  })

  it('calls confirmSas(false) when mismatch button is clicked', async () => {
    mockStep.value = 'showKey'
    const wrapper = createWrapper()
    const buttons = wrapper.findAll('.van-button-stub')
    const mismatchButton = buttons.find((b) => b.text().includes('verification.sas.mismatch'))
    expect(mismatchButton).toBeDefined()
    await mismatchButton!.trigger('click')
    expect(mockConfirmSas).toHaveBeenCalledWith(false)
  })

  it('renders pending state with loading spinner', () => {
    mockStep.value = 'pending'
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('verification.sas.waiting')
    expect(wrapper.find('.van-loading-stub').exists()).toBe(true)
  })

  it('renders failed state with warning icon and error message', () => {
    mockStep.value = 'failed'
    mockErrorMessage.value = 'Something went wrong'
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('Something went wrong')
  })

  it('failed 状态提供重试与取消，重试按原操作重放（K4）', async () => {
    mockStep.value = 'failed'
    mockErrorMessage.value = 'verification.errors.sas_failed'
    mockCanRetry.value = true
    const wrapper = createWrapper()

    const buttons = wrapper.findAll('.van-button-stub')
    const retryButton = buttons.find((b) => b.text().includes('common.retry'))
    expect(retryButton).toBeDefined()
    await retryButton!.trigger('click')
    expect(mockRetry).toHaveBeenCalledTimes(1)
    // 点击事件对象不得被当作方法参数透传
    expect(mockRetry.mock.calls[0]).toEqual([])

    const cancelButton = buttons.find((b) => b.text().includes('common.cancel'))
    expect(cancelButton).toBeDefined()
    await cancelButton!.trigger('click')
    expect(mockCancelVerification).toHaveBeenCalledWith('user_cancelled')
  })

  it('renders cancelled state with fallback error text', () => {
    mockStep.value = 'cancelled'
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('verification.result.failed_desc')
  })

  it('renders success state', () => {
    mockStep.value = 'success'
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('verification.result.success_desc')
  })

  it('renders pending requests when list is non-empty', () => {
    mockStep.value = 'intro'
    mockPendingRequests.value = [
      { transactionId: 'txn1', userId: '@alice:localhost', deviceId: 'DEV', methods: ['m.sas.v1'], timestamp: 1 }
    ]
    const wrapper = createWrapper()
    expect(wrapper.text()).toContain('verification.pending_requests.title')
    expect(wrapper.text()).toContain('@alice:localhost')
    expect(wrapper.text()).toContain('verification.actions.reject')
    expect(wrapper.text()).toContain('verification.actions.accept')
  })

  it('打开时重置状态并刷新入站待处理请求', async () => {
    const wrapper = createWrapper({ modelValue: false })
    expect(mockReset).not.toHaveBeenCalled()

    await wrapper.setProps({ modelValue: true })

    expect(mockReset).toHaveBeenCalledTimes(1)
    expect(mockRefreshPendingRequests).toHaveBeenCalledTimes(1)
  })

  it('pending 状态提供取消按钮并取消当前验证', async () => {
    mockStep.value = 'pending'
    const wrapper = createWrapper()
    const buttons = wrapper.findAll('.van-button-stub')
    const cancelButton = buttons.find((b) => b.text().includes('common.cancel'))
    expect(cancelButton).toBeDefined()

    await cancelButton!.trigger('click')

    expect(mockCancelVerification).toHaveBeenCalledWith('user_cancelled')
  })

  it('远端取消进入 cancelled 时自动关闭 showKey 弹窗', async () => {
    mockStep.value = 'showKey'
    const wrapper = createWrapper()
    expect(wrapper.emitted('update:modelValue')).toBeFalsy()

    mockStep.value = 'cancelled'
    await nextTick()

    const emittedEvents = wrapper.emitted('update:modelValue')
    expect(emittedEvents).toBeTruthy()
    expect(emittedEvents?.[emittedEvents.length - 1]).toEqual([false])
  })
})
