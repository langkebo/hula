import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BeaconHistoryPoint } from '@/composables/chat/useBeaconHistory'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'
import BeaconHistoryMap from '../BeaconHistoryMap.vue'

vi.mock('vue-i18n', () => createI18nMock())

const POINTS: BeaconHistoryPoint[] = [
  { eventId: 'a', timestamp: 1000, latitude: 39.9, longitude: 116.3 },
  { eventId: 'b', timestamp: 2000, latitude: 39.91, longitude: 116.31, uncertainty: 8, altitude: 50 },
  { eventId: 'c', timestamp: 3000, latitude: 39.92, longitude: 116.32 }
]

const mountMap = (props: Partial<{ points: BeaconHistoryPoint[]; currentIndex: number; height: number }> = {}) =>
  mount(BeaconHistoryMap, {
    props: {
      points: POINTS,
      currentIndex: 0,
      ...props
    }
  })

describe('BeaconHistoryMap', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染轨迹、起点与当前点，并随 currentIndex 更新已播放轨迹', async () => {
    const wrapper = mountMap({ height: 240 })

    expect(wrapper.attributes('style')).toContain('height: 240px')
    expect(wrapper.findAll('polyline')).toHaveLength(1)
    expect(wrapper.find('.beacon-history-map__start').exists()).toBe(true)
    const currentBefore = wrapper.find('.beacon-history-map__current').attributes('cx')

    await wrapper.setProps({ currentIndex: 2 })

    expect(wrapper.findAll('polyline')).toHaveLength(2)
    expect(wrapper.find('.beacon-history-map__current').attributes('cx')).not.toBe(currentBefore)
    wrapper.unmount()
  })

  it('对共线轨迹点抽稀后仅绘制首尾点', () => {
    const collinear: BeaconHistoryPoint[] = [
      { eventId: 'a', timestamp: 1000, latitude: 39.9, longitude: 116.3 },
      { eventId: 'b', timestamp: 2000, latitude: 39.9, longitude: 116.3 },
      { eventId: 'c', timestamp: 3000, latitude: 39.9, longitude: 116.3 }
    ]
    const wrapper = mountMap({ points: collinear })

    const points = wrapper.find('.beacon-history-map__path').attributes('points') ?? ''
    expect(points.split(' ')).toHaveLength(2)
    wrapper.unmount()
  })

  it('无轨迹时显示无法展示占位', () => {
    const wrapper = mountMap({ points: [] })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.text()).toContain(resolveMessage('chat.location.cannot_display') ?? '')
    wrapper.unmount()
  })
})
