<template>
  <form
    data-testid="mobile-login-form"
    class="text-center w-80% max-w-375px flex flex-col gap-16px"
    @submit.prevent="handleSubmit">
    <!-- Homeserver 地址输入框 -->
    <div class="homeserver-wrap">
      <van-field
        id="mobile-login-homeserver"
        v-model="homeserverUrl"
        name="homeserver"
        :placeholder="t('login.input.homeserver.placeholder')"
        :title="t('login.input.homeserver.toggle_title')"
        :error-message="showHomeserverError ? homeserverError : ''"
        :aria-invalid="showHomeserverError ? 'true' : 'false'"
        :aria-describedby="homeserverDescribedBy"
        clearable
        autocomplete="off"
        :spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        :right-icon="showHomeserverAdvanced ? 'arrow-up' : 'arrow-down'"
        @click-right-icon="showHomeserverAdvanced = !showHomeserverAdvanced"
        @blur="handleHomeserverBlur"
        class="homeserver-field" />
      <!-- 高级服务器提示折叠区域 -->
      <transition name="homeserver-advanced">
        <div v-if="showHomeserverAdvanced" id="mobile-login-homeserver-hint" class="homeserver-hint show">
          <svg
            class="size-11px flex-shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
          <span>{{ t('login.input.homeserver.advanced_hint') }}</span>
        </div>
      </transition>
    </div>

    <div class="relative w-full">
      <van-field
        :class="{ 'pl-22px': loginHistories.length > 0 }"
        v-model="userInfo.account"
        name="username"
        :placeholder="accountPH"
        @focus="accountPH = ''"
        @blur="accountPH = t('login.mobile.input.account_placeholder')"
        clearable
        autocomplete="username"
        :spellcheck="false"
        autocorrect="off"
        autocapitalize="off">
        <template #right-icon>
          <div v-clickable v-if="loginHistories.length > 0" @click="arrowStatus = !arrowStatus">
            <svg v-if="!arrowStatus" class="down w-18px h-18px color-[--chat-text-color]" aria-hidden="true">
              <use href="#down"></use>
            </svg>
            <svg v-else class="down w-18px h-18px color-[--chat-text-color]" aria-hidden="true">
              <use href="#up"></use>
            </svg>
          </div>
        </template>
      </van-field>

      <!-- 账号选择框 -->
      <div
        v-if="loginHistories.length > 0 && arrowStatus"
        class="account-box absolute top-full left-0 w-full max-h-140px bg-[--tjg-surface-elevated] mt-8px z-99 rounded-8px p-8px box-border border border-(1px solid [--login-dropdown-border])">
        <div class="max-h-120px overflow-y-auto">
          <div
            v-for="item in loginHistories"
            :key="item.account"
            @click="onSelectAccount(item)"
            class="p-8px hover:bg-[--tjg-surface-panel-muted] hover:rounded-[var(--tjg-radius-md)]">
            <div class="flex-between-center">
              <img
                :src="AvatarUtils.getAvatarUrl(item.avatar)"
                :alt="t('mobile_contact.avatar.user')"
                class="size-28px bg-[--tjg-text-disabled] rounded-50% object-cover" />
              <p class="text-14px color-[--chat-text-color]">{{ item.account }}</p>
              <svg
                @click.stop="emit('delete-account', item)"
                class="w-12px h-12px"
                v-clickable="t('login.button.remove_account')">
                <use href="#close"></use>
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>

    <van-field
      class="pl-22px mt-8px"
      v-model="userInfo.password"
      name="password"
      :type="showLoginPassword ? 'text' : 'password'"
      :placeholder="passwordPH"
      @focus="passwordPH = ''"
      @blur="passwordPH = t('login.mobile.input.code_placeholder')"
      clearable
      autocomplete="current-password"
      :spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      :right-icon="showLoginPassword ? 'eye-o' : 'closed-eye'"
      @click-right-icon="showLoginPassword = !showLoginPassword" />

    <div class="flex justify-end">
      <van-button class="forget-password-btn" size="small" plain type="primary" @click="emit('forget-password')">
        {{ t('login.mobile.forget_code') }}
      </van-button>
    </div>

    <van-button
      data-testid="mobile-login-submit"
      native-type="submit"
      :loading="loading"
      :disabled="loginDisabled"
      :aria-label="loginText"
      :aria-busy="loading ? 'true' : 'false'"
      block
      class="mt-8px mb-8px gradient-button">
      <span>{{ loginText }}</span>
    </van-button>

    <!-- 协议 -->
    <div class="flex items-center justify-center gap-6px w-full mt-8px">
      <van-checkbox
        v-model="protocol"
        shape="square"
        icon-size="16px"
        :aria-label="t('login.term.checkout.agree_label')" />
      <div class="text-12px color-[--tjg-text-secondary] cursor-default lh-14px">
        <span>{{ t('login.term.checkout.text1') }}</span>
        <span
          v-clickable
          @click.stop="emit('to-service-agreement')"
          class="color-[--tjg-color-primary-600] cursor-pointer">
          {{ t('login.term.checkout.text2') }}
        </span>
        <span>{{ t('login.term.checkout.text3') }}</span>
        <span
          v-clickable
          @click.stop="emit('to-privacy-agreement')"
          class="color-[--tjg-color-primary-600] cursor-pointer">
          {{ t('login.term.checkout.text4') }}
        </span>
      </div>
    </div>
  </form>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { isPotentialHomeserverInput, normalizeHttpUrl } from '@/services/backend'
import type { UserInfoType } from '@/services/types'
import { useLoginHistoriesStore } from '@/stores/domains/user/loginHistory'
import { AvatarUtils } from '@/utils/AvatarUtils'

/** 登录表单使用的用户信息子集（与 useLoginFlow 返回的 info 结构一致） */
interface LoginUserInfo {
  account: string
  password: string
  avatar: string
  name: string
  uid: string
}

const props = defineProps<{
  userInfo: LoginUserInfo
  loading: boolean
  loginText: string
  loginDisabled: boolean
  activeTab: 'login' | 'register'
}>()

const emit = defineEmits<{
  (e: 'update:protocol', value: boolean): void
  (e: 'update:homeserverUrl', value: string): void
  (e: 'select-account', item: UserInfoType): void
  (e: 'delete-account', item: UserInfoType): void
  (e: 'forget-password'): void
  (e: 'login'): void
  (e: 'to-service-agreement'): void
  (e: 'to-privacy-agreement'): void
}>()

const { t } = useI18n()
const loginHistoriesStore = useLoginHistoriesStore()
const { loginHistories } = storeToRefs(loginHistoriesStore)

const protocol = defineModel<boolean>('protocol', { default: true })
const homeserverUrl = defineModel<string>('homeserverUrl', { default: '' })

const accountPH = ref(t('login.mobile.input.account_placeholder'))
const passwordPH = ref(t('login.mobile.input.code_placeholder'))
const arrowStatus = ref(false)
const showLoginPassword = ref(false)
const showHomeserverAdvanced = ref(false)
const homeserverTouched = ref(false)

const homeserverError = computed(() => {
  const value = homeserverUrl.value.trim()
  if (!value) {
    return t('login.server_config.homeserver_empty')
  }
  return isPotentialHomeserverInput(value) ? '' : t('login.server_config.homeserver_invalid')
})
const showHomeserverError = computed(() => homeserverTouched.value && !!homeserverError.value)
const homeserverDescribedBy = computed(() =>
  showHomeserverAdvanced.value ? 'mobile-login-homeserver-hint' : undefined
)

/** 失焦时校验：非法地址只提示不改写，合法地址补齐协议后写回 */
const handleHomeserverBlur = () => {
  homeserverTouched.value = true
  if (homeserverError.value) {
    return
  }
  homeserverUrl.value = normalizeHttpUrl(homeserverUrl.value)
}

const handleSubmit = () => {
  if (props.loading || props.loginDisabled) return
  emit('login')
}

const onSelectAccount = (item: UserInfoType) => {
  emit('select-account', item)
  arrowStatus.value = false
}

const resetLoginForm = () => {
  props.userInfo.account = ''
  props.userInfo.password = ''
  props.userInfo.avatar = ''
  props.userInfo.uid = ''
  props.userInfo.name = ''
  accountPH.value = t('login.mobile.input.account_placeholder')
  passwordPH.value = t('login.mobile.input.code_placeholder')
  arrowStatus.value = false
}

const closeMenu = (event: MouseEvent) => {
  const target = event.target as Element
  if (!target.matches('.account-box, .account-box *, .down')) {
    arrowStatus.value = false
  }
}

watch(
  () => loginHistories.value.length,
  (len) => {
    if (len === 0) {
      arrowStatus.value = false
    }
  }
)

watch(
  () => props.activeTab,
  (newTab) => {
    if (newTab === 'register') {
      resetLoginForm()
    }
  }
)

onMounted(() => {
  window.addEventListener('click', closeMenu, true)
})

onUnmounted(() => {
  window.removeEventListener('click', closeMenu, true)
})
</script>

<style scoped lang="scss">
@use '@/styles/scss/login-fields';
@use '@/styles/scss/login';

/* 移动端 homeserver 输入框容器 */
.homeserver-wrap {
  position: relative;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.homeserver-field {
  --van-field-height: 48px;
  --van-field-control-height: 48px;
  --van-field-input-color: var(--tjg-text-primary);
  --van-field-placeholder-color: var(--tjg-text-secondary);
  --van-field-border-color: var(--tjg-border-strong);
}

.homeserver-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 0;
  margin-top: -4px;
  font-size: 12px;
  color: var(--tjg-text-secondary);
  line-height: 1.6;
  transition: max-height var(--tjg-motion-duration-slow) ease;
  overflow: hidden;
  max-height: 0;

  &.show {
    max-height: 60px;
  }

  svg {
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
}

.homeserver-advanced-enter-active,
.homeserver-advanced-leave-active {
  transition:
    opacity 0.25s ease,
    max-height 0.25s ease;
  overflow: hidden;
  max-height: 60px;
}

.homeserver-advanced-enter-from,
.homeserver-advanced-leave-to {
  opacity: 0;
  max-height: 0;
}

/* A11Y-M：「忘记密码」是 plain primary，默认取 Vant 蓝 #1989fa，对白底仅 3.50:1；
   局部改用 primary-700（>=7:1），不污染全局 Vant 主题。 */
.forget-password-btn {
  --van-button-primary-background: var(--tjg-color-primary-700);
}
</style>
