<template>
  <!-- 通知样式窗口 (接收方且未接听) -->
  <CallIncomingBanner
    v-if="isReceiver && !isCallAccepted"
    :avatar-src="avatarSrc"
    :call-type="callType"
    :remote-user-name="remoteUserInfo?.name || ''"
    @accept="handleAcceptCall"
    @reject="handleReject" />

  <!-- 正常通话窗口 -->
  <div v-else data-tauri-drag-region class="h-full flex flex-col select-none relative bg-[--tjg-surface-media-preview]">
    <!-- 背景羽化模糊层 -->
    <div
      :style="{
        backgroundImage: `url(${avatarSrc})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat'
      }"
      class="absolute inset-0 blur-xl opacity-40"></div>
    <!-- 深色遮罩 -->
    <div class="absolute inset-0 bg-black/20"></div>

    <!-- 窗口控制栏 -->
    <ActionBar ref="actionBarRef" class="relative z-10" :top-win-label="currentWindowLabel" :shrink="false" />

    <!-- 主要内容区域 -->
    <div class="relative z-10 flex flex-col min-h-0 flex-1 px-8px pt-6px items-center justify-center">
      <!-- 视频通话时显示视频 -->
      <CallVideoStage
        v-if="callType === CallTypeEnum.VIDEO && localStream && (isVideoEnabled || hasRemoteVideo || isScreensharing)"
        :local-stream="localStream"
        :remote-stream="remoteStream"
        :is-video-enabled="isVideoEnabled || isScreensharing"
        :is-speaker-on="isSpeakerOn"
        :connection-status="connectionStatus"
        :call-status-text="callStatusText"
        :pip-video-size-class="pipVideoSizeClass" />

      <!-- 语音通话或其他状态时显示头像 -->
      <CallAvatarStage
        v-else
        :avatar-src="avatarSrc"
        :remote-user-name="remoteUserInfo?.name || ''"
        :call-status-text="callStatusText" />

      <!-- 通话时长 -->
      <div
        v-if="connectionStatus === RTCCallStatus.ACCEPT"
        class="inline-block rounded-full bg-black/50 px-16px py-6px text-16px text-gray-300 my-12px text-center">
        {{ formattedCallDuration }}
      </div>
    </div>

    <!-- 底部控制栏 -->
    <CallControlsBar
      :call-type="callType"
      :is-muted="isMuted"
      :is-speaker-on="isSpeakerOn"
      :is-video-enabled="isVideoEnabled"
      :is-screensharing="isScreensharing"
      @toggle-mute="toggleMute"
      @toggle-speaker="toggleSpeaker"
      @toggle-video="handleToggleVideo"
      @toggle-screenshare="voipToggleScreenshare"
      @hangup="handleHangup()" />
  </div>

  <audio ref="remoteAudioRef" autoplay playsinline class="call-audio-hidden"></audio>
</template>

<script setup lang="ts">
import { LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize } from '@tauri-apps/api/dpi'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { primaryMonitor } from '@tauri-apps/api/window'

import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useVoIPCallFlow } from '@/composables/useVoIPCallFlow'
import { CallTypeEnum, RTCCallStatus } from '@/enums'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'
import { isDesktop, isMac, isWindows } from '@/utils/PlatformConstants'
import { invokeSilently } from '@/utils/TauriInvokeHandler'
import { useTimerManager } from '@/utils/TimerManager'
import { CallAvatarStage, CallControlsBar, CallIncomingBanner, CallVideoStage } from './components'
import { useCallControls } from './composables/useCallControls'
import { parseCallRoute, useCallState } from './composables/useCallState'

const logger = createLogger('CallWindow')
const timerManager = useTimerManager()

// 1. 解析路由
const routeInfo = parseCallRoute()
const { roomId, callType, isReceiver } = routeInfo

// 2. Matrix VoIP 通话流程
const {
  callInfo,
  isVideoEnabled,
  isSpeakerOn,
  isScreensharing,
  state,
  toggleVideo: voipToggleVideo,
  toggleScreenshare: voipToggleScreenshare,
  toggleSpeaker,
  startCall,
  answerCall,
  rejectCall,
  hangup: voipHangup,
  checkPermissions,
  checkAvailability
} = useVoIPCallFlow({ initialRoomId: roomId })

// 3. 通话状态（映射到旧接口兼容）
const legacyConnectionStatus = ref<RTCCallStatus | undefined>()
const callDuration = ref(0)

watch(state, (s) => {
  switch (s) {
    case 'ringing':
      legacyConnectionStatus.value = isReceiver ? RTCCallStatus.CALLING : RTCCallStatus.CALLING
      break
    case 'connecting':
      legacyConnectionStatus.value = RTCCallStatus.CALLING
      break
    case 'connected':
      legacyConnectionStatus.value = RTCCallStatus.ACCEPT
      break
    case 'ended':
      legacyConnectionStatus.value = RTCCallStatus.END
      break
    case 'error':
      legacyConnectionStatus.value = RTCCallStatus.ERROR
      break
    default:
      legacyConnectionStatus.value = undefined
  }
})

const connectionStatus = legacyConnectionStatus

const localStream = ref<MediaStream | null>(null)
const remoteStream = ref<MediaStream | null>(null)

// 从 callInfo 同步流
watch(
  () => callInfo.value?.localStream,
  (stream) => {
    localStream.value = stream ?? null
  },
  { immediate: true }
)

watch(
  () => callInfo.value?.remoteStream,
  (stream) => {
    remoteStream.value = stream ?? null
  },
  { immediate: true }
)

const {
  remoteUserInfo,
  avatarSrc,
  isCallAccepted,
  isMuted,
  isVideoOn,
  currentWindowLabel,
  callStatusText,
  formattedCallDuration,
  hasRemoteVideo,
  pipVideoSizeClass
} = useCallState({ ...routeInfo, localStream, remoteStream, isVideoEnabled, callDuration, connectionStatus })

// 4. 通话控制（简化版，去掉 WebRTC 专属参数）
const { toggleMute } = useCallControls({
  isMuted,
  isCallAccepted,
  connectionStatus
})

// ── 铃声管理 ──
const BELL_URL = '/sound/tjg_bell.mp3'
let bellAudio: HTMLAudioElement | null = null

const startBell = () => {
  const audio = new Audio(BELL_URL)
  audio.loop = true
  bellAudio = audio
  audio.play?.().catch(() => {})
}

const stopBell = () => {
  bellAudio?.pause?.()
  bellAudio = null
}

// 来电铃声控制
watch(
  state,
  (s) => {
    if (isReceiver && s === 'ringing' && !isCallAccepted.value) {
      startBell()
    } else {
      stopBell()
    }
  },
  { immediate: true }
)

// ── 通话时长计时器 ──
let durationTimer: number | null = null

const startDurationTimer = () => {
  if (durationTimer) return
  durationTimer = timerManager.setInterval(() => {
    callDuration.value++
  }, 1000)
}

const stopDurationTimer = () => {
  if (durationTimer !== null) {
    timerManager.clearInterval(durationTimer)
    durationTimer = null
  }
}

watch(state, (s) => {
  if (s === 'connected') {
    startDurationTimer()
  } else if (s === 'ended' || s === 'error') {
    stopDurationTimer()
  }
})

// 生命周期清理
onUnmounted(() => {
  stopBell()
  stopDurationTimer()
  timerManager.clearAll()
})

// ── 视频操作 ──
const handleToggleVideo = async () => {
  await voipToggleVideo()
  isVideoOn.value = isVideoEnabled.value
}

// ── 接听通话 ──
const isAccepting = ref(false)
const isRejecting = ref(false)

const handleAcceptCall = async () => {
  if (isAccepting.value) return
  isAccepting.value = true
  stopBell()
  try {
    const opts = { audio: true, video: callType === CallTypeEnum.VIDEO }
    const accepted = await answerCall(undefined, opts)
    // answerCall 内部已提示失败；失败时保持来电横幅，避免窗口切到通话态却无媒体
    if (!accepted) return
    isCallAccepted.value = true
    // 窗口调整
    try {
      const currentWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
      if (!currentWindow) return
      const isVideo = callType === CallTypeEnum.VIDEO
      const size = isWindows()
        ? new LogicalSize(isVideo ? 850 : 500, isVideo ? 580 : 650)
        : new PhysicalSize(isVideo ? 850 : 500, isVideo ? 580 : 650)
      await currentWindow.setSize(size)
      await currentWindow.center()
      await currentWindow.setAlwaysOnTop(false)
      if (isMac()) {
        await invokeSilently('show_title_bar_buttons', { windowLabel: currentWindow.label })
      }
      await currentWindow.setFocus()
    } catch (error) {
      logger.error('Failed to resize window after accepting call:', error)
    }
  } catch (error) {
    logger.error('Failed to accept call:', error)
  } finally {
    isAccepting.value = false
  }
}

// 关闭窗口会再次触发 onCloseRequested；用该标记避免与关闭监听重复挂断
let isClosingWindow = false

const closeCallWindow = async () => {
  if (!hasTauriRuntime()) return
  isClosingWindow = true
  try {
    await WebviewWindow.getCurrent().close()
  } catch (error) {
    logger.error('Failed to close call window:', error)
  }
}

const handleReject = async () => {
  if (isRejecting.value) return
  isRejecting.value = true
  stopBell()
  try {
    await rejectCall()
  } catch (error) {
    logger.error('Failed to reject call:', error)
  } finally {
    isRejecting.value = false
    // 拒接后必须关闭来电窗口，否则窗口会停留在无媒体的响铃界面
    await closeCallWindow()
  }
}

const handleHangup = async () => {
  stopBell()
  try {
    await voipHangup()
  } catch (error) {
    logger.error('Failed to hang up call:', error)
  } finally {
    // 邀请失败后通话已进入 error 态，信令挂断可能直接抛错，不能让异常把窗口卡住
    await closeCallWindow()
  }
}

// ── 窗口关闭时挂断 ──
const setupCloseListener = async () => {
  if (!hasTauriRuntime()) return
  const currentWindow = WebviewWindow.getCurrent()
  if (!currentWindow) return

  const unlisten = await currentWindow.onCloseRequested(async (event) => {
    // Tauri v2 只有在监听器 resolve 后才会 destroy 窗口：必须先 preventDefault，
    // 再由 finally 保证 destroy，否则挂断抛错或信令卡住会让窗口永久无法关闭。
    event.preventDefault()
    try {
      const s = state.value
      if (!isClosingWindow && (s === 'ringing' || s === 'connecting' || s === 'connected')) {
        await Promise.race([
          voipHangup(),
          new Promise<void>((resolve) => {
            timerManager.setTimeout(resolve, 3000)
          })
        ])
      }
    } catch (error) {
      logger.error('Failed to send hangup message:', error)
    } finally {
      unlisten()
      isClosingWindow = true
      await currentWindow.destroy().catch(() => {})
    }
  })
}

// ── 隐藏的远程音频元素 ──
const remoteAudioRef = ref<HTMLAudioElement>()

watch(
  [remoteStream, isSpeakerOn],
  () => {
    if (remoteAudioRef.value && remoteStream.value) {
      remoteAudioRef.value.srcObject = remoteStream.value
      remoteAudioRef.value.muted = !isSpeakerOn.value
    }
  },
  { immediate: true }
)

// 同步初始视频状态
watch(
  isVideoEnabled,
  (newVal) => {
    isVideoOn.value = newVal
  },
  { immediate: true }
)

// 生命周期
onMounted(async () => {
  await setupCloseListener()

  if (isDesktop()) {
    if (isReceiver && !isCallAccepted.value) {
      const currentWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
      if (!currentWindow) return
      // 来电通知窗口尺寸
      const size = isWindows() ? new LogicalSize(360, 90) : new PhysicalSize(360, 90)
      await currentWindow.setSize(size)
      if (isMac()) {
        await invokeSilently('hide_title_bar_buttons', { windowLabel: currentWindow.label, hideCloseButton: true })
      }
      // 定位到屏幕角落
      const monitor = await primaryMonitor()
      if (monitor) {
        const margin = 20
        const taskbarHeight = 40
        let x: number
        let y: number
        if (isWindows()) {
          const screenWidth = monitor.size.width / (monitor.scaleFactor || 1)
          const screenHeight = monitor.size.height / (monitor.scaleFactor || 1)
          x = Math.max(0, screenWidth - 360 - margin)
          y = Math.max(0, screenHeight - 90 - margin - taskbarHeight)
          await currentWindow.setPosition(new LogicalPosition(x, y))
        } else {
          const screenWidth = monitor.size.width
          x = Math.max(0, screenWidth - 360 - margin)
          y = margin
          await currentWindow.setPosition(new PhysicalPosition(x, y))
        }
      } else {
        await currentWindow.setPosition(new LogicalPosition(800, 600))
      }
      await currentWindow.setAlwaysOnTop(true)
    } else {
      // 正常通话窗口设置
      const currentWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
      if (currentWindow) {
        await currentWindow.center()
        await currentWindow.setAlwaysOnTop(false)
        if (isMac()) {
          await invokeSilently('show_title_bar_buttons', { windowLabel: currentWindow.label })
        }
      }
    }
    // 确保窗口显示
    const currentWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
    if (currentWindow) {
      await currentWindow.show()
      await currentWindow.setFocus()
    }
  }

  // 发起去电
  if (!isReceiver) {
    const hasPerms = await checkPermissions()
    if (hasPerms.audio) {
      await checkAvailability()
      await startCall(roomId, { audio: true, video: callType === CallTypeEnum.VIDEO })
    } else {
      logger.warn('Missing media permissions, cannot start the call')
    }
  }
})

defineExpose({
  hangUp: handleHangup
})
</script>

<style scoped lang="scss">
/* 远端音频元素只用于播放，不参与布局（迁移前为内联 display:none） */
.call-audio-hidden {
  display: none;
}
</style>
