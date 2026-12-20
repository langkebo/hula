import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { h, reactive, toRef } from 'vue'

const validateMock = vi.fn()
const restoreValidationMock = vi.fn()
const setLockScreenPasswordMock = vi.fn()

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string) => key
    })
  }
})

vi.mock('naive-ui', () => {
  const formStub = {
    name: 'NForm',
    setup(_props: unknown, { expose, slots }: any) {
      expose({
        validate: validateMock,
        restoreValidation: restoreValidationMock
      })
      return () => slots.default?.()
    }
  }
  const slotStub = (name: string) => ({
    name,
    setup(_props: unknown, { slots }: any) {
      return () => slots.default?.()
    }
  })
  return {
    NAvatar: slotStub('NAvatar'),
    NButton: {
      name: 'NButton',
      setup(_props: unknown, { slots, attrs }: any) {
        return () => h('button', { type: 'button', onClick: attrs.onClick }, slots.default?.())
      }
    },
    NFlex: slotStub('NFlex'),
    NForm: formStub,
    NFormItem: slotStub('NFormItem'),
    NIcon: slotStub('NIcon'),
    NInput: {
      name: 'NInput',
      setup(_props: unknown, { attrs }: any) {
        return () => h('input', { onInput: attrs.onUpdateValue })
      }
    },
    NModal: {
      name: 'NModal',
      props: ['show'],
      template: '<div v-if="show"><slot /></div>'
    },
    NProgress: slotStub('NProgress'),
    NScrollbar: slotStub('NScrollbar'),
    NSkeleton: slotStub('NSkeleton'),
    NTimeline: slotStub('NTimeline'),
    NTimelineItem: slotStub('NTimelineItem')
  }
})

vi.mock('@/components/common/MacCloseButton.vue', () => ({
  default: {
    name: 'MacCloseButton',
    template: '<button type="button" />'
  }
}))

vi.mock('@/stores/domains/settings/lockScreenCredential', () => ({
  setLockScreenPassword: (...args: unknown[]) => setLockScreenPasswordMock(...args)
}))

const settingStoreState = reactive({ lockScreen: true })

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => settingStoreState
}))

vi.mock('pinia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pinia')>()
  return {
    ...actual,
    storeToRefs: (store: Record<string, unknown>) => ({ lockScreen: toRef(store, 'lockScreen') })
  }
})

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({
    userInfo: {
      name: 'Tester',
      avatar: 'avatar.png'
    }
  })
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: {
    getAvatarUrl: (value: string) => value
  }
}))

vi.mock('@/utils/TimerManager', () => ({
  TimerManager: class {
    setTimeout = vi.fn()
  }
}))

vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn()
}))

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: vi.fn()
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: vi.fn()
}))

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: vi.fn()
}))

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: vi.fn()
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: vi.fn() })
}))

vi.mock('@/utils/AppHarness', () => ({
  hasTauriRuntime: () => false
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  })
}))

describe('LockScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    validateMock.mockReset()
    restoreValidationMock.mockReset()
    setLockScreenPasswordMock.mockReset()
  })

  it('空密码校验失败时不产生未处理 Promise 拒绝，也不写入锁屏密码（D-18）', async () => {
    validateMock.mockRejectedValue({ lockPassword: [{ message: 'required' }] })
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)

    const { LockScreen, modalShow } = await import('../model')
    modalShow.value = true
    const wrapper = mount(LockScreen)
    const button = wrapper.findAll('button').at(-1)!

    await button.trigger('click')
    await Promise.resolve()
    await Promise.resolve()

    expect(validateMock).toHaveBeenCalledTimes(1)
    expect(setLockScreenPasswordMock).not.toHaveBeenCalled()
    expect(restoreValidationMock).not.toHaveBeenCalled()
    expect(unhandled).not.toHaveBeenCalled()

    process.off('unhandledRejection', unhandled)
    wrapper.unmount()
  })

  it('校验通过后恢复校验状态并写入锁屏密码', async () => {
    validateMock.mockResolvedValue(undefined)

    const { LockScreen, modalShow } = await import('../model')
    modalShow.value = true
    const wrapper = mount(LockScreen)
    const button = wrapper.findAll('button').at(-1)!

    await button.trigger('click')
    await Promise.resolve()
    await Promise.resolve()

    expect(restoreValidationMock).toHaveBeenCalledTimes(1)
    expect(setLockScreenPasswordMock).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})
