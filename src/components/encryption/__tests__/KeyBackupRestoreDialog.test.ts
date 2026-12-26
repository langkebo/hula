import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentPublicInstance } from 'vue'
import { makeKeyBackupInfo } from '@/services/matrix/crypto/__tests__/fixtures/keyBackup'
import { createI18nMock } from '~/tests/i18n-messages'
import KeyBackupRestoreDialog from '../KeyBackupRestoreDialog.vue'

const {
  restoreFromBackupMock,
  restoreFromBackupWithPassphraseMock,
  getKeyBackupInfoMock,
  showFeedbackMock,
  messageWarningMock,
  messageSuccessMock,
  messageErrorMock,
  setIntervalMock,
  clearIntervalMock,
  setTimeoutMock,
  intervalCallbackRef,
  timeoutCallbackRef
} = vi.hoisted(() => {
  const intervalCallbackRef = { current: null as null | (() => void) }
  const timeoutCallbackRef = { current: null as null | (() => void) }
  const messageWarningMock = vi.fn()
  const messageSuccessMock = vi.fn()
  const messageErrorMock = vi.fn()

  return {
    restoreFromBackupMock: vi.fn(),
    restoreFromBackupWithPassphraseMock: vi.fn(),
    getKeyBackupInfoMock: vi.fn(),
    showFeedbackMock: vi.fn((message: string, type: 'warning' | 'success' | 'error') => {
      if (type === 'warning') messageWarningMock(message)
      if (type === 'success') messageSuccessMock(message)
      if (type === 'error') messageErrorMock(message)
    }),
    messageWarningMock,
    messageSuccessMock,
    messageErrorMock,
    setIntervalMock: vi.fn((callback: () => void) => {
      intervalCallbackRef.current = callback
      return 101
    }),
    clearIntervalMock: vi.fn(),
    setTimeoutMock: vi.fn((callback: () => void) => {
      timeoutCallbackRef.current = callback
      return 202
    }),
    intervalCallbackRef,
    timeoutCallbackRef
  }
})

type KeyBackupRestoreDialogVm = ComponentPublicInstance & {
  activeTab: string
  formData: {
    recoveryKey: string
  }
  passphraseData: {
    passphrase: string
  }
  restoreProgress: number | null
  restoreResult: {
    success: boolean
    message: string
  } | null
  handleRestore: () => Promise<void>
  handleCancel: () => void
}

vi.mock('naive-ui', async () => {
  const { defineComponent } = await import('vue')

  return {
    NModal: defineComponent({
      name: 'NModal',
      props: {
        show: {
          type: Boolean,
          default: false
        }
      },
      emits: ['update:show'],
      template: '<div v-if="show" data-test="modal"><slot /><slot name="action" /></div>'
    }),
    NButton: defineComponent({
      name: 'NButton',
      template: '<button type="button"><slot /></button>'
    }),
    NSpin: defineComponent({
      name: 'NSpin',
      template: '<div data-test="spin"><slot /></div>'
    }),
    NForm: defineComponent({
      name: 'NForm',
      template: '<form><slot /></form>'
    }),
    NFormItem: defineComponent({
      name: 'NFormItem',
      template: '<div data-test="form-item"><slot /></div>'
    }),
    NInput: defineComponent({
      name: 'NInput',
      props: ['value'],
      emits: ['update:value'],
      template: '<textarea />'
    }),
    NCollapse: defineComponent({
      name: 'NCollapse',
      template: '<div><slot /></div>'
    }),
    NCollapseItem: defineComponent({
      name: 'NCollapseItem',
      template: '<div><slot /></div>'
    }),
    NSelect: defineComponent({
      name: 'NSelect',
      template: '<div><slot /></div>'
    }),
    NTabs: defineComponent({
      name: 'NTabs',
      template: '<div><slot /></div>'
    }),
    NTabPane: defineComponent({
      name: 'NTabPane',
      template: '<div><slot /></div>'
    }),
    NUpload: defineComponent({
      name: 'NUpload',
      template: '<div><slot /></div>'
    }),
    NProgress: defineComponent({
      name: 'NProgress',
      props: ['percentage'],
      template: '<div data-test="progress">{{ percentage }}</div>'
    }),
    NAlert: defineComponent({
      name: 'NAlert',
      props: ['type'],
      template: '<div data-test="alert"><slot /></div>'
    })
  }
})

vi.mock('@iconify/vue', () => ({
  Icon: {
    name: 'Icon',
    template: '<i data-test="icon" />'
  }
}))

/**
 * 真实语言表驱动，而非手写文案 stub —— 见 `~/tests/i18n-messages`。
 *
 * 本文件原先在 mock 里手写了一张 key → 中文映射表，且是从组件源码「抄」出来的
 * （含当时源码里错误的键名 `encryption.recovery_key_required`，实际应为
 * `setting.encryption.recovery_key_required`）。源码写错键名时测试依然全绿，
 * 这是第三例「自洽 stub」反模式，改为真实语言表解析后不再可能发生。
 */
// 缺口已补齐：`encryption.backup_restore_dialog.*` 32 个键已写入
// locales/{zh-CN,en}/encryption.json，因此不再需要 provisional 表——
// 全部键走真实语言表解析（未解析会渲染裸 key 使断言失败）。
vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({
    showFeedback: showFeedbackMock
  })
}))

vi.mock('@/composables/encryption', () => ({
  useEncryption: () => ({
    getKeyBackupInfo: getKeyBackupInfoMock,
    restoreFromBackup: restoreFromBackupMock,
    restoreFromBackupWithPassphrase: restoreFromBackupWithPassphraseMock
  })
}))

vi.mock('@/services/matrix', () => ({
  matrixKeyBackupService: {
    recoverRoomKeys: vi.fn(),
    recoverSessionKey: vi.fn()
  }
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    waitForClientReady: vi.fn().mockResolvedValue({})
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}))

vi.mock('@/utils/TimerManager', () => ({
  useTimerManager: () => ({
    setInterval: setIntervalMock,
    clearInterval: clearIntervalMock,
    setTimeout: setTimeoutMock
  })
}))

describe('KeyBackupRestoreDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    intervalCallbackRef.current = null
    timeoutCallbackRef.current = null
    getKeyBackupInfoMock.mockResolvedValue({
      version: '1',
      algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2'
    })
    restoreFromBackupMock.mockResolvedValue({
      imported: 3,
      total: 3
    })
    restoreFromBackupWithPassphraseMock.mockResolvedValue({
      imported: 2,
      total: 2
    })
  })

  const mountComponent = () =>
    mount(KeyBackupRestoreDialog, {
      props: {
        show: true
      }
    })

  const getVm = (wrapper: ReturnType<typeof mountComponent>) => wrapper.vm as unknown as KeyBackupRestoreDialogVm

  it('在恢复密钥为空时提示用户输入', async () => {
    const wrapper = mountComponent()
    const vm = getVm(wrapper)

    await vm.handleRestore()

    expect(messageWarningMock).toHaveBeenCalledWith('请输入恢复密钥')
    expect(restoreFromBackupMock).not.toHaveBeenCalled()
  })

  it('恢复成功后更新进度并自动关闭弹窗', async () => {
    const wrapper = mountComponent()
    const vm = getVm(wrapper)
    vm.formData.recoveryKey = ' secret-key '

    const restorePromise = vm.handleRestore()
    intervalCallbackRef.current?.()
    await restorePromise
    await flushPromises()

    expect(restoreFromBackupMock).toHaveBeenCalledWith('secret-key')
    expect(setIntervalMock).toHaveBeenCalledWith(expect.any(Function), 200)
    expect(clearIntervalMock).toHaveBeenCalledWith(101)
    expect(vm.restoreProgress).toBe(100)
    expect(vm.restoreResult).toEqual({
      success: true,
      message: '成功恢复 3 个密钥'
    })
    expect(messageSuccessMock).toHaveBeenCalledWith('密钥恢复成功')
    expect(setTimeoutMock).toHaveBeenCalledWith(expect.any(Function), 1500)

    timeoutCallbackRef.current?.()

    expect(wrapper.emitted('update:show')).toEqual([[false]])
    expect(wrapper.emitted('success')).toEqual([[]])
    expect(vm.formData.recoveryKey).toBe('')
  })

  it('使用安全短语恢复时调用专用恢复入口', async () => {
    const wrapper = mountComponent()
    const vm = getVm(wrapper)
    vm.activeTab = 'passphrase'
    vm.passphraseData.passphrase = '  horse battery  '

    await vm.handleRestore()
    await flushPromises()

    expect(restoreFromBackupWithPassphraseMock).toHaveBeenCalledWith('horse battery')
    expect(restoreFromBackupMock).not.toHaveBeenCalled()
    expect(vm.restoreResult).toEqual({
      success: true,
      message: '成功恢复 2 个密钥'
    })
  })

  it('恢复失败时清理进度定时器并显示错误结果', async () => {
    restoreFromBackupMock.mockRejectedValueOnce(new Error('restore failed'))

    const wrapper = mountComponent()
    const vm = getVm(wrapper)
    vm.formData.recoveryKey = 'broken-key'

    await vm.handleRestore()

    expect(clearIntervalMock).toHaveBeenCalledWith(101)
    expect(vm.restoreProgress).toBeNull()
    expect(vm.restoreResult).toEqual({
      success: false,
      message: '恢复失败，请检查密钥是否正确'
    })
    expect(messageErrorMock).toHaveBeenCalledWith('密钥恢复失败')
  })

  it('备份信息读取失败时显式提示并可重试恢复', async () => {
    getKeyBackupInfoMock.mockRejectedValueOnce(new Error('backup info unavailable'))

    const wrapper = mountComponent()
    await flushPromises()

    // 失败不得静默退化：提示可见，且不伪装成「无版本可选」
    expect(wrapper.find('[data-test="backup-info-error"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('备份信息读取失败，暂时无法确认备份版本，请重试')

    getKeyBackupInfoMock.mockResolvedValueOnce(makeKeyBackupInfo({ version: '2', algorithm: 'm.megolm_backup.v1' }))
    await wrapper.find('[data-test="backup-info-retry"]').trigger('click')
    await flushPromises()

    expect(getKeyBackupInfoMock).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-test="backup-info-error"]').exists()).toBe(false)
  })

  it('服务端尚无密钥备份时展示旧设备开启备份引导', async () => {
    getKeyBackupInfoMock.mockResolvedValueOnce(null)

    const wrapper = mountComponent()
    await flushPromises()

    expect(wrapper.find('[data-test="backup-missing-guide"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('请先在已登录且能解密历史消息的旧设备上开启密钥备份')
    expect(wrapper.find('[data-test="backup-info-error"]').exists()).toBe(false)
  })

  it('开启备份后重新打开弹窗时刷新版本信息，不沿用挂载时的无备份状态', async () => {
    getKeyBackupInfoMock.mockResolvedValueOnce(null)
    const wrapper = mount(KeyBackupRestoreDialog, {
      props: {
        show: false
      }
    })
    await flushPromises()

    expect(getKeyBackupInfoMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-test="modal"]').exists()).toBe(false)

    getKeyBackupInfoMock.mockResolvedValueOnce(
      makeKeyBackupInfo({
        version: '1798245735',
        algorithm: 'm.megolm_backup.v1.curve25519-aes-sha2'
      })
    )
    await wrapper.setProps({ show: true })
    await flushPromises()

    expect(getKeyBackupInfoMock).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-test="backup-missing-guide"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="modal"]').exists()).toBe(true)
  })

  it('取消时重置表单和恢复状态', async () => {
    const wrapper = mountComponent()
    const vm = getVm(wrapper)
    vm.formData.recoveryKey = 'secret-key'
    vm.restoreProgress = 60
    vm.restoreResult = {
      success: true,
      message: 'ok'
    }

    vm.handleCancel()

    expect(wrapper.emitted('update:show')).toEqual([[false]])
    expect(vm.formData.recoveryKey).toBe('')
    expect(vm.restoreProgress).toBeNull()
    expect(vm.restoreResult).toBeNull()
  })
})
