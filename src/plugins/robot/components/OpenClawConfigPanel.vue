<template>
  <n-popover trigger="click" placement="bottom-start" :show-arrow="false" @update:show="handleShowChange">
    <template #trigger>
      <div class="right-btn" :title="t('ai_assistant.robot.openclaw_config_title')">
        <Icon icon="mdi:cog-outline" class="text-16px" />
      </div>
    </template>

    <n-flex vertical :size="10" class="w-[280px] p-4px">
      <p class="text-(14px [--tjg-text-primary]) font-500">{{ t('ai_assistant.robot.openclaw_config_title') }}</p>

      <n-flex vertical :size="4">
        <span class="text-(12px [--tjg-text-secondary])">{{ t('ai_assistant.robot.openclaw_gateway_url') }}</span>
        <n-input v-model:value="gatewayUrl" size="small" :placeholder="OPENCLAW_DEFAULT_GATEWAY_URL" />
      </n-flex>

      <n-flex vertical :size="4">
        <span class="text-(12px [--tjg-text-secondary])">{{ t('ai_assistant.robot.openclaw_session_key') }}</span>
        <n-input v-model:value="sessionKey" size="small" :placeholder="OPENCLAW_DEFAULT_SESSION_KEY" />
      </n-flex>

      <n-flex vertical :size="4">
        <span class="text-(12px [--tjg-text-secondary])">{{ t('ai_assistant.robot.openclaw_gateway_token') }}</span>
        <n-input
          v-model:value="token"
          size="small"
          type="password"
          show-password-on="click"
          :placeholder="t('ai_assistant.robot.openclaw_gateway_token_placeholder')" />
      </n-flex>

      <p
        v-if="statusText"
        class="text-12px"
        :class="statusType === 'error' ? 'text-[--tjg-color-danger-500]' : 'text-[--tjg-text-tertiary]'">
        {{ statusText }}
      </p>

      <n-flex justify="end">
        <n-button size="small" type="primary" :loading="saving" @click="handleSave">
          {{ t('ai_assistant.robot.openclaw_save_config') }}
        </n-button>
      </n-flex>
    </n-flex>
  </n-popover>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  loadOpenClawConfig,
  loadOpenClawToken,
  OPENCLAW_DEFAULT_GATEWAY_URL,
  OPENCLAW_DEFAULT_SESSION_KEY,
  saveOpenClawConfig,
  saveOpenClawToken
} from '@/services/openclaw'

const { t } = useI18n()

const gatewayUrl = ref('')
const sessionKey = ref('')
const token = ref('')
const saving = ref(false)
const statusText = ref('')
const statusType = ref<'error' | 'success'>('success')

const hydrate = async () => {
  const config = loadOpenClawConfig()
  gatewayUrl.value = config.gatewayUrl
  sessionKey.value = config.sessionKey
  token.value = await loadOpenClawToken()
}

const resetStatus = () => {
  statusText.value = ''
  statusType.value = 'success'
}

const handleShowChange = (show: boolean) => {
  if (!show) return
  resetStatus()
  void hydrate()
}

const handleSave = async () => {
  const url = gatewayUrl.value.trim()
  if (!/^wss?:\/\/\S+$/i.test(url)) {
    statusType.value = 'error'
    statusText.value = t('ai_assistant.robot.openclaw_config_invalid_url')
    return
  }
  saving.value = true
  try {
    saveOpenClawConfig({ gatewayUrl: url, sessionKey: sessionKey.value })
    const persisted = await saveOpenClawToken(token.value)
    statusType.value = 'success'
    statusText.value = persisted
      ? t('ai_assistant.robot.openclaw_config_saved')
      : t('ai_assistant.robot.openclaw_token_session_only')
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void hydrate()
})
</script>

<style scoped lang="scss">
.right-btn {
  @apply size-fit border-(1px solid [--tjg-border-default]) cursor-pointer bg-[--chat-bt-color] color-[--tjg-text-primary] rounded-8px custom-shadow p-[10px_11px];
}
</style>
