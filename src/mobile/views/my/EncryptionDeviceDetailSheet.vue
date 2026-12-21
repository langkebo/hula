<template>
  <van-action-sheet v-model:show="show" :title="(device?.displayName || device?.deviceId) ?? ''">
    <div class="device-detail">
      <van-cell-group>
        <van-cell
          :title="t('setting.encryption.device_id')"
          v-bind="device?.deviceId !== undefined ? { value: device.deviceId } : {}" />
        <van-cell
          v-if="device?.lastSeenTs"
          :title="t('setting.encryption.last_seen')"
          :value="formatLastSeen(device.lastSeenTs)" />
      </van-cell-group>

      <div class="device-actions">
        <van-button
          v-if="!device?.isVerified && device?.hasDeviceKeys !== false && device?.deviceId !== currentDeviceId"
          type="primary"
          block
          @click="emit('verify')">
          {{ t('setting.encryption.verify') }}
        </van-button>
        <p v-if="!device?.isVerified && device?.hasDeviceKeys === false" class="device-actions__hint">
          {{ t('setting.encryption.device_no_keys_hint') }}
        </p>
        <van-button v-if="device?.deviceId !== currentDeviceId" type="danger" block @click="emit('delete')">
          {{ t('common.delete') }}
        </van-button>
      </div>
    </div>
  </van-action-sheet>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DeviceSessionInfo } from '@/composables/encryption/useDeviceSessions'

defineProps<{
  device: DeviceSessionInfo | null
  currentDeviceId?: string
  formatLastSeen: (timestamp: number) => string
}>()

const show = defineModel<boolean>('show', { required: true })

const emit = defineEmits<{
  verify: []
  delete: []
}>()

const { t } = useI18n()
</script>

<style scoped lang="scss">
.device-detail {
  padding: 16px;

  .device-actions {
    margin-top: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .device-actions__hint {
    margin: 0;
    padding: 10px 12px;
    font-size: var(--tjg-font-size-sm);
    line-height: 1.5;
    color: var(--tjg-text-secondary);
    background-color: var(--tjg-surface-subtle);
    border-radius: var(--tjg-radius-sm);
    text-align: center;
  }
}
</style>
