<template>
  <div class="settings-section">
    <h3 class="section-title">{{ t('setting.sessions.current_device') }}</h3>
    <div class="current-device">
      <div class="device-info">
        <Icon icon="mdi:laptop" :width="32" />
        <div class="device-details">
          <div class="device-name">
            {{ currentDevice?.displayName || t('setting.sessions.current_device_fallback') }}
          </div>
          <div class="device-id">{{ currentDevice?.deviceId || currentDeviceId || '-' }}</div>
        </div>
      </div>
      <div class="device-actions">
        <n-button size="small" @click="emit('rename', currentDevice)">{{ t('setting.sessions.rename') }}</n-button>
        <n-button size="small" :aria-label="t('common.refresh')" @click="emit('retry')">
          <template #icon><Icon icon="mdi:refresh" :width="16" /></template>
        </n-button>
      </div>
    </div>
  </div>

  <n-divider />

  <div class="settings-section">
    <h3 class="section-title">{{ t('setting.sessions.other_devices') }}</h3>
    <n-spin :show="loading">
      <div v-if="loadFailed" data-test="session-devices-error">
        <ErrorState compact :title="t('common.load_failed')" :retry-text="t('common.retry')" @retry="emit('retry')" />
      </div>
      <div v-else-if="otherDevices.length > 0" class="device-list">
        <div v-for="device in otherDevices" :key="device.deviceId" class="device-item">
          <div class="device-info">
            <Icon :icon="deviceIcon(device)" :width="24" />
            <div class="device-details">
              <div class="device-name">
                <span>{{ device.displayName || device.deviceId || t('setting.sessions.unnamed_device') }}</span>
                <n-tag v-if="device.deviceId === currentDeviceId" size="tiny" type="success" :bordered="false">
                  {{ t('setting.sessions.current') }}
                </n-tag>
              </div>
              <div class="device-meta">
                <span v-if="device.lastSeenIp">IP: {{ device.lastSeenIp }}</span>
                <span v-if="device.lastSeenTs">
                  {{ t('setting.sessions.last_active') }}: {{ formatTime(device.lastSeenTs) }}
                </span>
              </div>
            </div>
          </div>
          <div class="device-actions">
            <n-button size="tiny" @click="emit('rename', device)">{{ t('setting.sessions.rename') }}</n-button>
            <n-button size="tiny" type="error" @click="emit('delete', device)">
              {{ t('setting.sessions.logout') }}
            </n-button>
          </div>
        </div>
      </div>
      <n-empty v-else :description="t('setting.sessions.no_other_devices')" />
    </n-spin>
  </div>

  <n-divider />

  <div class="settings-section">
    <h3 class="section-title">{{ t('setting.sessions.security_actions') }}</h3>
    <div class="setting-item">
      <div class="setting-info">
        <span class="setting-label">{{ t('setting.sessions.logout_all_other_devices') }}</span>
        <span class="setting-desc">{{ t('setting.sessions.logout_all_other_devices_desc') }}</span>
      </div>
      <n-button size="small" type="warning" @click="emit('logout-all')" :disabled="logoutAllDisabled">
        {{ t('setting.sessions.logout_all_action') }}
      </n-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { NButton, NDivider, NEmpty, NSpin, NTag } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import ErrorState from '@/components/common/ErrorState.vue'
import type { DeviceInfo } from '@/services/matrix/user/MatrixAccountService'

defineOptions({
  name: 'SessionSettingsDevices'
})

defineProps<{
  currentDevice?: DeviceInfo | undefined
  otherDevices: DeviceInfo[]
  currentDeviceId?: string | null | undefined
  loading: boolean
  loadFailed: boolean
  deviceIcon: (device: DeviceInfo) => string
  formatTime: (timestamp: number) => string
  logoutAllDisabled: boolean
}>()

const emit = defineEmits<{
  (e: 'retry'): void
  (e: 'rename', device?: DeviceInfo): void
  (e: 'delete', device: DeviceInfo): void
  (e: 'logout-all'): void
}>()

const { t } = useI18n()
</script>

<style scoped>
.settings-section {
  margin-bottom: var(--tjg-space-4);
}

.section-title {
  font-size: var(--tjg-font-size-lg);
  font-weight: var(--tjg-font-weight-medium);
  margin-bottom: var(--tjg-space-4);
  color: var(--tjg-text-primary);
}

.current-device {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-4);
  background-color: var(--tjg-color-info-100);
  border-radius: var(--tjg-radius-sm);
}

.device-list {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
}

.device-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-3) var(--tjg-space-4);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
}

.device-info {
  display: flex;
  align-items: center;
  gap: var(--tjg-space-3);
}

.device-details {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-1);
  min-width: 0;
}

.device-name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--tjg-space-2);
  font-size: var(--tjg-font-size-base);
  font-weight: var(--tjg-font-weight-medium);
  color: var(--tjg-text-primary);
}

.device-id,
.device-meta {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
}

.device-id {
  word-break: break-all;
}

.device-meta {
  display: flex;
  gap: var(--tjg-space-3);
}

.device-actions {
  display: flex;
  gap: var(--tjg-space-2);
}

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-3) 0;
  border-bottom: 1px solid var(--tjg-settings-divider);
}

.setting-info {
  display: flex;
  flex-direction: column;
}

.setting-label {
  font-size: var(--tjg-font-size-base);
  color: var(--tjg-text-primary);
}

.setting-desc {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
  margin-top: var(--tjg-space-1);
}
</style>
