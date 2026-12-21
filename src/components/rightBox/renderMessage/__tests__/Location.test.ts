import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LocationMessage from '../Location.vue'

const { openExternalUrlMock, getOpenStreetMapUrlMock } = vi.hoisted(() => ({
  openExternalUrlMock: vi.fn(),
  getOpenStreetMapUrlMock: vi.fn(() => 'https://osm.example')
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('@/composables/common/useLinkSegments', () => ({
  openExternalUrl: openExternalUrlMock
}))

vi.mock('@/services/matrix/media/MatrixLocationService', () => ({
  matrixLocationService: {
    getOpenStreetMapUrl: getOpenStreetMapUrlMock
  }
}))

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    NFlex: defineComponent({
      name: 'NFlex',
      setup(_, { slots }) {
        return () => h('div', slots.default?.())
      }
    })
  }
})

const BODY = {
  latitude: '39.9042',
  longitude: '116.4074',
  address: 'Beijing',
  precision: '高精度',
  timestamp: '1700000000000'
}

describe('renderMessage/Location', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('展示地址与原始 WGS-84 坐标，不内置地图', () => {
    const wrapper = mount(LocationMessage, { props: { body: BODY } })

    expect(wrapper.text()).toContain('Beijing')
    expect(wrapper.text()).toContain('39.90420, 116.40740')
    expect(wrapper.text()).toContain('chat.location.open_in_map')
    expect(wrapper.find('[data-test="static-map"]').exists()).toBe(false)
  })

  it('点击卡片使用原始坐标打开外部 OSM 地图', async () => {
    const wrapper = mount(LocationMessage, { props: { body: BODY } })

    await wrapper.trigger('click')

    expect(getOpenStreetMapUrlMock).toHaveBeenCalledWith({
      latitude: 39.9042,
      longitude: 116.4074,
      timestamp: 1700000000000
    })
    expect(openExternalUrlMock).toHaveBeenCalledWith('https://osm.example')
  })

  it('坐标非法时展示无法显示且点击不打开地图', async () => {
    const wrapper = mount(LocationMessage, {
      props: { body: { ...BODY, latitude: 'invalid' } }
    })

    expect(wrapper.text()).toContain('chat.location.cannot_display')

    await wrapper.trigger('click')
    expect(getOpenStreetMapUrlMock).not.toHaveBeenCalled()
  })
})
