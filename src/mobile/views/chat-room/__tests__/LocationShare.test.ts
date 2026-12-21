import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// 可控 mock：useGeolocation 的单次定位 + store 使用的位置监听
const { mockGetLocationWithTransform, mockStartWatchingPosition } = vi.hoisted(() => {
  type WatchUpdate = (pos: {
    coords: { latitude: number; longitude: number; accuracy: number }
    timestamp: number
  }) => void
  return {
    mockGetLocationWithTransform: vi.fn(),
    mockStartWatchingPosition: vi.fn<(onUpdate: WatchUpdate, onError: (err: Error) => void) => () => void>(() =>
      vi.fn()
    )
  }
})

vi.mock('@/composables/common/useGeolocation', () => ({
  useGeolocation: () => ({
    getCurrentPosition: vi.fn(),
    getLocationWithTransform: mockGetLocationWithTransform,
    isLoading: { value: false }
  })
}))

vi.mock('@/utils/geolocationAdapter', () => ({
  startWatchingPosition: mockStartWatchingPosition
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getUserId: vi.fn(() => '@alice:example.com')
  }
}))

// 地图组件用桩替代，避免引入腾讯静态图代理与 HTTP 客户端
vi.mock('@/components/rightBox/location/StaticProxyMap.vue', () => ({
  default: {
    name: 'StaticProxyMap',
    template: '<div class="static-map-stub" />',
    props: ['location', 'zoom', 'height', 'draggable', 'controls'],
    emits: ['map-error']
  }
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: vi.fn() })
}))

vi.mock('@/services/matrix/media/MatrixBeaconService', () => ({
  matrixBeaconService: {
    createBeacon: vi.fn(),
    updateBeaconLocation: vi.fn(),
    stopBeacon: vi.fn(),
    getActiveBeacons: vi.fn()
  }
}))

vi.mock('@/services/matrix/media/MatrixLocationService', () => ({
  matrixLocationService: {
    sendLocation: vi.fn(),
    getCurrentPosition: vi.fn(),
    getOpenStreetMapUrl: vi.fn()
  }
}))

import StaticProxyMap from '@/components/rightBox/location/StaticProxyMap.vue'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import { matrixLocationService } from '@/services/matrix/media/MatrixLocationService'
import { useLocationStore } from '@/stores/domains/chat/location'

const VanButtonStub = {
  name: 'VanButton',
  template: '<button type="button" @click="$emit(\'click\')"><slot /></button>',
  props: ['loading', 'disabled', 'type', 'size', 'block', 'plain', 'round'],
  emits: ['click']
}

const POSITION = {
  coords: { latitude: 39.9042, longitude: 116.4074, accuracy: 12 },
  timestamp: 1700000001000
}

const LOCATION = { latitude: 39.9042, longitude: 116.4074, accuracy: 12, timestamp: 1700000001000 }

const BEACON = {
  event_id: '$beacon1',
  room_id: '!room:test',
  user_id: '@alice:example.com',
  description: undefined,
  timeout: 3600000,
  is_live: true,
  last_updated: 1700000000000
}

async function mountShare() {
  const LocationShare = (await import('#/views/chat-room/LocationShare.vue')).default
  return mount(LocationShare, {
    props: { show: false, roomId: '!room:test' },
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        'van-popup': true,
        'van-cell-group': true,
        'van-cell': true,
        'van-button': VanButtonStub
      }
    }
  })
}

const findButtonByText = (wrapper: ReturnType<typeof mount>, text: string) =>
  wrapper.findAll('button').find((btn) => btn.text().includes(text))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mockStartWatchingPosition.mockReturnValue(vi.fn())
  mockGetLocationWithTransform.mockResolvedValue({
    original: { lat: 39.9042, lng: 116.4074 },
    transformed: { lat: 39.9085, lng: 116.4127 },
    position: POSITION,
    address: '',
    precision: 'high',
    timestamp: 1700000001000
  })
  vi.mocked(matrixLocationService.getCurrentPosition).mockResolvedValue(LOCATION)
  vi.mocked(matrixLocationService.sendLocation).mockResolvedValue('$event-1')
  vi.mocked(matrixBeaconService.createBeacon).mockResolvedValue(BEACON)
  vi.mocked(matrixBeaconService.updateBeaconLocation).mockResolvedValue({
    event_id: '$loc1',
    beacon_info_id: '$beacon1',
    timestamp: 1,
    latitude: 39.9042,
    longitude: 116.4074
  })
  vi.mocked(matrixBeaconService.stopBeacon).mockResolvedValue(true)
})

/** 打开面板并等待自动定位完成 */
async function openAndLocate(wrapper: ReturnType<typeof mount>) {
  await wrapper.setProps({ show: true })
  await flushPromises()
  expect(mockGetLocationWithTransform).toHaveBeenCalled()
}

/** 点击开始共享并等待完整开链（startLiveShare → startLiveWatch）完成 */
async function startShare(wrapper: ReturnType<typeof mount>) {
  await findButtonByText(wrapper, 'location_share.start_share')?.trigger('click')
  await flushPromises()
}

describe('LocationShare - store 共享闭环', () => {
  it('开启共享:接入 store.startLiveShare 并建立位置监听', async () => {
    const wrapper = await mountShare()
    await openAndLocate(wrapper)
    await startShare(wrapper)

    expect(mockStartWatchingPosition).toHaveBeenCalledTimes(1)
    expect(matrixBeaconService.createBeacon).toHaveBeenCalledWith({
      roomId: '!room:test',
      description: undefined,
      timeout: 3600000
    })
    wrapper.unmount()
  })

  it('位置监听更新时由 store 发布 m.beacon 位置', async () => {
    const wrapper = await mountShare()
    await openAndLocate(wrapper)
    await startShare(wrapper)

    // 取 store 注册的 onUpdate 回调并模拟一次位置更新
    const onUpdate = mockStartWatchingPosition.mock.calls[0][0]
    onUpdate(POSITION)
    await flushPromises()

    // 初始发布 1 次 + 位置更新发布 1 次
    expect(matrixBeaconService.updateBeaconLocation).toHaveBeenCalledTimes(2)
    expect(matrixBeaconService.updateBeaconLocation).toHaveBeenLastCalledWith({
      roomId: '!room:test',
      beaconInfoEventId: '$beacon1',
      latitude: 39.9042,
      longitude: 116.4074,
      uncertainty: 12
    })
    wrapper.unmount()
  })

  it('停止共享:调用 store.stopLiveShare 并清理位置监听', async () => {
    const cleanup = vi.fn()
    mockStartWatchingPosition.mockReturnValue(cleanup)

    const wrapper = await mountShare()
    await openAndLocate(wrapper)
    await startShare(wrapper)
    await nextTick()

    await findButtonByText(wrapper, 'location_share.stop_share')?.trigger('click')
    await flushPromises()

    expect(matrixBeaconService.stopBeacon).toHaveBeenCalledWith('!room:test', '$beacon1')
    expect(cleanup).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('到期后自动清理位置监听与周期发布定时器', async () => {
    const cleanup = vi.fn()
    mockStartWatchingPosition.mockReturnValue(cleanup)

    const wrapper = await mountShare()
    await openAndLocate(wrapper)
    await startShare(wrapper)
    expect(mockStartWatchingPosition).toHaveBeenCalledTimes(1)

    // 模拟到期：store 停止信标时同步清理位置监听与定时器
    const locationStore = useLocationStore()
    await locationStore.stopLiveShare('$beacon1')
    await nextTick()
    await flushPromises()

    expect(matrixBeaconService.stopBeacon).toHaveBeenCalledWith('!room:test', '$beacon1')
    expect(cleanup).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('恢复后的自有信标可直接停止共享', async () => {
    const cleanup = vi.fn()
    mockStartWatchingPosition.mockReturnValue(cleanup)
    vi.mocked(matrixBeaconService.getActiveBeacons).mockResolvedValue([{ ...BEACON, last_updated: Date.now() }])

    const locationStore = useLocationStore()
    await locationStore.restoreActiveBeacons('!room:test')
    const wrapper = await mountShare()
    await openAndLocate(wrapper)

    expect(mockStartWatchingPosition).toHaveBeenCalledTimes(1)
    await findButtonByText(wrapper, 'location_share.stop_share')?.trigger('click')
    await flushPromises()

    expect(matrixBeaconService.stopBeacon).toHaveBeenCalledWith('!room:test', '$beacon1')
    expect(cleanup).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('发送当前位置:调用 matrixLocationService.sendLocation', async () => {
    const wrapper = await mountShare()
    await openAndLocate(wrapper)

    await findButtonByText(wrapper, 'location_share.share_once')?.trigger('click')
    await flushPromises()

    expect(matrixLocationService.sendLocation).toHaveBeenCalledWith('!room:test', LOCATION)
    wrapper.unmount()
  })

  it('地图预览使用 getLocationWithTransform 的 GCJ-02 转换坐标', async () => {
    const wrapper = await mountShare()
    await openAndLocate(wrapper)

    const map = wrapper.findComponent(StaticProxyMap)
    expect(map.exists()).toBe(true)

    const loc = map.props('location') as { latitude: number; longitude: number }
    expect(loc.latitude).toBeCloseTo(39.9085, 5)
    expect(loc.longitude).toBeCloseTo(116.4127, 5)
    wrapper.unmount()
  })

  it('地图加载失败后显示降级文案且不阻塞发送位置', async () => {
    const wrapper = await mountShare()
    await openAndLocate(wrapper)

    const map = wrapper.findComponent(StaticProxyMap)
    expect(map.exists()).toBe(true)
    map.vm.$emit('map-error', 'network error')
    await nextTick()

    expect(wrapper.find('.static-map-stub').exists()).toBe(false)
    expect(wrapper.text()).toContain('chat.location.map_load_failed')

    await findButtonByText(wrapper, 'location_share.share_once')?.trigger('click')
    await flushPromises()
    expect(matrixLocationService.sendLocation).toHaveBeenCalledWith('!room:test', LOCATION)
    wrapper.unmount()
  })

  it('地图加载失败后可点击重试按钮重新挂载地图', async () => {
    const wrapper = await mountShare()
    await openAndLocate(wrapper)

    wrapper.findComponent(StaticProxyMap).vm.$emit('map-error', 'network error')
    await nextTick()
    expect(wrapper.find('[data-test="retry-map"]').exists()).toBe(true)

    await wrapper.find('[data-test="retry-map"]').trigger('click')
    await nextTick()

    expect(wrapper.findComponent(StaticProxyMap).exists()).toBe(true)
    expect(wrapper.find('.map-fallback').exists()).toBe(false)
    wrapper.unmount()
  })
})
