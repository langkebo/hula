<template>
  <n-config-provider :theme="naiveTheme">
    <div data-tauri-drag-region class="login-box-container relative isolate rounded-8px select-none flex flex-col">
      <div aria-hidden="true" class="login-box absolute inset-0 -z-1 rounded-8px pointer-events-none" />
      <ActionBar :max-w="false" :shrink="false" proxy class="shrink-0" />

      <div class="flex flex-col login-body">
        <ManualLoginForm
          v-if="uiState === 'manual'"
          class="w-full"
          v-model:login-info="loginInfo"
          v-model:protocol="protocol"
          v-model:homeserver-url="homeserverUrl"
          :loading="loading"
          :login-disabled="loginDisabled"
          :login-text="loginText"
          :login-status="loginStatus"
          :last-login-error="lastLoginError"
          @login="normalLogin('PC', true, false)"
          @retry="retryLogin"
          @open-service-agreement="openServiceAgreement"
          @open-privacy-agreement="openPrivacyAgreement" />

        <AutoLoginForm
          v-else-if="uiState === 'auto'"
          :loading="loading"
          :login-disabled="loginDisabled"
          :login-text="loginText"
          :user-info="userStore.userInfo"
          @login="triggerAutoLogin" />

        <div v-if="uiState !== 'auto'" class="w-full flex justify-center shrink-0 login-divider">
          <ThirdPartyLogin
            :login-context="loginContext"
            :cas-enabled="casAvailable"
            :cas-login="startCasLogin"
            :sso-enabled="ssoAvailable"
            :sso-login="startSsoLogin" />
        </div>

        <LoginBottomBar
          class="shrink-0 w-full login-divider"
          :mode="uiState"
          :guest-supported="guestSupported"
          @switch-to-qr="router.push('/qrCode')"
          @cancel-auto-login="cancelAutoLoginAndShowManual"
          @remove-account="removeStoredAccount"
          @open-register="router.push('/register')"
          @open-forget-password="openForgetPasswordWindow"
          @open-server-config="showServerConfig = true"
          @guest-login="guestLogin" />
      </div>

      <ServerConfigModal
        v-model:show="showServerConfig"
        v-model:homeserver-url="homeserverUrl"
        v-model:identity-server-url="identityServerUrl" />

      <n-modal
        :show="mfaRequired"
        preset="card"
        :title="t('login.mfa.title')"
        class="w-360px"
        :mask-closable="false"
        :close-on-esc="false"
        :closable="false"
        role="dialog"
        aria-modal="true">
        <div class="flex flex-col gap-3">
          <p class="text-sm text-[--text-color]">{{ t('login.mfa.description') }}</p>
          <n-input
            v-model:value="mfaCodeInput"
            :placeholder="t('login.mfa.placeholder')"
            maxlength="6"
            inputmode="numeric"
            autofocus
            @keyup.enter="handleSubmitMfa" />
          <p v-if="mfaError" class="text-sm text-[--tjg-color-danger-500]">{{ mfaError }}</p>
          <div class="flex justify-end gap-2">
            <n-button :disabled="loading" @click="handleCancelMfa">{{ t('login.mfa.cancel') }}</n-button>
            <n-button type="primary" :loading="loading" :disabled="!canSubmitMfa" @click="handleSubmitMfa">
              {{ t('login.mfa.submit') }}
            </n-button>
          </div>
        </div>
      </n-modal>
    </div>
  </n-config-provider>
</template>

<script setup lang="ts">
import { LogicalSize } from '@tauri-apps/api/dpi'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { darkTheme, lightTheme } from 'naive-ui'
import type { Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useWindow } from '@/composables/common/useWindow'
import router from '@/router'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useUserStore } from '@/stores/domains/user/user'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'
import { isDesktop } from '@/utils/PlatformConstants'
import AutoLoginForm from './AutoLoginForm.vue'
import { useCasLogin } from './hooks/useCasLogin'
import { useSsoCallback } from './hooks/useSsoCallback'
import { useSsoLogin } from './hooks/useSsoLogin'
import LoginBottomBar from './LoginBottomBar.vue'
import ManualLoginForm from './ManualLoginForm.vue'
import ServerConfigModal from './ServerConfigModal.vue'
import ThirdPartyLogin, { type ThirdPartyLoginContext } from './ThirdPartyLogin.vue'
import { useLoginOrchestrator } from './useLoginOrchestrator'

const logger = createLogger('Login')
const { t } = useI18n()
const settingStore = useSettingStore()
const userStore = useUserStore()
const naiveTheme = computed(() => (settingStore.themeContent === 'dark' ? darkTheme : lightTheme))
const { createWebviewWindow } = useWindow()

const {
  normalLogin,
  guestLogin,
  ssoLogin,
  guestSupported,
  retryLogin,
  loading,
  loginText,
  loginDisabled,
  loginStatus,
  lastLoginError,
  mfaRequired,
  mfaError,
  submitMfaCode,
  cancelMfa,
  loginInfo,
  uiState,
  protocol,
  homeserverUrl,
  identityServerUrl,
  showServerConfig,
  triggerAutoLogin,
  cancelAutoLoginAndShowManual,
  removeStoredAccount,
  openServiceAgreement,
  openPrivacyAgreement,
  init,
  mount,
  cleanup
} = useLoginOrchestrator()

const {
  casAvailable,
  detect: detectCasLogin,
  registerListener: registerCasListener,
  startCasLogin
} = useCasLogin({
  onToken: ssoLogin
})

const { ssoAvailable, detect: detectSsoLogin, startSsoLogin } = useSsoLogin()
const { handleSsoLoginCallback } = useSsoCallback({ loading, loginText, loginDisabled })

const loginContext: ThirdPartyLoginContext = {
  homeserverUrl: homeserverUrl as Ref<string>,
  identityServerUrl: identityServerUrl as Ref<string>,
  loading,
  loginDisabled
}

/** 管理员 MFA 动态验证码输入 */
const mfaCodeInput = ref('')
const canSubmitMfa = computed(() => /^\d{6}$/.test(mfaCodeInput.value.trim()))

const handleSubmitMfa = () => {
  if (!canSubmitMfa.value || loading.value) return
  void submitMfaCode(mfaCodeInput.value)
}

const handleCancelMfa = () => {
  mfaCodeInput.value = ''
  cancelMfa()
}

// 每次弹出挑战时清空上一次输入，避免误用旧验证码
watch(mfaRequired, (required) => {
  if (required) mfaCodeInput.value = ''
})

/** 找回密码窗口：允许缩放并内部滚动，小屏/高 DPI 下内容仍可完整触达 */
const openForgetPasswordWindow = () => {
  void createWebviewWindow(t('login.option.items.forget'), 'forgetPassword', 600, 600, undefined, true)
}

onBeforeMount(async () => {
  await init()
})

onMounted(async () => {
  // SSO 回调优先：URL 带 loginToken 时直接完成登录，避免与自动登录竞争
  await handleSsoLoginCallback()
  await mount()
  // CAS / SSO 能力探测与登录页展示不互相阻塞：探测失败时入口保持隐藏
  await detectCasLogin()
  await registerCasListener()
  await detectSsoLogin()
  // 显式设置窗口尺寸为 420x580（按原型 TJG-prototype.html），覆盖 tauri-plugin-window-state 恢复的旧尺寸
  if (isDesktop() && hasTauriRuntime()) {
    try {
      const win = getCurrentWindow()
      await win.setSize(new LogicalSize(420, 580))
    } catch (e) {
      logger.warn('Failed to set window size:', e)
    }
  }
})

onUnmounted(() => {
  cleanup()
})
</script>

<style lang="scss">
@use '@/styles/scss/global/login-bg';
@use '@/styles/scss/login';

.login-box-container {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  box-sizing: border-box;
}

.login-body {
  flex: 1 1 0%;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--tjg-space-5) var(--tjg-space-8);
  /* 小屏或系统 DPI/字体放大时内容可滚动，避免固定窗口高度裁切表单 */
  overflow-y: auto;
}

.login-divider {
  margin-top: var(--tjg-space-4);
}
</style>
