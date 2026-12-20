<template>
  <div class="cross-signing-notice">
    <p class="cross-signing-notice__title">
      {{ t('encryption.device_trust.no_cross_signing_title') }}
    </p>
    <p class="cross-signing-notice__desc">
      {{ t('encryption.device_trust.no_cross_signing_mobile_desc') }}
    </p>
    <van-button size="small" type="primary" block @click="emit('setup')">
      {{ t('encryption.device_trust.no_cross_signing_mobile_action') }}
    </van-button>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const emit = defineEmits<{
  setup: []
}>()

const { t } = useI18n()
</script>

<style scoped lang="scss">
/* 未建立交叉签名时的解释横幅：与移动端其它警示块保持同一套 token */
.cross-signing-notice {
  margin: 12px 16px;
  padding: 12px;
  border-radius: var(--tjg-radius-sm, 8px);
  background-color: var(--tjg-color-warning-100);

  &__title {
    margin: 0 0 4px;
    font-size: var(--tjg-font-size-sm);
    font-weight: 600;
    color: var(--tjg-text-primary);
  }

  &__desc {
    margin: 0 0 8px;
    font-size: var(--tjg-font-size-xs);
    line-height: 1.5;
    color: var(--tjg-text-secondary);
  }
}
</style>
