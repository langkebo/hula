<template>
  <div class="settings-section">
    <h3 class="section-title">{{ t('setting.encryption.backup_section') }}</h3>
    <div
      v-if="encryptionEnabled && !hasServerBackup"
      class="backup-guidance backup-guidance-warning"
      data-test="backup-not-enabled-tip">
      <div class="backup-guidance-title">{{ t('setting.encryption.backup_not_enabled_title') }}</div>
      <div class="backup-guidance-desc">{{ t('setting.encryption.backup_not_enabled_desc') }}</div>
    </div>
    <div v-else-if="encryptionEnabled && !backupEnabled" class="backup-guidance" data-test="new-device-restore-guide">
      <div class="backup-guidance-title">{{ t('setting.encryption.new_device_restore_title') }}</div>
      <div class="backup-guidance-desc">{{ t('setting.encryption.new_device_restore_desc') }}</div>
      <n-button size="small" type="primary" data-test="new-device-restore-action" @click="showRestoreDialog = true">
        {{ t('setting.encryption.new_device_restore_action') }}
      </n-button>
    </div>
    <div v-if="encryptionEnabled && !backupEnabled" class="backup-guidance-steps" data-test="backup-recovery-steps">
      <div class="backup-guidance-title">{{ t('setting.encryption.backup_guidance_title') }}</div>
      <ol class="backup-guidance-list">
        <li>{{ t('setting.encryption.backup_guidance_step1') }}</li>
        <li>{{ t('setting.encryption.backup_guidance_step2') }}</li>
        <li>{{ t('setting.encryption.backup_guidance_step3') }}</li>
      </ol>
    </div>
    <div class="setting-item">
      <div class="setting-info">
        <span class="setting-label">{{ t('setting.encryption.backup_enable_label') }}</span>
        <span class="setting-desc">{{ t('setting.encryption.backup_enable_desc') }}</span>
      </div>
      <n-switch :value="hasServerBackup" :disabled="!encryptionEnabled" @update:value="handleBackupToggle" />
    </div>
    <div v-if="hasServerBackup && encryptionEnabled" class="setting-item">
      <div class="setting-info">
        <span class="setting-label">{{ t('setting.encryption.backup_version_label') }}</span>
        <span class="setting-desc">
          {{
            backupEnabled
              ? t('setting.encryption.backup_version_desc', { version: displayedBackupVersion })
              : t('setting.encryption.backup_server_only_desc', { version: displayedBackupVersion })
          }}
        </span>
      </div>
      <n-button v-if="backupEnabled" size="small" :loading="createBackupLoading" @click="showBackupDialog = true">
        {{ t('setting.encryption.create_backup') }}
      </n-button>
    </div>
    <div v-if="hasServerBackup && encryptionEnabled" class="setting-item">
      <div class="setting-info">
        <span class="setting-label">{{ t('setting.encryption.restore_key_label') }}</span>
        <span class="setting-desc">{{ t('setting.encryption.restore_key_desc') }}</span>
      </div>
      <n-button size="small" @click="showRestoreDialog = true">{{ t('setting.encryption.restore') }}</n-button>
    </div>

    <KeyBackupSetupDialog v-model:show="showBackupDialog" @success="handleBackupCreated" />
    <KeyBackupRestoreDialog v-model:show="showRestoreDialog" @success="handleRestoreSuccess" />
    <SessionSettingsUiaDialog
      v-model:show="uiaDialogVisible"
      v-model:password="uiaPassword"
      :submitting="uiaSubmitting"
      @submit="handleUiaSubmit"
      @cancel="cancelUia" />
  </div>
</template>

<script setup lang="ts">
/**
 * 安全备份区（开关 / 新建 / 恢复）。
 *
 * 为什么独立成组件：`EncryptionSettings.vue` 属 check:file-size 超限文件
 * （baseline 677 行，棘轮只许缩不许增）。按本仓既有约定（`tabs/sections/*.vue`）
 * 把整段及异步动作一并抽出，父组件只保留一行 tag。
 */
import { NButton, NSwitch, useDialog } from 'naive-ui'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import KeyBackupRestoreDialog from '@/components/encryption/KeyBackupRestoreDialog.vue'
import KeyBackupSetupDialog from '@/components/encryption/KeyBackupSetupDialog.vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useBackupDeleteWithUia } from '@/composables/encryption/useBackupDeleteWithUia'
import { useEncryptionSettings } from '@/composables/encryption/useEncryptionSettings'
import { createLogger } from '@/utils/Logger'
import SessionSettingsUiaDialog from '../SessionSettingsUiaDialog.vue'

const logger = createLogger('KeyBackupSection')
const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const dialog = useDialog()
const { encryptionEnabled, backupEnabled, backupVersion, serverBackupExists, serverBackupVersion, refreshBackup } =
  useEncryptionSettings()

const showBackupDialog = ref(false)
const showRestoreDialog = ref(false)
const createBackupLoading = ref(false)

// 删除备份版本可能触发 UIA：统一由 composable 处理会话凭据与密码弹窗重试
const { uiaDialogVisible, uiaPassword, uiaSubmitting, requestDelete, confirmUia, cancelUia } = useBackupDeleteWithUia({
  onDeleted: async () => {
    await refreshBackup()
    showFeedback(t('setting.encryption.backup_disabled_feedback'), 'success')
  }
})

// 开关反映服务器是否存在密钥备份：当前会话已接入或服务器已有历史备份都算已启用，
// 新设备登录后可据此直接恢复密钥，而不是被误显示为未开启。
const hasServerBackup = computed(() => backupEnabled.value || serverBackupExists.value)
// 当前会话已接入时以会话版本为准，否则展示服务器上的版本（供恢复/关闭使用）
const displayedBackupVersion = computed(() => backupVersion.value || serverBackupVersion.value)

// 打开走设置向导；关闭删除服务器上的备份版本（需二次确认，旧密钥将不可恢复）。
function handleBackupToggle(value: boolean) {
  if (!encryptionEnabled.value) {
    showFeedback(t('setting.encryption.enable_required'), 'warning')
    return
  }

  if (value) {
    showBackupDialog.value = true
    return
  }

  const version = displayedBackupVersion.value
  if (!version) {
    showFeedback(t('setting.encryption.backup_disable_unavailable'), 'warning')
    return
  }

  dialog.warning({
    title: t('setting.encryption.backup_disable_title'),
    content: t('setting.encryption.backup_disable_confirm'),
    positiveText: t('common.confirm'),
    negativeText: t('common.cancel'),
    onPositiveClick: async () => {
      const result = await requestDelete(version)
      if (result.deleted || result.needsUia) return
      logger.error('Failed to delete key backup version:', result.error)
      showFeedback(t('setting.encryption.backup_disable_failed'), 'error')
    }
  })
}

async function handleUiaSubmit() {
  if (!uiaPassword.value) {
    showFeedback(t('setting.sessions.password_empty'), 'warning')
    return
  }
  const deleted = await confirmUia()
  if (!deleted) {
    showFeedback(t('setting.sessions.password_incorrect'), 'error')
  }
}

async function handleBackupCreated() {
  // 备份版本以服务器状态为准（此前用 Date.now() 伪造版本号，界面会展示假版本）
  await refreshBackup()
  showFeedback(t('setting.encryption.backup_created'), 'success')
}

async function handleRestoreSuccess() {
  // 恢复后备份状态同样以服务器为准（与移动端 onKeyBackupComplete 一致）
  await refreshBackup()
  showFeedback(t('setting.encryption.restore_success'), 'success')
}
</script>

<style scoped>
/* 与父页（EncryptionSettings）保持同一套 token 与类名 */
.settings-section {
  margin-bottom: var(--tjg-space-4);
}

.section-title {
  font-size: var(--tjg-font-size-lg);
  font-weight: var(--tjg-font-weight-medium);
  margin-bottom: var(--tjg-space-4);
  color: var(--tjg-text-primary);
}

.backup-guidance,
.backup-guidance-steps {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
  padding: var(--tjg-space-3);
  margin-bottom: var(--tjg-space-3);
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

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--tjg-space-3);
  padding: var(--tjg-space-3) 0;
  border-bottom: 1px solid var(--tjg-settings-divider);
}

.setting-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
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
