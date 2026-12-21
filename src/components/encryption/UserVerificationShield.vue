<template>
  <span class="user-verification-shield" :class="state" role="img" :aria-label="label" :title="tooltip">
    <svg
      v-if="state === 'verified'"
      class="shield-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true">
      <path d="M12 2.5 19 5.5v5.2c0 4.6-3 8.1-7 10.3-4-2.2-7-5.7-7-10.3V5.5L12 2.5Z" />
      <path d="m8.8 11.8 2.2 2.2 4.2-4.4" />
    </svg>
    <svg
      v-else-if="state === 'needs-approval'"
      class="shield-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true">
      <path d="M12 2.5 19 5.5v5.2c0 4.6-3 8.1-7 10.3-4-2.2-7-5.7-7-10.3V5.5L12 2.5Z" />
      <path d="M12 8.2v4.4" />
      <path d="M12 15.6h.01" />
    </svg>
    <svg
      v-else-if="state === 'unverified'"
      class="shield-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true">
      <path d="M12 2.5 19 5.5v5.2c0 4.6-3 8.1-7 10.3-4-2.2-7-5.7-7-10.3V5.5L12 2.5Z" />
      <path d="M9.7 9.8a2.4 2.4 0 1 1 3.5 2.1c-.7.4-1.2 1-1.2 1.8" />
      <path d="M12 15.9h.01" />
    </svg>
    <svg
      v-else
      class="shield-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true">
      <path d="M12 2.5 19 5.5v5.2c0 4.6-3 8.1-7 10.3-4-2.2-7-5.7-7-10.3V5.5L12 2.5Z" opacity="0.55" />
      <path d="m6 6 12 12" />
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useUserVerification } from '@/composables/encryption/useUserVerification'

const props = defineProps<{
  userId: string
}>()

const { t } = useI18n()
const { state } = useUserVerification(toRef(props, 'userId'))

const i18nKey = computed(() => state.value.replace('-', '_'))

const label = computed(() => t(`home.chat_header.user_verification.${i18nKey.value}`))
const tooltip = computed(() => t(`home.chat_header.user_verification.${i18nKey.value}_tooltip`))
</script>

<style scoped lang="scss">
.user-verification-shield {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: help;

  &.verified {
    color: var(--tjg-status-encryption-verified);
  }

  &.unverified {
    color: var(--tjg-status-encryption-unverified);
  }

  &.needs-approval {
    color: var(--tjg-status-encryption-risk);
  }

  &.unavailable {
    color: var(--tjg-text-tertiary);
  }
}

.shield-icon {
  width: 16px;
  height: 16px;
  display: block;
}
</style>
