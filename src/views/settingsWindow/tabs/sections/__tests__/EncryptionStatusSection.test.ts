import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import EncryptionStatusSection from '@/views/settingsWindow/tabs/sections/EncryptionStatusSection.vue'

vi.mock('@iconify/vue', () => ({
  Icon: {
    name: 'IconStub',
    props: { icon: { type: String, default: '' } },
    template: '<span class="icon-stub" :data-icon="icon" />'
  }
}))

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['size', 'loading'],
    emits: ['click'],
    template:
      '<button class="n-button" :data-loading="loading ? \'true\' : \'false\'" @click="$emit(\'click\')"><slot /></button>'
  },
  NDivider: { name: 'NDivider', template: '<div class="n-divider" />' }
}))

const resetSecureStorageBackendCache = vi.hoisted(() => vi.fn())

vi.mock('@/services/secure/secureStorage', () => ({
  resetSecureStorageBackendCache
}))

const storeState = vi.hoisted(() => ({
  localStoreEncryption: 'encrypted-native' as string | undefined,
  loadLocalStoreEncryptionStatus: vi.fn()
}))

vi.mock('@/stores/domains/settings/encryption', () => ({
  useEncryptionStore: () => storeState
}))

const t = (key: string, params?: Record<string, unknown>) => interpolate(resolveMessage(key) ?? key, params)

const baseProps = () => ({
  encryptionEnabled: true,
  securityKeyConfigured: true,
  hasBackup: true,
  backupInfo: { version: '1', count: 12 } as { version: string | null; count: number } | null,
  backupLoading: false,
  importLoading: false,
  exportLoading: false,
  deviceKeysRefreshing: false
})

describe('EncryptionStatusSection', () => {
  beforeEach(() => {
    storeState.localStoreEncryption = 'encrypted-native'
    storeState.loadLocalStoreEncryptionStatus.mockClear()
    resetSecureStorageBackendCache.mockClear()
  })

  it('挂载时重置安全存储缓存并刷新本地密钥库加密状态', () => {
    mount(EncryptionStatusSection, { props: baseProps() })

    expect(resetSecureStorageBackendCache).toHaveBeenCalledTimes(1)
    expect(storeState.loadLocalStoreEncryptionStatus).toHaveBeenCalledTimes(1)
  })

  it('已加密且已配置密钥与备份时展示对应文案与按钮', async () => {
    const wrapper = mount(EncryptionStatusSection, { props: baseProps() })

    expect(wrapper.find('.icon-stub').attributes('data-icon')).toBe('mdi:shield-check')
    expect(wrapper.find('.icon-stub').classes()).toContain('status-secure')
    expect(wrapper.text()).toContain(t('setting.security.encryption_status'))
    expect(wrapper.text()).toContain(t('setting.security.encryption_enabled_title'))
    expect(wrapper.text()).toContain(t('setting.security.encryption_enabled_desc'))
    expect(wrapper.text()).toContain(t('setting.security.security_key_configured_desc'))
    expect(wrapper.text()).toContain(t('setting.security.backup_count', { count: '12' }))
    expect(wrapper.text()).not.toContain(t('setting.security.backup_not_configured'))

    const buttons = wrapper.findAll('button')
    expect(buttons.map((node) => node.text())).toEqual([
      t('setting.security.manage'),
      t('setting.security.manage_backup'),
      t('setting.security.export'),
      t('setting.security.import'),
      t('setting.security.manage'),
      t('setting.security.refresh_device_keys_action')
    ])

    await buttons[0]?.trigger('click')
    await buttons[1]?.trigger('click')
    await buttons[2]?.trigger('click')
    await buttons[4]?.trigger('click')
    await buttons[5]?.trigger('click')

    expect(wrapper.emitted('manage-security-key')).toHaveLength(1)
    expect(wrapper.emitted('setup-backup')).toHaveLength(1)
    expect(wrapper.emitted('export-key')).toHaveLength(1)
    expect(wrapper.emitted('manage-secure-backup')).toHaveLength(1)
    expect(wrapper.emitted('refresh-device-keys')).toHaveLength(1)
  })

  it('未加密且未配置密钥/备份时展示关闭态与配置入口', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        encryptionEnabled: false,
        securityKeyConfigured: false,
        hasBackup: false,
        backupInfo: null
      }
    })

    expect(wrapper.find('.icon-stub').attributes('data-icon')).toBe('mdi:shield-off')
    expect(wrapper.find('.icon-stub').classes()).toContain('status-insecure')
    expect(wrapper.text()).toContain(t('setting.security.encryption_disabled_title'))
    expect(wrapper.text()).toContain(t('setting.security.encryption_disabled_desc'))
    expect(wrapper.text()).toContain(t('setting.security.security_key_not_configured_desc'))
    expect(wrapper.text()).toContain(t('setting.security.backup_not_enabled'))
    expect(wrapper.text()).not.toContain(t('setting.security.export_recovery_key'))

    const buttons = wrapper.findAll('button')
    expect(buttons.map((node) => node.text())).toEqual([
      t('setting.security.setup_action'),
      t('setting.security.setup_backup'),
      t('setting.security.import'),
      t('setting.security.manage'),
      t('setting.security.refresh_device_keys_action')
    ])
  })

  it('已加密但无备份时展示未配置备份文案，且不渲染导出项', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: { ...baseProps(), hasBackup: false, backupInfo: null }
    })

    expect(wrapper.text()).toContain(t('setting.security.backup_not_configured'))
    expect(wrapper.text()).not.toContain(t('setting.security.export_recovery_key'))
    expect(wrapper.findAll('button')).toHaveLength(5)
  })

  it('有备份但备份信息缺失时回退为未配置备份文案，仍保留导出入口', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: { ...baseProps(), hasBackup: true, backupInfo: null }
    })

    expect(wrapper.text()).toContain(t('setting.security.backup_not_configured'))
    expect(wrapper.text()).toContain(t('setting.security.export_recovery_key'))
    expect(wrapper.findAll('button')).toHaveLength(6)
  })

  it('loading 状态透传到对应按钮', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        backupLoading: true,
        exportLoading: true,
        importLoading: true,
        deviceKeysRefreshing: true
      }
    })

    const buttons = wrapper.findAll('button')
    expect(buttons[1]?.attributes('data-loading')).toBe('true')
    expect(buttons[2]?.attributes('data-loading')).toBe('true')
    expect(buttons[3]?.attributes('data-loading')).toBe('true')
    expect(buttons[5]?.attributes('data-loading')).toBe('true')
    expect(buttons[0]?.attributes('data-loading')).toBe('false')
  })

  it('备份受信任时展示 trusted 状态', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        backupTrust: { level: 'trusted' as const, trusted: true, matchesDecryptionKey: true, version: '1' }
      }
    })

    const status = wrapper.find('[data-test="backup-trust-status"]')
    expect(status.exists()).toBe(true)
    expect(status.classes()).toContain('backup-trust--trusted')
    expect(status.text()).toBe(t('setting.security.backup_trust_trusted'))
  })

  it('备份未受信任时展示 degraded 状态与重新验证提示', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        backupTrust: { level: 'degraded' as const, trusted: false, matchesDecryptionKey: true, version: '1' }
      }
    })

    const status = wrapper.find('[data-test="backup-trust-status"]')
    expect(status.classes()).toContain('backup-trust--degraded')
    expect(status.text()).toBe(t('setting.security.backup_trust_degraded_untrusted'))
  })

  it('备份解密密钥不匹配时展示 degraded 状态与恢复密钥提示', () => {
    const wrapper = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        backupTrust: { level: 'degraded' as const, trusted: true, matchesDecryptionKey: false, version: '1' }
      }
    })

    expect(wrapper.find('[data-test="backup-trust-status"]').text()).toBe(
      t('setting.security.backup_trust_degraded_mismatch')
    )
  })

  it('未配置备份或信任状态不可用时不展示信任文案', () => {
    const noBackup = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        hasBackup: false,
        backupInfo: null,
        backupTrust: { level: 'trusted' as const, trusted: true, matchesDecryptionKey: true, version: '1' }
      }
    })
    expect(noBackup.find('[data-test="backup-trust-status"]').exists()).toBe(false)

    const unavailable = mount(EncryptionStatusSection, {
      props: {
        ...baseProps(),
        backupTrust: { level: 'unavailable' as const, trusted: false, matchesDecryptionKey: false, version: null }
      }
    })
    expect(unavailable.find('[data-test="backup-trust-status"]').exists()).toBe(false)

    const legacy = mount(EncryptionStatusSection, { props: baseProps() })
    expect(legacy.find('[data-test="backup-trust-status"]').exists()).toBe(false)
  })

  it.each([
    ['encrypted-native', 'native'],
    ['encrypted-degraded', 'degraded'],
    ['plaintext', 'plaintext'],
    ['unknown', 'unknown']
  ])('本地密钥库状态 %s 映射为 %s 文案与样式类', (storeLevel, keySuffix) => {
    storeState.localStoreEncryption = storeLevel
    const wrapper = mount(EncryptionStatusSection, { props: baseProps() })

    const status = wrapper.find('.local-store-status')
    expect(status.classes()).toContain(`local-store-status--${keySuffix}`)
    expect(wrapper.text()).toContain(t(`setting.security.local_store_${keySuffix}_title`))
    expect(wrapper.text()).toContain(t(`setting.security.local_store_${keySuffix}_desc`))
  })
})
