import type { Meta, StoryObj } from '@storybook/vue3-vite'
import 'vant/es/popup/style/index.mjs'
import 'vant/es/button/style/index.mjs'
import 'vant/es/loading/style/index.mjs'
import 'vant/es/slider/style/index.mjs'
import type { BeaconLocation, BeaconLocationHistoryPage } from '@/services/matrix/media/MatrixBeaconService'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import BeaconHistoryPopup from './BeaconHistoryPopup.vue'

const STORY_LOCATIONS: BeaconLocation[] = [
  {
    event_id: '$loc1',
    beacon_info_id: '$beacon',
    timestamp: 1700000000000,
    latitude: 39.9,
    longitude: 116.3,
    uncertainty: 10,
    altitude: 50
  },
  {
    event_id: '$loc2',
    beacon_info_id: '$beacon',
    timestamp: 1700000002000,
    latitude: 39.906,
    longitude: 116.31
  },
  {
    event_id: '$loc3',
    beacon_info_id: '$beacon',
    timestamp: 1700000005000,
    latitude: 39.914,
    longitude: 116.32
  }
]

const withPage = (load: () => Promise<BeaconLocationHistoryPage>) =>
  ((args: Record<string, unknown>) => ({
    components: { BeaconHistoryPopup },
    setup() {
      matrixBeaconService.getBeaconLocationHistoryPage = load
      return { args }
    },
    template: '<BeaconHistoryPopup v-bind="args" />'
  })) as unknown as NonNullable<Meta<typeof BeaconHistoryPopup>['render']>

const meta = {
  title: 'Mobile/ChatRoom/BeaconHistoryPopup',
  component: BeaconHistoryPopup,
  parameters: {
    layout: 'centered',
    viewport: { defaultViewport: 'mobile1' }
  },
  decorators: [
    (story) => ({
      components: { story },
      template: '<div style="width: 375px; min-height: 520px"><story /></div>'
    })
  ],
  argTypes: {
    show: { control: 'boolean', description: '是否显示弹层' },
    roomId: { control: 'text', description: '房间 ID' },
    beaconInfoEventId: { control: 'text', description: 'Beacon 信息事件 ID' }
  },
  args: {
    show: true,
    roomId: '!story:matrix.test',
    beaconInfoEventId: '$beacon'
  },
  render: withPage(async () => ({ locations: STORY_LOCATIONS, nextBatch: 'older_cursor' }))
} satisfies Meta<typeof BeaconHistoryPopup>

export default meta
type Story = StoryObj<typeof meta>

export const Loaded: Story = {}

export const Empty: Story = {
  render: withPage(async () => ({ locations: [] }))
}

export const LoadFailed: Story = {
  render: withPage(async () => {
    throw new Error('network error')
  })
}

export const Loading: Story = {
  render: withPage(() => new Promise<BeaconLocationHistoryPage>(() => {}))
}
