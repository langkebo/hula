import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

type ScannerStoreLike = {
  pathType: 'default' | 'custom'
  currentDirectory: string
  scanning: boolean
  showDiskUsage: boolean
  diskInfo: { disk_usage_percentage: number; total_size: number } | null
  scanProgress: { files_processed?: number; total_size: number }
  scanningProgress: number
  initializeScanner: ReturnType<typeof vi.fn>
  startScan: ReturnType<typeof vi.fn>
  setPathType: ReturnType<typeof vi.fn>
  setCustomDirectory: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted(() => ({
  store: null as ScannerStoreLike | null,
  isDesktop: vi.fn(() => true),
  open: vi.fn(),
  showFeedback: vi.fn(),
  initializeScanner: vi.fn().mockResolvedValue(undefined),
  startScan: vi.fn().mockResolvedValue(true),
  setPathType: vi.fn(),
  setCustomDirectory: vi.fn()
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['disabled'],
    emits: ['click'],
    template: '<button class="n-button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
  },
  NRadioGroup: {
    name: 'NRadioGroup',
    props: ['value'],
    emits: ['update:value'],
    template: '<div class="n-radio-group"><slot /></div>'
  },
  NRadio: {
    name: 'NRadio',
    props: ['value'],
    template: '<span class="n-radio" :data-value="value"><slot /></span>'
  },
  NProgress: {
    name: 'NProgress',
    props: ['percentage', 'processing'],
    template: '<div class="n-progress" :data-percentage="percentage" :data-processing="String(processing)" />'
  }
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: mocks.showFeedback })
}))

vi.mock('@/utils/PlatformConstants', () => ({
  isDesktop: mocks.isDesktop
}))

vi.mock('@/utils/Formatting.ts', () => ({
  formatBytes: (bytes: number) => `${bytes}B`
}))

vi.mock('@/stores/domains/widget/scanner', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    pathType: ref<'default' | 'custom'>('default'),
    currentDirectory: ref('/data/tjg'),
    scanning: ref(false),
    showDiskUsage: ref(false),
    diskInfo: ref<{ disk_usage_percentage: number; total_size: number } | null>(null),
    scanProgress: ref({ files_processed: 0, total_size: 0 }),
    scanningProgress: ref(0),
    initializeScanner: mocks.initializeScanner,
    startScan: mocks.startScan,
    setPathType: mocks.setPathType,
    setCustomDirectory: mocks.setCustomDirectory
  })
  mocks.store = store as unknown as ScannerStoreLike
  return { useScannerStore: () => store }
})

import StorageSettingsPanel from '../StorageSettingsPanel.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const store = () => mocks.store!

const buttonByText = (wrapper: ReturnType<typeof mount>, text: string) =>
  wrapper.findAll('.n-button').find((button) => button.text() === text)

describe('StorageSettingsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const current = store()
    current.pathType = 'default'
    current.currentDirectory = '/data/tjg'
    current.scanning = false
    current.showDiskUsage = false
    current.diskInfo = null
    current.scanProgress = { files_processed: 0, total_size: 0 }
    current.scanningProgress = 0
    mocks.isDesktop.mockReturnValue(true)
    mocks.initializeScanner.mockResolvedValue(undefined)
    mocks.startScan.mockResolvedValue(true)
    mocks.open.mockReset()
  })

  it('桌面端挂载时初始化扫描器并渲染目录与扫描按钮', async () => {
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()

    expect(mocks.initializeScanner).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain(resolved('setting.preferences.storage_directory_label'))
    expect(wrapper.text()).toContain(resolved('setting.preferences.storage_directory_desc'))
    expect(wrapper.find('.storage-directory').text()).toBe('/data/tjg')
    expect(buttonByText(wrapper, resolved('setting.storage.start_scan'))).toBeTruthy()
    expect(wrapper.find('.n-progress').attributes('data-percentage')).toBe('0')
    expect(wrapper.find('.n-progress').attributes('data-processing')).toBe('false')
  })

  it('非桌面端挂载时不调用初始化扫描器', async () => {
    mocks.isDesktop.mockReturnValue(false)
    mount(StorageSettingsPanel)
    await flushPromises()

    expect(mocks.initializeScanner).not.toHaveBeenCalled()
  })

  it('初始化扫描器失败时给出警告反馈', async () => {
    mocks.initializeScanner.mockRejectedValueOnce(new Error('boom'))
    mount(StorageSettingsPanel)
    await flushPromises()

    expect(mocks.showFeedback).toHaveBeenCalledWith(
      resolved('setting.preferences.feedback.initialize_storage_scan_failed'),
      'warning'
    )
  })

  it('切换存储路径类型时调用 setPathType 并显示选择目录按钮', async () => {
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()
    expect(buttonByText(wrapper, resolved('setting.storage.select_directory'))).toBeUndefined()

    const radioGroup = wrapper.findComponent({ name: 'NRadioGroup' })
    radioGroup.vm.$emit('update:value', 'custom')
    await flushPromises()

    expect(mocks.setPathType).toHaveBeenCalledWith('custom')
    expect(buttonByText(wrapper, resolved('setting.storage.select_directory'))).toBeTruthy()
  })

  it('目录为空或扫描中时禁用开始扫描按钮', async () => {
    const current = store()
    current.currentDirectory = ''
    const emptyWrapper = mount(StorageSettingsPanel)
    await flushPromises()
    const emptyButton = buttonByText(emptyWrapper, resolved('setting.storage.start_scan'))!
    expect(emptyButton.attributes('disabled')).toBeDefined()

    current.currentDirectory = '/data/tjg'
    current.scanning = true
    const scanningWrapper = mount(StorageSettingsPanel)
    await flushPromises()
    const scanningButton = buttonByText(scanningWrapper, resolved('setting.storage.scanning'))!
    expect(scanningButton.attributes('disabled')).toBeDefined()
    expect(scanningWrapper.find('.n-progress').attributes('data-processing')).toBe('true')
  })

  it('选择自定义目录成功后写入 store', async () => {
    const current = store()
    current.pathType = 'custom'
    mocks.open.mockResolvedValue('/tmp/custom')
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()

    await buttonByText(wrapper, resolved('setting.storage.select_directory'))!.trigger('click')
    await flushPromises()

    expect(mocks.open).toHaveBeenCalledWith({
      directory: true,
      title: resolved('setting.storage.select_directory_title')
    })
    expect(mocks.setCustomDirectory).toHaveBeenCalledWith('/tmp/custom')
  })

  it('取消选择目录时不写入 store', async () => {
    const current = store()
    current.pathType = 'custom'
    mocks.open.mockResolvedValue(null)
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()

    await buttonByText(wrapper, resolved('setting.storage.select_directory'))!.trigger('click')
    await flushPromises()

    expect(mocks.setCustomDirectory).not.toHaveBeenCalled()
  })

  it('选择自定义目录异常时给出错误反馈', async () => {
    const current = store()
    current.pathType = 'custom'
    mocks.open.mockRejectedValue(new Error('dialog failed'))
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()

    await buttonByText(wrapper, resolved('setting.storage.select_directory'))!.trigger('click')
    await flushPromises()

    expect(mocks.showFeedback).toHaveBeenCalledWith(resolved('setting.storage.select_directory_error'), 'error')
  })

  it('开始扫描失败时给出错误反馈，成功时不提示', async () => {
    mocks.startScan.mockResolvedValueOnce(false)
    const failedWrapper = mount(StorageSettingsPanel)
    await flushPromises()

    await buttonByText(failedWrapper, resolved('setting.storage.start_scan'))!.trigger('click')
    await flushPromises()
    expect(mocks.startScan).toHaveBeenCalledTimes(1)
    expect(mocks.showFeedback).toHaveBeenCalledWith(resolved('setting.storage.scan_failed'), 'error')

    mocks.showFeedback.mockClear()
    mocks.startScan.mockResolvedValueOnce(true)
    const okWrapper = mount(StorageSettingsPanel)
    await flushPromises()
    await buttonByText(okWrapper, resolved('setting.storage.start_scan'))!.trigger('click')
    await flushPromises()
    expect(mocks.showFeedback).not.toHaveBeenCalled()
  })

  it('显示磁盘占比与扫描进度统计', async () => {
    const current = store()
    current.showDiskUsage = true
    current.diskInfo = { disk_usage_percentage: 42.345, total_size: 100 }
    current.scanProgress = { files_processed: 5, total_size: 2048 }
    current.scanningProgress = 33.6
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()

    expect(wrapper.text()).toContain(
      interpolate(resolved('setting.preferences.storage_disk_usage'), { percentage: '42.34' })
    )
    expect(wrapper.text()).toContain(interpolate(resolved('setting.storage.processed_files_unit'), { count: '5' }))
    expect(wrapper.text()).toContain('2048B')
    expect(wrapper.find('.n-progress').attributes('data-percentage')).toBe('42')
  })

  it('非磁盘占比模式显示扫描进度百分比', async () => {
    const current = store()
    current.scanningProgress = 33.6
    current.scanProgress = { total_size: 1024 }
    const wrapper = mount(StorageSettingsPanel)
    await flushPromises()

    expect(wrapper.text()).toContain(
      interpolate(resolved('setting.preferences.storage_scan_progress'), { percentage: '34' })
    )
    expect(wrapper.find('.n-progress').attributes('data-percentage')).toBe('34')
    expect(wrapper.text()).toContain('1024B')
  })
})
