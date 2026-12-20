<template>
  <van-cell-group :title="t('setting.encryption.device_management')" inset>
    <van-cell :title="t('setting.encryption.current_device')" :value="currentDeviceId || ''" />

    <van-pull-refresh v-model="refreshing" @refresh="emit('refresh')">
      <van-list
        v-model:loading="loading"
        :finished="finished"
        :finished-text="devicesLoadFailed ? '' : t('common.no_more')"
        @load="emit('load')">
        <van-cell v-if="devicesLoadFailed" class="device-load-retry">
          <template #title>
            <span>{{ t('setting.encryption.load_devices_failed') }}</span>
          </template>
          <template #value>
            <van-button size="small" type="primary" @click="emit('retry')">
              {{ t('common.retry') }}
            </van-button>
          </template>
        </van-cell>
        <van-cell
          v-for="device in devices"
          :key="device.deviceId"
          :title="device.displayName || device.deviceId"
          :label="device.displayName && device.displayName !== device.deviceId ? device.deviceId : ''"
          is-link
          @click="emit('select', device)">
          <template #value>
            <div class="device-tags">
              <van-tag v-if="device.deviceId === currentDeviceId" type="primary" size="medium">
                {{ t('setting.encryption.current') }}
              </van-tag>
              <van-tag v-if="device.crossSigningVerified" type="success" size="medium">
                {{ t('setting.encryption.verified') }}
              </van-tag>
              <van-tag v-else-if="device.isVerified" type="default" size="medium">
                {{ t('setting.encryption.local_verified') }}
              </van-tag>
            </div>
          </template>
        </van-cell>
      </van-list>
    </van-pull-refresh>
  </van-cell-group>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DeviceSessionInfo } from '@/composables/encryption/useDeviceSessions'

defineProps<{
  finished: boolean
  devicesLoadFailed: boolean
  devices: DeviceSessionInfo[]
  currentDeviceId?: string
}>()

const refreshing = defineModel<boolean>('refreshing', { required: true })
const loading = defineModel<boolean>('loading', { required: true })

const emit = defineEmits<{
  refresh: []
  load: []
  retry: []
  select: [device: DeviceSessionInfo]
}>()

const { t } = useI18n()
</script>

<style scoped lang="scss">
.device-tags {
  display: flex;
  gap: 4px;
  align-items: center;
}
</style>
