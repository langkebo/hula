const MIME_TYPE_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']

export type WebVoiceRecordingHandle = {
  stop: () => Promise<Blob>
  cancel: () => Promise<void>
}

export const pickSupportedMimeType = (isTypeSupported: (mimeType: string) => boolean): string => {
  return MIME_TYPE_CANDIDATES.find((mimeType) => isTypeSupported(mimeType)) ?? ''
}

export const isWebVoiceRecordingSupported = (): boolean => {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  )
}

/**
 * Android WebView 录音：复用 RustWebChromeClient 对 AUDIO_CAPTURE 的运行时权限处理，
 * 通过 Web MediaRecorder 采集音频，避免 cpal/Oboe 依赖 ndk-context 导致的原生 panic。
 */
export const startWebVoiceRecording = async (): Promise<WebVoiceRecordingHandle> => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    },
    video: false
  })

  const disposeStream = () => {
    stream.getTracks().forEach((track) => track.stop())
  }

  const mimeType = pickSupportedMimeType((type) => MediaRecorder.isTypeSupported(type))
  let recorder: MediaRecorder
  try {
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
  } catch (error) {
    disposeStream()
    throw error
  }

  const chunks: Blob[] = []
  let stopPromise: Promise<Blob> | null = null
  let resolveStop: ((blob: Blob) => void) | null = null
  let rejectStop: ((error: Error) => void) | null = null
  let finalized = false

  const finalize = () => {
    if (finalized) return
    finalized = true
    disposeStream()
  }

  const buildBlob = () =>
    new Blob(chunks, {
      type: recorder.mimeType || mimeType || 'audio/webm'
    })

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data)
    }
  }
  recorder.onstop = () => {
    finalize()
    resolveStop?.(buildBlob())
  }
  recorder.onerror = () => {
    finalize()
    rejectStop?.(new Error('语音录制失败'))
  }

  try {
    recorder.start()
  } catch (error) {
    finalize()
    throw error
  }

  const stop = () => {
    if (stopPromise) return stopPromise
    stopPromise = new Promise<Blob>((resolve, reject) => {
      resolveStop = resolve
      rejectStop = reject
      if (recorder.state === 'inactive') {
        finalize()
        resolve(buildBlob())
        return
      }
      try {
        recorder.stop()
      } catch (error) {
        finalize()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    return stopPromise
  }

  const cancel = async () => {
    if (recorder.state === 'inactive') {
      finalize()
      return
    }
    recorder.onstop = null
    recorder.onerror = null
    try {
      recorder.stop()
    } finally {
      finalize()
    }
  }

  return { stop, cancel }
}
