import type { Meta, StoryObj } from '@storybook/vue3-vite'
import type { BeaconLocation, BeaconLocationHistoryPage } from '@/services/matrix/media/MatrixBeaconService'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import BeaconHistoryModal from './BeaconHistoryModal.vue'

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
    components: { BeaconHistoryModal },
    setup() {
      matrixBeaconService.getBeaconLocationHistoryPage = load
      return { args }
    },
    template: '<BeaconHistoryModal v-bind="args" />'
  })) as unknown as NonNullable<Meta<typeof BeaconHistoryModal>['render']>

const meta = {
  title: 'Location/BeaconHistoryModal',
  component: BeaconHistoryModal,
  parameters: {
    layout: 'centered'
  },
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
} satisfies Meta<typeof BeaconHistoryModal>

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
