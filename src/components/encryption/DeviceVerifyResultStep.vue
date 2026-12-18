<template>
  <div class="flex flex-col items-center text-center py-24px">
    <template v-if="status === 'success'">
      <div class="mb-16px text-[var(--tjg-color-success-500)]">
        <Icon icon="mdi:check-circle" :width="64" />
      </div>
      <h3 class="text-[length:var(--text-lg)] font-medium color-[var(--tjg-text-primary)] mb-8px">
        {{ t('setting.encryption.device_verify_dialog.success_title') }}
      </h3>
      <p class="text-[length:var(--text-sm)] color-[var(--tjg-text-secondary)] mb-24px">
        {{ t('setting.encryption.device_verify_dialog.success_desc') }}
      </p>
    </template>
    <template v-else-if="status === 'awaiting'">
      <!--
        本端已确认，但对端尚未确认：设备**还没有**进入已验证状态。
        这里必须与「成功」明确区分——否则就是对端还没点确认时的假安全信号。
      -->
      <div class="mb-16px text-[var(--tjg-color-warning-500)]">
        <Icon icon="mdi:clock-outline" :width="64" />
      </div>
      <h3 class="text-[length:var(--text-lg)] font-medium color-[var(--tjg-text-primary)] mb-8px">
        {{ t('setting.encryption.device_verify_dialog.awaiting_title') }}
      </h3>
      <p class="text-[length:var(--text-sm)] color-[var(--tjg-text-secondary)] mb-24px">
        {{ t('setting.encryption.device_verify_dialog.awaiting_desc') }}
      </p>
    </template>
    <template v-else>
      <div class="mb-16px text-[var(--tjg-color-danger-500)]">
        <Icon icon="mdi:alert-circle" :width="64" />
      </div>
      <h3 class="text-[length:var(--text-lg)] font-medium color-[var(--tjg-text-primary)] mb-8px">
        {{
          errorMessage
            ? t('verification.result.failed_desc')
            : t('setting.encryption.device_verify_dialog.rejected_title')
        }}
      </h3>
      <template v-if="errorMessage">
        <p class="text-[length:var(--text-sm)] color-[var(--tjg-text-secondary)] mb-24px">
          {{ errorMessage }}
        </p>
      </template>
      <template v-else>
        <p class="text-[length:var(--text-sm)] color-[var(--tjg-text-secondary)] mb-8px">
          {{ t('setting.encryption.device_verify_dialog.rejected_desc') }}
        </p>
        <p class="text-[length:var(--text-xs)] color-[var(--tjg-color-danger-500)] mb-24px">
          {{ t('setting.encryption.device_verify_dialog.rejected_hint') }}
        </p>
      </template>
    </template>
    <div class="flex items-center gap-12px">
      <n-button :type="status === 'success' ? 'primary' : 'default'" class="w-120px" @click="emit('close')">
        {{ t('common.close') }}
      </n-button>
      <n-button
        v-if="status === 'rejected' && errorMessage && retryable"
        type="primary"
        class="w-120px"
        @click="emit('retry')">
        {{ t('common.retry') }}
      </n-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { NButton } from 'naive-ui'
import { useI18n } from 'vue-i18n'

defineOptions({ name: 'DeviceVerifyResultStep' })

withDefaults(
  defineProps<{
    status: 'success' | 'awaiting' | 'rejected'
    /** 失败原因（SAS/网络等错误）；为空表示用户拒绝/指纹不匹配 */
    errorMessage?: string | null
    /** 是否允许按原操作重试（不得降级为指纹比对或静默成功） */
    retryable?: boolean
  }>(),
  {
    errorMessage: null,
    retryable: false
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'retry'): void
}>()

const { t } = useI18n()
</script>
