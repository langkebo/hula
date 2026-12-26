<template>
  <div
    class="cross-signing-notice"
    :class="{ 'cross-signing-notice--lost': isKeysLost }"
    data-test="cross-signing-notice">
    <p class="cross-signing-notice__title" data-test="cross-signing-notice-title">
      {{ title }}
    </p>
    <p class="cross-signing-notice__desc" data-test="cross-signing-notice-desc">
      {{ desc }}
    </p>
    <van-button size="small" :type="isKeysLost ? 'warning' : 'primary'" block @click="emit('setup')">
      {{ action }}
    </van-button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(
  defineProps<{
    /** `keys-lost`：O-6 服务端保留旧公钥但本机/4S 私钥丢失，需密码重置交叉签名 */
    mode?: 'not-setup' | 'keys-lost'
  }>(),
  { mode: 'not-setup' }
)

const emit = defineEmits<{
  setup: []
}>()

const { t } = useI18n()

const isKeysLost = computed(() => props.mode === 'keys-lost')
const title = computed(() =>
  isKeysLost.value
    ? t('encryption.device_trust.cross_signing_keys_lost_title')
    : t('encryption.device_trust.no_cross_signing_title')
)
const desc = computed(() =>
  isKeysLost.value
    ? t('encryption.device_trust.cross_signing_keys_lost_desc')
    : t('encryption.device_trust.no_cross_signing_mobile_desc')
)
const action = computed(() =>
  isKeysLost.value
    ? t('encryption.device_trust.cross_signing_reset_action')
    : t('encryption.device_trust.no_cross_signing_mobile_action')
)
</script>

<style scoped lang="scss">
/* 未建立交叉签名时的解释横幅：与移动端其它警示块保持同一套 token */
.cross-signing-notice {
  margin: 12px 16px;
  padding: 12px;
  border-radius: var(--tjg-radius-sm, 8px);
  background-color: var(--tjg-color-warning-100);

  &--lost {
    border: 1px solid var(--tjg-color-warning-300, transparent);
  }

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
