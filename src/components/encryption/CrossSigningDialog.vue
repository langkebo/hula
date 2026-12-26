<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :title="t('encryption.cross_signing.title')"
    :bordered="false"
    :closable="true"
    :mask-closable="false"
    class="cross-signing-dialog w-[500px] max-w-[90vw]">
    <n-spin :show="loading">
      <div class="cross-signing-status">
        <div class="status-icon" :class="isSetup && !keysLost ? 'status-active' : 'status-inactive'">
          <Icon :icon="statusIcon" :width="48" />
        </div>
        <div class="status-info">
          <span class="status-title" data-test="cross-signing-status-title">
            {{ statusTitle }}
          </span>
          <span class="status-desc" data-test="cross-signing-status-desc">
            {{ statusDesc }}
          </span>
        </div>
      </div>

      <div v-if="keysLost" class="reset-warning" role="alert" data-test="cross-signing-reset-warning">
        <Icon icon="mdi:alert-outline" :width="18" />
        <span>{{ t('encryption.cross_signing.keys_lost_warning') }}</span>
      </div>

      <n-divider />

      <div class="keys-section">
        <h4 class="section-title">{{ t('encryption.cross_signing.keys') }}</h4>

        <div class="key-item">
          <div class="key-info">
            <Icon icon="mdi:key-variant" :width="20" />
            <div class="key-text">
              <span class="key-label">{{ t('encryption.cross_signing.master_key') }}</span>
              <span class="key-value">{{ masterKeyDisplay }}</span>
            </div>
          </div>
          <n-tag :type="masterKey ? 'success' : 'default'" size="small">
            {{ masterKey ? t('encryption.cross_signing.exists') : t('encryption.cross_signing.missing') }}
          </n-tag>
        </div>

        <div class="key-item">
          <div class="key-info">
            <Icon icon="mdi:key-plus" :width="20" />
            <div class="key-text">
              <span class="key-label">{{ t('encryption.cross_signing.self_signing_key') }}</span>
              <span class="key-value">{{ selfSigningKeyDisplay }}</span>
            </div>
          </div>
          <n-tag :type="selfSigningKey ? 'success' : 'default'" size="small">
            {{ selfSigningKey ? t('encryption.cross_signing.exists') : t('encryption.cross_signing.missing') }}
          </n-tag>
        </div>

        <div class="key-item">
          <div class="key-info">
            <Icon icon="mdi:account-key" :width="20" />
            <div class="key-text">
              <span class="key-label">{{ t('encryption.cross_signing.user_signing_key') }}</span>
              <span class="key-value">{{ userSigningKeyDisplay }}</span>
            </div>
          </div>
          <n-tag :type="userSigningKey ? 'success' : 'default'" size="small">
            {{ userSigningKey ? t('encryption.cross_signing.exists') : t('encryption.cross_signing.missing') }}
          </n-tag>
        </div>
      </div>

      <n-divider />

      <div class="actions-section">
        <h4 class="section-title">{{ t('encryption.cross_signing.actions') }}</h4>

        <div class="action-item" v-if="!isSetup">
          <div class="action-info">
            <Icon :icon="keysLost ? 'mdi:shield-refresh' : 'mdi:shield-plus'" :width="24" />
            <div class="action-text">
              <span class="action-label">
                {{
                  keysLost
                    ? t('encryption.cross_signing.keys_lost_action')
                    : t('encryption.cross_signing.setup_cross_signing')
                }}
              </span>
              <span class="action-desc">
                {{
                  keysLost
                    ? t('encryption.cross_signing.keys_lost_action_desc')
                    : t('encryption.cross_signing.setup_cross_signing_desc')
                }}
              </span>
            </div>
          </div>
          <n-input
            v-model:value="setupPassword"
            type="password"
            show-password-on="click"
            :placeholder="t('encryption.cross_signing.password_placeholder')"
            :aria-label="t('encryption.cross_signing.password_placeholder')"
            data-test="cross-signing-password-input"
            @keyup.enter="handleSetup" />
          <n-button
            :type="keysLost ? 'warning' : 'primary'"
            :loading="settingUp"
            :disabled="!setupPassword"
            data-test="cross-signing-submit"
            @click="handleSetup">
            {{ keysLost ? t('encryption.cross_signing.keys_lost_action') : t('encryption.cross_signing.setup') }}
          </n-button>
        </div>

        <div class="action-item" v-if="isSetup">
          <div class="action-info">
            <Icon icon="mdi:refresh" :width="24" />
            <div class="action-text">
              <span class="action-label">{{ t('encryption.cross_signing.reset_cross_signing') }}</span>
              <span class="action-desc">{{ t('encryption.cross_signing.reset_cross_signing_desc') }}</span>
            </div>
          </div>
          <n-input
            v-model:value="resetPassword"
            type="password"
            show-password-on="click"
            :placeholder="t('encryption.cross_signing.password_placeholder')"
            :aria-label="t('encryption.cross_signing.password_placeholder')"
            @keyup.enter="handleReset" />
          <n-button type="warning" :loading="resetting" :disabled="!resetPassword" @click="handleReset">
            {{ t('encryption.cross_signing.reset') }}
          </n-button>
        </div>

        <div class="action-item">
          <div class="action-info">
            <Icon icon="mdi:content-copy" :width="24" />
            <div class="action-text">
              <span class="action-label">{{ t('encryption.cross_signing.copy_public_keys') }}</span>
              <span class="action-desc">{{ t('encryption.cross_signing.copy_public_keys_desc') }}</span>
            </div>
          </div>
          <n-button @click="handleCopyKeys">
            {{ t('encryption.cross_signing.copy') }}
          </n-button>
        </div>
      </div>
    </n-spin>

    <template #footer>
      <n-flex justify="end">
        <n-button @click="handleClose">{{ t('common.close') }}</n-button>
      </n-flex>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { NButton, NDivider, NFlex, NInput, NModal, NSpin, NTag } from 'naive-ui'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useEncryption } from '@/composables/encryption'
import {
  type CrossSigningState,
  classifyCrossSigningState,
  isCrossSigningKeysLost
} from '@/services/matrix/crypto/crossSigningState'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('CrossSigning')

const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const encryption = useEncryption()

const visible = defineModel<boolean>('show', { default: false })

const loading = ref(false)
const settingUp = ref(false)
const resetting = ref(false)
/** UIA 密码：上传交叉签名公钥需要认证，缺失时适配层会抛「需要认证参数」 */
const setupPassword = ref('')
/** 重置加密同样受 UIA 保护，必须输入密码 */
const resetPassword = ref('')
const isSetup = ref(false)
const crossSigningState = ref<CrossSigningState>('unknown')
const masterKey = ref<string | null>(null)
const selfSigningKey = ref<string | null>(null)
const userSigningKey = ref<string | null>(null)

/** 服务端有公钥但本机与 4S 无私钥：按「重置交叉签名」引导，而不是当作首次设置 */
const keysLost = computed(() => isCrossSigningKeysLost(crossSigningState.value))
const statusIcon = computed(() => {
  if (keysLost.value) return 'mdi:shield-alert'
  return isSetup.value ? 'mdi:shield-check' : 'mdi:shield-outline'
})
const statusTitle = computed(() => {
  if (keysLost.value) return t('encryption.cross_signing.keys_lost')
  return isSetup.value ? t('encryption.cross_signing.setup') : t('encryption.cross_signing.not_setup')
})
const statusDesc = computed(() => {
  if (keysLost.value) return t('encryption.cross_signing.keys_lost_desc')
  return isSetup.value ? t('encryption.cross_signing.setup_desc') : t('encryption.cross_signing.not_setup_desc')
})

const masterKeyDisplay = computed(() => formatKey(masterKey.value))
const selfSigningKeyDisplay = computed(() => formatKey(selfSigningKey.value))
const userSigningKeyDisplay = computed(() => formatKey(userSigningKey.value))
function formatKey(key: string | null): string {
  if (!key) return '-'
  if (key.length > 16) {
    return key.substring(0, 8) + '...' + key.substring(key.length - 8)
  }
  return key
}

const loadCrossSigningInfo = async () => {
  loading.value = true
  try {
    const info = await encryption.getCrossSigningInfo()
    isSetup.value = info.isSetup
    crossSigningState.value = classifyCrossSigningState(info)
    masterKey.value = info.masterPublicKey ?? null
    selfSigningKey.value = info.selfSigningPublicKey ?? null
    userSigningKey.value = info.userSigningPublicKey ?? null
  } catch (err) {
    logger.error('Failed to load cross-signing info:', err)
  } finally {
    loading.value = false
  }
}

const handleSetup = async () => {
  // 上传交叉签名公钥属于 UIA 保护的操作用户交互认证，必须有密码才能发起；
  // 缺失时直接返回，避免必然失败的请求与误导性的错误提示
  if (!setupPassword.value) {
    showFeedback(t('encryption.cross_signing.password_required'), 'error')
    return
  }
  settingUp.value = true
  try {
    await encryption.setupCrossSigning({ password: setupPassword.value })
    setupPassword.value = ''
    showFeedback(
      keysLost.value ? t('encryption.cross_signing.keys_lost_success') : t('encryption.cross_signing.setup_success'),
      'success'
    )
    await loadCrossSigningInfo()
  } catch (err) {
    logger.error('Failed to set up cross-signing:', err)
    showFeedback(t('encryption.cross_signing.setup_failed'), 'error')
  } finally {
    settingUp.value = false
  }
}

const handleReset = async () => {
  // 重置会删除备份与 4S 并重建交叉签名，属于 UIA 保护操作；缺失密码时直接返回，
  // 避免必然失败的请求或 SDK 侧部分清理
  if (!resetPassword.value) {
    showFeedback(t('encryption.cross_signing.password_required'), 'error')
    return
  }
  resetting.value = true
  try {
    await encryption.resetCrossSigning({ password: resetPassword.value })
    resetPassword.value = ''
    showFeedback(t('encryption.cross_signing.reset_success'), 'success')
    await loadCrossSigningInfo()
  } catch (err) {
    logger.error('Failed to reset cross-signing:', err)
    showFeedback(t('encryption.cross_signing.reset_failed'), 'error')
  } finally {
    resetting.value = false
  }
}
const handleCopyKeys = async () => {
  const keysText = [
    `Master Key: ${masterKey.value || '-'}`,
    `Self-Signing Key: ${selfSigningKey.value || '-'}`,
    `User-Signing Key: ${userSigningKey.value || '-'}`
  ].join('\n')

  try {
    await navigator.clipboard.writeText(keysText)
    showFeedback(t('encryption.cross_signing.copied'), 'success')
  } catch (err) {
    logger.error('Failed to copy public keys:', err)
    showFeedback(t('encryption.cross_signing.copy_failed'), 'error')
  }
}

const handleClose = () => {
  visible.value = false
}

watch(
  visible,
  (val) => {
    if (val) {
      loadCrossSigningInfo()
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.cross-signing-dialog {
  :deep(.n-card-header) {
    padding: 16px 20px;
  }

  :deep(.n-card__content) {
    padding: 16px 20px;
  }

  :deep(.n-card__footer) {
    padding: 12px 20px;
    border-top: 1px solid var(--tjg-border-default);
  }
}

.cross-signing-status {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px;
  background: var(--tjg-surface-panel-muted);
  border-radius: 8px;
}

.status-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

.status-active {
  color: var(--tjg-color-success-500);
}

.status-inactive {
  color: var(--tjg-color-warning-500);
}

.status-info {
  display: flex;
  flex-direction: column;
}

.status-title {
  font-size: 16px;
  font-weight: 500;
}

.status-desc {
  font-size: 12px;
  color: var(--tjg-text-secondary);
  margin-top: 4px;
}

.reset-warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tjg-color-warning-600, var(--tjg-color-warning-500));
  background: var(--tjg-color-warning-100, var(--tjg-surface-panel-muted));
  border: 1px solid var(--tjg-color-warning-300, var(--tjg-border-default));
}

.section-title {
  font-size: 14px;
  font-weight: 500;
  margin: 0 0 12px 0;
}

.keys-section {
  .key-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px;
    background: var(--tjg-surface-panel-muted);
    border-radius: 8px;
    margin-bottom: 8px;
  }

  .key-info {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;
    min-width: 0;
  }

  .key-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .key-label {
    font-size: 13px;
    font-weight: 500;
  }

  .key-value {
    font-size: 11px;
    font-family: monospace;
    color: var(--tjg-text-secondary);
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

.actions-section {
  .action-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px;
    background: var(--tjg-surface-panel-muted);
    border-radius: 8px;
    margin-bottom: 8px;
  }

  .action-info {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .action-text {
    display: flex;
    flex-direction: column;
  }

  .action-label {
    font-size: 14px;
    font-weight: 500;
  }

  .action-desc {
    font-size: 12px;
    color: var(--tjg-text-secondary);
    margin-top: 2px;
  }
}
</style>
