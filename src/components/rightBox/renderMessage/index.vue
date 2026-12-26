<template>
  <component
    v-if="historyMode || !hasBubble(message.message.type)"
    :is="componentMap[message.message.type]"
    :body="message.message.body"
    :message-status="message.message.status"
    :upload-progress="uploadProgress"
    :from-user-uid="fromUser?.uid"
    :message="message.message"
    :data-message-id="message.message.id"
    :is-group="isGroup"
    :on-image-click="onImageClick"
    :onVideoClick="onVideoClick"
    :search-keyword="searchKeyword"
    :history-mode="historyMode" />

  <!-- 好友或者群聊的信息 -->
  <div v-else class="flex flex-col w-full msg-row" :class="{ 'justify-end': isMe }">
    <div class="flex justify-center items-center">
      <n-checkbox
        :checked="isMessageChecked(message)"
        v-if="chatStore.isMsgMultiChoose && chatStore.msgMultiChooseMode !== 'forward' && !isMultiSelectDisabled"
        class="mr-3 select-none"
        :focusable="false"
        @update:checked="(checked: boolean) => chatStore.setMsgCheckState(message, checked)"
        @click.stop />
      <div class="flex items-start flex-1" :class="isMe ? 'flex-row-reverse' : ''">
        <!-- 回复消息提示的箭头 -->
        <svg
          v-if="activeReply === message.message.id"
          class="size-16px pt-4px color-[--tjg-text-tertiary]"
          :class="isMe ? 'ml-8px' : 'mr-8px'"
          aria-hidden="true">
          <use :href="isMe ? `#corner-down-left` : `#corner-down-right`"></use>
        </svg>
        <!-- 头像 -->
        <n-popover
          :ref="(el: unknown) => setInfoPopoverRef(message.message.id, el)"
          trigger="click"
          :placement="isMe ? 'left' : 'right'"
          :show-arrow="false"
          style="padding: 0; background: var(--tjg-surface-panel)">
          <template #trigger>
            <ContextMenu
              @select="$event.click(message, 'Main')"
              :content="message"
              :menu="isGroup ? optionsList : void 0"
              :special-menu="report">
              <!-- 存在头像时候显示 -->
              <n-avatar
                round
                :size="34"
                @click="handleAvatarClick(senderUid, message.message.id)"
                @keydown.enter.prevent="handleAvatarClick(senderUid, message.message.id)"
                @keydown.space.prevent="handleAvatarClick(senderUid, message.message.id)"
                class="select-none"
                color="var(--tjg-surface-panel)"
                role="button"
                tabindex="0"
                aria-haspopup="dialog"
                :aria-label="senderDisplayName"
                fallback-src="/logo.png"
                :src="getAvatarSrc(senderUid)"
                :class="isMe ? '' : 'mr-10px'" />
            </ContextMenu>
          </template>
          <!-- 用户个人信息框 -->
          <InfoPopover v-if="selectKey === message.message.id && senderUid" :uid="senderUid" />
        </n-popover>

        <n-flex vertical :size="6" class="color-[--tjg-text-primary] flex-1" :class="isMe ? 'items-end mr-10px' : ''">
          <!-- 昵称/角色标签只对群聊里的他人展示：参考微信，自己的消息不重复身份 -->
          <n-flex :size="6" align="center" v-if="isGroup && !isMe">
            <ContextMenu
              @select="$event.click(message, 'Main')"
              :content="message"
              :menu="isGroup ? optionsList : void 0"
              :special-menu="report">
              <n-flex :size="6" class="select-none cursor-default" align="center">
                <!-- 用户名 -->
                <span
                  class="text-[length:var(--tjg-font-size-sm)] select-none color-[--tjg-text-tertiary] inline-block align-top cursor-pointer hover:color-[--tjg-color-primary-500] transition-colors"
                  @click.stop="handleMentionUser">
                  {{ senderDisplayName }}
                </span>
              </n-flex>
            </ContextMenu>
            <!-- 群主 -->
            <div
              v-if="senderUid && groupStore.isCurrentLord(senderUid)"
              class="flex px-4px py-3px rounded-4px bg-[--tjg-color-danger-500]30 size-fit select-none">
              <span class="text-(9px [--tjg-color-danger-soft-text])">{{ t('home.chat_sidebar.roles.owner') }}</span>
            </div>
            <!-- 管理员 -->
            <div
              v-if="senderUid && groupStore.isAdmin(senderUid)"
              class="flex px-4px py-3px rounded-4px bg-[--tjg-color-primary-100] size-fit select-none">
              <span class="text-(9px [--tjg-color-primary-text])">{{ t('home.chat_sidebar.roles.admin') }}</span>
            </div>
          </n-flex>
          <!--  气泡样式  -->
          <ContextMenu
            v-on-long-press="[(e) => handleLongPress(e, handleItemType(message.message.type)), longPressOption]"
            :content="message"
            @mousedown.right="recordSelectionBeforeContext"
            @contextmenu="handleContextMenuSelection"
            class="relative flex flex-col chat-message-max-width"
            :data-key="isMe ? `U${message.message.id}` : `Q${message.message.id}`"
            :class="[isMe ? 'items-end' : 'items-start', isMobileRef ? 'w-full max-w-full' : '']"
            :style="{ '--bubble-max-width': bubbleMaxWidth }"
            @select="$event.click(message, 'Main')"
            :menu="handleItemType(message.message.type)"
            :emoji="emojiList"
            :special-menu="specialMenuList(message.message.type)"
            @reply-emoji="handleEmojiSelect($event, message)"
            @click="handleMsgClick(message)">
            <BurnMessage
              v-if="message.message.burnAfterRead"
              :key="message.message.id"
              :msg-id="message.message.id"
              :burn-after-read="message.message.burnAfterRead"
              :burn-duration="message.message.burnRemainingSeconds || 60"
              :remaining-seconds="message.message.burnRemainingSeconds"
              :is-burning="message.message.isBurning"
              :is-burned="message.message.isBurned"
              :room-id="message.message.roomId"
              :event-id="message.message.id"
              :sender-id="senderUid"
              :media-urls="collectMediaUrls(message.message.body)">
              <component
                :class="[
                  message.message.type === MsgEnum.VOICE ? 'select-none cursor-pointer' : 'select-text cursor-text',
                  !isSpecialMsgType(message.message.type) ? (isMe ? 'bubble-oneself' : 'bubble') : '',
                  {
                    active:
                      activeBubble === message.message.id &&
                      !isSpecialMsgType(message.message.type) &&
                      message.message.type !== MsgEnum.VOICE &&
                      !isMobileRef
                  }
                ]"
                :is="componentMap[message.message.type]"
                :body="message.message.body"
                :message-status="message.message.status"
                :upload-progress="uploadProgress"
                :from-user-uid="senderUid"
                :message="message.message"
                :data-message-id="message.message.id"
                :is-group="isGroup"
                :on-image-click="onImageClick"
                :on-video-click="onVideoClick"
                :search-keyword="searchKeyword"
                :history-mode="historyMode" />
            </BurnMessage>
            <!-- 解密失败（UTD）：卡片放在信任门禁之外，保证「重试 / 查看原始事件」始终可点 -->
            <DecryptionFailureCard
              v-else-if="isDecryptionFailure"
              :room-id="message.message.roomId"
              :event-id="message.message.id" />
            <MessageTrustGate v-else :trust-level="trustLevel">
              <component
                :class="[
                  message.message.type === MsgEnum.VOICE ? 'select-none cursor-pointer' : 'select-text cursor-text',
                  !isSpecialMsgType(message.message.type) ? (isMe ? 'bubble-oneself' : 'bubble') : '',
                  {
                    active:
                      activeBubble === message.message.id &&
                      !isSpecialMsgType(message.message.type) &&
                      message.message.type !== MsgEnum.VOICE &&
                      !isMobileRef
                  }
                ]"
                :is="componentMap[message.message.type]"
                :body="message.message.body"
                :message-status="message.message.status"
                :upload-progress="uploadProgress"
                :from-user-uid="senderUid"
                :message="message.message"
                :data-message-id="message.message.id"
                :is-group="isGroup"
                :on-image-click="onImageClick"
                :onVideoClick="onVideoClick"
                :search-keyword="searchKeyword"
                :history-mode="historyMode" />
            </MessageTrustGate>

            <!-- 移动端用长按菜单，桌面悬浮操作条不渲染（省 DOM，也避免不可见层拦截触摸） -->
            <MessageActionBar
              :visible="!chatStore.isMsgMultiChoose && !isMobileRef"
              :is-me="isMe"
              :message-type="message.message.type"
              :is-local="isLocalMessage"
              :can-edit="canInlineEdit"
              @react="showReactionPickerId = message.message.id"
              @reply="useMitt.emit(MittEnum.REPLY_MEG, message)"
              @forward="handleForwardAction(message)"
              @copy="handleCopyAction(message)"
              @edit="editingMessageId = message.message.id"
              @recall="openRecallConfirm(message)"
              @delete="handleDeleteLocalAction(message)" />

            <ReactionPicker
              v-if="showReactionPickerId === message.message.id"
              :room-id="message.message.roomId"
              :event-id="message.message.id"
              @reaction-added="showReactionPickerId = ''"
              @reaction-removed="showReactionPickerId = ''" />

            <!-- 已有反应汇总：点击芯片可切换自己的反应 -->
            <ReactionChips
              v-if="!historyMode"
              :room-id="message.message.roomId"
              :event-id="message.message.id"
              :is-me="isMe" />

            <!-- 显示翻译文本 -->
            <Transition name="fade-translate" appear mode="out-in">
              <div v-if="messageBody.translatedText" class="translated-text cursor-default flex flex-col">
                <n-flex align="center" justify="space-between" class="mb-6px">
                  <n-flex align="center" :size="4">
                    <span class="text-(12px --tjg-text-tertiary)">
                      {{ messageBody.translatedText.provider }}
                    </span>
                    <svg class="size-12px" aria-hidden="true">
                      <use href="#success"></use>
                    </svg>

                    <n-tooltip trigger="hover">
                      <template #trigger>
                        <svg
                          class="pl-6px size-10px cursor-pointer hover:color-[--tjg-text-tertiary] hover:transition-colors"
                          @click="handleCopyTranslation(messageBody.translatedText.text)"
                          v-clickable="t('message_container.copy_translation')">
                          <use href="#copy"></use>
                        </svg>
                      </template>
                      <span>{{ t('message_container.copy_translation') }}</span>
                    </n-tooltip>
                  </n-flex>
                  <svg
                    class="size-10px cursor-pointer"
                    @click="messageBody.translatedText = null"
                    v-clickable="t('common.close')">
                    <use href="#close"></use>
                  </svg>
                </n-flex>
                <p class="select-text cursor-text">{{ messageBody.translatedText.text }}</p>
              </div>
            </Transition>
          </ContextMenu>

          <!-- 就地编辑：由悬浮操作条的「编辑」入口触发，替换当前消息的文本 -->
          <MessageEditInline
            v-if="editingMessageId === message.message.id"
            :visible="true"
            :room-id="message.message.roomId"
            :event-id="message.message.id"
            :original-content="messageBody.content || ''"
            class="w-full max-w-[min(100%,var(--bubble-max-width))]"
            :style="{ '--bubble-max-width': bubbleMaxWidth }"
            @saved="handleEditSaved"
            @cancel="editingMessageId = ''"
            @update:visible="
              (visible: boolean) => {
                if (!visible) editingMessageId = ''
              }
            " />

          <!-- 回复的内容 -->
          <n-flex
            align="center"
            :size="6"
            v-if="replyPreview"
            @click="emit('jump2Reply', replyPreview.id)"
            :class="
              isMobileRef
                ? 'bg-[--tjg-surface-app] text-[length:var(--tjg-font-size-md)]'
                : 'bg-[--tjg-surface-subtle] text-[length:var(--tjg-font-size-sm)]'
            "
            class="reply-bubble relative w-fit custom-shadow select-none chat-message-max-width"
            :style="{ 'max-width': bubbleMaxWidth }">
            <svg class="size-14px" aria-hidden="true">
              <use href="#to-top"></use>
            </svg>
            <n-avatar
              class="reply-avatar"
              round
              :size="20"
              color="var(--tjg-surface-panel)"
              fallback-src="/logo.png"
              :src="getAvatarSrc(replyPreview.uid ?? '')" />
            <span>{{ `${replyPreview.username || t('message_container.unknown_user')}: ` }}</span>
            <span class="content-span">
              {{ replyPreview.body || t('message_container.reply_unavailable') }}
            </span>
            <div v-if="replyPreview.imgCount" class="reply-img-sub">
              {{ replyPreview.imgCount }}
            </div>
          </n-flex>

          <!-- 线程指示器 -->
          <component
            :is="ThreadIndicator"
            v-if="!historyMode && !isThreadReply"
            :room-id="message.message.roomId"
            :event-id="message.message.id"
            @open-thread="handleOpenThread" />

          <TjgMessageMeta
            v-if="!historyMode"
            :compact="isMobileRef"
            :message-id="message.message.id"
            :room-id="message.message.roomId"
            :sender-id="senderUid"
            :timestamp="message.message.sendTime"
            :status="message.message.status"
            :is-me="isMe"
            :is-last-message="isLastRoomMessage"
            :edited="isEditedMessage"
            @retry="handleRetry(message)" />

          <!--
            消息加密信任徽章。
            他人发送的加密消息上，徽章同时是「验证发送方设备」的可操作入口（方案 3.1）；
            自己的消息不做交互（自己设备的验证入口在设置页）。

            ⚠️ 渲染条件必须包含 `risk`：`risk` 的语义是「**加密房间**里出现了明文消息」，
            此时 `isEncryptedMessage` 恰好为 false —— 若只按它渲染，
            红锁（唯一的"危险"提示）将永远显示不出来。
          -->
          <MessageLockBadge
            v-if="isEncryptedMessage || lockBadgeLevel === 'risk'"
            :trust-level="lockBadgeLevel"
            :title="t(trustDescriptionKey)"
            :interactive="canVerifySender"
            :aria-label="canVerifySender ? t('message_container.verify_sender_device') : undefined"
            :class="isMe ? 'self-end' : 'self-start'"
            @verify="handleVerifySender" />
        </n-flex>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { vOnLongPress } from '@vueuse/components'
import type { Component } from 'vue'
import { defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import MessageLockBadge from '@/components/atomic/MessageLockBadge.vue'
import BurnMessage from '@/components/burn/BurnMessage.vue'
import MessageTrustGate from '@/components/chat/MessageTrustGate.vue'
import MessageEditInline from '@/components/rightBox/renderMessage/MessageEditInline.vue'
import ThreadIndicatorDesktop from '@/components/thread/ThreadIndicator.vue'
import { deleteLocalMessage, isLocalOrFailedMessage } from '@/composables/chat/contextMessageLocalActions'
import { chatMainInjectionKey, useChatMain } from '@/composables/chat/useChatMain'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { useDeviceVerifyLauncher } from '@/composables/encryption/useDeviceVerifyLauncher'
import { useMessageTrust } from '@/composables/encryption/useMessageTrust'
import { useIsMobile } from '@/composables/usePlatform'
import { MittEnum, MsgEnum } from '@/enums'
import ThreadIndicatorMobile from '@/mobile/components/thread/ThreadIndicator.vue'
import router from '@/router'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixMessageRelationService } from '@/services/matrix/messaging/MatrixMessageRelationService'
import { matrixThreadService } from '@/services/matrix/messaging/MatrixThreadService'
import { isRoomEncrypted } from '@/services/matrix/roomEncryption'
import type { MessageBody, MessageType } from '@/stores/domains/chat/chat'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { collectMediaUrls } from '@/utils/burnMedia'
import { isMessageMultiSelectEnabled } from '@/utils/MessageSelect'
import { arrayAt } from '@/utils/webCompat'
import DecryptionFailureCard from './DecryptionFailureCard.vue'
import Emoji from './Emoji.vue'
import Image from './Image.vue'
import MessageActionBar from './MessageActionBar.vue'
import ReactionChips from './ReactionChips.vue'
import ReactionPicker from './ReactionPicker.vue'
import RecallMessage from './special/RecallMessage.vue'
import SystemMessage from './special/SystemMessage.vue'
import Text from './Text.vue'
import TjgMessageMeta from './TjgMessageMeta.vue'
import { useMessageActions } from './useMessageActions'
import { useMessageContextMenu } from './useMessageContextMenu'
import { type MessageUserInput, useMessageUser } from './useMessageUser'

const Announcement = defineAsyncComponent(() => import('./Announcement.vue'))
const AudioCall = defineAsyncComponent(() => import('./AudioCall.vue'))
const Beacon = defineAsyncComponent(() => import('./Beacon.vue'))
const File = defineAsyncComponent(() => import('./File.vue'))
const LinkPreview = defineAsyncComponent(() => import('./LinkPreview.vue'))
const Location = defineAsyncComponent(() => import('./Location.vue'))
const MergeMessage = defineAsyncComponent(() => import('./MergeMessage.vue'))
const BeaconMobile = defineAsyncComponent(() => import('#/components/chat-room/BeaconMessage.vue'))
const LocationMobile = defineAsyncComponent(() => import('#/components/chat-room/LocationMessage.vue'))
const BotMessage = defineAsyncComponent(() => import('./special/BotMessage.vue'))
const Video = defineAsyncComponent(() => import('./Video.vue'))
const VideoCall = defineAsyncComponent(() => import('./VideoCall.vue'))
const Voice = defineAsyncComponent(() => import('./Voice.vue'))

type ShowablePopover = {
  setShow: (show: boolean) => void
}

const isShowablePopover = (value: unknown): value is ShowablePopover => {
  return typeof value === 'object' && value !== null && 'setShow' in value && typeof value.setShow === 'function'
}

const isMobileRef = useIsMobile()

const ThreadIndicator = computed(() => (isMobileRef.value ? ThreadIndicatorMobile : ThreadIndicatorDesktop))

const props = withDefaults(
  defineProps<{
    message: MessageType
    uploadProgress?: number
    isGroup: boolean
    fromUser?: {
      uid?: string
    }
    onImageClick?: (url: string) => void
    onVideoClick?: (url: string) => void
    searchKeyword?: string
    historyMode?: boolean
  }>(),
  {
    historyMode: false
  }
)

const emit = defineEmits(['jump2Reply'])
const { t } = useI18n()
const globalStore = useGlobalStore()
const senderUid = computed(() => props.fromUser?.uid || props.message?.fromUser?.uid || '')

const messageBody = computed((): MessageBody => {
  const body = props.message?.message?.body
  if (typeof body === 'object' && body !== null) {
    return body as MessageBody
  }
  return { content: String(body || '') }
})

// 解密失败（UTD）：SDK 已把 clearEvent 置为 m.bad.encrypted，卡片不依赖正文内容
const isDecryptionFailure = computed(() => props.message?.message?.isBadEncrypted === true)

const selectKey = ref(senderUid.value || props.message.message.id)
const infoPopoverRefs = reactive<Record<string, ShowablePopover | null>>({})
const setInfoPopoverRef = (messageId: string, el: unknown) => {
  infoPopoverRefs[messageId] = isShowablePopover(el) ? el : null
}

const injectedChatMain = inject(chatMainInjectionKey, null)
const chatMainApi = injectedChatMain ?? useChatMain()

// 虚拟列表会复用组件实例：传 getter 读取最新 props，避免 isMe 停留在首次绑定的消息上
const messageUserInput = (): MessageUserInput => ({
  message: props.message,
  ...(props.fromUser !== undefined ? { fromUser: props.fromUser } : {}),
  isGroup: props.isGroup
})

const { isMe, getAvatarSrc, senderDisplayName, handleMentionUser, handleAvatarClick } = useMessageUser(
  messageUserInput,
  {
    selectKey,
    // 移动端宿主（MobileChatMain）会声明该行为，桌面端保持「选中消息」
    avatarClickOpensProfile: chatMainApi.avatarClickOpensProfile
  }
)

// 消息加密信任：getter 随 props 同步；房间加密状态用于识别「加密房间里的明文消息」→ 红锁 risk
const messageTrust = useMessageTrust(() => props.message?.message?.body?.hasEncryption === true, {
  senderId: props.fromUser?.uid || props.message?.fromUser?.uid || '',
  isEncrypted: () => isRoomEncrypted(matrixClientService.getClient(), props.message?.message?.roomId || '')
})
// lockBadgeLevel 已在 composable 内把 'plain' 收敛为 'unverified'，此处直接绑定保证类型安全
const { isEncrypted: isEncryptedMessage, lockBadgeLevel, trustDescriptionKey, trustLevel } = messageTrust

// ===== 设备验证状态刷新 =====
// 初始刷新与周期性刷新均由 useMessageTrust 统一负责（全局共享节拍），
// 组件不再为每条消息单独起 setInterval，避免长列表下 N 个定时器叠加。

// ===== 锁徽章 → 设备验证（方案 3.1「可操作入口」）=====
const { open: openDeviceVerification } = useDeviceVerifyLauncher()

/**
 * 徽章是否可点击。
 *
 * 只有「他人发送的加密消息」才有验证对象：自己的消息没有对端设备可验证；
 * senderUid 为空（发送者未知）时也构造不出验证目标，此时保持纯展示语义。
 */
const canVerifySender = computed(() => isEncryptedMessage.value && !isMe.value && !!senderUid.value)

/** 点击锁徽章：以发送者为目标打开设备验证对话框（设备由对话框内选择） */
function handleVerifySender() {
  openDeviceVerification({ userId: senderUid.value })
}

const activeReply = ref<string>('')
const {
  optionsList,
  report,
  activeBubble,
  handleItemType,
  emojiList,
  specialMenuList,
  handleMsgClick,
  handleCopy,
  openRecallConfirm
} = chatMainApi
const groupStore = useGroupStore()
const chatStore = useChatStore()

/**
 * 引用预览：被引用消息被编辑后，旧消息里的 reply 快照仍是旧文本；
 * 优先从消息列表读取目标消息的最新正文，目标已撤回或不在本地时回退事件快照。
 */
const replyPreview = computed(() => {
  const reply = messageBody.value.reply
  if (!reply) return undefined
  const targetId = reply.id ? String(reply.id) : ''
  if (!targetId) return reply
  const target = chatStore.getMessage(targetId)
  const targetMessage = target?.message
  if (!targetMessage || targetMessage.type === MsgEnum.RECALL) return reply
  const targetBody = targetMessage.body
  const latestBody =
    typeof targetBody === 'string'
      ? targetBody
      : typeof (targetBody as { content?: unknown } | undefined)?.content === 'string'
        ? (targetBody as { content: string }).content
        : ''
  if (!latestBody) return reply
  return { ...reply, body: latestBody }
})

const isMultiSelectDisabled = computed(() => !isMessageMultiSelectEnabled(props.message.message.type))
const isLastRoomMessage = computed(() => {
  const lastMessage = arrayAt(chatStore.chatMessageList, -1)
  return lastMessage?.message.id === props.message.message.id
})

// 是否已编辑：SDK 的 replacingEvent 不是响应式数据，这里显式读取正文建立依赖——
// 编辑落地时 store 会更新 body，computed 才会重新求值，否则「已编辑」标记一直不刷新。
const isEditedMessage = computed(() => {
  void messageBody.value
  const room = matrixClientService.getRoom(props.message.message.roomId)
  const event = room?.findEventById(props.message.message.id)
  return event ? matrixMessageRelationService.isEdited(event) : false
})
const bubbleMaxWidth = computed(() => {
  // 移动端参考微信：气泡留出约三成空白，避免整屏宽的长条
  if (isMobileRef.value) {
    return props.isGroup ? '68%' : '74%'
  }
  return props.isGroup ? '32vw' : '50vw'
})

const { handleRetry, handleCopyTranslation, handleEmojiSelect } = useMessageActions({ isMe, emojiList })

const showReactionPickerId = ref('')
/** 正在就地编辑的消息 id；同一时刻只允许一条消息进入编辑态 */
const editingMessageId = ref('')

const { recordSelectionBeforeContext, handleContextMenuSelection, longPressOption, handleLongPress } =
  useMessageContextMenu({ activeBubble })

const isMessageChecked = (message: MessageType): boolean => {
  void chatStore.msgCheckRevision
  return message.isCheck === true
}

const handleForwardAction = (item: MessageType) => {
  if (!item?.message?.id) return
  const target = chatStore.getMessage(item.message.id)
  if (!target) return
  chatStore.clearMsgCheck()
  chatStore.setMsgCheckState(target, true)
  chatStore.setMsgMultiChoose(true, 'forward')
  nextTick(() => {
    useMitt.emit(MittEnum.MSG_MULTI_CHOOSE, {
      action: 'open-forward',
      mergeType: 'single' as const
    })
  })
}

const handleCopyAction = (item: MessageType) => {
  handleCopy(item.message.body.content || item.message.body.url || '', true, item.message.id)
}

const { showFeedback } = useActionFeedback()

/** 本地/发送失败的消息只能本地删除；已发送消息统一走服务端撤回 */
const isLocalMessage = computed(() => isLocalOrFailedMessage(props.message))

/**
 * 仅本人已发送的普通文本消息可编辑：
 * 历史模式只读；本地/失败消息没有服务端 event_id；焚毁消息与解密失败消息没有可编辑正文。
 */
const canInlineEdit = computed(
  () =>
    !props.historyMode &&
    isMe.value &&
    props.message.message.type === MsgEnum.TEXT &&
    !isLocalMessage.value &&
    !props.message.message.burnAfterRead &&
    !isDecryptionFailure.value
)

/** 编辑成功后同步本地正文，避免等待下一次同步才刷新气泡 */
const handleEditSaved = (_newEventId: string, newContent: string) => {
  const body = props.message?.message?.body
  if (body && typeof body === 'object') {
    body.content = newContent
  }
  editingMessageId.value = ''
}

const handleDeleteLocalAction = (item: MessageType) => {
  deleteLocalMessage(item, (msgId) => chatStore.deleteMsg(msgId))
  showFeedback(t('message.delete_success'), 'success')
}

const isThreadReply = computed(() => {
  const msg = props.message?.message
  if (!msg) return false
  // 注意：不能解构类方法（const { isBodyInThread } = matrixThreadService）后裸调，
  // 否则会丢失 this 绑定，this.state 为 undefined 抛错（2026-08-17 聊天界面卡死根因）。
  return matrixThreadService.isBodyInThread(msg.body)
})

const handleOpenThread = (eventId: string) => {
  if (isMobileRef.value) {
    const roomId = props.message?.message?.roomId || globalStore.currentSessionRoomId
    router.push(`/mobile/chatRoom/thread/${roomId}/${eventId}`)
  } else {
    useMitt.emit(MittEnum.OPEN_THREAD, { eventId, roomId: props.message?.message?.roomId })
  }
}

defineExpose({ isThreadReply, handleOpenThread })

// 移动端/桌面端位置与 beacon 渲染组件选择收拢到单一 computed（平台常量，运行时不变），
// 与上方 ThreadIndicator 的移动端覆盖模式一致，避免在 componentMap 里散落平台内联分支。
const LocationComponent = computed(() => (isMobileRef.value ? LocationMobile : Location))
const BeaconComponent = computed(() => (isMobileRef.value ? BeaconMobile : Beacon))

const componentMap = computed<Partial<Record<MsgEnum, Component>>>(() => ({
  [MsgEnum.TEXT]: Text,
  [MsgEnum.IMAGE]: Image,
  [MsgEnum.EMOJI]: Emoji,
  [MsgEnum.VIDEO]: Video,
  [MsgEnum.VOICE]: Voice,
  [MsgEnum.FILE]: File,
  [MsgEnum.NOTICE]: Announcement,
  [MsgEnum.VIDEO_CALL]: VideoCall,
  [MsgEnum.AUDIO_CALL]: AudioCall,
  [MsgEnum.SYSTEM]: SystemMessage,
  [MsgEnum.RECALL]: RecallMessage,
  [MsgEnum.BOT]: BotMessage,
  [MsgEnum.MERGE]: MergeMessage,
  [MsgEnum.LOCATION]: LocationComponent.value,
  [MsgEnum.BEACON]: BeaconComponent.value,
  [MsgEnum.LINK_PREVIEW]: LinkPreview
}))

const isSpecialMsgType = (type: number): boolean => {
  return (
    type === MsgEnum.IMAGE ||
    type === MsgEnum.EMOJI ||
    type === MsgEnum.NOTICE ||
    type === MsgEnum.VIDEO ||
    type === MsgEnum.FILE ||
    type === MsgEnum.MERGE ||
    type === MsgEnum.LOCATION
  )
}

const hasBubble = (type: MsgEnum) => {
  return !(type === MsgEnum.RECALL || type === MsgEnum.SYSTEM || type === MsgEnum.BOT)
}

useMitt.on(`${MittEnum.INFO_POPOVER}-Main`, (event: { uid: string }) => {
  const messageId = event.uid
  selectKey.value = messageId
  const popover = infoPopoverRefs[messageId]
  if (popover) {
    popover.setShow(true)
  }
})
</script>
<style scoped lang="scss">
@use '@/styles/scss/render-message';
</style>
