import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { pickSupportedMimeType, startWebVoiceRecording } = await import('../webVoiceRecorder')

class FakeMediaRecorder {
  static supported = new Set<string>(['audio/webm'])
  static instances: FakeMediaRecorder[] = []
  static isTypeSupported(mime: string) {
    return FakeMediaRecorder.supported.has(mime)
  }

  state: 'inactive' | 'recording' = 'inactive'
  mimeType: string
  ondataavailable: ((event: BlobEvent) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((event: Event) => void) | null = null
  start = vi.fn(() => {
    this.state = 'recording'
  })
  stop = vi.fn(() => {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['voice']) } as BlobEvent)
    this.onstop?.()
  })

  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? ''
    FakeMediaRecorder.instances.push(this)
  }
}

const createStream = () => {
  const stop = vi.fn()
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream
  return { stream, stop }
}

describe('webVoiceRecorder', () => {
  beforeEach(() => {
    FakeMediaRecorder.supported = new Set(['audio/webm'])
    FakeMediaRecorder.instances = []
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('picks the first supported mime type in preference order', () => {
    expect(pickSupportedMimeType((mime) => mime === 'audio/mp4')).toBe('audio/mp4')
    expect(pickSupportedMimeType(() => false)).toBe('')
  })

  it('starts recording with microphone constraints and returns collected audio on stop', async () => {
    const { stream, stop } = createStream()
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia }
    })

    const handle = await startWebVoiceRecording()
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    })
    expect(FakeMediaRecorder.instances).toHaveLength(1)
    expect(FakeMediaRecorder.instances[0].mimeType).toBe('audio/webm')

    const blob = await handle.stop()
    expect(await blob.text()).toBe('voice')
    expect(blob.type).toBe('audio/webm')
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stops recorder and releases tracks on cancel', async () => {
    const { stream, stop } = createStream()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) }
    })

    const handle = await startWebVoiceRecording()
    await handle.cancel()

    expect(FakeMediaRecorder.instances[0].stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('propagates microphone permission rejection', async () => {
    const error = new DOMException('denied', 'NotAllowedError')
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(error) }
    })

    await expect(startWebVoiceRecording()).rejects.toBe(error)
  })
})
