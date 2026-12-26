<template>
  <div
    v-if="notices.length > 0"
    class="pointer-events-none fixed left-12px right-12px z-[900] flex flex-col gap-8px"
    :style="{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)' }"
    role="status"
    aria-live="polite">
    <button
      v-for="notice in notices"
      :key="notice.id"
      type="button"
      data-testid="mobile-in-app-notice"
      class="pointer-events-auto flex w-full items-start gap-10px rounded-12px border border-[--tjg-border-default] bg-[--tjg-surface-raised] p-10px text-left shadow-[var(--tjg-shadow-dropdown)]"
      @click="handleOpen(notice)">
      <span
        class="mt-2px h-8px w-8px flex-shrink-0 rounded-full"
        :class="notice.mention ? 'bg-[--tjg-color-danger-500]' : 'bg-[--tjg-color-primary-500]'"
        aria-hidden="true" />
      <span class="min-w-0 flex-1">
        <span
          class="flex items-center gap-6px text-[length:var(--tjg-font-size-sm)] font-medium text-[--tjg-text-primary]">
          <span class="truncate">{{ notice.senderName || t('message.notify.new_messages') }}</span>
          <span v-if="notice.roomName" class="truncate text-[--tjg-text-tertiary]">· {{ notice.roomName }}</span>
          <span
            v-if="notice.mention"
            class="flex-shrink-0 rounded-4px bg-[--tjg-color-danger-100] px-4px text-[length:var(--tjg-font-size-xs)] text-[--tjg-color-danger-600]">
            {{ t('message.notify.in_app_mention') }}
          </span>
        </span>
        <span class="mt-2px block truncate text-[length:var(--tjg-font-size-xs)] text-[--tjg-text-secondary]">
          {{ notice.preview || t('message.notify.new_messages') }}
        </span>
      </span>
      <span class="flex-shrink-0 text-[length:var(--tjg-font-size-xs)] text-[--tjg-color-primary-600]">
        {{ t('message.notify.in_app_view') }}
      </span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { openMsgSessionByRoomId } from '@/composables/chat/openMsgSession'
import { type InAppMessageNotice, useInAppMessageNoticeStore } from '@/stores/domains/chat/inAppMessageNotice'

const { t } = useI18n()
const noticeStore = useInAppMessageNoticeStore()
const { notices } = storeToRefs(noticeStore)

const handleOpen = (notice: InAppMessageNotice) => {
  noticeStore.dismiss(notice.id)
  void openMsgSessionByRoomId(notice.roomId)
}
</script>
