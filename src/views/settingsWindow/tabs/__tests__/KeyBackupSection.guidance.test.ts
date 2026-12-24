import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import KeyBackupSection from '../sections/KeyBackupSection.vue'

const { encryptionEnabledMock, backupEnabledMock, serverBackupExistsMock } = vi.hoisted(() => {
  const encryptionEnabledMock = { value: true }
  const backupEnabledMock = { value: false }
  const serverBackupExistsMock = { value: false }
  return { encryptionEnabledMock, backupEnabledMock, serverBackupExistsMock }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('naive-ui', () => ({
  NButton: { template: '<button type="button"><slot /></button>' },
  NSwitch: { template: '<button type="button" />' },
  useDialog: () => ({ warning: vi.fn() })
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: vi.fn() })
}))

vi.mock('@/composables/encryption/useEncryptionSettings', async () => {
  const { computed, ref } = await import('vue')
  return {
    useEncryptionSettings: () => ({
      encryptionEnabled: computed(() => encryptionEnabledMock.value),
      backupEnabled: computed(() => backupEnabledMock.value),
      backupVersion: ref(''),
      serverBackupExists: computed(() => serverBackupExistsMock.value),
      serverBackupVersion: ref(''),
      refreshBackup: vi.fn()
    })
  }
})

vi.mock('@/composables/encryption/useBackupDeleteWithUia', async () => {
  const { ref } = await import('vue')
  return {
    useBackupDeleteWithUia: () => ({
      uiaDialogVisible: ref(false),
      uiaPassword: ref(''),
      uiaSubmitting: ref(false),
      requestDelete: vi.fn(),
      confirmUia: vi.fn(),
      cancelUia: vi.fn()
    })
  }
})

const stubs = {
  KeyBackupSetupDialog: { props: ['show'], template: '<div data-test="setup-dialog" />' },
  KeyBackupRestoreDialog: {
    props: ['show'],
    template: '<div v-if="show" data-test="restore-dialog" />'
  },
  SessionSettingsUiaDialog: { props: ['show'], template: '<div />' }
}

async function mountSection() {
  const wrapper = mount(KeyBackupSection, { global: { stubs } })
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('桌面端 KeyBackupSection 密钥备份引导（K-78）', () => {
  beforeEach(() => {
    encryptionEnabledMock.value = true
    backupEnabledMock.value = false
    serverBackupExistsMock.value = false
  })

  it('未开启备份时展示未开启提示与换设备恢复说明', async () => {
    const wrapper = await mountSection()

    expect(wrapper.find('[data-test="backup-not-enabled-tip"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="backup-recovery-steps"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('setting.encryption.backup_guidance_step1')
    expect(wrapper.find('[data-test="new-device-restore-guide"]').exists()).toBe(false)
  })

  it('服务器已有备份时提示新设备恢复并可一键打开恢复弹窗', async () => {
    serverBackupExistsMock.value = true
    const wrapper = await mountSection()

    expect(wrapper.find('[data-test="new-device-restore-guide"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="backup-not-enabled-tip"]').exists()).toBe(false)

    const action = wrapper.find('[data-test="new-device-restore-action"]')
    expect(action.exists()).toBe(true)
    await action.trigger('click')
    expect(wrapper.find('[data-test="restore-dialog"]').exists()).toBe(true)
  })

  it('当前设备已接入备份时不展示引导', async () => {
    backupEnabledMock.value = true
    serverBackupExistsMock.value = true
    const wrapper = await mountSection()

    expect(wrapper.find('[data-test="backup-not-enabled-tip"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="new-device-restore-guide"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="backup-recovery-steps"]').exists()).toBe(false)
  })
})
