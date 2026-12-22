import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type Ref, ref } from 'vue'

const mocks = vi.hoisted(() => ({
  visible: null as unknown as Ref<boolean>,
  notConfigured: null as unknown as Ref<boolean>,
  notConfiguredRoomId: null as unknown as Ref<string | null>,
  failureCount: null as unknown as Ref<number>,
  pendingPath: null as unknown as Ref<unknown>,
  restoring: null as unknown as Ref<boolean>,
  restoreToNormal: vi.fn(async () => true),
  closeSecretChatNotConfiguredGuide: vi.fn(),
  closeSecretChatUnlock: vi.fn(),
  clearSecretChatPendingPath: vi.fn(),
  consumeSecretChatPendingPath: vi.fn(),
  recordSecretChatUnlockFailure: vi.fn(() => 1),
  unlockSecretChat: vi.fn(async () => true),
  push: vi.fn(async () => undefined)
}))

vi.mock('@/composables/secretChat/useSecretChatGate', () => ({
  useSecretChatGate: () => ({
    visible: mocks.visible,
    notConfigured: mocks.notConfigured,
    notConfiguredRoomId: mocks.notConfiguredRoomId,
    pendingPath: mocks.pendingPath,
    failureCount: mocks.failureCount
  }),
  consumeSecretChatPendingPath: mocks.consumeSecretChatPendingPath,
  closeSecretChatUnlock: mocks.closeSecretChatUnlock,
  closeSecretChatNotConfiguredGuide: mocks.closeSecretChatNotConfiguredGuide,
  clearSecretChatPendingPath: mocks.clearSecretChatPendingPath,
  recordSecretChatUnlockFailure: mocks.recordSecretChatUnlockFailure
}))
vi.mock('@/composables/secretChat/useRestorePrivateRoom', () => ({
  useRestorePrivateRoom: () => ({
    restoring: mocks.restoring,
    restoreToNormal: mocks.restoreToNormal
  })
}))
vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => ({ unlockSecretChat: mocks.unlockSecretChat })
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}))
vi.mock('naive-ui', () => ({
  NModal: { name: 'NModal', props: ['show'], template: '<div><slot /></div>' },
  NButton: {
    name: 'NButton',
    props: ['disabled', 'loading', 'type'],
    template: '<button :disabled="disabled"><slot /></button>'
  },
  NInput: { name: 'NInput', props: ['value'], template: '<input />' }
}))

import SecretChatUnlockDialog from '../SecretChatUnlockDialog.vue'

mocks.visible = ref(false)
mocks.notConfigured = ref(true)
mocks.notConfiguredRoomId = ref<string | null>('!p:test')
mocks.failureCount = ref(0)
mocks.pendingPath = ref<unknown>(null)
mocks.restoring = ref(false)

describe('SecretChatUnlockDialog — 未配置密码引导', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.visible.value = false
    mocks.notConfigured.value = true
    mocks.notConfiguredRoomId.value = '!p:test'
    mocks.restoreToNormal.mockResolvedValue(true)
    mocks.push.mockResolvedValue(undefined)
  })

  it('拦截具体房间时可移出私密并按普通会话打开', async () => {
    const wrapper = mount(SecretChatUnlockDialog)

    const restoreBtn = wrapper.find('[data-testid="secret-chat-restore-normal"]')
    expect(restoreBtn.exists()).toBe(true)
    await restoreBtn.trigger('click')

    expect(mocks.restoreToNormal).toHaveBeenCalledWith('!p:test')
    expect(mocks.closeSecretChatNotConfiguredGuide).toHaveBeenCalled()
    expect(mocks.push).toHaveBeenCalledWith({ name: 'message', params: { roomId: '!p:test' } })
  })

  it('恢复失败时保留引导弹窗，不跳转', async () => {
    mocks.restoreToNormal.mockResolvedValueOnce(false)
    const wrapper = mount(SecretChatUnlockDialog)

    await wrapper.find('[data-testid="secret-chat-restore-normal"]').trigger('click')

    expect(mocks.closeSecretChatNotConfiguredGuide).not.toHaveBeenCalled()
    expect(mocks.push).not.toHaveBeenCalled()
  })

  it('列表页拦截（无具体房间）时不显示移出私密按钮', () => {
    mocks.notConfiguredRoomId.value = null
    const wrapper = mount(SecretChatUnlockDialog)

    expect(wrapper.find('[data-testid="secret-chat-restore-normal"]').exists()).toBe(false)
  })
})
