<template>
  <div v-if="requests.length" class="pending-verifications">
    <div class="pending-title">{{ t('setting.encryption.pending_verifications_label') }}</div>
    <div v-for="request in requests" :key="request.transactionId" class="pending-item">
      <div>
        <div class="pending-device">{{ request.deviceId }}</div>
        <div class="pending-user">{{ request.userId }}</div>
      </div>
      <div class="flex gap-8px">
        <n-button size="small" type="primary" @click="emit('accept', request)">
          {{ t('setting.encryption.device_verify_dialog.accept_request') }}
        </n-button>
        <n-button size="small" @click="emit('cancel', request)">{{ t('common.cancel') }}</n-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { NButton } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { VerificationTransaction } from '@/composables/encryption/useEncryption'

defineProps<{
  requests: VerificationTransaction[]
}>()

const emit = defineEmits<{
  accept: [request: VerificationTransaction]
  cancel: [request: VerificationTransaction]
}>()

const { t } = useI18n()
</script>

<style scoped>
.pending-verifications {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
  padding: var(--tjg-space-3) 0;
}

.pending-title {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-secondary);
}

.pending-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--tjg-space-3);
  padding: var(--tjg-space-3);
  border: 1px solid var(--tjg-settings-divider);
  border-radius: var(--tjg-radius-sm);
}

.pending-device {
  font-size: var(--tjg-font-size-base);
  font-weight: var(--tjg-font-weight-medium);
  color: var(--tjg-text-primary);
}

.pending-user {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
}
</style>
