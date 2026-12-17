import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { makeBurnStats } from '@/services/matrix/messaging/__tests__/fixtures/burnStats'
import BurnAfterReadSettings from '../BurnAfterReadSettings.vue'

const showToastMock = vi.fn()
const migrateLegacyPreferenceSettingsMock = vi.fn()
const setBurnDefaultEnabledMock = vi.fn()
const setBurnShowCountdownEnabledMock = vi.fn()
const setBurnDefaultDurationMock = vi.fn()
const enableBurnMock = vi.fn().mockResolvedValue(true)
const disableBurnMock = vi.fn().mockResolvedValue(true)
const getBurnStatsMock = vi.fn().mockResolvedValue({ totalBurned: 5, totalPending: 2, roomsWithBurnEnabled: 1 })

const settingStoreMock = {
  burnDefaultEnabled: false,
  burnDefaultDuration: 60,
  burnShowCountdownEnabled: true,
  burnRooms: [] as { roomId: string; duration: number }[],
  migrateLegacyPreferenceSettings: (...args: any[]) => migrateLegacyPreferenceSettingsMock(...args),
  setBurnDefaultEnabled: (...args: any[]) => setBurnDefaultEnabledMock(...args),
  setBurnShowCountdownEnabled: (...args: any[]) => setBurnShowCountdownEnabledMock(...args),
  setBurnDefaultDuration: (...args: any[]) => setBurnDefaultDurationMock(...args)
}

vi.mock('vant', () => ({
  showToast: (...args: any[]) => showToastMock(...args),
  showDialog: vi.fn()
}))

vi.mock('naive-ui', () => ({
  useMessage: () => ({ success: vi.fn() })
}))

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', template: '<i />', props: ['icon', 'width', 'color'] }
}))

vi.mock('@/composables/useBurnAfterRead', () => ({
  useBurnAfterRead: () => ({
    isRoomBurnEnabled: vi.fn().mockReturnValue(false),
    enableBurn: (...args: any[]) => enableBurnMock(...args),
    disableBurn: (...args: any[]) => disableBurnMock(...args),
    getBurnStats: (...args: any[]) => getBurnStatsMock(...args)
  })
}))

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => settingStoreMock
}))

vi.mock('@/stores/domains/chat/room', () => ({
  useRoomStore: () => ({ roomList: [] })
}))

vi.mock('@/mobile/components/chat-room/AutoFixHeightPage.vue', () => ({
  default: {
    name: 'AutoFixHeightPage',
    template: '<div class="auto-fix"><slot name="header" /><slot name="container" /></div>',
    props: ['showFooter']
  }
}))

vi.mock('@/mobile/components/chat-room/HeaderBar.vue', () => ({
  default: {
    name: 'HeaderBar',
    template: '<div class="header-bar" />',
    props: ['border', 'isOfficial', 'hiddenRight', 'roomName']
  }
}))

describe('BurnAfterReadSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    settingStoreMock.burnDefaultEnabled = false
    settingStoreMock.burnDefaultDuration = 60
    settingStoreMock.burnShowCountdownEnabled = true
    settingStoreMock.burnRooms = []
    // 重新设定 mock 返回值：clearAllMocks 不会重置 mockResolvedValue，但显式重设以保稳健
    enableBurnMock.mockResolvedValue(true)
    disableBurnMock.mockResolvedValue(true)
    getBurnStatsMock.mockResolvedValue({ totalBurned: 5, totalPending: 2, roomsWithBurnEnabled: 1 })
  })

  it('renders correctly', () => {
    const wrapper = mount(BurnAfterReadSettings)
    expect(wrapper.html()).not.toBe('')
  })

  it('has globalEnabled false by default', () => {
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).globalEnabled).toBe(false)
  })

  it('loads globalEnabled from settingStore getter', () => {
    settingStoreMock.burnDefaultEnabled = true
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).globalEnabled).toBe(true)
  })

  it('loads defaultDuration from settingStore getter', () => {
    settingStoreMock.burnDefaultDuration = 300
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).defaultDuration).toBe(300)
  })

  it('loads showCountdown from settingStore getter', () => {
    settingStoreMock.burnShowCountdownEnabled = false
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).showCountdown).toBe(false)
  })

  it('calls settingStore on global toggle', () => {
    const wrapper = mount(BurnAfterReadSettings)
    ;(wrapper.vm as any).handleGlobalToggle(true)
    expect(setBurnDefaultEnabledMock).toHaveBeenCalledWith(true)
  })

  it('calls settingStore on countdown toggle', () => {
    const wrapper = mount(BurnAfterReadSettings)
    ;(wrapper.vm as any).handleCountdownToggle(false)
    expect(setBurnShowCountdownEnabledMock).toHaveBeenCalledWith(false)
  })

  it('calls settingStore on duration confirm', () => {
    const wrapper = mount(BurnAfterReadSettings)
    ;(wrapper.vm as any).handleDurationConfirm({ selectedValues: [300] })
    expect(setBurnDefaultDurationMock).toHaveBeenCalledWith(300)
    expect((wrapper.vm as any).defaultDuration).toBe(300)
    expect((wrapper.vm as any).showDurationPicker).toBe(false)
  })

  it('formatDuration returns correct format', () => {
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).formatDuration(30)).toBe('30秒')
    expect((wrapper.vm as any).formatDuration(60)).toBe('1分钟')
    expect((wrapper.vm as any).formatDuration(300)).toBe('5分钟')
    expect((wrapper.vm as any).formatDuration(3600)).toBe('1小时')
    expect((wrapper.vm as any).formatDuration(86400)).toBe('1天')
  })

  it('reads burn rooms from settingStore', () => {
    settingStoreMock.burnRooms = [{ roomId: 'r1', duration: 60 }]
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).burnRooms).toHaveLength(1)
    expect((wrapper.vm as any).burnRooms[0].roomId).toBe('r1')
    // 房间名由 roomStore.roomList 解析，解析不到时回退为 roomId
    expect((wrapper.vm as any).burnRooms[0].name).toBe('r1')
  })

  it('loads burn stats from service via getBurnStats on mount', async () => {
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    expect(getBurnStatsMock).toHaveBeenCalled()
    expect((wrapper.vm as any).burnStats.totalBurned).toBe(5)
    expect((wrapper.vm as any).burnStats.roomsWithBurnEnabled).toBe(1)
  })

  it('keeps default burn stats when getBurnStats returns empty result', async () => {
    getBurnStatsMock.mockResolvedValueOnce(makeBurnStats())
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    expect((wrapper.vm as any).burnStats.totalBurned).toBe(0)
    expect((wrapper.vm as any).burnStats.roomsWithBurnEnabled).toBe(0)
  })

  it('calls enableBurn with roomId and duration_ms when toggling room on', async () => {
    settingStoreMock.burnRooms = [{ roomId: 'r1', duration: 60 }]
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    const room = (wrapper.vm as any).burnRooms[0]
    await (wrapper.vm as any).handleRoomToggle(room, true)
    expect(enableBurnMock).toHaveBeenCalledWith('r1', 60 * 1000, true)
    expect(showToastMock).toHaveBeenCalled()
  })

  it('calls disableBurn with roomId when toggling room off', async () => {
    settingStoreMock.burnRooms = [{ roomId: 'r1', duration: 60 }]
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    const room = (wrapper.vm as any).burnRooms[0]
    await (wrapper.vm as any).handleRoomToggle(room, false)
    expect(disableBurnMock).toHaveBeenCalledWith('r1', true)
    expect(showToastMock).toHaveBeenCalled()
  })

  it('shows failure toast when enableBurn returns false', async () => {
    enableBurnMock.mockResolvedValueOnce(false)
    settingStoreMock.burnRooms = [{ roomId: 'r1', duration: 60 }]
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    const room = (wrapper.vm as any).burnRooms[0]
    await (wrapper.vm as any).handleRoomToggle(room, true)
    expect(enableBurnMock).toHaveBeenCalled()
    expect(showToastMock).toHaveBeenCalled()
  })

  it('shows specific reason toast when enableBurn rejects with burn_after_read error code', async () => {
    enableBurnMock.mockRejectedValueOnce(
      Object.assign(new Error('burn_after_read_requires_mutual_friend'), {
        errcode: 'burn_after_read_requires_mutual_friend'
      })
    )
    settingStoreMock.burnRooms = [{ roomId: 'r1', duration: 60 }]
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    const room = (wrapper.vm as any).burnRooms[0]
    await (wrapper.vm as any).handleRoomToggle(room, true)
    expect(showToastMock).toHaveBeenCalled()
    expect(showToastMock).not.toHaveBeenCalledWith('mobile_burn.room_toggle_failed')
  })

  it('ignores duplicate toggle while saving and clears busy state afterwards', async () => {
    let resolveFirst: (value: boolean) => void = () => {}
    enableBurnMock.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFirst = resolve
        })
    )
    settingStoreMock.burnRooms = [{ roomId: 'r1', duration: 60 }]
    const wrapper = mount(BurnAfterReadSettings)
    await flushPromises()
    const room = (wrapper.vm as any).burnRooms[0]

    const first = (wrapper.vm as any).handleRoomToggle(room, true)
    await nextTick()
    expect((wrapper.vm as any).busyRooms.r1).toBe(true)

    await (wrapper.vm as any).handleRoomToggle(room, true)
    expect(enableBurnMock).toHaveBeenCalledTimes(1)

    resolveFirst(true)
    await first
    await flushPromises()
    expect((wrapper.vm as any).busyRooms.r1).toBe(false)
  })

  it('currentDurationLabel returns correct label', () => {
    const wrapper = mount(BurnAfterReadSettings)
    expect((wrapper.vm as any).currentDurationLabel).toBe('1分钟')
    ;(wrapper.vm as any).defaultDuration = 300
    expect((wrapper.vm as any).currentDurationLabel).toBe('5分钟')
  })
})
