<template>
  <van-dialog
    v-model:show="show"
    :title="notConfigured ? t('home.secret_chat.title') : t('home.secret_chat.unlock_title')"
    :show-cancel-button="!notConfigured"
    :show-confirm-button="!notConfigured"
    :confirm-button-text="t('home.secret_chat.unlock_action')"
    :cancel-button-text="t('common.cancel')"
    :before-close="handleBeforeClose">
    <!-- 未配置密码时的可见配置引导（替代仅 toast 后静默挡回） -->
    <div
      v-if="notConfigured"
      class="p-16px flex flex-col gap-12px"
      role="alertdialog"
      data-testid="mobile-secret-chat-not-configured">
      <p class="m-0 text-14px leading-relaxed text-[--tjg-text-secondary]">
        {{ t('home.secret_chat.no_password') }}
      </p>
      <div class="flex justify-end gap-8px">
        <van-button size="small" @click="closeGuide">{{ t('common.cancel') }}</van-button>
        <van-button
          v-if="notConfiguredRoomId"
          size="small"
          :loading="restoring"
          :disabled="restoring"
          data-testid="mobile-secret-chat-restore-normal"
          @click="restoreAsNormal">
          {{ t('home.secret_chat.restore_to_normal') }}
        </van-button>
        <van-button size="small" type="primary" @click="goSettings">
          {{ t('home.secret_chat.go_settings') }}
        </van-button>
      </div>
    </div>
    <div v-else class="p-16px flex flex-col gap-12px">
      <van-field
        v-model="password"
        type="password"
        :label="t('home.secret_chat.password_label')"
        :placeholder="t('home.secret_chat.password_placeholder')"
        :maxlength="64"
        autocomplete="current-password" />
      <div v-if="locked" class="text-12px text-[--tjg-color-danger-500]" data-testid="mobile-secret-chat-lockout">
        {{ t('home.secret_chat.unlock_locked', { seconds: lockRemaining }) }}
      </div>
      <div v-if="failureCount >= 3" class="flex flex-col gap-8px" data-testid="mobile-secret-chat-failure-hint">
        <span class="text-12px text-[--tjg-color-warning-500]">
          {{ t('home.secret_chat.password_incorrect_retry') }}
        </span>
        <van-button size="small" plain type="primary" @click="goSettings">
          {{ t('mobile_security.secret_chat.go_settings') }}
        </van-button>
      </div>
    </div>
  </van-dialog>
</template>

<script setup lang="ts">
import { showToast } from 'vant'
import { computed, onUnmounted, ref } from 'vue'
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
import { MOBILE_SETTINGS_SECURITY_PRIVACY_PATH } from '@/mobile/views/my/settingsRoutes'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { createLogger } from '@/utils/Logger'

/**
 * 移动端私密聊天解锁弹窗（Vant）。
 *
 * 与桌面端 `SecretChatUnlockDialog` 语义对齐：成功时先消费 `pendingPath`、再关闭 gate、最后回跳；
 * 失败时累加失败计数并清空输入，保持弹窗打开。
 */
defineOptions({ name: 'MobileSecretChatUnlockDialog' })

const { t } = useI18n()
const router = useRouter()
const settingStore = useSettingStore()
const logger = createLogger('MobileSecretChatUnlockDialog')
const { visible, notConfigured, notConfiguredRoomId, failureCount } = useSecretChatGate()
const { restoring, restoreToNormal } = useRestorePrivateRoom()

const password = ref('')
const submitting = ref(false)

/** 连续失败达到阈值后进入冷却，阻断无限次暴力尝试 */
const UNLOCK_LOCK_THRESHOLD = 5
const UNLOCK_LOCK_SECONDS = 30
const lockRemaining = ref(0)
const locked = computed(() => lockRemaining.value > 0)
let lockTimer: ReturnType<typeof setInterval> | null = null

const stopLockCountdown = () => {
  if (lockTimer) {
    clearInterval(lockTimer)
    lockTimer = null
  }
  lockRemaining.value = 0
}

const startLockCountdown = () => {
  if (lockTimer) return
  lockRemaining.value = UNLOCK_LOCK_SECONDS
  lockTimer = setInterval(() => {
    lockRemaining.value -= 1
    if (lockRemaining.value <= 0) stopLockCountdown()
  }, 1000)
}

onUnmounted(stopLockCountdown)

const show = computed({
  get: () => visible.value || notConfigured.value,
  set: (value: boolean) => {
    if (!value) {
      password.value = ''
      if (notConfigured.value) {
        closeSecretChatNotConfiguredGuide()
        return
      }
      // 用户取消关闭时必须丢弃回跳目标，否则下次无参 openSecretChatUnlock() 会误用旧房间
      clearSecretChatPendingPath()
      closeSecretChatUnlock()
    }
  }
})

const closeGuide = () => {
  closeSecretChatNotConfiguredGuide()
}

const handleConfirm = async () => {
  if (submitting.value) return
  if (locked.value) {
    showToast({
      type: 'fail',
      message: t('home.secret_chat.unlock_locked', { seconds: lockRemaining.value })
    })
    return
  }
  if (!password.value) {
    showToast({ type: 'fail', message: t('home.secret_chat.password_required') })
    return
  }
  submitting.value = true
  try {
    const ok = await settingStore.unlockSecretChat(password.value)
    if (!ok) {
      const failures = recordSecretChatUnlockFailure()
      if (failures >= UNLOCK_LOCK_THRESHOLD) {
        startLockCountdown()
      }
      password.value = ''
      showToast({ type: 'fail', message: t('home.secret_chat.password_incorrect') })
      return
    }
    const target = consumeSecretChatPendingPath()
    closeSecretChatUnlock()
    // 无回跳目标时保持当前页面：`togglePrivateRoom` 这类「就地解锁」场景没有待跳转路由，
    // 跳私密列表只会把用户丢进一个空列表（且原本的动作仍未执行，需重新触发）。
    if (target) {
      await router.replace(target)
    }
  } catch (err) {
    logger.error('secret chat unlock failed:', err)
    showToast({ type: 'fail', message: t('login.secret_chat.verify_failed') })
  } finally {
    submitting.value = false
  }
}

/** van-dialog before-close：confirm 走校验，失败保持打开；cancel 直接关。 */
const handleBeforeClose = async (action: string): Promise<boolean> => {
  if (action !== 'confirm') {
    password.value = ''
    if (notConfigured.value) {
      closeSecretChatNotConfiguredGuide()
      return true
    }
    clearSecretChatPendingPath()
    return true
  }
  await handleConfirm()
  return false
}

const goSettings = () => {
  password.value = ''
  clearSecretChatPendingPath()
  closeSecretChatNotConfiguredGuide()
  closeSecretChatUnlock()
  void router.replace(MOBILE_SETTINGS_SECURITY_PRIVACY_PATH)
}

/** 未配置密码时的恢复路径：清除该房间服务端私密标记，按普通会话打开。 */
const restoreAsNormal = async () => {
  const roomId = notConfiguredRoomId.value
  if (!roomId) return
  const restored = await restoreToNormal(roomId)
  if (!restored) return
  password.value = ''
  clearSecretChatPendingPath()
  closeSecretChatNotConfiguredGuide()
  closeSecretChatUnlock()
  await router.replace({ name: 'mobileChatMain', params: { roomId } })
}
</script>
