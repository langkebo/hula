import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import RoomBurnSettings from '../RoomBurnSettings.vue'

const refreshBurnSettingsMock = vi.fn().mockResolvedValue(undefined)
const enableBurnMock = vi.fn().mockResolvedValue(true)
const disableBurnMock = vi.fn().mockResolvedValue(true)
const getPendingBurnsMock = vi.fn().mockResolvedValue([])
let roomBurnEnabled = false
let roomBurnDurationSeconds = 60

vi.mock('@/composables/useBurnAfterRead', () => ({
  useBurnAfterRead: () => ({
    isRoomBurnEnabled: () => roomBurnEnabled,
    getRoomBurnDuration: () => roomBurnDurationSeconds,
    refreshBurnSettings: refreshBurnSettingsMock,
    enableBurn: enableBurnMock,
    disableBurn: disableBurnMock,
    getPendingBurns: getPendingBurnsMock
  })
}))

const showFeedbackMock = vi.fn()
const showErrorMock = vi.fn()

// 房间能力门禁单独测试，这里统一放行为「符合开启条件」，
// 否则 NSwitch 触发 toggle 时会先被门禁拦截，走不到 enableBurn。
vi.mock('@/composables/useBurnEligibility', async () => {
  const { ref } = await import('vue')
  return {
    useBurnEligibility: () => ({
      eligible: ref(true),
      hintKey: ref(null)
    })
  }
})

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock, showError: showErrorMock })
}))

vi.mock('naive-ui', () => ({
  NSwitch: { name: 'NSwitch', template: '<div class="n-switch-stub" />', props: ['value', 'loading'] },
  NSelect: { name: 'NSelect', template: '<div class="n-select-stub" />', props: ['value', 'options'] },
  NSpin: { name: 'NSpin', template: '<div class="n-spin-stub"><slot /></div>' }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (params && 'count' in params) {
        return `${params.count}`
      }
      return key
    },
    locale: { value: 'zh-CN' }
  })
}))

describe('RoomBurnSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    roomBurnEnabled = false
    roomBurnDurationSeconds = 60
  })

  it('renders toggle switch, duration select, and pending count', async () => {
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="room-burn-toggle"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="room-burn-duration"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="room-burn-pending-count"]').exists()).toBe(true)
  })

  it('calls enableBurn when toggle turned on', async () => {
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    await wrapper.findComponent({ name: 'NSwitch' }).vm.$emit('update:value', true)
    await flushPromises()
    expect(enableBurnMock).toHaveBeenCalledWith('!room1:server', expect.any(Number), true)
  })

  it('calls disableBurn when toggle turned off', async () => {
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    await wrapper.findComponent({ name: 'NSwitch' }).vm.$emit('update:value', false)
    await flushPromises()
    expect(disableBurnMock).toHaveBeenCalledWith('!room1:server', true)
  })

  it('refreshes settings on mount', async () => {
    mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    expect(refreshBurnSettingsMock).toHaveBeenCalledWith('!room1:server')
  })

  it('K-38: 时长选择器按秒读取缓存（300 秒不回落到 60 秒）', async () => {
    roomBurnEnabled = true
    roomBurnDurationSeconds = 300
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    expect(wrapper.findComponent({ name: 'NSelect' }).props('value')).toBe(300)
  })

  it('K-38: 旧房间非可选时长（30 秒）回落到 1 分钟档', async () => {
    roomBurnEnabled = true
    roomBurnDurationSeconds = 30
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    expect(wrapper.findComponent({ name: 'NSelect' }).props('value')).toBe(60)
  })

  it('shows pending count from getPendingBurns (only still-actionable rows)', async () => {
    getPendingBurnsMock.mockResolvedValueOnce([
      {
        eventId: '$e1',
        createdAt: 0,
        deleteAt: 0,
        isProcessed: false,
        isDeadLetter: false,
        state: 'pending',
        cancellable: true
      },
      {
        eventId: '$e2',
        createdAt: 0,
        deleteAt: 0,
        isProcessed: false,
        isDeadLetter: false,
        state: 'pending',
        cancellable: true
      },
      {
        eventId: '$done',
        createdAt: 0,
        deleteAt: 0,
        isProcessed: true,
        isDeadLetter: false,
        state: 'redacted',
        cancellable: false
      }
    ])
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="room-burn-pending-count"]').text()).toContain('2')
  })

  // F23: 拉取失败时不能显示 0 条，应给出错误提示
  it('pending 拉取失败时显示错误而不是 0 条', async () => {
    getPendingBurnsMock.mockRejectedValueOnce(new Error('network'))
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="room-burn-pending-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="room-burn-pending-count"]').exists()).toBe(false)
  })

  it('开关失败时保持关闭并提示错误', async () => {
    enableBurnMock.mockResolvedValueOnce(false)
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()

    await wrapper.findComponent({ name: 'NSwitch' }).vm.$emit('update:value', true)
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.burn.update_failed', 'error')
    expect(wrapper.findComponent({ name: 'NSwitch' }).props('value')).toBe(false)
  })

  it('已开启时修改时长失败则回滚原值', async () => {
    roomBurnEnabled = true
    enableBurnMock.mockResolvedValueOnce(false)
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()

    const select = wrapper.findComponent({ name: 'NSelect' })
    const initialValue = select.props('value')
    await select.vm.$emit('update:value', 300)
    await flushPromises()

    expect(showFeedbackMock).toHaveBeenCalledWith('room.burn.update_failed', 'error')
    expect(wrapper.findComponent({ name: 'NSelect' }).props('value')).toBe(initialValue)
  })

  it('开启被服务端错误码拒绝时透出原始错误', async () => {
    const failure = Object.assign(new Error('burn_after_read_requires_mutual_friend'), {
      errcode: 'burn_after_read_requires_mutual_friend'
    })
    enableBurnMock.mockRejectedValueOnce(failure)
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()

    await wrapper.findComponent({ name: 'NSwitch' }).vm.$emit('update:value', true)
    await flushPromises()

    expect(showErrorMock).toHaveBeenCalledWith(failure, 'error')
    expect(wrapper.findComponent({ name: 'NSwitch' }).props('value')).toBe(false)
  })

  it('修改时长被服务端拒绝时回滚原值并透出原始错误', async () => {
    roomBurnEnabled = true
    const failure = Object.assign(new Error('burn_after_read_requires_encryption'), {
      errcode: 'burn_after_read_requires_encryption'
    })
    enableBurnMock.mockRejectedValueOnce(failure)
    const wrapper = mount(RoomBurnSettings, {
      props: { roomId: '!room1:server' },
      global: { stubs: ['n-switch', 'n-select', 'n-spin'] }
    })
    await flushPromises()

    const select = wrapper.findComponent({ name: 'NSelect' })
    const initialValue = select.props('value')
    await select.vm.$emit('update:value', 300)
    await flushPromises()

    expect(showErrorMock).toHaveBeenCalledWith(failure, 'error')
    expect(wrapper.findComponent({ name: 'NSelect' }).props('value')).toBe(initialValue)
  })
})
