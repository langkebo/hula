import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import VoiceRecorder from '../VoiceRecorder.vue'

const { loggerDebugMock, loggerErrorMock, recorderMocks } = vi.hoisted(() => ({
  loggerDebugMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  recorderMocks: {
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    cancelRecording: vi.fn(),
    isRecording: null as ReturnType<typeof ref<boolean>> | null
  }
}))

let capturedOptions: {
  onStart: () => void
  onStop: (blob: Blob, duration: number, localPath: string) => void
  onError: (kind: 'permission' | 'unknown', message: string) => void
} | null = null

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('@/composables/chat/useVoiceRecordRust', () => ({
  useVoiceRecordRust: (options: typeof capturedOptions) => {
    capturedOptions = options
    const isRecording = ref(false)
    recorderMocks.isRecording = isRecording
    return {
      isRecording,
      recordingTime: ref(0),
      startRecording: recorderMocks.startRecording,
      stopRecording: recorderMocks.stopRecording,
      cancelRecording: recorderMocks.cancelRecording,
      formatTime: (value: number) => `${value}s`
    }
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    debug: loggerDebugMock,
    error: loggerErrorMock
  })
}))

describe('VoiceRecorder', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capturedOptions = null
    recorderMocks.isRecording = null
    // onStop 会创建预览音频元素；jsdom 没有该 API，测试里给最小桩
    URL.createObjectURL = vi.fn(() => 'blob:voice')
    vi.stubGlobal(
      'Audio',
      class {
        addEventListener = vi.fn()
        play = vi.fn()
        pause = vi.fn()
      }
    )
  })

  it('emits permissionDenied when microphone permission is denied', () => {
    const wrapper = mount(VoiceRecorder)

    expect(capturedOptions).not.toBeNull()
    capturedOptions?.onError('permission', 'denied')

    expect(wrapper.emitted('permissionDenied')).toHaveLength(1)
  })

  it('does not emit permissionDenied for unknown recording errors', () => {
    const wrapper = mount(VoiceRecorder)

    capturedOptions?.onError('unknown', 'boom')

    expect(wrapper.emitted('permissionDenied')).toBeUndefined()
  })

  it('sends canonical audio/mpeg mime type (backend rejects audio/mp3)', async () => {
    const wrapper = mount(VoiceRecorder)

    capturedOptions?.onStop(new Blob(['x'], { type: 'audio/mpeg' }), 2, '/tmp/voice.mp3')
    await nextTick()
    await wrapper.find('.send-btn').trigger('click')

    const events = wrapper.emitted('send')
    expect(events).toHaveLength(1)
    const payload = events?.[0]?.[0] as { type: string } | undefined
    expect(payload?.type).toBe('audio/mpeg')
  })

  it('cancels recording when the hold ends while permission prompt is still pending', async () => {
    let finishStart!: () => void
    recorderMocks.startRecording.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishStart = () => {
            if (recorderMocks.isRecording) recorderMocks.isRecording.value = true
            resolve()
          }
        })
    )
    const wrapper = mount(VoiceRecorder)
    const recordButton = wrapper.find('.record-btn')

    await recordButton.trigger('mousedown')
    await recordButton.trigger('mouseup')
    finishStart()
    await flushPromises()

    expect(recorderMocks.cancelRecording).toHaveBeenCalledTimes(1)
  })
})
