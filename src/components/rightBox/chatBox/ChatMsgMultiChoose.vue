<template>
  <div
    v-if="chatStore.isMsgMultiChoose && chatStore.msgMultiChooseMode !== 'forward' && !showModal"
    class="relative flex-center gap-22px h-full">
    <!-- 功能模块 -->
    <div class="flex items-start gap-14px">
      <div class="flex flex-col items-center gap-14px w-64px" v-for="opt in toolOptions">
        <n-button
          :disabled="opt.disabled ?? false"
          secondary
          circle
          :aria-label="opt.text"
          @click="opt.click"
          class="size-46px mx-auto">
          <template #icon>
            <svg class="size-22px" aria-hidden="true">
              <use :href="opt.icon"></use>
            </svg>
          </template>
        </n-button>
        <p class="text-(12px [--tjg-text-primary]) text-center w-full whitespace-normal break-words leading-tight">
          {{ opt.text }}
        </p>
      </div>
    </div>
  </div>

  <n-modal v-model:show="showModal" class="w-70% rounded-8px" role="dialog" aria-modal="true">
    <div class="bg-[--tjg-surface-panel] h-full p-6px box-border flex flex-col">
      <MacCloseButton v-if="isMac()" class="z-999 absolute left-6px" @click="showModal = false" />

      <svg
        v-if="isWindows()"
        @click="showModal = false"
        v-clickable="t('common.close')"
        class="size-12px ml-a cursor-pointer select-none">
        <use href="#close"></use>
      </svg>
      <div class="pt-8px flex flex-col select-none">
        <div class="flex flex-row">
          <!-- 搜索会话 -->
          <div class="flex-1 h-64vh bg-[--tjg-surface-search] rounded-8px px-12px mt-6px flex flex-col">
            <n-input
              id="search"
              v-model:value="searchText"
              class="rounded-[var(--tjg-radius-md)] mt-8px border-(solid 1px [--tjg-border-default]) w-full relative text-[length:var(--tjg-font-size-sm)]"
              :maxlength="20"
              :placeholder="t('message.multi_choose.search_placeholder')"
              clearable
              size="small">
              <template #prefix>
                <svg class="w-12px h-12px" aria-hidden="true">
                  <use href="#search"></use>
                </svg>
              </template>
            </n-input>

            <n-scrollbar class="flex-1">
              <template v-for="session in filteredSessionList" :key="session.roomId">
                <n-flex
                  align="center"
                  :size="8"
                  class="text-[length:var(--tjg-font-size-sm)] text-[--tjg-text-primary] py-8px px-4px">
                  <n-checkbox
                    :checked="session.isCheck"
                    @update:checked="(checked: boolean) => handleSessionCheckChange(session.roomId, checked)"
                    @click.stop />
                  <n-avatar class="rounded-8px" :size="30" :src="AvatarUtils.getAvatarUrl(session.avatar)" />
                  <p>{{ session.remark ? session.remark : session.name }}</p>
                  <p class="text-(12px --tjg-text-tertiary)" v-if="session.type === RoomTypeEnum.GROUP">
                    ({{ groupStore.getGroupDetailByRoomId(session.roomId)?.memberNum }})
                  </p>
                </n-flex>
              </template>
            </n-scrollbar>
          </div>
          <!-- 已选择会话 -->
          <div class="flex-1 min-w-0 h-64vh px-12px pt-4px flex flex-col">
            <p class="text-(12px --tjg-text-tertiary) pb-10px">
              {{
                t(
                  forwardMode === 'merge'
                    ? 'message.multi_choose.merge_forward_preview'
                    : 'message.multi_choose.send_to_separately'
                )
              }}
            </p>
            <n-scrollbar class="flex-1">
              <template v-for="session in selectedSessions" :key="session.roomId">
                <n-flex align="center" class="p-8px">
                  <n-avatar class="rounded-8px" :size="30" :src="AvatarUtils.getAvatarUrl(session.avatar)" />
                  <p class="text-(12px [--tjg-text-primary])">{{ session.remark ? session.remark : session.name }}</p>
                  <n-button
                    quaternary
                    circle
                    size="small"
                    class="ml-auto"
                    :aria-label="t('common.remove')"
                    @click="handleRemoveSession(session.roomId)">
                    <template #icon>
                      <n-icon size="14">
                        <svg class="w-14px h-14px" aria-hidden="true">
                          <use href="#close"></use>
                        </svg>
                      </n-icon>
                    </template>
                  </n-button>
                </n-flex>
              </template>
            </n-scrollbar>

            <span class="w-full h-1px bg-[--tjg-border-default] my-8px"></span>

            <div class="flex-1 flex flex-col justify-between">
              <div class="flex-1 flex-col-center gap-12px">
                <template v-if="isCustomImageTask">
                  <div v-clickable class="custom-task-card" @click="handlePreviewCustomImage">
                    <div class="image-wrapper">
                      <img :src="customForwardTask?.previewUrl" alt="custom-forward" />
                    </div>
                  </div>
                </template>
                <ChatMultiMsg v-else :content-list="msgContents" :msg-ids="msgIds" />
              </div>
              <div class="w-full flex justify-between mt-12px pt-12px border-t-(1px solid [--tjg-border-default])">
                <n-button secondary class="w-100px h-30px" @click="showModal = false">
                  {{ t('message.multi_choose.cancel_button') }}
                </n-button>
                <n-button secondary type="primary" class="w-100px h-30px" @click="sendMsg">
                  {{ t('message.multi_choose.send_button') }}
                </n-button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </n-modal>

  <n-modal v-model:show="showDeleteConfirm" class="w-350px border-rd-8px" role="dialog" aria-modal="true">
    <div class="bg-[--tjg-surface-panel] w-360px h-full p-6px box-border flex flex-col">
      <MacCloseButton v-if="isMac()" class="z-999 absolute left-6px" @click="showDeleteConfirm = false" />

      <svg
        v-if="isWindows()"
        @click="showDeleteConfirm = false"
        v-clickable="t('common.close')"
        class="w-12px h-12px ml-a cursor-pointer select-none">
        <use href="#close"></use>
      </svg>
      <div class="flex flex-col gap-30px p-[22px_10px_10px_22px] select-none">
        <span class="text-[length:var(--tjg-font-size-base)] leading-normal">{{ deleteConfirmText }}</span>

        <n-flex justify="end">
          <n-button class="w-78px" secondary @click="showDeleteConfirm = false">
            {{ t('message.multi_choose.cancel_button') }}
          </n-button>
          <n-button class="w-78px" type="primary" :loading="isDeleting" @click="handleBatchDelete">
            {{ t('message.multi_choose.delete_action') }}
          </n-button>
        </n-flex>
      </div>
    </div>
  </n-modal>
</template>

<script setup lang="ts">
import { save } from '@tauri-apps/plugin-dialog'
import { writeTextFile } from '@tauri-apps/plugin-fs'
import dayjs from 'dayjs'
import { useI18n } from 'vue-i18n'
import { ErrorType } from '@/common/exception'
import MacCloseButton from '@/components/common/MacCloseButton.vue'
import { useCustomForwardTask } from '@/composables/chat/useCustomForwardTask'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useClipboard } from '@/composables/common/useClipboard'
import { useImageViewer } from '@/composables/common/useImageViewer'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum, MsgEnum, RoomTypeEnum, TauriCommand } from '@/enums'
import { matrixForwardService } from '@/services/matrix/messaging/MatrixForwardService'
import { matrixMessageService } from '@/services/matrix/messaging/MatrixMessageService'
import { useChatStore } from '@/stores/domains/chat/chat'
import type { MessageBody, MessageType } from '@/stores/domains/chat/chat/types'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useGlobalStore } from '@/stores/domains/widget/global'
import type { MsgId } from '@/typings/global'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { createLogger } from '@/utils/Logger'
import { isMessageMultiSelectEnabled } from '@/utils/MessageSelect'
import { isMac, isWindows } from '@/utils/PlatformConstants'
import { invokeWithErrorHandler } from '@/utils/TauriInvokeHandler'
import ChatMultiMsg from './ChatMultiMsg.vue'

const logger = createLogger('ChatMsgMultiChoose')
// 注意：不能解构类方法后裸调，否则丢失 this 绑定（与 renderMessage 的 isBodyInThread 同类 bug）。

const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const { write: writeClipboard } = useClipboard()
const chatStore = useChatStore()
const groupStore = useGroupStore()
const globalStore = useGlobalStore()
const showModal = ref(false)
const showDeleteConfirm = ref(false)
const searchText = ref('')
const isDeleting = ref(false)
const isForwarding = ref(false)
const selectedSessions = computed(() => chatStore.sessionList.filter((session) => session.isCheck === true))
const selectedMsgs = computed(() => {
  void chatStore.msgCheckRevision
  return chatStore.chatMessageList.filter(
    (msg) => msg.isCheck === true && isMessageMultiSelectEnabled(msg.message.type)
  )
})

const getMessagePreview = (msg: MessageType) => {
  const senderUid = msg.fromUser?.uid ?? ''
  const userInfo = senderUid ? groupStore.getUserInfo(senderUid) : undefined
  const nickname = userInfo?.myName || msg.fromUser?.username || ''
  const body = (msg.message.body || {}) as MessageBody
  const preview =
    body.content ||
    body.fileName ||
    (body.name as string) ||
    (body.title as string) ||
    body.url ||
    t('message.multi_choose.non_text_message')
  return nickname ? `${nickname}: ${preview}` : preview
}

const msgContents = computed(() => selectedMsgs.value.map((msg) => getMessagePreview(msg)))

const msgIds = computed((): MsgId[] => {
  return selectedMsgs.value.map((msg) => {
    return {
      msgId: msg.message.id,
      fromUid: msg.fromUser?.uid ?? ''
    }
  })
})

const filteredSessionList = computed(() => {
  const searchValue = searchText.value.trim().toLowerCase()
  if (!searchValue) {
    return chatStore.sessionList
  }
  return chatStore.sessionList.filter((session) => {
    const displayName = (session.remark || session.name).toLowerCase()
    return displayName.includes(searchValue)
  })
})

const deleteConfirmText = computed(() => {
  const count = selectedMsgs.value.length
  if (!count) {
    return t('message.multi_choose.select_delete_prompt')
  }
  return t('message.multi_choose.delete_confirm', { count })
})

const handleDeleteClick = () => {
  if (selectedMsgs.value.length === 0) {
    showFeedback(t('message.multi_choose.select_delete_prompt'), 'warning')
    return
  }
  showDeleteConfirm.value = true
}

// 原型对齐项 #9：批量栏「复制」——拼接选中消息文本写入剪贴板
const handleCopy = async () => {
  if (msgContents.value.length === 0) {
    showFeedback(t('message.multi_choose.select_copy_prompt'), 'warning')
    return
  }
  const text = msgContents.value.join('\n')
  try {
    await writeClipboard(text)
    showFeedback(t('message.multi_choose.copy_success'), 'success')
    chatStore.clearMsgCheck()
    chatStore.resetSessionSelection()
    chatStore.setMsgMultiChoose(false)
  } catch (error) {
    logger.error('Failed to batch copy messages:', error)
    showFeedback(t('message.multi_choose.copy_failed'), 'error')
  }
}

const getSenderName = (msg: MessageType) => {
  const senderUid = msg.fromUser?.uid ?? ''
  const userInfo = senderUid ? groupStore.getUserInfo(senderUid) : undefined
  return userInfo?.myName || msg.fromUser?.username || ''
}

const getMessageText = (msg: MessageType) => {
  const body = (msg.message.body || {}) as MessageBody
  return (
    body.content ||
    body.fileName ||
    (body.name as string) ||
    (body.title as string) ||
    body.url ||
    t('message.multi_choose.non_text_message')
  )
}

const formatMessagesForExport = (messages: MessageType[], format: 'md' | 'txt') => {
  return messages
    .map((msg) => {
      const sender = getSenderName(msg)
      const timestamp = dayjs(msg.message.sendTime).format('YYYY-MM-DD HH:mm:ss')
      const content = getMessageText(msg)
      if (format === 'md') {
        return `## ${sender}\n${timestamp}\n\n${content}\n\n---\n`
      }
      return `[${timestamp}] ${sender}: ${content}\n`
    })
    .join('')
}

const handleSaveToPc = async () => {
  if (selectedMsgs.value.length === 0) {
    showFeedback(t('message.multi_choose.select_messages_first'), 'warning')
    return
  }
  try {
    const filePath = await save({
      defaultPath: `messages-${Date.now()}.md`,
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] }
      ]
    })
    if (!filePath) return
    const ext = filePath.endsWith('.txt') ? 'txt' : 'md'
    const content = formatMessagesForExport(selectedMsgs.value, ext)
    await writeTextFile(filePath, content)
    showFeedback(t('message.multi_choose.save_success'), 'success')
  } catch (error) {
    logger.error('Failed to save messages to computer:', error)
    showFeedback(t('message.multi_choose.save_failed'), 'error')
  }
}

const handleBatchDelete = async () => {
  if (isDeleting.value || selectedMsgs.value.length === 0) return
  const roomId = globalStore.currentSessionRoomId
  if (!roomId) {
    showFeedback(t('message.multi_choose.room_missing'), 'error')
    showDeleteConfirm.value = false
    return
  }

  isDeleting.value = true
  const ids = selectedMsgs.value.map((msg) => msg.message.id)

  try {
    await Promise.all(
      ids.map((messageId) =>
        invokeWithErrorHandler(
          TauriCommand.DELETE_MESSAGE,
          {
            messageId,
            roomId
          },
          {
            customErrorMessage: t('message.multi_choose.delete_failed_short'),
            errorType: ErrorType.Client
          }
        )
      )
    )
    ids.forEach((id) => chatStore.deleteMsg(id))
    showFeedback(t('message.multi_choose.delete_success'), 'success')
    chatStore.clearMsgCheck()
    chatStore.resetSessionSelection()
    chatStore.setMsgMultiChoose(false)
    useMitt.emit(MittEnum.UPDATE_SESSION_LAST_MSG, { roomId })
    showDeleteConfirm.value = false
  } catch (error) {
    logger.error('Failed to batch delete messages:', error)
    showFeedback(t('message.multi_choose.delete_failed_retry'), 'error')
  } finally {
    isDeleting.value = false
  }
}

const { clearCustomForwardTask, resetMultiChooseState, buildCustomTaskImageBody } = useCustomForwardTask()
const { openImageViewer } = useImageViewer()
const customForwardTask = computed(() => chatStore.customForwardTask)
const isCustomImageTask = computed(
  () => customForwardTask.value?.type === MsgEnum.IMAGE && Boolean(customForwardTask.value?.previewUrl)
)

/** 多选转发模式：逐条转发（single）或合并为一条聊天记录（merge） */
const forwardMode = ref<'single' | 'merge'>('single')

const forwardMessages = async (roomIds: string[], sourceRoomId: string, messageIds: string[]) => {
  const results =
    forwardMode.value === 'merge'
      ? await matrixForwardService.forwardMergedMessages(sourceRoomId, messageIds, roomIds)
      : await matrixForwardService.forwardRoomMessages(sourceRoomId, messageIds, roomIds)
  const hasSuccess = results.some((result) => result.success)
  if (!hasSuccess) {
    // D-21：透出服务层具体失败原因（如加密消息禁止转发到未加密房间）
    const reason = results.find((result) => !result.success && result.error)?.error
    throw new Error(reason || t('message.multi_choose.forward_failed'))
  }
}

const toolOptions = computed(() => [
  {
    text: t('message.multi_choose.single_forward'),
    icon: '#share-three',
    disabled: selectedMsgs.value.length === 0,
    click: () => {
      forwardMode.value = 'single'
      chatStore.resetSessionSelection()
      showModal.value = true
    }
  },
  {
    text: t('message.multi_choose.merge_forward'),
    icon: '#share',
    disabled: selectedMsgs.value.length === 0,
    click: () => {
      forwardMode.value = 'merge'
      chatStore.resetSessionSelection()
      showModal.value = true
    }
  },
  {
    text: t('message.multi_choose.save_to_pc'),
    icon: '#collect-laptop',
    disabled: selectedMsgs.value.length === 0,
    click: handleSaveToPc
  },
  {
    text: t('message.multi_choose.copy_action'),
    icon: '#copy',
    disabled: selectedMsgs.value.length === 0,
    click: handleCopy
  },
  {
    text: t('message.multi_choose.delete_action'),
    icon: '#delete',
    disabled: selectedMsgs.value.length === 0,
    click: handleDeleteClick
  },
  {
    text: t('message.multi_choose.exit_multi_select'),
    icon: '#close',
    click: () => {
      chatStore.clearMsgCheck()
      chatStore.resetSessionSelection()
      chatStore.setMsgMultiChoose(false)
    }
  }
])

watch(showModal, (visible, previous) => {
  if (!visible && previous) {
    clearCustomForwardTask()
    if (chatStore.msgMultiChooseMode === 'forward') {
      chatStore.setMsgMultiChoose(false)
    }
    chatStore.resetSessionSelection()
    if (!chatStore.isMsgMultiChoose) {
      chatStore.clearMsgCheck()
    }
  }
})

// sessionList 是 shallowRef，直接改 session.isCheck 不会触发 selectedSessions 重算
// （勾选视觉生效但发送时仍提示「请选择会话」），必须走 store 的 updateSession 触发失效。
const handleSessionCheckChange = (roomId: string, checked: boolean) => {
  chatStore.updateSession(roomId, { isCheck: checked })
}

const handleRemoveSession = (roomId: string) => {
  chatStore.updateSession(roomId, { isCheck: false })
}

const handlePreviewCustomImage = () => {
  const task = customForwardTask.value
  if (!task?.previewUrl) return
  openImageViewer(task.previewUrl, [MsgEnum.IMAGE], [task.previewUrl])
}

const sendCustomForwardTask = async (roomIds: string[]) => {
  const task = chatStore.customForwardTask
  if (!task) return
  const messageBody = await buildCustomTaskImageBody()

  for (const roomId of roomIds) {
    await matrixMessageService.sendStructuredMessage({
      roomId,
      msgType: MsgEnum.IMAGE,
      body: {
        ...messageBody,
        reply: undefined,
        replyMsgId: undefined
      }
    })
    chatStore.updateSessionLastActiveTime(roomId)
  }
}

const sendMsg = async () => {
  if (isForwarding.value) return
  const selectedRoomIds = selectedSessions.value.map((item) => item.roomId)
  if (!selectedRoomIds.length) {
    showFeedback(t('message.multi_choose.select_session_hint'), 'warning')
    return
  }

  const hasCustomTask = Boolean(chatStore.customForwardTask)

  try {
    isForwarding.value = true
    if (hasCustomTask) {
      await sendCustomForwardTask(selectedRoomIds)
    } else {
      const sourceRoomId = selectedMsgs.value[0]?.message.roomId || globalStore.currentSessionRoomId
      if (!sourceRoomId) {
        throw new Error('Source room is missing')
      }

      const selectedMsgIds = selectedMsgs.value.map((msg) => msg.message.id)
      await forwardMessages(selectedRoomIds, sourceRoomId, selectedMsgIds)
    }
    showFeedback(t('message.multi_choose.forward_success'), 'success')
  } catch (error) {
    logger.error('Failed to forward messages', error)
    const reason = error instanceof Error && error.message ? error.message : ''
    showFeedback(reason || t('message.multi_choose.forward_failed'), 'error')
  } finally {
    isForwarding.value = false
    cleanupSelectionState()
  }
}

useMitt.on(MittEnum.MSG_MULTI_CHOOSE, (payload?: { action?: string }) => {
  if (!payload) return
  if (payload.action === 'open-forward') {
    chatStore.resetSessionSelection()
    showModal.value = true
  }
})

const cleanupSelectionState = () => {
  clearCustomForwardTask()
  showModal.value = false
  resetMultiChooseState()
}

watch(
  () => [chatStore.isMsgMultiChoose, chatStore.msgMultiChooseMode] as const,
  ([isMulti, mode]) => {
    if (isMulti && mode === 'forward' && !showModal.value) {
      showModal.value = true
    }
  },
  { immediate: true }
)

watch(
  () => globalStore.currentSessionRoomId,
  (roomId) => {
    if (roomId === '1' && chatStore.isMsgMultiChoose && chatStore.msgMultiChooseMode === 'forward') {
      cleanupSelectionState()
    }
  }
)
</script>
<style scoped>
/**! 修改naive-ui复选框的样式 */
:deep(.n-checkbox .n-checkbox-box) {
  border-radius: 50%;
  width: 16px;
  height: 16px;
}

.custom-task-card {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 126px;
  min-height: 168px;
  padding: 12px;
  border: 1px solid var(--tjg-border-default);
  border-radius: var(--tjg-radius-surface);
  background-color: var(--tjg-surface-panel);
  cursor: pointer;
}

.custom-task-card .image-wrapper {
  width: 100%;
  height: 100%;
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  justify-content: center;
  align-items: center;
  background-color: var(--tjg-surface-panel-muted);
}

.custom-task-card img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
</style>
