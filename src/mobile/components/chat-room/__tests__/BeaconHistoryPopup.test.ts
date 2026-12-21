import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { makeBeaconHistoryPage } from '@/composables/chat/__tests__/fixtures/beaconHistory'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

const { getBeaconLocationHistoryPageMock } = vi.hoisted(() => ({
  getBeaconLocationHistoryPageMock: vi.fn()
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/components/rightBox/location/BeaconHistoryMap.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'BeaconHistoryMap',
      props: ['points', 'currentIndex', 'height'],
      setup(props) {
        return () =>
          h('div', {
            class: 'beacon-map-stub',
            'data-current-index': String(props.currentIndex),
            'data-point-count': String((props.points as unknown[] | undefined)?.length ?? 0),
            'data-height': String(props.height)
          })
      }
    })
  }
})

vi.mock('@/services/matrix/media/MatrixBeaconService', () => ({
  matrixBeaconService: {
    getBeaconLocationHistoryPage: getBeaconLocationHistoryPageMock
  }
}))

vi.mock('@/utils/CoordinateTransform', () => ({
  wgs84ToGcj02: (lat: number, lng: number) => ({ lat, lng })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('@/utils/TimerManager', () => ({
  useTimerManager: () => ({
    setTimeout: (cb: () => void, delay: number) => globalThis.setTimeout(cb, delay) as unknown as number,
    clearTimeout: (id: number) => globalThis.clearTimeout(id),
    setInterval: (cb: () => void, delay: number) => globalThis.setInterval(cb, delay) as unknown as number,
    clearInterval: (id: number) => globalThis.clearInterval(id),
    clearAll: vi.fn()
  })
}))

import { BEACON_HISTORY_LIMIT } from '@/composables/chat/useBeaconHistory'
import BeaconHistoryPopup from '../BeaconHistoryPopup.vue'

const VanPopupStub = {
  name: 'VanPopup',
  props: ['show', 'position', 'round', 'closeable', 'safeAreaInsetBottom'],
  emits: ['update:show'],
  template: '<div class="van-popup-stub"><slot /></div>'
}

const VanLoadingStub = {
  name: 'VanLoading',
  template: '<span class="van-loading-stub" />'
}

const VanButtonStub = {
  name: 'VanButton',
  props: ['loading', 'disabled', 'type', 'size', 'block', 'plain', 'round'],
  emits: ['click'],
  template: '<button type="button" :disabled="disabled || undefined" @click="$emit(\'click\')"><slot /></button>'
}

const VanSliderStub = {
  name: 'VanSlider',
  props: ['min', 'max', 'step', 'modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template:
    '<input class="van-slider-stub" type="range" :value="modelValue" :disabled="disabled || undefined" @input="$emit(\'update:modelValue\', Number($event.target.value))" />'
}

const makeLocation = (id: string, timestamp: number, extra: Record<string, unknown> = {}) => ({
  event_id: id,
  beacon_info_id: '$beacon_info',
  timestamp,
  latitude: 39.9,
  longitude: 116.3,
  ...extra
})

const THREE_POINTS = [
  makeLocation('a', 1000, { uncertainty: 10, altitude: 50 }),
  makeLocation('b', 1500),
  makeLocation('c', 2000)
]

const mountPopup = (props: Partial<{ show: boolean; roomId: string; beaconInfoEventId: string }> = {}) =>
  mount(BeaconHistoryPopup, {
    props: {
      show: true,
      roomId: '!room:id',
      beaconInfoEventId: '$beacon_info',
      ...props
    },
    global: {
      stubs: {
        'van-popup': VanPopupStub,
        'van-loading': VanLoadingStub,
        'van-button': VanButtonStub,
        'van-slider': VanSliderStub
      }
    }
  })

const findButtonByText = (wrapper: ReturnType<typeof mountPopup>, text: string) =>
  wrapper.findAll('button').find((button) => button.text().trim() === text)

describe('BeaconHistoryPopup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('打开后加载历史，展示加载态、轨迹地图、元信息与进度', async () => {
    let resolvePage: ((value: { locations: typeof THREE_POINTS }) => void) | undefined
    getBeaconLocationHistoryPageMock.mockImplementationOnce(() => new Promise((resolve) => (resolvePage = resolve)))
    const wrapper = mountPopup()
    await nextTick()

    expect(getBeaconLocationHistoryPageMock).toHaveBeenCalledWith('!room:id', '$beacon_info', {
      limit: BEACON_HISTORY_LIMIT
    })
    expect(wrapper.find('.van-loading-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain(resolveMessage('chat.beacon.history_loading') ?? '')

    resolvePage?.({ locations: THREE_POINTS })
    await flushPromises()

    expect(wrapper.find('.van-loading-stub').exists()).toBe(false)
    const map = wrapper.find('.beacon-map-stub')
    expect(map.exists()).toBe(true)
    expect(map.attributes('data-point-count')).toBe('3')
    expect(map.attributes('data-current-index')).toBe('0')
    expect(map.attributes('data-height')).toBe('220')
    expect(wrapper.text()).toContain('精度约 10 米')
    expect(wrapper.text()).toContain('海拔 50.0 米')
    expect(wrapper.find('.beacon-history-popup__progress').text()).toBe('1 / 3')
    expect(
      findButtonByText(wrapper, resolveMessage('chat.beacon.history_play') ?? '')?.attributes('disabled')
    ).toBeUndefined()
    expect(wrapper.find('.beacon-history-popup__more').exists()).toBe(false)
    wrapper.unmount()
  })

  it('加载失败时展示失败文案与重试按钮，重试成功后恢复轨迹', async () => {
    getBeaconLocationHistoryPageMock
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(makeBeaconHistoryPage(THREE_POINTS.slice(0, 2)))
    const wrapper = mountPopup()
    await flushPromises()

    expect(wrapper.text()).toContain(resolveMessage('chat.beacon.history_load_failed') ?? '')
    expect(wrapper.find('.beacon-map-stub').exists()).toBe(false)
    const retryButton = findButtonByText(wrapper, resolveMessage('common.retry') ?? '')
    expect(retryButton).toBeDefined()

    await retryButton?.trigger('click')
    await flushPromises()

    expect(getBeaconLocationHistoryPageMock).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain(resolveMessage('chat.beacon.history_load_failed') ?? '')
    expect(wrapper.find('.beacon-map-stub').exists()).toBe(true)
    expect(wrapper.find('.beacon-history-popup__progress').text()).toBe('1 / 2')
    wrapper.unmount()
  })

  it('轨迹为空时展示空态而不是失败态', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValueOnce(makeBeaconHistoryPage())
    const wrapper = mountPopup()
    await flushPromises()

    expect(wrapper.text()).toContain(resolveMessage('chat.beacon.history_empty') ?? '')
    expect(wrapper.text()).not.toContain(resolveMessage('chat.beacon.history_load_failed') ?? '')
    expect(wrapper.find('.beacon-map-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('切换播放/暂停，拖动进度条跳转并在末点停止', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({ locations: THREE_POINTS })
    const wrapper = mountPopup()
    await flushPromises()

    const playText = resolveMessage('chat.beacon.history_play') ?? ''
    const pauseText = resolveMessage('chat.beacon.history_pause') ?? ''

    await findButtonByText(wrapper, playText)?.trigger('click')
    expect(findButtonByText(wrapper, pauseText)).toBeDefined()

    await findButtonByText(wrapper, pauseText)?.trigger('click')
    expect(findButtonByText(wrapper, playText)).toBeDefined()

    const slider = wrapper.find('.van-slider-stub')
    await slider.setValue('2')
    await nextTick()

    expect(wrapper.find('.beacon-map-stub').attributes('data-current-index')).toBe('2')
    expect(wrapper.find('.beacon-history-popup__progress').text()).toBe('3 / 3')
    expect(findButtonByText(wrapper, playText)).toBeDefined()
    wrapper.unmount()
  })

  it('单点轨迹禁用播放与进度条', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValueOnce(makeBeaconHistoryPage([makeLocation('a', 1000)]))
    const wrapper = mountPopup()
    await flushPromises()

    const playText = resolveMessage('chat.beacon.history_play') ?? ''
    expect(findButtonByText(wrapper, playText)?.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.van-slider-stub').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('存在上一页游标时展示加载更早记录并合并轨迹', async () => {
    getBeaconLocationHistoryPageMock
      .mockResolvedValueOnce(makeBeaconHistoryPage(THREE_POINTS.slice(1), 'cursor_1'))
      .mockResolvedValueOnce(makeBeaconHistoryPage([makeLocation('older', 500)]))
    const wrapper = mountPopup()
    await flushPromises()

    const loadMoreButton = findButtonByText(wrapper, resolveMessage('chat.beacon.history_load_more') ?? '')
    expect(loadMoreButton).toBeDefined()

    await loadMoreButton?.trigger('click')
    await flushPromises()

    expect(getBeaconLocationHistoryPageMock).toHaveBeenLastCalledWith('!room:id', '$beacon_info', {
      from: 'cursor_1',
      limit: BEACON_HISTORY_LIMIT
    })
    expect(wrapper.find('.beacon-map-stub').attributes('data-point-count')).toBe('3')
    expect(wrapper.find('.beacon-history-popup__progress').text()).toBe('1 / 3')
    expect(findButtonByText(wrapper, resolveMessage('chat.beacon.history_load_more') ?? '')).toBeUndefined()
    wrapper.unmount()
  })

  it('show 为 false 时不加载，关闭弹层向父组件同步 update:show', async () => {
    getBeaconLocationHistoryPageMock.mockResolvedValue({ locations: THREE_POINTS })
    const wrapper = mountPopup({ show: false })
    await flushPromises()

    expect(getBeaconLocationHistoryPageMock).not.toHaveBeenCalled()

    await wrapper.setProps({ show: true })
    await flushPromises()
    expect(getBeaconLocationHistoryPageMock).toHaveBeenCalledTimes(1)

    wrapper.findComponent({ name: 'VanPopup' }).vm.$emit('update:show', false)
    await nextTick()

    expect(wrapper.emitted('update:show')).toEqual([[false]])
    wrapper.unmount()
  })
})
