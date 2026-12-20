import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'
import { nextTick } from 'vue'
import { RTCCallStatus } from '@/enums'
import CallVideoStage from '@/views/callWindow/components/CallVideoStage.vue'

const mediaMock = vi.hoisted(() => ({
  assignVideoStreams: vi.fn(),
  toggleVideoLayout: vi.fn(),
  updateRemoteVideoAudio: vi.fn(),
  hasLocalVideo: undefined as unknown as Ref<boolean>,
  hasRemoteVideo: undefined as unknown as Ref<boolean>
}))

vi.mock('@/views/callWindow/composables/useCallMedia', async () => {
  const { ref } = await import('vue')
  mediaMock.hasLocalVideo = ref(false)
  mediaMock.hasRemoteVideo = ref(false)
  return {
    useCallMedia: () => ({
      hasLocalVideo: mediaMock.hasLocalVideo,
      hasRemoteVideo: mediaMock.hasRemoteVideo,
      assignVideoStreams: mediaMock.assignVideoStreams,
      toggleVideoLayout: mediaMock.toggleVideoLayout,
      updateRemoteVideoAudio: mediaMock.updateRemoteVideoAudio
    })
  }
})

const baseProps = () => ({
  localStream: null as MediaStream | null,
  remoteStream: null as MediaStream | null,
  isVideoEnabled: true,
  isSpeakerOn: true,
  connectionStatus: RTCCallStatus.ACCEPT as RTCCallStatus | undefined,
  callStatusText: '等待对方接听',
  pipVideoSizeClass: 'w-100px h-150px'
})

describe('CallVideoStage', () => {
  beforeEach(() => {
    mediaMock.assignVideoStreams.mockClear()
    mediaMock.toggleVideoLayout.mockClear()
    mediaMock.updateRemoteVideoAudio.mockClear()
    mediaMock.hasLocalVideo.value = false
    mediaMock.hasRemoteVideo.value = false
  })

  it('未接通时展示通话状态覆盖层，接通后隐藏', async () => {
    const wrapper = mount(CallVideoStage, {
      props: { ...baseProps(), connectionStatus: RTCCallStatus.CALLING }
    })
    expect(wrapper.text()).toContain('等待对方接听')

    await wrapper.setProps({ connectionStatus: RTCCallStatus.ACCEPT })
    expect(wrapper.text()).not.toContain('等待对方接听')
  })

  it('渲染主视频与画中画视频，画中画携带尺寸类并支持点击切换布局', async () => {
    const wrapper = mount(CallVideoStage, { props: baseProps() })

    const videos = wrapper.findAll('video')
    expect(videos).toHaveLength(2)
    const pipVideo = videos[1]
    expect(pipVideo?.classes()).toContain('w-100px')
    expect(pipVideo?.classes()).toContain('h-150px')

    await pipVideo?.trigger('click')
    expect(mediaMock.toggleVideoLayout).toHaveBeenCalledTimes(1)
  })

  it('挂载时立即分配视频流，并在流或开关变化时重新分配与更新音频', async () => {
    const wrapper = mount(CallVideoStage, { props: baseProps() })
    expect(mediaMock.assignVideoStreams).toHaveBeenCalledTimes(1)

    const fakeStream = {} as MediaStream
    await wrapper.setProps({ localStream: fakeStream })
    // localStream 同时被状态监听的 watch 数组与「初始分配」的 immediate watch 观察
    expect(mediaMock.assignVideoStreams).toHaveBeenCalledTimes(3)

    await wrapper.setProps({ remoteStream: fakeStream })
    expect(mediaMock.assignVideoStreams).toHaveBeenCalledTimes(4)

    await wrapper.setProps({ isSpeakerOn: false })
    expect(mediaMock.updateRemoteVideoAudio).toHaveBeenCalledTimes(1)

    const callsBeforeVideoToggle = mediaMock.assignVideoStreams.mock.calls.length
    mediaMock.hasLocalVideo.value = true
    await nextTick()
    expect(mediaMock.assignVideoStreams.mock.calls.length).toBeGreaterThan(callsBeforeVideoToggle)
  })
})
