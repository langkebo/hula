import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

const { openExternalUrlMock, getOpenStreetMapUrlMock, getBeaconLatestUriMock } = vi.hoisted(() => ({
  openExternalUrlMock: vi.fn(),
  getOpenStreetMapUrlMock: vi.fn(() => 'https://osm.example'),
  getBeaconLatestUriMock: vi.fn()
}))

vi.mock('@/composables/common/useLinkSegments', () => ({
  openExternalUrl: openExternalUrlMock
}))

vi.mock('@/services/matrix/media/MatrixLocationService', () => ({
  matrixLocationService: {
    getOpenStreetMapUrl: getOpenStreetMapUrlMock
  }
}))

vi.mock('@/services/matrix/media/MatrixBeaconService', () => ({
  matrixBeaconService: {
    getBeaconLatestUri: getBeaconLatestUriMock
  }
}))

const VanButtonStub = {
  name: 'VanButton',
  template: '<button type="button" @click="$emit(\'click\')"><slot /></button>',
  props: ['loading', 'disabled', 'type', 'size', 'block', 'plain', 'round'],
  emits: ['click']
}

const VanTagStub = {
  name: 'VanTag',
  template: '<span class="van-tag-stub"><slot /></span>',
  props: ['plain', 'round', 'size', 'color', 'textColor', 'text-color', 'type']
}

const VanCellStub = {
  name: 'VanCell',
  template:
    '<div class="van-cell-stub"><span class="title">{{ title }}</span><span class="value">{{ value }}</span><slot /></div>',
  props: ['title', 'value', 'label', 'isLink', 'is-link', 'clickable']
}

const VanCellGroupStub = {
  name: 'VanCellGroup',
  template: '<div class="van-cell-group-stub"><slot /></div>',
  props: ['inset']
}

describe('LocationMessage（移动端位置消息渲染）', () => {
  it('渲染标题、地址与原始坐标，点击后以 WGS-84 打开外部 OSM 地图', async () => {
    const LocationMessage = (await import('../LocationMessage.vue')).default
    const wrapper = mount(LocationMessage, {
      props: {
        body: {
          latitude: '39.9042',
          longitude: '116.4074',
          address: '北京',
          precision: '高精度',
          timestamp: '1700000000000'
        }
      },
      global: { stubs: { 'van-tag': VanTagStub } }
    })

    expect(wrapper.text()).toContain('chat.location.title')
    expect(wrapper.text()).toContain('北京')
    expect(wrapper.text()).toContain('39.90420, 116.40740')
    expect(wrapper.text()).toContain('chat.location.open_in_map')

    await wrapper.trigger('click')
    expect(getOpenStreetMapUrlMock).toHaveBeenCalledWith({
      latitude: 39.9042,
      longitude: 116.4074,
      timestamp: 1700000000000
    })
    expect(openExternalUrlMock).toHaveBeenCalledWith('https://osm.example')
  })

  it('无 body 时显示无法展示占位', async () => {
    const LocationMessage = (await import('../LocationMessage.vue')).default
    const wrapper = mount(LocationMessage, {
      global: { stubs: { 'van-tag': VanTagStub } }
    })

    expect(wrapper.text()).toContain('chat.location.cannot_display')
  })
})

describe('BeaconMessage（移动端实时位置消息渲染）', () => {
  it('实时共享中显示剩余时间与查看按钮', async () => {
    const BeaconMessage = (await import('../BeaconMessage.vue')).default
    const wrapper = mount(BeaconMessage, {
      props: {
        body: {
          description: '一起走',
          timeout: 3600000,
          isLive: true,
          lastUpdateTs: Date.now(),
          uri: 'geo:39.9042,116.4074'
        }
      },
      global: {
        stubs: {
          'van-button': VanButtonStub,
          'van-tag': VanTagStub,
          'van-cell': VanCellStub,
          'van-cell-group': VanCellGroupStub
        }
      }
    })

    expect(wrapper.text()).toContain('chat.beacon.live_location')
    expect(wrapper.text()).toContain('chat.beacon.remaining_time')
    expect(wrapper.text()).toContain('chat.beacon.view_location')
    wrapper.unmount()
  })

  it('body.uri 缺失时点击查看位置用 SDK 最新位置兜底', async () => {
    getBeaconLatestUriMock.mockReturnValue('geo:39.9,116.3')
    const BeaconMessage = (await import('../BeaconMessage.vue')).default
    const wrapper = mount(BeaconMessage, {
      props: {
        body: { description: '一起走', timeout: 3600000, isLive: true, lastUpdateTs: Date.now() },
        message: { id: '$beacon_info_1', roomId: '!room:id' }
      },
      global: {
        stubs: {
          'van-button': VanButtonStub,
          'van-tag': VanTagStub,
          'van-cell': VanCellStub,
          'van-cell-group': VanCellGroupStub
        }
      }
    })

    ;(wrapper.vm as unknown as { handleOpenLocation: () => void }).handleOpenLocation()

    expect(getBeaconLatestUriMock).toHaveBeenCalledWith('!room:id', '$beacon_info_1')
    expect(getOpenStreetMapUrlMock).toHaveBeenCalled()
    expect(openExternalUrlMock).toHaveBeenCalledWith('https://osm.example')
    wrapper.unmount()
  })

  it('已结束的 beacon 显示结束文案', async () => {
    const BeaconMessage = (await import('../BeaconMessage.vue')).default
    const wrapper = mount(BeaconMessage, {
      props: {
        body: { description: '一起走', timeout: 3600000, isLive: false }
      },
      global: {
        stubs: {
          'van-button': VanButtonStub,
          'van-tag': VanTagStub,
          'van-cell': VanCellStub,
          'van-cell-group': VanCellGroupStub
        }
      }
    })

    expect(wrapper.text()).toContain('chat.beacon.ended')
  })
})
