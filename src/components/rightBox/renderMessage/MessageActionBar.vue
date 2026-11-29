<template>
  <Transition name="action-bar-fade">
    <div v-if="visible" class="message-action-bar" :class="isMe ? 'action-bar--left' : 'action-bar--right'" @click.stop>
      <n-tooltip v-for="action in visibleActions" :key="action.key" trigger="hover" placement="top">
        <template #trigger>
          <button
            type="button"
            class="action-btn"
            :class="{ 'action-btn--danger': action.key === 'delete' }"
            :aria-label="action.label"
            @click="action.handler">
            <svg class="action-icon" aria-hidden="true">
              <use :href="`#${action.icon}`"></use>
            </svg>
          </button>
        </template>
        <span>{{ action.label }}</span>
      </n-tooltip>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { MsgEnum } from '@/enums'

interface ActionItem {
  key: string
  label: string
  icon: string
  visible: boolean
  handler: () => void
}

const props = defineProps<{
  visible: boolean
  isMe: boolean
  messageType: MsgEnum
  /** 具备管理权限时可操作他人消息；普通用户仅能操作本人消息 */
  canModerate?: boolean
  /** 本地/发送失败的消息只能本地删除，已发送消息走服务端撤回 */
  isLocal?: boolean
  /** 本人已发送的文本消息才可编辑；由宿主按消息类型与状态判定 */
  canEdit?: boolean
}>()

const emit = defineEmits<{
  (e: 'react'): void
  (e: 'reply'): void
  (e: 'forward'): void
  (e: 'copy'): void
  (e: 'edit'): void
  (e: 'recall'): void
  (e: 'delete'): void
}>()

const { t } = useI18n()

/** 已撤回 / 系统 / 未知消息不提供任何交互动作 */
const isInteractable = computed(
  () =>
    props.messageType !== MsgEnum.RECALL &&
    props.messageType !== MsgEnum.SYSTEM &&
    props.messageType !== MsgEnum.UNKNOWN
)

/** 撤回/删除仅对本人消息（或有管理权限者）开放，且消息未撤回 */
const canActOnMessage = computed(() => isInteractable.value && (props.isMe || props.canModerate === true))

const actions = computed<ActionItem[]>(() => [
  {
    key: 'react',
    label: t('message.action.react'),
    icon: 'smiling-face',
    visible: isInteractable.value,
    handler: () => emit('react')
  },
  {
    key: 'reply',
    label: t('message.action.reply'),
    icon: 'reply',
    visible: isInteractable.value,
    handler: () => emit('reply')
  },
  {
    key: 'forward',
    label: t('message.action.forward'),
    icon: 'forward',
    visible: isInteractable.value && isForwardable(props.messageType),
    handler: () => emit('forward')
  },
  {
    key: 'copy',
    label: t('common.copy'),
    icon: 'copy',
    visible: isInteractable.value && isCopyable(props.messageType),
    handler: () => emit('copy')
  },
  {
    key: 'edit',
    label: t('message.action.edit'),
    icon: 'edit',
    visible: props.canEdit === true,
    handler: () => emit('edit')
  },
  {
    key: props.isLocal ? 'delete' : 'recall',
    label: props.isLocal ? t('common.delete') : t('message.action.recall'),
    // 已发送消息撤回沿用菜单里的 corner-down-left；本地消息删除使用 delete 符号
    icon: props.isLocal ? 'delete' : 'corner-down-left',
    visible: canActOnMessage.value,
    handler: () => {
      if (props.isLocal) {
        emit('delete')
        return
      }
      emit('recall')
    }
  }
])

const visibleActions = computed(() => actions.value.filter((a) => a.visible))
</script>

<script lang="ts">
const FORWARDABLE_TYPES = new Set([1, 2, 3, 4, 5, 7, 11]) // text, image, emoji, video, voice, file, link_preview
const COPYABLE_TYPES = new Set([1, 7]) // text, emoji

function isForwardable(type: number): boolean {
  return FORWARDABLE_TYPES.has(type)
}

function isCopyable(type: number): boolean {
  return COPYABLE_TYPES.has(type)
}
</script>

<style scoped>
.message-action-bar {
  position: absolute;
  top: -4px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 8px;
  background: var(--tjg-surface-elevated, var(--tjg-surface-elevated));
  box-shadow: var(--tjg-shadow-floating-menu);
  border: 1px solid var(--tjg-border-contrast, rgba(255, 255, 255, 0.06));
  z-index: 10;
  opacity: 0;
  transform: translateY(4px);
  transition:
    opacity 150ms var(--tjg-motion-ease-enter),
    transform 150ms var(--tjg-motion-ease-enter);
}

.message-action-bar.action-bar--left {
  left: -4px;
  transform: translate(-100%, 4px);
}

.message-action-bar.action-bar--right {
  right: -4px;
  transform: translate(100%, 4px);
}

/* 操作条常驻 DOM（键盘/读屏可达），仅在父消息行 hover 或内部获得焦点时显形 */
.msg-row:hover .message-action-bar,
.msg-row:focus-within .message-action-bar {
  opacity: 1;
}

.msg-row:hover .message-action-bar.action-bar--left,
.msg-row:focus-within .message-action-bar.action-bar--left {
  transform: translate(-100%, 0);
}

.msg-row:hover .message-action-bar.action-bar--right,
.msg-row:focus-within .message-action-bar.action-bar--right {
  transform: translate(100%, 0);
}

.message-action-bar.action-bar--left.action-bar-fade-enter-active,
.message-action-bar.action-bar--right.action-bar-fade-enter-active {
  opacity: 1;
}

.message-action-bar.action-bar--left.action-bar-fade-enter-to {
  transform: translate(-100%, 0);
}

.message-action-bar.action-bar--right.action-bar-fade-enter-to {
  transform: translate(100%, 0);
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tjg-text-secondary);
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.action-btn:hover {
  background: var(--tjg-surface-list-hover);
  color: var(--tjg-text-primary);
}

.action-btn--danger:hover {
  background: var(--tjg-color-danger-100);
  color: var(--tjg-color-danger-500);
}

.action-btn:focus-visible {
  outline: 2px solid var(--tjg-color-primary-500);
  outline-offset: -2px;
}

.action-icon {
  width: 18px;
  height: 18px;
}

.action-bar-fade-enter-active {
  opacity: 1;
}

.action-bar-fade-leave-active {
  transition:
    opacity 100ms ease,
    transform 100ms ease;
}

.action-bar-fade-leave-to {
  opacity: 0;
  transform: translateY(4px);
}

.action-bar--left.action-bar-fade-leave-to {
  transform: translate(-100%, 4px);
}

.action-bar--right.action-bar-fade-leave-to {
  transform: translate(100%, 4px);
}
</style>
