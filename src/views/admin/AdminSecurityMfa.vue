<template>
  <n-space vertical :size="16">
    <n-alert type="info">{{ t('admin.security.mfa_info') }}</n-alert>

    <div class="mfa-status">
      <span>{{ t('admin.security.mfa_status') }}</span>
      <n-tag v-if="configured" type="success" size="small">{{ t('admin.security.mfa_configured') }}</n-tag>
      <n-tag v-else type="warning" size="small">{{ t('admin.security.mfa_not_configured') }}</n-tag>
    </div>

    <n-form label-placement="left" :label-width="180">
      <n-form-item :label="t('admin.security.mfa_secret_label')">
        <n-input
          v-model:value="secretInput"
          type="password"
          show-password-on="click"
          :placeholder="t('admin.security.mfa_secret_placeholder')"
          :disabled="loading || saving" />
      </n-form-item>
      <n-form-item label=" ">
        <n-space>
          <n-button type="primary" :loading="saving" :disabled="loading" @click="handleSave">
            {{ t('admin.security.mfa_save') }}
          </n-button>
          <n-popconfirm :disabled="!configured" @positive-click="handleClear">
            <template #trigger>
              <n-button type="error" secondary :disabled="!configured || saving">
                {{ t('admin.security.mfa_clear') }}
              </n-button>
            </template>
            {{ t('admin.security.mfa_clear_confirm') }}
          </n-popconfirm>
        </n-space>
      </n-form-item>
    </n-form>

    <n-alert type="warning">{{ t('admin.security.mfa_replay_note') }}</n-alert>
  </n-space>
</template>

<script setup lang="ts">
import { NAlert, NButton, NForm, NFormItem, NInput, NPopconfirm, NSpace, NTag } from 'naive-ui'
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { ADMIN_MFA_SECRET_STORAGE_KEY, adminMfaSecretService } from '@/services/matrix/auth/AdminMfaSecretService'
import { isValidTotpSecret } from '@/services/matrix/auth/adminMfaTotp'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('AdminSecurityMfa')
const { t } = useI18n()
const { showFeedback } = useActionFeedback()

const loading = ref(true)
const saving = ref(false)
const configured = ref(false)
const secretInput = ref('')

async function refresh() {
  loading.value = true
  try {
    await adminMfaSecretService.ensureLoaded()
    configured.value = adminMfaSecretService.isConfigured()
  } finally {
    loading.value = false
  }
}

async function handleSave() {
  const value = secretInput.value.trim()
  if (!isValidTotpSecret(value)) {
    showFeedback(t('admin.security.mfa_invalid_secret'), 'error')
    return
  }
  saving.value = true
  try {
    const saved = await adminMfaSecretService.setSecret(value)
    if (saved) {
      configured.value = true
      secretInput.value = ''
      showFeedback(t('admin.security.mfa_saved'), 'success')
      return
    }
    logger.warn(`Failed to save admin MFA secret: storageKey=${ADMIN_MFA_SECRET_STORAGE_KEY}`)
    showFeedback(t('admin.security.mfa_save_failed'), 'error')
  } catch (error) {
    logger.warn('Failed to save admin MFA secret', error)
    showFeedback(t('admin.security.mfa_save_failed'), 'error')
  } finally {
    saving.value = false
  }
}

async function handleClear() {
  saving.value = true
  try {
    const cleared = await adminMfaSecretService.clearSecret()
    configured.value = adminMfaSecretService.isConfigured()
    if (cleared) {
      showFeedback(t('admin.security.mfa_cleared'), 'success')
      return
    }
    showFeedback(t('admin.security.mfa_clear_failed'), 'error')
  } catch (error) {
    logger.warn('Failed to clear admin MFA secret', error)
    showFeedback(t('admin.security.mfa_clear_failed'), 'error')
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void refresh()
})

defineExpose({ refresh })
</script>

<style scoped>
.mfa-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--tjg-text-secondary);
}
</style>
