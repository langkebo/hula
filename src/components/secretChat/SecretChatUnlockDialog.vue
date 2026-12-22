<template>
  <n-modal
    v-model:show="show"
    preset="card"
    class="secret-chat-unlock"
    :title="notConfigured ? t('home.secret_chat.title') : t('login.secret_chat.title')"
    :bordered="false"
    :mask-closable="false"
    :close-on-esc="true"
    @after-leave="handleAfterLeave">
    <!-- 未配置密码时的可见配置引导（替代仅 toast 后静默挡回） -->
    <div
      v-if="notConfigured"
      class="flex flex-col gap-12px"
      role="alertdialog"
      data-testid="secret-chat-not-configured">
      <div class="text-(13px [--tjg-text-secondary]) leading-relaxed">
        {{ t('home.secret_chat.no_password') }}
      </div>
      <div class="flex justify-end gap-8px">
        <n-button @click="handleCancel">{{ t('common.cancel') }}</n-button>
        <n-button
          v-if="notConfiguredRoomId"
          :loading="restoring"
          :disabled="restoring"
          data-testid="secret-chat-restore-normal"
          @click="handleRestoreToNormal">
          {{ t('home.secret_chat.restore_to_normal') }}
        </n-button>
        <n-button type="primary" @click="handleGoSettings">{{ t('home.secret_chat.go_settings') }}</n-button>
      </div>
    </div>
    <div v-else class="flex flex-col gap-12px">
      <div class="text-(13px [--tjg-text-tertiary]) leading-relaxed">
        {{ t('login.secret_chat.unlock_description') }}
      </div>

      <n-input
        v-model:value="password"
        type="password"
        show-password-on="click"
        size="large"
        :placeholder="t('login.secret_chat.password_placeholder')"
        :disabled="loading"
        v-bind="errorMsg ? { status: 'error' } : {}"
        @keyup.enter="handleUnlock" />

      <div v-if="errorMsg" class="text-(12px [--tjg-color-danger-500])" role="alert">
        {{ errorMsg }}
      </div>

      <div class="flex justify-end gap-8px">
        <n-button :disabled="loading" @click="handleCancel">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" :loading="loading" :disabled="!password" @click="handleUnlock">
          {{ t('login.secret_chat.confirm') }}
        </n-button>
      </div>
    </div>
  </n-modal>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useRestorePrivateRoom } from '@/composables/secretChat/useRestorePrivateRoom'
import {
  clearSecretChatPendingPath,
  closeSecretChatNotConfiguredGuide,
  closeSecretChatUnlock,
  consumeSecretChatPendingPath,
  recordSecretChatUnlockFailure,
  useSecretChatGate
} from '@/composables/secretChat/useSecretChatGate'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { createLogger } from '@/utils/Logger'

/**
 * 私密聊天解锁对话框（应用内，非独立窗口）。
 *
 * 解锁成功：进入内存态解锁（`secretChatSession`），随后回跳到守卫记录的 `pendingPath`。
 * 失败：清空输入并累加失败计数；不泄露「密码是否存在」以外的任何信息。
 */
defineOptions({ name: 'SecretChatUnlockDialog' })

const { t } = useI18n()
const router = useRouter()
const settingStore = useSettingStore()
const logger = createLogger('SecretChatUnlockDialog')

const { visible, notConfigured, notConfiguredRoomId } = useSecretChatGate()
const { restoring, restoreToNormal } = useRestorePrivateRoom()

const show = computed({
  get: () => visible.value || notConfigured.value,
  set: (value: boolean) => {
    if (!value) {
      if (notConfigured.value) {
        closeSecretChatNotConfiguredGuide()
        return
      }
      clearSecretChatPendingPath()
      closeSecretChatUnlock()
    }
  }
})

const password = ref('')
const loading = ref(false)
const errorMsg = ref('')

const handleUnlock = async () => {
  if (!password.value || loading.value) return
  loading.value = true
  errorMsg.value = ''
  try {
    const ok = await settingStore.unlockSecretChat(password.value)
    if (!ok) {
      const attempts = recordSecretChatUnlockFailure()
      errorMsg.value =
        attempts >= 3 ? t('login.secret_chat.password_incorrect_retry') : t('login.secret_chat.password_incorrect')
      password.value = ''
      return
    }
    const target = consumeSecretChatPendingPath()
    closeSecretChatUnlock()
    await router.push(target ?? '/secretChat')
  } catch (err) {
    logger.error('secret chat unlock failed:', err)
    errorMsg.value = t('login.secret_chat.verify_failed')
  } finally {
    loading.value = false
  }
}

const handleCancel = () => {
  if (notConfigured.value) {
    closeSecretChatNotConfiguredGuide()
    return
  }
  clearSecretChatPendingPath()
  closeSecretChatUnlock()
}

const handleGoSettings = () => {
  closeSecretChatNotConfiguredGuide()
  clearSecretChatPendingPath()
  closeSecretChatUnlock()
  void router.push('/settings?tab=securityPrivacy')
}

/** 未配置密码时的恢复路径：清除该房间服务端私密标记，按普通会话打开。 */
const handleRestoreToNormal = async () => {
  const roomId = notConfiguredRoomId.value
  if (!roomId) return
  const restored = await restoreToNormal(roomId)
  if (!restored) return
  closeSecretChatNotConfiguredGuide()
  clearSecretChatPendingPath()
  closeSecretChatUnlock()
  await router.push({ name: 'message', params: { roomId } })
}

const handleAfterLeave = () => {
  password.value = ''
  errorMsg.value = ''
}
</script>

<style scoped>
.secret-chat-unlock {
  width: 360px;
  max-width: calc(100vw - 32px);
}
</style>
