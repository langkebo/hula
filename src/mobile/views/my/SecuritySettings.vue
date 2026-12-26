<template>
  <AutoFixHeightPage :show-footer="false">
    <template #header>
      <HeaderBar border :isOfficial="false" :hidden-right="true" :room-name="t('mobile_security.title')" />
    </template>

    <template #container>
      <div class="flex flex-col overflow-auto h-full">
        <div class="flex flex-col p-16px gap-12px">
          <van-cell-group inset>
            <van-cell
              :title="t('mobile_security.change_password')"
              is-link
              @click="router.push(MOBILE_SETTINGS_PASSWORD_PATH)">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-info-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-info-500]" aria-hidden="true">
                    <use href="#lock" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <van-cell
              :title="t('mobile_security.devices')"
              is-link
              :value="deviceCount"
              @click="router.push(MOBILE_SETTINGS_DEVICES_PATH)">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-success-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-success-500]" aria-hidden="true">
                    <use href="#devices" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <!-- 3PID：与桌面「安全设置 → 邮箱 / 手机号」同一组账号服务，用于账号找回 -->
            <van-cell
              data-testid="security-three-pid"
              :title="t('mobile_security.three_pid')"
              :label="t('mobile_security.three_pid_hint')"
              is-link
              @click="router.push(MOBILE_SETTINGS_THREE_PID_PATH)">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-info-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-info-500]" aria-hidden="true">
                    <use href="#mail" />
                  </svg>
                </div>
              </template>
            </van-cell>
          </van-cell-group>

          <div class="text-14px text-[var(--tjg-text-secondary)] mt-16px mb-8px">
            {{ t('mobile_security.encryption_section') }}
          </div>

          <van-cell-group inset>
            <van-cell :title="t('mobile_security.cross_signing')" :label="crossSigningStatus">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-primary-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-primary-500]" aria-hidden="true">
                    <use href="#Security" />
                  </svg>
                </div>
              </template>
              <template #right-icon>
                <van-tag :type="crossSigningEnabled ? 'success' : 'warning'">
                  {{ crossSigningEnabled ? t('mobile_security.enabled') : t('mobile_security.disabled') }}
                </van-tag>
              </template>
            </van-cell>

            <van-cell
              :title="t('mobile_security.key_backup')"
              :label="keyBackupStatus"
              is-link
              @click="showSecureBackup = true">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-warning-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-warning-500]" aria-hidden="true">
                    <use href="#Importing" />
                  </svg>
                </div>
              </template>
              <template #right-icon>
                <van-tag :type="keyBackupEnabled ? 'success' : 'warning'">
                  {{ keyBackupEnabled ? t('mobile_security.enabled') : t('mobile_security.disabled') }}
                </van-tag>
              </template>
            </van-cell>

            <van-cell
              :title="t('mobile_security.secure_backup.title')"
              :label="t('mobile_security.secure_backup.desc')"
              is-link
              @click="showSecureBackup = true">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-warning-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-warning-500]" aria-hidden="true">
                    <use href="#Security" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <van-cell :title="t('mobile_security.export_keys')" is-link @click="handleExportKeys">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-info-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-info-500]" aria-hidden="true">
                    <use href="#download" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <van-cell
              data-testid="security-import-keys"
              :title="t('mobile_security.import_keys')"
              is-link
              @click="triggerImportKeys">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-info-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-info-500]" aria-hidden="true">
                    <use href="#Importing" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <van-cell :title="$t('verification.title')" is-link @click="showDeviceVerify = true">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-primary-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-primary-500]" aria-hidden="true">
                    <use href="#Security" />
                  </svg>
                </div>
              </template>
            </van-cell>
          </van-cell-group>

          <MobileDeviceVerifyDialog
            v-model="showDeviceVerify"
            :user-id="currentUserId"
            :device-id="currentDeviceId"
            @verified="onDeviceVerified" />

          <MobileSecureBackupDialog v-model="showSecureBackup" @complete="onSecureBackupComplete" />
          <input
            ref="importInputRef"
            data-testid="security-import-input"
            class="hidden"
            type="file"
            accept=".json,application/json"
            @change="handleImportKeysChange" />

          <div class="text-14px text-[var(--tjg-text-secondary)] mt-16px mb-8px">
            {{ t('mobile_security.privacy_section') }}
          </div>

          <van-cell-group inset>
            <van-cell
              :title="t('mobile_security.ignored_users')"
              is-link
              :value="ignoredUsersCount"
              @click="router.push(MOBILE_SETTINGS_IGNORED_USERS_PATH)">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-danger-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-danger-500]" aria-hidden="true">
                    <use href="#people-delete-one" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <van-cell
              data-testid="security-invite-permission"
              :title="t('mobile_security.invite_permission')"
              :label="t('mobile_security.invite_permission_hint')"
              is-link
              @click="router.push(MOBILE_SETTINGS_INVITE_PERMISSION_PATH)">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-danger-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-danger-500]" aria-hidden="true">
                    <use href="#people-safe" />
                  </svg>
                </div>
              </template>
            </van-cell>

            <!-- I5：与桌面「隐私设置」共用同一 setting store，双端口径一致 -->
            <van-cell
              data-testid="privacy-show-online-status"
              center
              :title="t('mobile_security.privacy_show_online_status')"
              :label="t('mobile_security.privacy_show_online_status_hint')">
              <template #right-icon>
                <van-switch
                  :model-value="showOnlineStatus"
                  size="20"
                  @update:model-value="handleShowOnlineStatusChange" />
              </template>
            </van-cell>

            <van-cell
              data-testid="privacy-show-typing-status"
              center
              :title="t('mobile_security.privacy_show_typing_status')"
              :label="t('mobile_security.privacy_show_typing_status_hint')">
              <template #right-icon>
                <van-switch
                  :model-value="showTypingStatus"
                  size="20"
                  @update:model-value="handleShowTypingStatusChange" />
              </template>
            </van-cell>

            <van-cell
              data-testid="privacy-send-read-receipts"
              center
              :title="t('mobile_security.privacy_send_read_receipts')"
              :label="t('mobile_security.privacy_send_read_receipts_hint')">
              <template #right-icon>
                <van-switch
                  :model-value="sendReadReceipts"
                  size="20"
                  @update:model-value="handleSendReadReceiptsChange" />
              </template>
            </van-cell>

            <van-cell
              data-testid="privacy-trust-gate-strict"
              center
              :title="t('mobile_security.privacy_trust_gate_strict')"
              :label="t('mobile_security.privacy_trust_gate_strict_hint')">
              <template #right-icon>
                <van-switch
                  :model-value="trustGateStrict"
                  size="20"
                  @update:model-value="handleTrustGateStrictChange" />
              </template>
            </van-cell>
          </van-cell-group>

          <div class="text-14px text-[var(--tjg-text-secondary)] mt-16px mb-8px">
            {{ t('mobile_security.secret_chat_section') }}
          </div>

          <MobilePrivateChatSection />

          <div class="text-14px text-[var(--tjg-text-secondary)] mt-16px mb-8px">
            {{ t('mobile_security.danger_section') }}
          </div>

          <van-cell-group inset>
            <van-cell
              data-testid="security-deactivate"
              :title="t('mobile_security.deactivate_account')"
              is-link
              @click="openDeactivateAccount">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[var(--tjg-color-danger-100)] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-color-danger-500]" aria-hidden="true">
                    <use href="#caution" />
                  </svg>
                </div>
              </template>
            </van-cell>
          </van-cell-group>
        </div>
      </div>
    </template>
  </AutoFixHeightPage>
</template>

<script setup lang="ts">
import { showConfirmDialog, showLoadingToast, showToast } from 'vant'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import MobileDeviceVerifyDialog from '#/components/encryption/MobileDeviceVerifyDialog.vue'
import MobileSecureBackupDialog from '#/components/encryption/MobileSecureBackupDialog.vue'
import MobilePrivateChatSection from '#/components/settings/MobilePrivateChatSection.vue'
import { useSecuritySettings } from '@/composables/encryption/useSecuritySettings'
import { useRefreshOnReactivate } from '@/mobile/composables/useRefreshOnReactivate'
import { matrixAccountService } from '@/services/matrix/user/MatrixAccountService'
import { useLoginFlow } from '@/shared/composables/useLoginFlow'
import { useMatrixStore } from '@/stores/domains/chat/matrix'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { createLogger } from '@/utils/Logger'
import {
  MOBILE_SETTINGS_DEACTIVATE_PATH,
  MOBILE_SETTINGS_DEVICES_PATH,
  MOBILE_SETTINGS_IGNORED_USERS_PATH,
  MOBILE_SETTINGS_INVITE_PERMISSION_PATH,
  MOBILE_SETTINGS_PASSWORD_PATH,
  MOBILE_SETTINGS_THREE_PID_PATH
} from './settingsRoutes'

const logger = createLogger('SecuritySettings')

const { t } = useI18n()
const router = useRouter()
useLoginFlow()

const deviceCount = ref('0')
const ignoredUsersCount = ref('0')
// 交叉签名 / 密钥备份状态统一取自 useSecuritySettings（与桌面 Settings → 安全页同一实现），
// 不再直连 matrixCryptoService.getCryptoStatus()，避免两端各维护一套判定（S9）
const {
  securityKeyConfigured: crossSigningEnabled,
  hasBackup: keyBackupEnabled,
  backupTrust,
  refreshEncryptionStatus,
  exportRecoveryKeys,
  importRecoveryKeys
} = useSecuritySettings()

// I5：移动端隐私开关（与桌面 PrivacySettingsSection 同源 setting store）
const settingStore = useSettingStore()
const showOnlineStatus = computed(() => settingStore.showOnlineStatusEnabled)
const showTypingStatus = computed(() => settingStore.sendTypingNotificationsEnabled)
const sendReadReceipts = computed(() => settingStore.sendReadReceiptsEnabled)
const trustGateStrict = computed(() => settingStore.trustGateStrictEnabled)

function handleShowOnlineStatusChange(value: boolean) {
  settingStore.setShowOnlineStatusEnabled(value)
  showToast(t('mobile_security.privacy_saved'))
}

function handleShowTypingStatusChange(value: boolean) {
  settingStore.setSendTypingNotificationsEnabled(value)
  showToast(t('mobile_security.privacy_saved'))
}

function handleSendReadReceiptsChange(value: boolean) {
  settingStore.setSendReadReceiptsEnabled(value)
  showToast(t('mobile_security.privacy_saved'))
}

function handleTrustGateStrictChange(value: boolean) {
  settingStore.setTrustGateStrict(value)
  showToast(t('mobile_security.privacy_saved'))
}

const importInputRef = ref<HTMLInputElement | null>(null)

function triggerImportKeys() {
  importInputRef.value?.click()
}

const matrixStore = useMatrixStore()
const showDeviceVerify = ref(false)
const showSecureBackup = ref(false)
const currentUserId = computed(() => matrixStore.userId ?? '')
const currentDeviceId = computed(() => matrixStore.deviceId ?? '')
function onDeviceVerified() {
  showToast(t('verification.result.success_title'))
}
function onSecureBackupComplete() {
  void loadSecurityInfo()
}

const crossSigningStatus = computed(() => {
  return crossSigningEnabled.value
    ? t('mobile_security.cross_signing_enabled')
    : t('mobile_security.cross_signing_disabled')
})

const keyBackupStatus = computed(() => {
  if (!keyBackupEnabled.value) return t('mobile_security.key_backup_disabled')
  if (backupTrust.value.level === 'degraded') return t('mobile_security.key_backup_degraded')
  return t('mobile_security.key_backup_enabled')
})

// 首次挂载加载；切 Tab 回来（keep-alive activate）时刷新计数。
// loadSecurityInfo 不驱动整页 loading，无需 silent 参数。
useRefreshOnReactivate(loadSecurityInfo)

async function loadSecurityInfo() {
  try {
    const devices = await matrixAccountService.getDevices()
    deviceCount.value = devices.length.toString()

    const ignoredUsers = await matrixAccountService.getIgnoredUsers()
    ignoredUsersCount.value = ignoredUsers.length.toString()
  } catch (error) {
    logger.error('Failed to load security details', error)
  }

  // 加密/备份状态统一由 useSecuritySettings 汇总（内部 Promise.allSettled，单项失败不影响其余项）
  await refreshEncryptionStatus()
}

async function handleExportKeys() {
  try {
    await showConfirmDialog({
      title: t('mobile_security.export_keys_confirm.title'),
      message: t('mobile_security.export_keys_confirm.message'),
      confirmButtonText: t('mobile_security.export_keys_confirm.confirm'),
      cancelButtonText: t('mobile_security.export_keys_confirm.cancel')
    })

    showLoadingToast({
      message: t('mobile_security.exporting_keys'),
      forbidClick: true
    })

    // 导出与前置判定与桌面端共用 useSecuritySettings → useKeyExport，只有文件名保留移动端格式
    const result = await exportRecoveryKeys(`tjg-keys-${new Date().toISOString().slice(0, 10)}.json`)
    if (result.ok) {
      showToast({
        type: 'success',
        message: t('mobile_security.export_keys_success')
      })
    } else {
      showToast({
        type: 'fail',
        message:
          result.reason === 'encryption-disabled'
            ? t('setting.security.enable_encryption_first')
            : t('mobile_security.export_keys_empty')
      })
    }
  } catch (error) {
    if (error !== 'cancel') {
      logger.error('Failed to export keys', error)
      showToast({
        type: 'fail',
        message: t('mobile_security.export_keys_failed')
      })
    }
  }
}

async function handleImportKeysChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const result = await importRecoveryKeys(file)
  if (result.ok) {
    showToast({
      type: 'success',
      message: t('mobile_security.keys_imported', { count: String(result.imported) })
    })
  } else if (result.reason === 'disabled') {
    showToast({ type: 'fail', message: t('setting.security.enable_encryption_first') })
  } else if (result.reason === 'empty') {
    showToast({ type: 'fail', message: t('mobile_security.import_keys_empty') })
  } else {
    showToast({ type: 'fail', message: t('mobile_security.import_keys_failed') })
  }
}

/**
 * 注销改为独立页面完成三重确认（后果确认 -> MXID 校验 -> 最终确认）。
 *
 * 原先这里只有一个确认对话框，注销不可撤销，单次确认的误操作风险过高。
 */
function openDeactivateAccount() {
  router.push(MOBILE_SETTINGS_DEACTIVATE_PATH)
}
</script>
