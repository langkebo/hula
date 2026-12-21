import type { Meta, StoryObj } from '@storybook/vue3-vite'
import type { BeaconHistoryPoint } from '@/composables/chat/useBeaconHistory'
import BeaconHistoryMap from './BeaconHistoryMap.vue'

const TRACK_POINTS: BeaconHistoryPoint[] = [
  { eventId: 'p1', timestamp: 1700000000000, latitude: 39.9, longitude: 116.3 },
  { eventId: 'p2', timestamp: 1700000001000, latitude: 39.903, longitude: 116.306 },
  { eventId: 'p3', timestamp: 1700000003000, latitude: 39.909, longitude: 116.31, uncertainty: 8 },
  { eventId: 'p4', timestamp: 1700000005000, latitude: 39.914, longitude: 116.318, altitude: 48.5 },
  { eventId: 'p5', timestamp: 1700000008000, latitude: 39.92, longitude: 116.324 }
]

const meta = {
  title: 'Location/BeaconHistoryMap',
  component: BeaconHistoryMap,
  parameters: {
    layout: 'centered'
  },
  decorators: [
    (story) => ({
      components: { story },
      template: '<div style="width: 420px"><story /></div>'
    })
  ],
  argTypes: {
    points: { control: 'object', description: 'GCJ-02 轨迹点（按时间升序）' },
    currentIndex: { control: { type: 'range', min: 0, max: 4, step: 1 }, description: '当前回放点索引' },
    height: { control: { type: 'number', min: 160, max: 480, step: 20 }, description: '地图高度（px）' }
  },
  args: {
    points: TRACK_POINTS,
    currentIndex: 0,
    height: 300
  }
} satisfies Meta<typeof BeaconHistoryMap>

export default meta
type Story = StoryObj<typeof meta>

export const FullTrack: Story = {}

export const PlaybackMidway: Story = {
  args: {
    currentIndex: 3
  }
}

export const SinglePoint: Story = {
  args: {
    points: [TRACK_POINTS[0]],
    currentIndex: 0,
    height: 220
  }
}
