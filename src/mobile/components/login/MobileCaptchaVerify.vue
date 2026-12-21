<template>
  <div class="captcha-verify-mobile w-full">
    <!-- 已通过状态 -->
    <div v-if="internalVerified" class="flex items-center gap-8px py-6px">
      <svg class="size-16px color-[--tjg-color-success-500]" aria-hidden="true"><use href="#success"></use></svg>
      <span class="text-13px color-[--tjg-color-success-500]">{{ t('captcha.verify_success') }}</span>
    </div>

    <!-- 发送与验证输入区 -->
    <div v-else class="flex flex-col gap-10px">
      <div class="flex items-center gap-10px">
        <van-field
          v-model="target"
          class="flex-1 captcha-input"
          :placeholder="t('captcha.target_placeholder')"
          :disabled="loading || verifying"
          clearable
          autocomplete="off"
          :spellcheck="false"
          autocorrect="off"
          autocapitalize="off" />
        <van-button
          class="captcha-btn"
          size="small"
          plain
          :loading="loading"
          :disabled="verifying || !target.trim()"
          @click="handleSend">
          {{ captchaId ? t('captcha.resend') : t('captcha.send') }}
        </van-button>
      </div>

      <div class="flex items-center gap-10px">
        <van-field
          v-model="captchaInput"
          class="flex-1 captcha-input"
          :placeholder="t('captcha.input_placeholder')"
          :disabled="loading || verifying || !captchaId"
          maxlength="8"
          clearable
          autocomplete="off"
          :spellcheck="false"
          autocorrect="off"
          autocapitalize="off" />
        <van-button
          class="captcha-btn gradient-button"
          size="small"
          type="primary"
          :loading="verifying"
          :disabled="loading || verifying || !captchaId || !captchaInput"
          @click="handleVerify">
          {{ t('captcha.verify') }}
        </van-button>
      </div>

      <p v-if="errorMessage" class="text-12px color-[--tjg-color-danger-500] m-0">{{ errorMessage }}</p>
      <p v-else-if="status === 'pending'" class="text-12px color-[--tjg-text-secondary] m-0">
        {{ t('captcha.status_pending') }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRegisterCaptcha } from '@/composables/auth/useRegisterCaptcha'

const props = withDefaults(
  defineProps<{
    /** 是否已通过验证(v-model) */
    verified?: boolean
    /** 验证码类型（email / phone / image） */
    captchaType?: string
    /** 接收验证码目标（邮箱或手机号） */
    target?: string
  }>(),
  { captchaType: 'email', target: '' }
)

const emit = defineEmits<{
  (e: 'update:verified', value: boolean): void
  (e: 'verified-change', value: boolean): void
  (e: 'captcha-id-ready', captchaId: string): void
}>()

const { t } = useI18n()
const captcha = useRegisterCaptcha({
  captchaType: props.captchaType,
  target: props.target
})

const {
  target,
  captchaId,
  captchaInput,
  loading,
  verifying,
  errorMessage,
  status,
  verified: internalVerified,
  send,
  verify,
  stopPolling
} = captcha

// 同步内部 verified 到 v-model
watch(internalVerified, (val) => {
  if (val !== props.verified) {
    emit('update:verified', val)
    emit('verified-change', val)
  }
})

// captchaId 就绪后通知父组件
watch(captchaId, (val) => {
  if (val) {
    emit('captcha-id-ready', val)
  }
})

const handleSend = async () => {
  await send()
}

const handleVerify = async () => {
  await verify()
}

onBeforeUnmount(() => {
  stopPolling()
})
</script>

<style scoped lang="scss">
:deep(.captcha-input.van-cell.van-field) {
  padding: 8px 12px;
  background: var(--tjg-overlay-mobile-sheet);
  border-radius: 8px;
}

:deep(.captcha-input.van-cell.van-field::after) {
  display: none;
}

:deep(.captcha-btn.van-button) {
  height: 32px;
  border-radius: 8px;
}
</style>
