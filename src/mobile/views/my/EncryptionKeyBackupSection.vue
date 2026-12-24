<template>
  <div v-if="!hasServerBackup" class="backup-guidance backup-guidance-warning" data-test="backup-not-enabled-tip">
    <div class="backup-guidance-title">{{ t('setting.encryption.backup_not_enabled_title') }}</div>
    <div class="backup-guidance-desc">{{ t('setting.encryption.backup_not_enabled_desc') }}</div>
  </div>
  <div v-else-if="!backupEnabled" class="backup-guidance" data-test="new-device-restore-guide">
    <div class="backup-guidance-title">{{ t('setting.encryption.new_device_restore_title') }}</div>
    <div class="backup-guidance-desc">{{ t('setting.encryption.new_device_restore_desc') }}</div>
    <van-button type="primary" size="small" data-test="new-device-restore-action" @click="emit('restore')">
      {{ t('setting.encryption.new_device_restore_action') }}
    </van-button>
  </div>
  <div v-if="!backupEnabled" class="backup-guidance-steps" data-test="backup-recovery-steps">
    <div class="backup-guidance-title">{{ t('setting.encryption.backup_guidance_title') }}</div>
    <ol class="backup-guidance-list">
      <li>{{ t('setting.encryption.backup_guidance_step1') }}</li>
      <li>{{ t('setting.encryption.backup_guidance_step2') }}</li>
      <li>{{ t('setting.encryption.backup_guidance_step3') }}</li>
    </ol>
  </div>
  <van-cell-group :title="t('setting.encryption.key_backup')" inset>
    <van-cell
      :title="t('setting.encryption.enable_backup')"
      :label="t('setting.encryption.enable_backup_desc')"
      is-link
      @click="emit('setup')">
      <template #right-icon>
        <van-button v-if="!backupEnabled" type="primary" size="small">
          {{ t('setting.encryption.setup_backup') }}
        </van-button>
        <van-button v-else type="default" size="small">
          {{ t('setting.encryption.manage_backup') }}
        </van-button>
      </template>
    </van-cell>

    <van-cell
      v-if="backupEnabled"
      :title="t('setting.encryption.restore_backup')"
      :label="t('setting.encryption.restore_backup_desc')"
      is-link
      @click="emit('restore')" />
  </van-cell-group>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(
  defineProps<{
    backupEnabled: boolean
    /** 服务器上是否已有密钥备份（新设备/换设备时用于识别「需恢复历史消息」） */
    serverBackupExists?: boolean
  }>(),
  { serverBackupExists: false }
)

const emit = defineEmits<{
  setup: []
  restore: []
}>()

const { t } = useI18n()

// 与桌面端一致：服务器已有备份但当前会话未接入，也视为「已有备份未恢复」
const hasServerBackup = computed(() => props.backupEnabled || props.serverBackupExists)
</script>

<style scoped>
.backup-guidance,
.backup-guidance-steps {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
  margin: var(--tjg-space-3) var(--tjg-space-4) 0;
  padding: var(--tjg-space-3);
  border-radius: var(--tjg-radius-md);
  background: var(--tjg-surface-panel-muted);
  border: 1px solid var(--tjg-border-default);
}

.backup-guidance-warning {
  background: var(--tjg-color-warning-bg);
}

.backup-guidance-title {
  font-size: var(--tjg-font-size-base);
  font-weight: var(--tjg-font-weight-medium);
  color: var(--tjg-text-primary);
}

.backup-guidance-desc {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-secondary);
}

.backup-guidance-list {
  margin: 0;
  padding-left: var(--tjg-space-5);
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-secondary);
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-1);
}
</style>
