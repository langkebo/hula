<template>
  <!-- 会话准备中 -->
  <div
    v-if="isSingleChat && isSessionTargetPending"
    :style="{ height: `${footerHeight}px` }"
    class="absolute inset-0 z-997 backdrop-blur-md cursor-default flex-center select-none pointer-events-auto bg-[--tjg-surface-overlay]">
    <n-flex align="center" justify="center" class="pb-60px">
      <span class="text-(14px [--tjg-text-tertiary])">{{ t('editor.preparing_session') }}</span>
    </n-flex>
  </div>
  <!-- 非好友 -->
  <div
    v-else-if="isSingleChat && !isFriend"
    :style="{ height: `${footerHeight}px` }"
    class="absolute inset-0 z-997 backdrop-blur-md cursor-default flex-center select-none pointer-events-auto bg-[--tjg-surface-overlay]">
    <n-flex align="center" justify="center" class="pb-60px">
      <svg class="size-24px color-[--tjg-color-danger-500]" aria-hidden="true">
        <use href="#cloudError"></use>
      </svg>
      <span class="text-(14px [--tjg-text-tertiary])">{{ t('editor.relation.not_friends') }}</span>
    </n-flex>
  </div>
  <!-- 只读房间 -->
  <div
    v-else-if="isRoomReadonly"
    :style="{ height: `${footerHeight}px` }"
    class="absolute inset-0 z-997 backdrop-blur-md cursor-default flex-center select-none pointer-events-auto bg-[--tjg-surface-overlay]">
    <n-flex align="center" justify="center" class="pb-60px">
      <svg class="size-24px" aria-hidden="true">
        <use href="#lock"></use>
      </svg>
      <span class="text-(14px [--tjg-text-tertiary])">
        {{ isInvited ? t('editor.room_invite_prompt') : t('editor.room_readonly') }}
      </span>
      <div v-if="isInvited" class="room-invite-actions" data-testid="room-invite-actions">
        <button
          type="button"
          class="room-invite-btn room-invite-btn--primary"
          data-testid="room-invite-accept"
          :disabled="invitePending"
          @click="emit('accept-invite')">
          {{ t('editor.room_invite_accept') }}
        </button>
        <button
          type="button"
          class="room-invite-btn"
          data-testid="room-invite-reject"
          :disabled="invitePending"
          @click="emit('reject-invite')">
          {{ t('editor.room_invite_reject') }}
        </button>
      </div>
    </n-flex>
  </div>
</template>

<script setup lang="ts">
import { useTypedI18n } from '@/plugins/i18n'

withDefaults(
  defineProps<{
    isSingleChat: boolean
    isSessionTargetPending: boolean
    isFriend: boolean
    isInvited?: boolean
    isRoomReadonly: boolean
    invitePending?: boolean
    footerHeight: number
  }>(),
  {
    isInvited: false,
    invitePending: false
  }
)

const emit = defineEmits<{
  'accept-invite': []
  'reject-invite': []
}>()

const { t } = useTypedI18n()
</script>

<style scoped>
.room-invite-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.room-invite-btn {
  min-height: 36px;
  padding: 0 20px;
  border: 1px solid var(--tjg-border-default);
  border-radius: var(--tjg-radius-full);
  background: var(--tjg-surface-panel);
  color: var(--tjg-text-primary);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: opacity var(--tjg-motion-duration-fast) var(--tjg-motion-ease-standard);
}

.room-invite-btn--primary {
  border-color: transparent;
  background: var(--tjg-color-primary-500);
  color: var(--tjg-surface-panel);
}

.room-invite-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .room-invite-btn {
    transition: none;
  }
}
</style>
