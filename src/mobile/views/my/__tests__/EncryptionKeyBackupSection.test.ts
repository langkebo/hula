import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import EncryptionKeyBackupSection from '../EncryptionKeyBackupSection.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

const stubs = {
  'van-cell-group': { template: '<div data-test="van-cell-group"><slot /></div>' },
  'van-cell': {
    props: ['title', 'label'],
    emits: ['click'],
    template:
      '<div data-test="van-cell" @click="$emit(\'click\')">{{ title }}{{ label }}<slot name="right-icon" /></div>'
  },
  'van-button': {
    emits: ['click'],
    template: '<button type="button" data-test="van-button" @click="$emit(\'click\')"><slot /></button>'
  }
}

function mountSection(props: { backupEnabled: boolean; serverBackupExists?: boolean }) {
  return mount(EncryptionKeyBackupSection, {
    props,
    global: { stubs }
  })
}

describe('移动端 EncryptionKeyBackupSection 密钥备份引导（K-78）', () => {
  it('未开启备份时展示未开启提示与换设备恢复说明', () => {
    const wrapper = mountSection({ backupEnabled: false, serverBackupExists: false })

    expect(wrapper.find('[data-test="backup-not-enabled-tip"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="backup-recovery-steps"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('setting.encryption.backup_guidance_step1')
    expect(wrapper.text()).toContain('setting.encryption.backup_guidance_step3')
    expect(wrapper.find('[data-test="new-device-restore-guide"]').exists()).toBe(false)
  })

  it('服务器已有备份但当前设备未恢复时提示换设备恢复并可打开恢复入口', async () => {
    const wrapper = mountSection({ backupEnabled: false, serverBackupExists: true })

    expect(wrapper.find('[data-test="new-device-restore-guide"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="backup-not-enabled-tip"]').exists()).toBe(false)

    await wrapper.find('[data-test="new-device-restore-action"]').trigger('click')
    expect(wrapper.emitted('restore')).toHaveLength(1)
  })

  it('当前设备已接入备份时不再展示引导文案', () => {
    const wrapper = mountSection({ backupEnabled: true, serverBackupExists: true })

    expect(wrapper.find('[data-test="backup-not-enabled-tip"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="new-device-restore-guide"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="backup-recovery-steps"]').exists()).toBe(false)
  })
})
