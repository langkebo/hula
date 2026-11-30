<template>
  <n-modal
    :show="show"
    preset="card"
    class="w-420px"
    :title="t('setting.sessions.uia_password_title')"
    @update:show="emit('update:show', $event)">
    <div class="uia-password-desc">{{ t('setting.sessions.uia_password_desc') }}</div>
    <n-input
      :value="password"
      type="password"
      show-password-on="click"
      :placeholder="t('setting.sessions.uia_password_placeholder')"
      @update:value="emit('update:password', $event)"
      @keyup.enter="emit('submit')" />
    <template #footer>
      <div class="flex justify-end gap-12px">
        <n-button @click="emit('cancel')">{{ t('setting.common.cancel') }}</n-button>
        <n-button type="primary" :loading="submitting" @click="emit('submit')">
          {{ t('setting.common.confirm') }}
        </n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { NButton, NInput, NModal } from 'naive-ui'
import { useI18n } from 'vue-i18n'

defineOptions({
  name: 'SessionSettingsUiaDialog'
})

defineProps<{
  show: boolean
  password: string
  submitting: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'update:password', value: string): void
  (e: 'submit'): void
  (e: 'cancel'): void
}>()

const { t } = useI18n()
</script>

<style scoped>
.uia-password-desc {
  margin-bottom: var(--tjg-space-3);
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-secondary);
}
</style>
