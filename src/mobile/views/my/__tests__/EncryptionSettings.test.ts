import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useEncryptionStore } from '@/stores/domains/settings/encryption'
import { useSettingStore } from '@/stores/domains/settings/setting'
import EncryptionSettings from '../EncryptionSettings.vue'
import { MOBILE_SETTINGS_SECURITY_KEY_PATH } from '../settingsRoutes'

const { applyGlobalStrictMock } = vi.hoisted(() => ({
  applyGlobalStrictMock: vi.fn(() => true)
}))

// 严格模式开关依赖 crypto 适配器；这里隔离 SDK 边界，只验证偏好与施加调用
vi.mock('@/services/matrix/crypto/strictDevicePolicy', () => ({
  applyGlobalStrict: applyGlobalStrictMock
}))

const {
  getCurrentSessionContextMock,
  getCurrentDeviceIdMock,
  getDevicesMock,
  deleteDeviceMock,
  getBackupVersionsMock,
  isDeviceVerifiedMock,
  getDeviceVerificationStatusMock,
  startSasVerificationMock,
  showToastMock,
  showConfirmDialogMock,
  routerPushMock
} = vi.hoisted(() => ({
  getCurrentSessionContextMock: vi.fn(),
  getCurrentDeviceIdMock: vi.fn(),
  getDevicesMock: vi.fn(),
  deleteDeviceMock: vi.fn(),
  getBackupVersionsMock: vi.fn(),
  isDeviceVerifiedMock: vi.fn(),
  getDeviceVerificationStatusMock: vi.fn(),
  startSasVerificationMock: vi.fn(),
  showToastMock: vi.fn(),
  showConfirmDialogMock: vi.fn(),
  routerPushMock: vi.fn()
}))

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', template: '<i data-test="icon" />', props: ['icon', 'width', 'color'] }
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPushMock })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('vant', async () => {
  const { defineComponent, h } = await import('vue')

  const passthroughStub = (name: string) =>
    defineComponent({
      name,
      props: {
        show: {
          type: Boolean,
          default: false
        },
        title: {
          type: String,
          default: ''
        }
      },
      emits: ['update:show', 'click', 'refresh', 'load'],
      setup(_, { slots, emit }) {
        return () =>
          h(
            'div',
            {
              'data-test': name,
              onClick: () => emit('click'),
              onRefresh: () => emit('refresh'),
              onLoad: () => emit('load')
            },
            slots.default?.()
          )
      }
    })

  const VanSwitch = defineComponent({
    name: 'VanSwitch',
    props: {
      modelValue: {
        type: Boolean,
        default: false
      }
    },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            'data-test': 'van-switch',
            onClick: () => emit('update:modelValue', !props.modelValue)
          },
          'switch'
        )
    }
  })

  return {
    showToast: showToastMock,
    showConfirmDialog: showConfirmDialogMock,
    VanCellGroup: passthroughStub('van-cell-group'),
    VanCell: passthroughStub('van-cell'),
    VanTag: passthroughStub('van-tag'),
    VanPullRefresh: passthroughStub('van-pull-refresh'),
    VanList: passthroughStub('van-list'),
    VanButton: passthroughStub('van-button'),
    VanSwitch,
    VanActionSheet: defineComponent({
      name: 'VanActionSheet',
      props: {
        show: {
          type: Boolean,
          default: false
        },
        title: {
          type: String,
          default: ''
        }
      },
      emits: ['update:show'],
      setup(props, { slots }) {
        return () =>
          props.show ? h('div', { 'data-test': 'van-action-sheet' }, [props.title, slots.default?.()]) : null
      }
    }),
    VanField: passthroughStub('van-field')
  }
})

vi.mock('@/mobile/components/chat-room/AutoFixHeightPage.vue', () => ({
  default: {
    name: 'AutoFixHeightPage',
    template: '<div data-test="auto-fix-height-page"><slot name="header" /><slot name="container" /></div>',
    props: ['showFooter']
  }
}))

vi.mock('@/mobile/components/chat-room/HeaderBar.vue', () => ({
  default: {
    name: 'HeaderBar',
    template: '<div data-test="header-bar" />',
    props: ['border', 'isOfficial', 'hiddenRight', 'roomName']
  }
}))

vi.mock('@/router', () => ({
  default: { push: vi.fn(), back: vi.fn() }
}))

vi.mock('@/services/matrix/crypto/MatrixEncryptionContextService', () => ({
  matrixEncryptionContextService: {
    getCurrentSessionContext: getCurrentSessionContextMock
  }
}))

vi.mock('@/services/matrix/user/MatrixDeviceService', () => ({
  matrixDeviceService: {
    getCurrentDeviceId: getCurrentDeviceIdMock,
    getDevices: getDevicesMock,
    deleteDevice: deleteDeviceMock
  }
}))

vi.mock('@/services/matrix/crypto/MatrixKeyBackupService', () => ({
  matrixKeyBackupService: {
    getBackupVersions: getBackupVersionsMock
  }
}))

vi.mock('@/services/matrix/crypto/MatrixVerificationService', () => ({
  matrixVerificationService: {
    isDeviceVerified: isDeviceVerifiedMock,
    startSasVerification: startSasVerificationMock
  }
}))

// useDeviceSessions 逐设备读本地 crypto store 的验证状态（crossSigningVerified 才是「已验证」）
vi.mock('@/services/matrix/crypto/MatrixCryptoService', () => ({
  matrixCryptoService: {
    getDeviceVerificationStatus: (...args: [string, string]) => getDeviceVerificationStatusMock(...args)
  }
}))

// 加密总览状态改为由 encryption store 提供（useEncryptionOverview 读取它）：
// 这里用契约等价的 store 替身，保留真实 store 的失败降级语义。
vi.mock('@/stores/domains/settings/encryption', async () => {
  const { reactive } = await import('vue')
  const store = reactive({
    encryptionEnabled: false,
    securityKeyConfigured: false,
    deviceVerified: false,
    backupEnabled: false,
    backupVersion: '',
    serverBackupExists: false,
    serverBackupVersion: '',
    crossSigningSetup: false,
    crossSigningKeysLost: false,
    get securityKeyEstablished() {
      return this.securityKeyConfigured || this.crossSigningSetup
    },
    needsRotation: false,
    e2eeFullySetup: false,
    loading: false,
    async loadEncryptionStatus() {
      try {
        const { isCryptoEnabled } = getCurrentSessionContextMock()
        store.encryptionEnabled = isCryptoEnabled
        if (!isCryptoEnabled) {
          store.backupEnabled = false
          store.crossSigningSetup = false
          return
        }
        try {
          const versions = await getBackupVersionsMock()
          store.backupEnabled = versions.length > 0
          store.backupVersion = versions.at(-1)?.version ?? ''
        } catch {
          store.backupEnabled = false
        }
        store.crossSigningSetup = true
      } catch {
        store.encryptionEnabled = false
        store.backupEnabled = false
      }
    },
    async loadDeviceVerification() {
      try {
        const { userId, deviceId } = getCurrentSessionContextMock()
        if (userId && deviceId) {
          store.deviceVerified = await isDeviceVerifiedMock(userId, deviceId)
        }
      } catch {
        store.deviceVerified = false
      }
    },
    async loadBackupStatus() {
      try {
        const versions = await getBackupVersionsMock()
        store.backupEnabled = versions.length > 0
        store.backupVersion = versions.at(-1)?.version ?? ''
      } catch {
        store.backupEnabled = false
      }
    }
  })
  return { useEncryptionStore: () => store }
})

describe('Mobile EncryptionSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 组件通过 useGlobalStrictMode 读取 setting store，需要激活 Pinia
    setActivePinia(createPinia())
    localStorage.clear()
    ;(useEncryptionStore() as unknown as { crossSigningKeysLost: boolean }).crossSigningKeysLost = false

    getCurrentSessionContextMock.mockReturnValue({
      userId: '@alice:example.com',
      deviceId: 'CURRENT_DEVICE',
      isCryptoEnabled: true
    })
    getCurrentDeviceIdMock.mockReturnValue('CURRENT_DEVICE')
    getDevicesMock.mockResolvedValue([
      { device_id: 'CURRENT_DEVICE', display_name: 'Current Device' },
      { device_id: 'OTHER_DEVICE', display_name: 'Other Device', last_seen_ts: 1710000000000 }
    ])
    deleteDeviceMock.mockResolvedValue(undefined)
    getBackupVersionsMock.mockResolvedValue([{ version: '1', algorithm: 'm.megolm.backup.v1', auth_data: {} }])
    isDeviceVerifiedMock.mockImplementation(async (_userId: string, deviceId: string) => deviceId === 'CURRENT_DEVICE')
    getDeviceVerificationStatusMock.mockImplementation(async (_userId: string, deviceId: string) => ({
      verified: deviceId === 'CURRENT_DEVICE',
      crossSigningVerified: deviceId === 'CURRENT_DEVICE',
      tofu: false
    }))
    startSasVerificationMock.mockResolvedValue('txn-123')
    showConfirmDialogMock.mockResolvedValue(undefined)
  })

  /**
   * 挂载被测组件，并在用例结束时**卸载**。
   *
   * 不卸载时上一个用例的组件实例仍在，其未完成的异步链会写进单例（`matrixDeviceService`
   * 缓存、encryption store），使后续用例拿到的设备 `isVerified` 是上一次的残留值 ——
   * 表现就是「单独跑绿、整文件跑红」。
   */
  const mountComponent = () => {
    const wrapper = mount(EncryptionSettings, {
      global: {
        stubs: {
          'van-cell-group': {
            template: '<div data-test="van-cell-group"><slot /></div>'
          },
          'van-cell': {
            props: ['title', 'value', 'label', 'isLink'],
            template:
              '<div data-test="van-cell"><span>{{ title }}</span><span>{{ value }}</span><span>{{ label }}</span><slot name="value" /><slot name="right-icon" /></div>'
          },
          'van-tag': {
            template: '<span data-test="van-tag"><slot /></span>'
          },
          'van-pull-refresh': {
            template: '<div data-test="van-pull-refresh"><slot /></div>'
          },
          'van-list': {
            template: '<div data-test="van-list"><slot /></div>'
          },
          'van-button': {
            template: '<button type="button" data-test="van-button"><slot /></button>'
          },
          'van-switch': {
            props: ['modelValue'],
            emits: ['update:modelValue'],
            template:
              '<button type="button" data-test="van-switch" @click="$emit(\'update:modelValue\', !modelValue)">switch</button>'
          },
          'van-action-sheet': {
            props: ['show', 'title'],
            template: '<div v-if="show" data-test="van-action-sheet"><span>{{ title }}</span><slot /></div>'
          },
          MobileDeviceVerifyDialog: {
            props: ['modelValue', 'userId', 'deviceId'],
            emits: ['update:modelValue', 'verified'],
            template: '<div v-if="modelValue" data-test="device-verify-dialog" />'
          }
        }
      }
    })
    onTestFinished(() => wrapper.unmount())
    return wrapper
  }

  it('挂载时加载加密状态、备份状态和设备列表', async () => {
    const wrapper = mountComponent()

    await flushPromises()

    expect((wrapper.vm as any).encryptionEnabled).toBe(true)
    expect((wrapper.vm as any).deviceVerified).toBe(true)
    expect((wrapper.vm as any).backupEnabled).toBe(true)
    expect((wrapper.vm as any).currentDeviceId).toBe('CURRENT_DEVICE')
    expect((wrapper.vm as any).devices).toHaveLength(2)
    expect((wrapper.vm as any).devices[0].isVerified).toBe(true)
    expect((wrapper.vm as any).devices[1].isVerified).toBe(false)
    expect((wrapper.vm as any).encryptionStatusText).toBe('setting.encryption.encryption_enabled_desc')
    expect((wrapper.vm as any).backupStatusText).toBe('setting.encryption.backup_enabled_desc')
    expect(wrapper.text()).toContain('setting.encryption.encryption_enabled_desc')
    expect(wrapper.text()).toContain('setting.encryption.backup_enabled_desc')
    expect((wrapper.vm as any).formatLastSeen(1710000000000)).toBeTypeOf('string')
  })

  it('删除最后可信设备后展示设备信任降级提示（K-53）', async () => {
    // 曾在本账号观察到已验证设备（按账号持久化标记），此后全部设备未验证才算信任降级
    localStorage.setItem('tjg.encryption.hadVerifiedDevice.@alice:example.com', '1')
    getDeviceVerificationStatusMock.mockImplementation(async () => ({
      verified: false,
      crossSigningVerified: false,
      tofu: false
    }))
    const wrapper = mountComponent()

    await flushPromises()

    expect((wrapper.vm as any).trustDegraded).toBe(true)
    expect(wrapper.find('[data-test="trust-degraded-banner"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('setting.encryption.trust_degraded_title')
    expect(wrapper.text()).toContain('setting.encryption.trust_degraded_desc')
  })

  it('存在已验证设备时不展示信任降级提示', async () => {
    const wrapper = mountComponent()

    await flushPromises()

    expect((wrapper.vm as any).trustDegraded).toBe(false)
    expect(wrapper.find('[data-test="trust-degraded-banner"]').exists()).toBe(false)
  })

  it('支持设备点击、验证和删除流程', async () => {
    const wrapper = mountComponent()

    await flushPromises()
    ;(wrapper.vm as any).handleDeviceClick((wrapper.vm as any).devices[1])
    await flushPromises()
    expect(wrapper.text()).toContain('setting.encryption.last_seen')
    expect(wrapper.text()).toContain('setting.encryption.verify')
    expect(wrapper.text()).toContain('common.delete')
    const vm = wrapper.vm as any
    await vm.handleVerifyDevice()
    await vm.handleDeleteDevice()
    await flushPromises()

    // 「验证」只打开 SAS 弹窗并把目标设备交给弹窗，不得在页面层直接发请求后仅弹 toast
    expect(startSasVerificationMock).not.toHaveBeenCalled()
    expect((wrapper.vm as any).showVerifyDialog).toBe(true)
    expect((wrapper.vm as any).verifyTargetUserId).toBe('@alice:example.com')
    expect((wrapper.vm as any).verifyTargetDeviceId).toBe('OTHER_DEVICE')
    expect(deleteDeviceMock).toHaveBeenCalledWith('OTHER_DEVICE')
    expect(showToastMock).not.toHaveBeenCalledWith('mobile_devices.verification_started')
    expect(showToastMock).toHaveBeenCalledWith('setting.encryption.delete_device_success')
    expect((wrapper.vm as any).showDeviceSheet).toBe(false)
  })

  it('密钥备份入口统一打开共享备份弹窗，并在已启用时打开管理面板', async () => {
    const wrapper = mountComponent()

    await flushPromises()
    const vm = wrapper.vm as any

    ;(wrapper.vm as any).backupEnabled = false
    vm.handleBackupClick()
    expect((wrapper.vm as any).showKeyBackupSetup).toBe(true)

    ;(wrapper.vm as any).showKeyBackupSetup = false
    ;(wrapper.vm as any).backupEnabled = true
    ;(wrapper.vm as any).backupVersion = '1'
    vm.handleBackupClick()
    expect((wrapper.vm as any).showBackupSheet).toBe(true)

    vm.handleRestoreBackup()
    expect((wrapper.vm as any).showKeyBackupRestore).toBe(true)
  })

  /**
   * 交叉签名未设置时，入口必须打开「安全检查」流程本身。
   * 此前跳的是安全密钥（4S）页，那里不做 bootstrap cross-signing，
   * 用户点进去什么也不会发生 —— 属于把入口指错地方。
   */
  it('交叉签名未设置时打开安全检查流程', async () => {
    getCurrentSessionContextMock.mockReturnValue({
      userId: '@alice:example.com',
      deviceId: 'CURRENT_DEVICE',
      isCryptoEnabled: false
    })
    const wrapper = mountComponent()
    await flushPromises()

    const setupCell = wrapper
      .findAll('[data-test="van-cell"]')
      .find((cell) => cell.text().includes('setting.encryption.cross_signing_setup'))
    expect(setupCell).toBeTruthy()

    await setupCell?.trigger('click')

    expect((wrapper.vm as any).showCrossSigningSetup).toBe(true)
    expect(routerPushMock).not.toHaveBeenCalledWith(MOBILE_SETTINGS_SECURITY_KEY_PATH)
  })

  it('O-6：交叉签名私钥丢失时展示私钥丢失标签与重置入口，并打开重置模式流程', async () => {
    getCurrentSessionContextMock.mockReturnValue({
      userId: '@alice:example.com',
      deviceId: 'CURRENT_DEVICE',
      isCryptoEnabled: false
    })
    const store = useEncryptionStore()
    store.crossSigningSetup = false
    ;(store as unknown as { crossSigningKeysLost: boolean }).crossSigningKeysLost = true

    const wrapper = mountComponent()
    await flushPromises()

    const tags = wrapper.findAll('[data-test="van-tag"]').map((tag) => tag.text())
    expect(tags).toContain('setting.encryption.cross_signing_keys_lost_tag')

    const resetCell = wrapper
      .findAll('[data-test="van-cell"]')
      .find((cell) => cell.text().includes('setting.encryption.cross_signing_reset_action'))
    expect(resetCell).toBeTruthy()
    expect(resetCell?.text()).toContain('setting.encryption.cross_signing_keys_lost_desc')
    expect(
      wrapper
        .findAll('[data-test="van-cell"]')
        .some((cell) => cell.text().includes('setting.encryption.cross_signing_setup'))
    ).toBe(false)

    await resetCell?.trigger('click')
    expect((wrapper.vm as any).showCrossSigningSetup).toBe(true)
    expect((wrapper.vm as any).crossSigningKeysLost).toBe(true)
  })

  it('在加密不可用或设备加载失败时走降级提示', async () => {
    getCurrentSessionContextMock.mockReturnValue({
      userId: null,
      deviceId: null,
      isCryptoEnabled: false
    })
    getDevicesMock.mockRejectedValue(new Error('load failed'))

    const wrapper = mountComponent()

    await flushPromises()
    const vm = wrapper.vm as any
    ;(wrapper.vm as any).selectedDevice = { deviceId: 'DEVICE_X', isVerified: false }
    await vm.handleVerifyDevice()
    ;(wrapper.vm as any).onRefresh()
    await flushPromises()

    expect((wrapper.vm as any).encryptionEnabled).toBe(false)
    expect(showToastMock).toHaveBeenCalledWith('setting.encryption.load_devices_failed')
    expect((wrapper.vm as any).devices).toEqual([])
  })

  it('在会话和备份状态加载失败时回退到禁用状态', async () => {
    getCurrentSessionContextMock.mockImplementation(() => {
      throw new Error('context failed')
    })
    getBackupVersionsMock.mockRejectedValue(new Error('backup failed'))

    const wrapper = mountComponent()

    await flushPromises()

    expect((wrapper.vm as any).encryptionEnabled).toBe(false)
    expect((wrapper.vm as any).backupEnabled).toBe(false)
    expect((wrapper.vm as any).encryptionStatusText).toBe('setting.encryption.encryption_disabled_desc')
    expect((wrapper.vm as any).backupStatusText).toBe('setting.encryption.backup_disabled_desc')
  })

  it('在校验设备、验证设备和删除设备失败时提示兜底消息', async () => {
    isDeviceVerifiedMock.mockRejectedValue(new Error('verify status failed'))
    getDeviceVerificationStatusMock.mockRejectedValue(new Error('verify status failed'))
    deleteDeviceMock.mockRejectedValue(new Error('delete failed'))

    const wrapper = mountComponent()

    await flushPromises()
    expect((wrapper.vm as any).devices.every((item: any) => item.isVerified === false)).toBe(true)

    ;(wrapper.vm as any).handleDeviceClick((wrapper.vm as any).devices[1])
    const vm = wrapper.vm as any
    // 没有会话用户时无法发起验证，必须提示失败且不打开弹窗
    ;(wrapper.vm as any).userId = ''
    await vm.handleVerifyDevice()
    await vm.handleDeleteDevice()

    expect(showToastMock).toHaveBeenCalledWith('setting.encryption.verify_device_failed')
    expect((wrapper.vm as any).showVerifyDialog).toBe(false)
    expect(showToastMock).toHaveBeenCalledWith('setting.encryption.delete_device_failed')
  })

  it('在删除取消和备份管理入口按预期处理', async () => {
    const wrapper = mountComponent()

    await flushPromises()
    ;(wrapper.vm as any).selectedDevice = { deviceId: 'OTHER_DEVICE', isVerified: false }
    showConfirmDialogMock.mockRejectedValueOnce('cancel')
    const vm = wrapper.vm as any
    await vm.handleDeleteDevice()

    ;(wrapper.vm as any).backupEnabled = true
    vm.handleBackupClick()
    expect((wrapper.vm as any).showBackupSheet).toBe(true)

    vm.handleBackupAction({ value: 'restore' })
    expect((wrapper.vm as any).showBackupSheet).toBe(false)
    expect((wrapper.vm as any).showKeyBackupRestore).toBe(true)
    expect(showToastMock).not.toHaveBeenCalledWith('setting.encryption.delete_device_failed')
  })

  it('当前设备已验证时隐藏设备操作按钮', async () => {
    const wrapper = mountComponent()

    await flushPromises()
    ;(wrapper.vm as any).handleDeviceClick({
      deviceId: 'CURRENT_DEVICE',
      displayName: 'Current Device',
      isVerified: true
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Current Device')
    expect(wrapper.text()).not.toContain('setting.encryption.verify')
    expect(wrapper.text()).not.toContain('common.delete')
  })

  it('严格模式开关与桌面端共用同一份偏好并施加到 SDK', async () => {
    const wrapper = mountComponent()

    await flushPromises()

    const vm = wrapper.vm as any
    expect(vm.strictEnabled).toBe(false)

    vm.setStrictEnabled(true)
    await flushPromises()

    expect(useSettingStore().blockUnverifiedDevicesEnabled).toBe(true)
    expect(applyGlobalStrictMock).toHaveBeenCalledWith(true)
    expect(vm.strictEnabled).toBe(true)

    vm.setStrictEnabled(false)
    await flushPromises()

    expect(useSettingStore().blockUnverifiedDevicesEnabled).toBe(false)
    expect(applyGlobalStrictMock).toHaveBeenLastCalledWith(false)
    expect(vm.strictEnabled).toBe(false)
  })
})
