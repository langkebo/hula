import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import type { BeaconHistoryPoint } from '@/composables/chat/useBeaconHistory'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/components/rightBox/location/StaticProxyMap.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'StaticProxyMap',
      props: ['location', 'zoom', 'height', 'draggable', 'controls'],
      emits: ['map-error'],
      setup() {
        return () => h('div', { class: 'static-map-stub' })
      }
    })
  }
})

import BeaconHistoryMap from '../BeaconHistoryMap.vue'
import StaticProxyMap from '../StaticProxyMap.vue'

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
    expect(wrapper.findComponent(StaticProxyMap).exists()).toBe(true)
    expect(wrapper.findComponent(StaticProxyMap).props('height')).toBe(240)
    expect(wrapper.findComponent(StaticProxyMap).props('draggable')).toBe(false)
    expect(wrapper.findComponent(StaticProxyMap).props('controls')).toBe(false)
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

  it('地图加载失败时显示降级文案，点击重试后重新挂载地图', async () => {
    const wrapper = mountMap()
    expect(wrapper.find('.static-map-stub').exists()).toBe(true)

    wrapper.findComponent(StaticProxyMap).vm.$emit('map-error', 'network error')
    await nextTick()

    expect(wrapper.find('.static-map-stub').exists()).toBe(false)
    expect(wrapper.text()).toContain(resolveMessage('chat.location.map_load_failed') ?? '')
    expect(wrapper.find('.beacon-history-map__retry').text()).toBe(resolveMessage('chat.location.retry'))

    await wrapper.find('.beacon-history-map__retry').trigger('click')
    await nextTick()

    expect(wrapper.findComponent(StaticProxyMap).exists()).toBe(true)
    expect(wrapper.find('.beacon-history-map__fallback').exists()).toBe(false)
    wrapper.unmount()
  })

  it('无轨迹时不渲染地图与 SVG 覆盖层', () => {
    const wrapper = mountMap({ points: [] })

    expect(wrapper.findComponent(StaticProxyMap).exists()).toBe(false)
    expect(wrapper.find('svg').exists()).toBe(false)
    wrapper.unmount()
  })
})
