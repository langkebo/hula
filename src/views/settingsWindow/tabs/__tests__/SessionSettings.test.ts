import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentPublicInstance } from 'vue'
import type { DeviceInfo } from '@/services/matrix/user/MatrixAccountService'
import SessionSettings from '../SessionSettings.vue'

const messageSuccessMock = vi.fn()
const messageErrorMock = vi.fn()
const messageWarningMock = vi.fn()
const dialogWarningMock = vi.fn()

const getDevicesMock = vi.fn().mockResolvedValue([])
const setDeviceNameMock = vi.fn().mockResolvedValue(undefined)
const deleteDeviceMock = vi.fn().mockResolvedValue(undefined)
const deleteDevicesMock = vi.fn().mockResolvedValue(undefined)
const translationMap: Record<string, string> = {
  'setting.sessions.current_device': '当前设备',
  'setting.sessions.current_device_fallback': '当前设备',
  'setting.sessions.other_devices': '其他设备',
  'setting.sessions.unnamed_device': '未命名设备',
  'setting.sessions.current': '当前',
  'setting.sessions.rename': '重命名',
  'setting.sessions.logout': '登出',
  'setting.sessions.no_other_devices': '暂无其他设备',
  'setting.sessions.security_actions': '安全操作',
  'setting.sessions.last_active': '最后活动',
  'setting.sessions.fetch_failed': '获取设备列表失败',
  'setting.sessions.enter_device_name': '请输入设备名称',
  'setting.sessions.rename_failed': '重命名失败',
  'setting.sessions.logout_device_title': '登出设备',
  'setting.sessions.logout_all_other_devices': '登出所有其他设备',
  'setting.sessions.unknown': '未知'
}

type SessionSettingsVm = ComponentPublicInstance & {
  currentDevice?: DeviceInfo
  otherDevices: DeviceInfo[]
  renameDialogVisible: boolean
  newDeviceName: string
  editingDevice: DeviceInfo | null
  showRenameDialog: (device?: DeviceInfo) => void
  handleRenameDevice: () => Promise<void>
  handleDeleteDevice: (device: DeviceInfo) => void
  handleLogoutAllDevices: () => void
  getDeviceIcon: (device: Partial<DeviceInfo>) => string
  formatDate: (timestamp: number) => string
}

const createDevice = (overrides: Partial<DeviceInfo> = {}): DeviceInfo => ({
  deviceId: 'DEV1',
  userId: '@user:example.com',
  displayName: 'Device 1',
  lastSeenIp: '',
  lastSeenTs: 0,
  lastSeenUserAgent: '',
  ...overrides
})

vi.mock('naive-ui', () => ({
  NButton: { name: 'NButton', template: '<button><slot /></button>', props: ['size', 'type', 'loading', 'disabled'] },
  NDivider: { name: 'NDivider', template: '<hr />' },
  NSpin: { name: 'NSpin', template: '<div class="n-spin"><slot /></div>', props: ['show'] },
  NEmpty: { name: 'NEmpty', template: '<div class="n-empty" />', props: ['description'] },
  NTag: { name: 'NTag', template: '<span class="n-tag"><slot /></span>', props: ['size', 'type', 'bordered'] },
  NModal: { name: 'NModal', template: '<div class="n-modal"><slot /></div>', props: ['show'] },
  NDrawer: { name: 'NDrawer', template: '<div><slot /></div>', props: ['show'] },
  NDrawerContent: {
    name: 'NDrawerContent',
    template: '<div><slot /><slot name="footer" /></div>',
    props: ['title']
  },
  NForm: { name: 'NForm', template: '<form><slot /></form>' },
  NFormItem: { name: 'NFormItem', template: '<div><slot /></div>', props: ['label'] },
  NInput: { name: 'NInput', template: '<input />', props: ['value', 'placeholder'] },
  useMessage: () => ({ success: messageSuccessMock, error: messageErrorMock, warning: messageWarningMock }),
  useDialog: () => ({ warning: dialogWarningMock })
}))

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', template: '<i />', props: ['icon', 'width'] }
}))

vi.mock('@/services/matrix/user/MatrixAccountService', () => ({
  matrixAccountService: {
    getDevices: () => getDevicesMock(),
    setDeviceName: (deviceId: string, displayName: string) => setDeviceNameMock(deviceId, displayName),
    deleteDevice: (deviceId: string) => deleteDeviceMock(deviceId),
    deleteDevices: (deviceIds: string[]) => deleteDevicesMock(deviceIds)
  }
}))

// Batch 2：会话恢复统一走 useWindowSessionReady（幂等入口），
// 本页签不再各自调 sessionOrchestrator / waitForClientReady。
vi.mock('@/composables/common/useWindowSessionReady', () => ({
  useWindowSessionReady: () => ({ ensureSessionReady: vi.fn().mockResolvedValue('ready') })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() })
}))

vi.mock('@/stores/domains/chat/matrix', () => ({
  useMatrixStore: () => ({
    deviceId: 'CURRENT_DEVICE'
  })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: { value: 'zh-CN' },
    t: (key: string, params?: Record<string, string>) => {
      if (!params) {
        return translationMap[key] ?? key
      }

      return Object.entries(params).reduce(
        (message, [name, value]) => message.replace(new RegExp(`\\{${name}\\}`, 'g'), value),
        translationMap[key] ?? key
      )
    }
  })
}))

describe('SessionSettings', () => {
  const getVm = (wrapper: ReturnType<typeof mount>) => wrapper.vm as SessionSettingsVm

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    ;(window as any).$message = { success: messageSuccessMock, error: messageErrorMock, warning: messageWarningMock }
    localStorage.clear()
    getDevicesMock.mockResolvedValue([])
  })

  it('renders correctly', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(wrapper.find('.session-settings').exists()).toBe(true)
    expect(wrapper.text()).toContain('当前设备')
  })

  it('loads devices on mount', async () => {
    mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(getDevicesMock).toHaveBeenCalled()
  })

  it('shows error when loading devices fails', async () => {
    getDevicesMock.mockRejectedValue(new Error('fail'))
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(messageErrorMock).toHaveBeenCalledWith('获取设备列表失败')
    expect(wrapper.find('[data-test="session-devices-error"]').exists()).toBe(true)
    // 读失败不能被渲染成「没有其他设备」的假空态
    expect(wrapper.find('.n-empty').exists()).toBe(false)
  })

  it('recovers the device list after retrying a failed load', async () => {
    getDevicesMock.mockRejectedValueOnce(new Error('fail')).mockResolvedValueOnce([
      { deviceId: 'CURRENT_DEVICE', displayName: 'Current' },
      { deviceId: 'OTHER_DEVICE', displayName: 'Other' }
    ])
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(wrapper.find('[data-test="session-devices-error"]').exists()).toBe(true)

    await wrapper.find('[data-test="session-devices-error"] [data-testid="error-retry"]').trigger('click')
    await vi.dynamicImportSettled()

    expect(wrapper.find('[data-test="session-devices-error"]').exists()).toBe(false)
    expect(getVm(wrapper).otherDevices.map((device) => device.deviceId)).toEqual(['OTHER_DEVICE'])
  })

  it('identifies current device', async () => {
    getDevicesMock.mockResolvedValue([
      { deviceId: 'CURRENT_DEVICE', displayName: 'My Laptop' },
      { deviceId: 'OTHER_DEVICE', displayName: 'My Phone' }
    ])
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    expect(vm.currentDevice?.deviceId).toBe('CURRENT_DEVICE')
    expect(vm.otherDevices).toHaveLength(1)
    expect(vm.otherDevices[0].deviceId).toBe('OTHER_DEVICE')
  })

  it('distinguishes unnamed other devices by device id and shows current device id (O-1)', async () => {
    getDevicesMock.mockResolvedValue([
      { deviceId: 'CURRENT_DEVICE', displayName: '', lastSeenTs: 1 },
      { deviceId: 'OTHER_A', displayName: '', lastSeenTs: 2 },
      { deviceId: 'OTHER_B', displayName: '', lastSeenTs: 3 }
    ])
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()

    const items = wrapper.findAll('.device-item')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('OTHER_B')
    expect(items[1].text()).toContain('OTHER_A')
    expect(wrapper.find('.current-device .device-id').text()).toBe('CURRENT_DEVICE')
    expect(wrapper.find('.current-device .device-name').text()).toBe('当前设备')
  })

  it('shows rename dialog', async () => {
    const device = createDevice()
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.showRenameDialog(device)
    expect(vm.renameDialogVisible).toBe(true)
    expect(vm.newDeviceName).toBe('Device 1')
    expect(vm.editingDevice).toEqual(device)
  })

  it('does not show rename dialog for undefined device', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.showRenameDialog(undefined)
    expect(vm.renameDialogVisible).toBe(false)
  })

  it('warns when renaming with empty name', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.editingDevice = createDevice()
    vm.newDeviceName = '  '
    await vm.handleRenameDevice()
    expect(messageWarningMock).toHaveBeenCalledWith('请输入设备名称')
  })

  it('calls setDeviceName on rename', async () => {
    setDeviceNameMock.mockResolvedValue(undefined)
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.editingDevice = createDevice()
    vm.newDeviceName = 'New Name'
    await vm.handleRenameDevice()
    expect(setDeviceNameMock).toHaveBeenCalledWith('DEV1', 'New Name')
  })

  it('shows error on rename failure', async () => {
    setDeviceNameMock.mockRejectedValue(new Error('fail'))
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.editingDevice = createDevice()
    vm.newDeviceName = 'New Name'
    await vm.handleRenameDevice()
    expect(messageErrorMock).toHaveBeenCalledWith('重命名失败')
  })

  it('shows delete device dialog', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.handleDeleteDevice(createDevice())
    expect(dialogWarningMock).toHaveBeenCalledWith(expect.objectContaining({ title: '登出设备' }))
  })

  it('shows logout all devices dialog', async () => {
    getDevicesMock.mockResolvedValue([
      { deviceId: 'CURRENT_DEVICE', displayName: 'Current' },
      { deviceId: 'OTHER1', displayName: 'Other 1' },
      { deviceId: 'OTHER2', displayName: 'Other 2' }
    ])
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.handleLogoutAllDevices()
    expect(dialogWarningMock).toHaveBeenCalledWith(expect.objectContaining({ title: '登出所有其他设备' }))
  })

  it('does not logout when no other devices', async () => {
    getDevicesMock.mockResolvedValue([{ deviceId: 'CURRENT_DEVICE', displayName: 'Current' }])
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    vm.handleLogoutAllDevices()
    expect(dialogWarningMock).not.toHaveBeenCalled()
  })

  it('getDeviceIcon returns mobile for mobile UA', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const vm = getVm(wrapper)
    expect(vm.getDeviceIcon({ lastSeenUserAgent: 'Android Mobile' })).toBe('mdi:cellphone')
    expect(vm.getDeviceIcon({ lastSeenUserAgent: 'iPhone Safari' })).toBe('mdi:cellphone')
  })

  it('getDeviceIcon returns tablet for tablet UA', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(getVm(wrapper).getDeviceIcon({ lastSeenUserAgent: 'iPad Safari' })).toBe('mdi:tablet')
  })

  it('getDeviceIcon returns laptop for desktop UA', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(getVm(wrapper).getDeviceIcon({ lastSeenUserAgent: 'Mozilla/5.0 Windows' })).toBe('mdi:laptop')
  })

  it('formatDate returns formatted date', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    const ts = new Date('2025-01-15T10:30:00').getTime()
    const result = getVm(wrapper).formatDate(ts)
    expect(result).toMatch(/\d{4}/)
    expect(typeof result).toBe('string')
  })

  it('formatDate returns unknown for zero timestamp', async () => {
    const wrapper = mount(SessionSettings)
    await vi.dynamicImportSettled()
    expect(getVm(wrapper).formatDate(0)).toBe('未知')
  })
})
