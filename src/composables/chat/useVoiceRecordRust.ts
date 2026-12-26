import { create, exists, mkdir, readFile } from '@tauri-apps/plugin-fs'
import { startRecording, stopRecording } from 'tauri-plugin-mic-recorder-api'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { UploadSceneEnum } from '@/enums'
import { matrixVoiceService } from '@/services/matrix/media/MatrixVoiceService'
import { acquireTimerWorker, type TimerWorkerHandle } from '@/services/timerWorkerHost'
import { useUserStore } from '@/stores/domains/user/user'
import { calculateCompressionRatio, compressAudioToMp3, getAudioInfo } from '@/utils/AudioCompression'
import { formatDuration } from '@/utils/Formatting'
import { createLogger } from '@/utils/Logger'
import { getCacheBaseDir, getImageCache } from '@/utils/PathUtil.ts'
import { removeTempFile } from '@/utils/TempFileManager'
import { useUpload } from '../common/useUpload'
import { isWebVoiceRecordingSupported, startWebVoiceRecording, type WebVoiceRecordingHandle } from './webVoiceRecorder'

const logger = createLogger('VoiceRecordRust')

// 导入worker计时器
let voiceTimerHandle: TimerWorkerHandle | null = null

type VoiceRecordErrorKind = 'permission' | 'unknown'

type VoiceRecordRustOptions = {
  onStart?: () => void
  onStop?: (audioBlob: Blob, duration: number, localPath: string) => void
  onError?: (kind: VoiceRecordErrorKind, message: string) => void
}

/** 系统/WebView 抛出的权限拒绝文案不统一，按关键字归类，避免把权限问题当成普通录音失败 */
const isPermissionDenied = (error: unknown) => {
  const detail = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  return /NotAllowedError|PermissionDenied|permission|denied|权限|拒绝/i.test(detail)
}

export const useVoiceRecordRust = (options: VoiceRecordRustOptions = {}) => {
  // 用户store
  const userStore = useUserStore()
  const { showFeedback } = useActionFeedback()
  const isRecording = ref(false)
  const recordingTime = ref(0)
  const audioLevel = ref(0)
  const startTime = ref(0)
  const audioMonitor = ref<NodeJS.Timeout | null>(null)
  const timerMsgId = 'voiceRecordTimer' // worker计时器的消息ID
  const { generateHashKey } = useUpload()

  /** 录音时长上限（秒），来自服务端语音配置，默认 60 秒（VEN-01） */
  const maxDuration = ref(60)
  let voiceConfigLoaded = false
  let webRecording: WebVoiceRecordingHandle | null = null

  /**
   * Android 走 Web MediaRecorder：Rust 插件 cpal/Oboe 依赖 ndk-context，而 Tauri v2 Android
   * 运行时未初始化该上下文（D-37）；WebView 的 AUDIO_CAPTURE 权限请求已由 RustWebChromeClient 处理。
   */
  const useWebRecorder = () => import.meta.env.TAURI_ENV_PLATFORM === 'android' && isWebVoiceRecordingSupported()

  /** 最短可发送录音时长（秒），低于该值视为误触 */
  const MIN_VOICE_DURATION_SECONDS = 1

  /** 拉取服务端语音配置；失败时沿用默认上限，不阻塞录音 */
  const syncVoiceConfig = async () => {
    if (voiceConfigLoaded) return
    voiceConfigLoaded = true
    try {
      const config = await matrixVoiceService.getVoiceConfig()
      if (Number.isFinite(config.maxDuration) && config.maxDuration > 0) {
        maxDuration.value = config.maxDuration
      }
    } catch (error) {
      logger.warn('获取语音配置失败，使用默认录音时长上限:', error)
    }
  }

  /** 开始录音 */
  const startRecordingAudio = async () => {
    try {
      // 如果有录音正在进行，先停止再开始新录音
      if (isRecording.value) {
        await stopRecordingAudio()
      }

      // 同步服务端语音配置（仅首次），随后开始录音
      await syncVoiceConfig()
      if (useWebRecorder()) {
        webRecording = await startWebVoiceRecording()
      } else {
        await startRecording()
      }
      isRecording.value = true
      startTime.value = Date.now()
      recordingTime.value = 0

      // 初始化 worker 计时器（module 级共享，行为与重构前一致）
      if (!voiceTimerHandle) {
        voiceTimerHandle = acquireTimerWorker()
        voiceTimerHandle.onMessage((event) => {
          if (event.type !== 'timeout' || event.msgId !== timerMsgId) return

          // 每秒更新录音时间
          if (isRecording.value) {
            const currentTime = Math.floor((Date.now() - startTime.value) / 1000)
            recordingTime.value = currentTime

            // 检查是否达到服务端配置的时长上限
            if (currentTime >= maxDuration.value - 1) {
              // 达到60秒，自动停止录音
              stopRecordingAudio()
              return
            }

            // 重新启动1秒定时器
            voiceTimerHandle?.postMessage({
              type: 'startTimer',
              msgId: timerMsgId,
              duration: 1000
            })
          }
        })

        voiceTimerHandle.onError((error) => {
          logger.error('Worker Error:', error)
        })
      }

      // 开始worker计时
      voiceTimerHandle.postMessage({
        type: 'startTimer',
        msgId: timerMsgId,
        duration: 1000
      })

      options.onStart?.()
    } catch (error) {
      if (webRecording) {
        await webRecording.cancel().catch(() => {})
        webRecording = null
      }
      logger.error('开始录音失败:', error)
      const kind: VoiceRecordErrorKind = isPermissionDenied(error) ? 'permission' : 'unknown'
      showFeedback(kind === 'permission' ? '麦克风权限被拒绝，请在系统设置中开启' : '录音失败', 'error')
      options.onError?.(kind, kind === 'permission' ? '麦克风权限被拒绝' : '录音失败')
    }
  }

  /** 停止录音 */
  const stopRecordingAudio = async () => {
    try {
      if (!isRecording.value) return

      let audioPath: string | null = null
      let audioData: ArrayBuffer | null = null

      if (webRecording) {
        const recording = webRecording
        webRecording = null
        const recordedBlob = await recording.stop()
        audioData = await recordedBlob.arrayBuffer()
      } else {
        // 调用Rust后端停止录音
        audioPath = await stopRecording()
        if (audioPath) {
          const bytes = await readFile(audioPath)
          audioData = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        }
      }

      isRecording.value = false
      const duration = (Date.now() - startTime.value) / 1000

      // 清理worker定时器
      if (voiceTimerHandle) {
        voiceTimerHandle.postMessage({
          type: 'clearTimer',
          msgId: timerMsgId
        })
      }

      if (audioMonitor.value) {
        clearInterval(audioMonitor.value)
        audioMonitor.value = null
      }

      // 如果有音频数据或临时文件路径，处理并显示录音结果
      if (audioData) {
        // 获取原始音频信息
        const originalInfo = await getAudioInfo(audioData)
        logger.debug('原始音频信息:', {
          duration: `${originalInfo.duration.toFixed(2)}秒`,
          sampleRate: `${originalInfo.sampleRate}Hz`,
          channels: originalInfo.channels,
          size: `${(originalInfo.size / 1024 / 1024).toFixed(2)}MB`
        })

        // 压缩音频为MP3格式
        const compressedBlob = await compressAudioToMp3(audioData, {
          channels: 1, // 单声道
          sampleRate: 22050, // 降低采样率
          bitRate: 64 // 较低比特率
        })

        // 计算压缩比
        const compressionRatio = calculateCompressionRatio(originalInfo.size, compressedBlob.size)
        logger.debug('音频压缩完成:', {
          originalSize: `${(originalInfo.size / 1024 / 1024).toFixed(2)}MB`,
          compressedSize: `${(compressedBlob.size / 1024 / 1024).toFixed(2)}MB`,
          compressionRatio: `${compressionRatio}%`
        })

        // 过短或空文件不发送：避免产生 0 字节 / 无意义的语音消息
        if (duration < MIN_VOICE_DURATION_SECONDS || compressedBlob.size === 0) {
          logger.warn('录音过短或为空，已丢弃:', { duration, size: compressedBlob.size })
          if (audioPath) {
            await removeTempFile(audioPath, { reason: '删除过短录音文件失败' })
          }
          options.onError?.('unknown', '录音时间过短')
          return
        }

        // 先落盘缓存，再回调一次；保证后续上传拿到的是持久化路径
        const cachedPath = await saveAudioToCache(compressedBlob)
        if (cachedPath) {
          options.onStop?.(compressedBlob, duration, cachedPath)
          if (audioPath) {
            await removeTempFile(audioPath, { reason: '删除原始录音文件失败' })
          }
        } else if (audioPath) {
          // 缓存失败：回退到临时文件，仍允许本次发送
          options.onStop?.(compressedBlob, duration, audioPath)
        } else {
          logger.error('保存录音缓存失败，且无临时文件可回退')
          options.onError?.('unknown', '保存录音失败')
        }
      }
    } catch (error) {
      logger.error('停止录音或压缩失败:', error)
      if (webRecording) {
        await webRecording.cancel().catch(() => {})
        webRecording = null
      }

      // 确保录音状态被正确重置
      isRecording.value = false

      // 清理worker定时器
      if (voiceTimerHandle) {
        voiceTimerHandle.postMessage({
          type: 'clearTimer',
          msgId: timerMsgId
        })
      }

      if (audioMonitor.value) {
        clearInterval(audioMonitor.value)
        audioMonitor.value = null
      }
      options.onError?.('unknown', '停止录音失败')
    }
  }

  /** 取消录音 */
  const cancelRecordingAudio = async () => {
    try {
      if (!isRecording.value) return

      // 停止录音但不处理音频数据
      if (webRecording) {
        const recording = webRecording
        webRecording = null
        await recording.cancel()
      } else {
        await stopRecording()
      }
      logger.debug('取消录音')

      isRecording.value = false

      // 清理worker定时器
      if (voiceTimerHandle) {
        voiceTimerHandle.postMessage({
          type: 'clearTimer',
          msgId: timerMsgId
        })
      }

      if (audioMonitor.value) {
        clearInterval(audioMonitor.value)
        audioMonitor.value = null
      }
    } catch (error) {
      logger.error('取消录音失败:', error)
      // 确保状态被重置
      isRecording.value = false
      options.onError?.('unknown', '取消录音失败')
    }
  }

  /** 保存音频到本地缓存；成功返回相对缓存根目录的路径，失败返回 null */
  const saveAudioToCache = async (audioBlob: Blob): Promise<string | null> => {
    const getFileHashName = async (tempFileName: string) => {
      const audioFile = new File([audioBlob], tempFileName)
      // 计算文件真正的资源哈希文件名
      const resourceFileName = await generateHashKey(
        { scene: UploadSceneEnum.CHAT, enableDeduplication: true }, // 这里的UploadSceneEnum随便选，反正只需要哈希值文件名
        audioFile,
        tempFileName
      )

      return resourceFileName.split('/').pop() as string
    }

    try {
      const userUid = userStore.userInfo?.uid ?? ''
      if (!userUid) {
        throw new Error('用户未登录')
      }

      // 生成文件名
      const timestamp = Date.now()
      const fileName = `voice_${timestamp}.mp3`

      // 获取缓存路径
      const audioFolder = 'audio'
      const cachePath = getImageCache(audioFolder, userUid.toString())

      const fileHashName = await getFileHashName(fileName)
      const fullPath = cachePath + fileHashName

      // 确保目录存在
      const baseDir = getCacheBaseDir()
      const dirExists = await exists(cachePath, { baseDir })
      if (!dirExists) {
        await mkdir(cachePath, { baseDir, recursive: true })
      }

      // 将Blob转换为ArrayBuffer
      const arrayBuffer = await audioBlob.arrayBuffer()

      // 保存到本地文件
      const file = await create(fullPath, { baseDir })
      await file.write(new Uint8Array(arrayBuffer))
      await file.close()

      logger.debug('音频文件已保存到:', fullPath)
      return fullPath
    } catch (error) {
      logger.error('保存音频文件失败:', error)
      return null
    }
  }

  // 格式化录音时间
  const formatTime = (seconds: number) => formatDuration(seconds, { round: true, padMinutes: true })

  // 清理资源
  onUnmounted(() => {
    cancelRecordingAudio()
    // 清理 worker
    if (voiceTimerHandle) {
      voiceTimerHandle.postMessage({
        type: 'clearTimer',
        msgId: timerMsgId
      })
      voiceTimerHandle.release()
      voiceTimerHandle = null
    }
  })

  return {
    isRecording: readonly(isRecording),
    recordingTime: readonly(recordingTime),
    maxDuration: readonly(maxDuration),
    audioLevel: readonly(audioLevel),
    startRecording: startRecordingAudio,
    stopRecording: stopRecordingAudio,
    cancelRecording: cancelRecordingAudio,
    formatTime
  }
}
