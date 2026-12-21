<template>
  <van-dialog
    :show="show"
    :title="t('setting.sessions.uia_password_title')"
    show-cancel-button
    :confirm-button-text="t('common.confirm')"
    :cancel-button-text="t('common.cancel')"
    :before-close="handleBeforeClose">
    <div class="uia-password-dialog">
      <p class="uia-password-desc">{{ t('setting.sessions.uia_password_desc') }}</p>
      <van-field
        :model-value="password"
        type="password"
        :placeholder="t('setting.sessions.uia_password_placeholder')"
        :border="false"
        @update:model-value="handlePasswordUpdate" />
    </div>
  </van-dialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{
  show: boolean
  password: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  'update:password': [value: string]
  submit: []
  cancel: []
}>()

const { t } = useI18n()

function handlePasswordUpdate(value: string) {
  emit('update:password', value)
}

// 关闭时机由父组件在提交成功或取消后控制，确认时仅通知父组件发起 UIA 重试
function handleBeforeClose(action: string): boolean {
  if (action === 'confirm') {
    emit('submit')
  } else {
    emit('cancel')
  }
  return false
}
</script>

<style scoped lang="scss">
.uia-password-dialog {
  padding: 16px;
}

.uia-password-desc {
  margin-bottom: 12px;
  font-size: var(--tjg-font-size-sm);
  line-height: 1.5;
  color: var(--tjg-text-secondary);
}
</style>
