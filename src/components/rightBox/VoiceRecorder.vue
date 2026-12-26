<template>
  <div class="voice-recorder-container">
    <!-- 录音状态显示 -->
    <div class="voice-recorder-main">
      <!-- 录音状态文字 -->
      <div class="voice-status">
        <div v-if="!isRecording && !audioBlob && !isProcessing">
          <span class="text-[--tjg-text-tertiary] flex-y-center gap-6px select-none">
            {{ t('message.voice_recorder.tap_prefix') }}
            <svg class="size-14px color-[--tjg-color-primary-500]" aria-hidden="true"><use href="#voice"></use></svg>
            {{ t('message.voice_recorder.tap_suffix') }}
          </span>
        </div>

        <div v-if="isRecording" class="status-recording">
          <div class="recording-animation">
            <div class="pulse-dot"></div>
          </div>
          <span>{{ formatTime(recordingTime) }} {{ t('message.voice_recorder.recording') }}</span>
        </div>

        <div v-if="!isRecording && isProcessing" class="status-processing">
          <div class="processing-animation">
            <div class="loading-spinner"></div>
          </div>
          <span>{{ t('message.voice_recorder.processing') }}</span>
        </div>

        <div v-if="!isRecording && audioBlob && !isProcessing" class="status-completed">
          <div class="playback-controls">
            <button
              @click="togglePlayback"
              class="play-btn"
              :aria-label="isPlaying ? t('message.voice_recorder.pause') : t('message.voice_recorder.play')"
              :aria-pressed="isPlaying">
              <svg v-if="!isPlaying" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="currentColor" d="M8,5.14V19.14L19,12.14L8,5.14Z" />
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path fill="currentColor" d="M14,19H18V5H14M6,19H10V5H6V19Z" />
              </svg>
            </button>
            <span>{{ formatTime(recordingDuration) }}</span>
          </div>
        </div>
      </div>

      <!-- 录音控制按钮 -->
      <div class="voice-controls">
        <!-- 未录音状态 -->
        <div v-if="!isRecording && !audioBlob && !isProcessing" class="controls-idle">
          <div
            role="button"
            tabindex="0"
            :aria-label="t('message.voice_recorder.start_recording')"
            @mousedown="startRecording"
            @mouseup="stopRecording"
            @mouseleave="stopRecording"
            @touchstart="startRecording"
            @touchend="stopRecording"
            @keydown.enter.prevent="startRecording"
            @keydown.space.prevent="startRecording"
            class="record-btn">
            <svg aria-hidden="true"><use href="#voice"></use></svg>
          </div>
          <div
            v-clickable
            role="button"
            tabindex="0"
            :aria-label="t('common.cancel')"
            @click="handleCancel"
            @keydown.enter.prevent="handleCancel"
            @keydown.space.prevent="handleCancel"
            class="cancel-btn">
            <svg aria-hidden="true"><use href="#close"></use></svg>
          </div>
        </div>

        <!-- 录音中状态 -->
        <div v-if="isRecording" class="controls-recording">
          <div
            v-clickable
            role="button"
            tabindex="0"
            :aria-label="t('message.voice_recorder.stop_recording')"
            @click="stopRecording"
            @keydown.enter.prevent="stopRecording"
            @keydown.space.prevent="stopRecording"
            class="stop-btn">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path fill="currentColor" d="M18,18H6V6H18V18Z" />
            </svg>
          </div>
          <div
            v-clickable
            role="button"
            tabindex="0"
            :aria-label="t('message.voice_recorder.cancel_recording')"
            @click="cancelRecording"
            @keydown.enter.prevent="cancelRecording"
            @keydown.space.prevent="cancelRecording"
            class="cancel-record-btn">
            <svg aria-hidden="true"><use href="#close"></use></svg>
          </div>
        </div>

        <!-- 处理中状态 -->
        <div v-if="!isRecording && isProcessing" class="controls-processing">
          <!-- <div v-clickable @click="handleCancel" class="cancel-btn">
            <svg aria-hidden="true"><use href="#close"></use></svg>
          </div> -->
        </div>

        <!-- 录音完成状态 -->
        <div v-if="!isRecording && audioBlob && !isProcessing" class="controls-completed">
          <div
            v-clickable
            role="button"
            tabindex="0"
            :aria-label="t('message.voice_recorder.re_record')"
            @click="reRecord"
            @keydown.enter.prevent="reRecord"
            @keydown.space.prevent="reRecord"
            class="refresh-btn">
            <svg aria-hidden="true"><use href="#refresh"></use></svg>
          </div>
          <div
            v-clickable
            role="button"
            tabindex="0"
            :aria-label="t('message.voice_recorder.send')"
            @click="handleSend"
            @keydown.enter.prevent="handleSend"
            @keydown.space.prevent="handleSend"
            class="send-btn"
            :disabled="sending">
            <svg v-if="!sending" aria-hidden="true"><use href="#send"></use></svg>
            <div v-else class="loading-spinner"></div>
          </div>
          <div
            v-clickable
            role="button"
            tabindex="0"
            :aria-label="t('common.cancel')"
            @click="handleCancel"
            @keydown.enter.prevent="handleCancel"
            @keydown.space.prevent="handleCancel"
            class="cancel-btn">
            <svg aria-hidden="true"><use href="#close"></use></svg>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useVoiceRecordRust } from '@/composables/chat/useVoiceRecordRust'
import { createLogger } from '@/utils/Logger'

export type VoiceRecordPayload = {
  localPath: string
  size: number
  duration: number
  filename: string
  type?: string
}

const logger = createLogger('VoiceRecorder')
const { t } = useI18n()

// 事件定义
const emit = defineEmits<{
  cancel: []
  send: [voiceData: VoiceRecordPayload]
  permissionDenied: []
}>()

// 录音状态
const audioBlob = ref<Blob | null>(null)
const recordingDuration = ref(0)
const sending = ref(false)
const localAudioPath = ref<string>('')

// 播放状态
const isPlaying = ref(false)
const isProcessing = ref(false)
const audioElement = ref<HTMLAudioElement | null>(null)

// 语音录制功能
const {
  isRecording,
  recordingTime,
  startRecording: startRecord,
  stopRecording: stopRecord,
  cancelRecording: cancelRecord,
  formatTime
} = useVoiceRecordRust({
  onStart: () => {},
  onStop: (blob, duration, localPath) => {
    audioBlob.value = blob
    recordingDuration.value = duration
    localAudioPath.value = localPath
    isProcessing.value = false
    createAudioElement()
  },
  onError: (kind) => {
    if (kind === 'permission') {
      // 权限被拒时由宿主弹「去系统设置」引导，这里不再重复 toast
      emit('permissionDenied')
    }
    isProcessing.value = false
  }
})

// 按住录音期间权限弹窗会打断触摸序列：记录按压是否仍生效，
// 若授权返回时手指已抬起，立即取消这条“无人按住”的录音。
let pressActive = false

// 开始录音
const startRecording = async () => {
  pressActive = true
  await startRecord()
  if (!pressActive && isRecording.value) {
    await cancelRecord()
  }
}

// 停止录音
const stopRecording = async () => {
  pressActive = false
  if (isRecording.value) {
    isProcessing.value = true
  }
  await stopRecord()
}

// 重置录音状态
const resetRecordingState = () => {
  // 清理音频播放器
  if (audioElement.value) {
    audioElement.value.pause()
    if (audioElement.value.src) {
      URL.revokeObjectURL(audioElement.value.src)
    }
    audioElement.value = null
  }

  // 重置所有状态
  audioBlob.value = null
  recordingDuration.value = 0
  localAudioPath.value = ''
  isPlaying.value = false
  isProcessing.value = false
}

// 取消录音
const cancelRecording = () => {
  cancelRecord()
  audioBlob.value = null
  recordingDuration.value = 0
  isProcessing.value = false
}

// 重新录制
const reRecord = () => {
  resetRecordingState()
}

// 创建音频元素用于播放
const createAudioElement = () => {
  if (audioBlob.value) {
    const url = URL.createObjectURL(audioBlob.value)
    audioElement.value = new Audio(url)

    audioElement.value.addEventListener('ended', () => {
      isPlaying.value = false
    })
  }
}

// 切换播放状态
const togglePlayback = () => {
  if (audioElement.value) {
    if (isPlaying.value) {
      audioElement.value.pause()
    } else {
      audioElement.value.play()
    }
    isPlaying.value = !isPlaying.value
  }
}

// 发送语音
const handleSend = async () => {
  if (!audioBlob.value || !localAudioPath.value) {
    return
  }

  try {
    sending.value = true

    // 直接使用本地路径，不需要重新上传文件
    // 这样和其他文件发送逻辑保持一致，都是先缓存到本地再处理
    const voiceData: VoiceRecordPayload = {
      localPath: localAudioPath.value,
      size: audioBlob.value.size,
      duration: recordingDuration.value,
      filename: `voice_${Date.now()}.mp3`,
      // 后端只接受标准音频类型，audio/mp3 会被 400 拒绝（audio/mpeg 即 MP3）
      type: 'audio/mpeg'
    }

    emit('send', voiceData)

    // 发送后立即重置状态，避免下次打开时还显示这条录音
    resetRecordingState()
  } catch (error) {
    logger.error('Failed to send voice:', error)
  } finally {
    sending.value = false
  }
}

// 取消/关闭
const handleCancel = () => {
  // 清理资源
  if (audioElement.value) {
    audioElement.value.pause()
    URL.revokeObjectURL(audioElement.value.src)
  }

  emit('cancel')
}

// 生命周期
onUnmounted(() => {
  if (audioElement.value) {
    audioElement.value.pause()
    URL.revokeObjectURL(audioElement.value.src)
  }
})
</script>

<style scoped lang="scss">
@mixin base-control-button($dark-bg, $bg) {
  @apply flex-center size-36px text-[--tjg-text-inverse] cursor-pointer rounded-full;
  background-color: $bg;
  [data-theme='dark'] & {
    background-color: $dark-bg;
  }
}

.voice-recorder-container {
  @apply flex flex-col relative w-full h-110px bg-[--tjg-surface-panel] rounded-8px;
}

.voice-recorder-main {
  @apply flex flex-col items-center justify-center h-full gap-22px;
}

.voice-status {
  @apply text-(14px [--tjg-text-primary] center) max-h-24px;

  .status-recording {
    @apply flex-y-center gap-8px text-[--tjg-color-primary-500] select-none;

    .recording-animation {
      position: relative;
      .pulse-dot {
        @apply size-8px bg-[--tjg-color-primary-500] rounded-full;
        animation: pulse 1.5s infinite;
      }
    }
  }

  .status-processing {
    @apply flex-y-center gap-8px text-[--tjg-text-secondary] select-none;

    .processing-animation {
      position: relative;
      .loading-spinner {
        @apply size-12px rounded-full;
        border: 2px solid transparent;
        border-top: 2px solid var(--tjg-text-secondary);
        animation: spin 1s linear infinite;
      }
    }
  }

  .status-completed {
    .playback-controls {
      @apply flex-y-center gap-8px;

      .play-btn {
        @apply flex-center size-30px bg-inherit border-none cursor-pointer text-[--tjg-color-primary-500];

        svg {
          @apply size-16px;
        }

        &:hover {
          opacity: 0.8;
        }
      }
    }
  }
}

.voice-controls {
  @apply flex-center gap-16px;

  .controls-idle,
  .controls-recording,
  .controls-processing,
  .controls-completed {
    @apply flex-y-center gap-12px;
  }

  svg {
    @apply size-18px;
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .record-btn {
    @include base-control-button(
      color-mix(in srgb, var(--tjg-color-primary-500) 80%, transparent),
      var(--tjg-color-primary-500)
    );
  }

  .stop-btn {
    @include base-control-button(
      color-mix(in srgb, var(--tjg-color-danger-500) 72%, transparent),
      var(--tjg-color-danger-500)
    );
  }

  .refresh-btn {
    @include base-control-button(
      color-mix(in srgb, var(--tjg-color-warning-500) 72%, transparent),
      var(--tjg-color-warning-500)
    );
  }

  .send-btn {
    @include base-control-button(
      color-mix(in srgb, var(--tjg-color-primary-500) 80%, transparent),
      var(--tjg-color-primary-500)
    );

    .loading-spinner {
      @apply size-16px rounded-full;
      border: 2px solid transparent;
      border-top: 2px solid currentColor;
      animation: spin 1s linear infinite;
    }
  }

  .cancel-btn,
  .cancel-record-btn {
    @include base-control-button(
      color-mix(in srgb, var(--tjg-text-tertiary) 30%, transparent),
      color-mix(in srgb, var(--tjg-text-tertiary) 60%, transparent)
    );
  }
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.5;
    transform: scale(1.2);
  }
}

@keyframes spin {
  0% {
    transform: rotate(0deg);
  }
  100% {
    transform: rotate(360deg);
  }
}
</style>
