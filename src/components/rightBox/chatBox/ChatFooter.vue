<template>
  <!-- 底部栏 -->
  <main
    :class="[
      isMobileRef ? 'flex-col w-full' : 'border-t-(1px solid [--tjg-border-default])',
      { 'private-mode-footer': privateModeActive }
    ]"
    class="h-full flex flex-col relative">
    <!-- 覆盖层状态 -->
    <FooterOverlays
      v-if="!chatStore.isMsgMultiChoose"
      :is-single-chat="isSingleChat"
      :is-session-target-pending="isSessionTargetPending"
      :is-friend="isFriend"
      :is-invited="isInvited"
      :is-room-readonly="isRoomReadonly"
      :invite-pending="roomInvitePending"
      :footer-height="footerHeight"
      @accept-invite="handleAcceptRoomInvite"
      @reject-invite="handleRejectRoomInvite" />

    <ChatMsgMultiChoose v-if="chatStore.isMsgMultiChoose" />

    <div v-if="!chatStore.isMsgMultiChoose" class="color-[--tjg-text-secondary] flex flex-col flex-1 min-h-0">
      <!-- 桌面端工具栏 -->
      <FooterToolbar
        v-if="!isMobileRef"
        v-model:emoji-show="emojiShow"
        v-model:recently-tip="recentlyTip"
        v-model:is-conceal="isConceal"
        :recent-emojis="recentEmojis"
        :burn-after-read-enabled="burnAfterReadEnabled"
        :burn-eligible="burnEligible"
        :link-preview-enabled="settingStore.linkPreviewEnabled"
        :screenshot-shortcut="settingStore.screenshotShortcut"
        :disabled="chatStore.isMsgMultiChoose"
        :check-is-url="checkIsUrl"
        :resolve-recent-render-url="resolveRecentRenderUrl"
        @emoji-handle="emojiHandle"
        @handle-screenshot="handleScreenshot"
        @handle-file-open="handleFileOpen"
        @handle-image-open="handleImageOpen"
        @handle-voice-record="handleVoiceRecord"
        @show-link-preview-modal="showLinkPreviewPane = true"
        @toggle-burn-after-read="toggleBurnAfterRead"
        @open-chat-history="openChatHistory" />

      <!-- 输入框区域 -->
      <div :class="[isMobileRef ? '' : 'pl-20px ']" class="flex flex-1 min-h-0">
        <MsgInput
          ref="MsgInputRef"
          :burn-eligible="burnEligible"
          @clickMore="handleMoreClick"
          @clickEmoji="handleEmojiClick"
          @clickVoice="handleVoiceClick"
          @customFocus="handleCustomFocus"
          @send="handleSend" />
      </div>
    </div>

    <!-- 链接预览撰写抽屉 -->
    <LinkPreviewPane v-model:show="showLinkPreviewPane" @submit="handleLinkPreviewSubmit" />

    <!-- 移动端面板 -->
    <MobilePanel
      v-if="isMobileRef"
      :is-panel-visible="isPanelVisible"
      :mobile-panel-state="mobilePanelState"
      @emoji-handle="emojiHandle"
      @mobile-voice-cancel="handleMobileVoiceCancel"
      @mobile-voice-send="handleMobileVoiceSend"
      @more-send-files="handleMoreSendFiles"
      @more-link-preview="showLinkPreviewPane = true" />
  </main>
</template>

<script setup lang="ts">
import { open } from '@tauri-apps/plugin-dialog'
import { readFile } from '@tauri-apps/plugin-fs'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { FOOTER_HEIGHT, MAX_FOOTER_HEIGHT, MIN_FOOTER_HEIGHT } from '@/common/constants'
import LinkPreviewPane from '@/components/rightBox/linkPreview/LinkPreviewPane.vue'
import type { VoiceRecordPayload } from '@/components/rightBox/VoiceRecorder.vue'
import { useChatLayoutGlobal } from '@/composables/chat/useChatLayout'
import { useFooterEmoji } from '@/composables/chat/useFooterEmoji'
import { useFooterOverlays } from '@/composables/chat/useFooterOverlays'
import { useMobilePanel } from '@/composables/chat/useMobilePanel'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { type SelectionRange, useCommon } from '@/composables/common/useCommon'
import { useGlobalShortcut } from '@/composables/common/useGlobalShortcut'
import { useMitt } from '@/composables/common/useMitt'
import { useWindow } from '@/composables/common/useWindow'
import { useBurnAfterRead } from '@/composables/useBurnAfterRead'
import { useIsMobile } from '@/composables/usePlatform'
import { MittEnum } from '@/enums'
import type { MediaUrlPreview } from '@/services/matrix/media/mediaTypes'
import { matrixRoomActionFacade } from '@/services/matrix/room/RoomFacade'
import type { SessionItem } from '@/services/types'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useGlobalStore } from '@/stores/domains/widget/global'
import FileUtil from '@/utils/FileUtil'
import { extractFileName, getMimeTypeFromExtension } from '@/utils/Formatting'
import { createLogger } from '@/utils/Logger'
import FooterOverlays from './FooterOverlays.vue'
import FooterToolbar from './FooterToolbar.vue'
import MobilePanel from './MobilePanel.vue'

const logger = createLogger('ChatFooter')
const privateModeActive = ref(false)
const { t } = useI18n()

const isMobileRef = useIsMobile()
const { showFeedback, showError } = useActionFeedback()

const props = withDefaults(
  defineProps<{
    detailId?: SessionItem['detailId'] | undefined
    /** 阅后即焚能力门禁：由父组件单点计算后下发，默认允许（移动端独立宿主需自行计算） */
    burnEligible?: boolean
  }>(),
  {
    detailId: '',
    burnEligible: true
  }
)
const detailId = computed(() => props.detailId || '')
const globalStore = useGlobalStore()
const chatStore = useChatStore()
const settingStore = useSettingStore()
const { handleScreenshot } = useGlobalShortcut()

type MsgInputInstance = {
  messageInputDom: HTMLElement
  showFileModal: (files: unknown[]) => void
  sendEmojiDirect: (serverUrl: string) => Promise<void>
  focus: () => void
  getLastEditRange: () => SelectionRange | null
  updateSelectionRange: () => void
  sendVoiceDirect: (voiceData: VoiceRecordPayload) => Promise<void>
  sendFilesDirect: (files: File[]) => Promise<void>
  sendLinkPreviewDirect: (payload: MediaUrlPreview) => Promise<void>
  isVoiceMode?: boolean
}

const MsgInputRef = ref<MsgInputInstance | null>(null)
const msgInputDom = ref<HTMLElement | null>(null)
const emojiShow = ref(false)
const recentlyTip = ref(false)
const showLinkPreviewPane = ref(false)
const burnAfterRead = useBurnAfterRead()
const burnAfterReadEnabled = computed(() => burnAfterRead.isRoomBurnEnabled())
// 入口门禁：非好友 1:1 私密加密房间不展示阅后即焚按钮（服务端另有同等校验）
const burnEligible = computed(() => props.burnEligible)

const isConceal = computed({
  get: () => settingStore.screenshotConcealEnabled,
  set: (value: boolean) => settingStore.setScreenshotConceal(value)
})

const { processFiles, imgPaste } = useCommon()
const { footerHeight, setFooterHeight } = useChatLayoutGlobal()
const { createWebviewWindow } = useWindow()

// ===== 覆盖层状态 =====
const { isSingleChat, isSessionTargetPending, isFriend, isInvited, isRoomReadonly } = useFooterOverlays(detailId)

/**
 * 会话内处理房间邀请：只读覆盖层上的接受/拒绝按钮。
 *
 * 接受后 SDK 会推送 `RoomEvent.MyMembership`，`useFooterOverlays` 的成员关系快照随之刷新，
 * 只读覆盖层自动消失、输入框恢复可用，无需重建会话。
 */
const router = useRouter()
const roomInvitePending = ref(false)

const handleAcceptRoomInvite = async () => {
  const roomId = globalStore.currentSessionRoomId
  if (!roomId || roomInvitePending.value) return
  roomInvitePending.value = true
  try {
    await matrixRoomActionFacade.joinRoom(roomId)
    await chatStore.getSessionList(true)
    showFeedback(t('editor.room_invite_accepted'), 'success')
  } catch (error) {
    logger.error('Failed to accept room invite:', error)
    showError(error, 'error')
  } finally {
    roomInvitePending.value = false
  }
}

const handleRejectRoomInvite = async () => {
  const roomId = globalStore.currentSessionRoomId
  if (!roomId || roomInvitePending.value) return
  roomInvitePending.value = true
  try {
    await matrixRoomActionFacade.leaveRoom(roomId)
    await chatStore.getSessionList(true)
    showFeedback(t('editor.room_invite_rejected'), 'success')
    await router?.replace(isMobileRef.value ? '/mobile/message' : { name: 'message' })
  } catch (error) {
    logger.error('Failed to reject room invite:', error)
    showError(error, 'error')
  } finally {
    roomInvitePending.value = false
  }
}

// ===== 表情处理 =====
const { recentEmojis, checkIsUrl, resolveRecentRenderUrl, emojiHandle } = useFooterEmoji(
  MsgInputRef,
  msgInputDom,
  emojiShow,
  { sendEmojiImmediately: isMobileRef.value }
)

// ===== 移动端面板 =====
const {
  mobilePanelState,
  isPanelVisible,
  handleMoreClick,
  handleEmojiClick,
  handleVoiceClick,
  handleCustomFocus,
  handleMobileVoiceCancel,
  handleMobileVoiceSend,
  handleMoreSendFiles,
  handleSend,
  listenMobileClosePanel,
  removeMobileClosePanel
} = useMobilePanel(MsgInputRef)

// ===== 布局管理 =====
const containerHeight = ref(600)

const maxHeight = computed(() => {
  return Math.max(Math.min(MAX_FOOTER_HEIGHT), MIN_FOOTER_HEIGHT)
})

const currentMinHeight = computed(() => {
  return MsgInputRef.value?.isVoiceMode ? FOOTER_HEIGHT : MIN_FOOTER_HEIGHT
})

watch(
  maxHeight,
  (newMaxHeight) => {
    if (footerHeight.value > newMaxHeight) {
      setFooterHeight(newMaxHeight)
    }
  },
  { immediate: true, flush: 'sync' }
)

watch(
  currentMinHeight,
  (newMinHeight) => {
    if (footerHeight.value < newMinHeight) {
      setFooterHeight(newMinHeight)
    }
  },
  { immediate: true, flush: 'sync' }
)

const observeContainerResize = () => {
  const chatContainer = document.querySelector('.h-full') || document.querySelector('[data-chat-container]')
  if (!chatContainer) return
  containerHeight.value = (chatContainer as HTMLElement).clientHeight
}

// ===== Watchers =====
watch(emojiShow, (newValue) => {
  if (newValue === true) {
    recentlyTip.value = false
  }
})

// ===== 文件/图片处理 =====
const handleFileOpen = async () => {
  const filesData = await FileUtil.openAndCopyFile()
  if (!filesData || !MsgInputRef.value) return
  await processFiles(filesData.files, MsgInputRef.value.messageInputDom, MsgInputRef.value?.showFileModal)
}

const handleImageOpen = async () => {
  const selected = await open({
    multiple: true,
    filters: [
      {
        name: 'Images',
        extensions: ['jpeg', 'jpg', 'png', 'gif', 'webp', 'bmp', 'svg']
      }
    ]
  })

  if (selected && Array.isArray(selected)) {
    const imagePromises = selected.map(async (path) => {
      const fileData = await readFile(path)
      const fileName = extractFileName(path)
      const mimeType = getMimeTypeFromExtension(fileName)
      const blob = new Blob([new Uint8Array(fileData)], { type: mimeType })
      return new File([blob], fileName, { type: mimeType })
    })

    const files = await Promise.all(imagePromises)

    for (const file of files) {
      if (!MsgInputRef.value) break
      await imgPaste(file, MsgInputRef.value.messageInputDom)
    }
  }
}

// ===== 语音/阅后即焚/聊天记录 =====
const handleVoiceRecord = () => {
  useMitt.emit(MittEnum.VOICE_RECORD_TOGGLE)
}

const handleLinkPreviewSubmit = async (payload: MediaUrlPreview) => {
  try {
    await MsgInputRef.value?.sendLinkPreviewDirect(payload)
  } catch (error) {
    logger.error('Failed to send link preview:', error)
    showFeedback(t('chat.link_preview.send_failed'), 'error')
  }
}

const toggleBurnAfterRead = async () => {
  // 关闭不受门禁限制（已启用房间可能因隐私降级不再满足条件，仍必须允许关闭）
  if (!burnEligible.value && !burnAfterReadEnabled.value) return
  try {
    const ok = await burnAfterRead.toggleRoomBurn(undefined, true)
    if (!ok) {
      showFeedback(t('room.burn.update_failed'), 'error')
      return
    }
    if (burnAfterReadEnabled.value) {
      showFeedback(t('editor.burn_after_read_enabled'), 'success')
    } else {
      showFeedback(t('editor.burn_after_read_disabled'), 'info')
    }
  } catch (error) {
    logger.error('Failed to toggle burn after read:', error)
    showError(error, 'error')
  }
}

const openChatHistory = async () => {
  const currentRoomId = globalStore.currentSessionRoomId
  await createWebviewWindow(
    t('chat.footer.chat_history'),
    'chat-history',
    800,
    600,
    undefined,
    true,
    600,
    400,
    false,
    false,
    {
      roomId: currentRoomId
    }
  )
}

// ===== 私密模式监听 =====
const onPrivateModeChanged = (isActive: boolean) => {
  privateModeActive.value = isActive
}

// ===== 生命周期 =====
onMounted(async () => {
  if (isMobileRef.value) {
    listenMobileClosePanel()
  }
  useMitt.on(MittEnum.PRIVATE_MODE_CHANGED, onPrivateModeChanged)

  await nextTick()
  observeContainerResize()

  if (MsgInputRef.value) {
    msgInputDom.value = MsgInputRef.value.messageInputDom
  }
})

onUnmounted(() => {
  if (isMobileRef.value) {
    removeMobileClosePanel()
  }
  useMitt.off(MittEnum.PRIVATE_MODE_CHANGED, onPrivateModeChanged)
})
</script>

<style scoped lang="scss">
:deep(.n-input .n-input-wrapper) {
  padding: 0;
}

.private-mode-footer {
  border-top: 2px dashed var(--tjg-color-danger-500);
}
</style>
