<template>
  <!-- 未验证设备提示（R-1）：安全信号，优先于普通"已加密"提示 -->
  <div v-if="isEncrypted && noticeVisible" class="e2ee-notice" role="status" data-testid="e2ee-unverified-notice">
    <div class="e2ee-notice__content">
      <svg class="e2ee-notice__icon" aria-hidden="true">
        <use href="#encrypted-lock"></use>
      </svg>
      <div class="e2ee-notice__text">
        <span class="e2ee-notice__title">{{ noticeTitle }}</span>
        <span v-if="breakdownText" class="e2ee-notice__breakdown" data-testid="e2ee-notice-breakdown">
          {{ breakdownText }}
        </span>
        <span class="e2ee-notice__desc">{{ noticeDesc }}</span>
      </div>
    </div>
    <div class="e2ee-notice__actions">
      <button
        v-if="crossSigningKeysLost"
        type="button"
        class="e2ee-notice__action e2ee-notice__action--primary"
        data-testid="e2ee-notice-reset-cross-signing"
        @click="emit('resetCrossSigning')">
        {{ t('e2ee.unverified.action_reset') }}
      </button>
      <button
        v-else-if="status === 'failed'"
        type="button"
        class="e2ee-notice__action e2ee-notice__action--primary"
        data-testid="e2ee-notice-retry"
        @click="refresh">
        {{ t('e2ee.unverified.retry') }}
      </button>
      <template v-else>
        <button
          type="button"
          class="e2ee-notice__action"
          data-testid="e2ee-notice-manage-devices"
          @click="emit('manageDevices')">
          {{ t('e2ee.unverified.action_manage') }}
        </button>
        <button
          v-if="!strictActive"
          type="button"
          class="e2ee-notice__action e2ee-notice__action--primary"
          data-testid="e2ee-notice-enable-strict"
          @click="setRoomStrict(true)">
          {{ t('e2ee.unverified.action_strict') }}
        </button>
        <button
          v-else-if="roomOverride === true"
          type="button"
          class="e2ee-notice__action"
          data-testid="e2ee-notice-revert-strict"
          @click="setRoomStrict(false)">
          {{ t('e2ee.unverified.action_revert') }}
        </button>
      </template>
      <button
        type="button"
        class="e2ee-notice__close"
        :aria-label="t('common.close')"
        data-testid="e2ee-notice-dismiss"
        @click="dismissNotice">
        <svg class="e2ee-notice__close-icon" aria-hidden="true">
          <use href="#close"></use>
        </svg>
      </button>
    </div>
  </div>

  <!-- 持久折叠态：保留紧凑安全提示，避免一次关闭永久静音 -->
  <button
    v-else-if="isEncrypted && collapsedNoticeVisible"
    type="button"
    class="e2ee-notice-collapsed"
    :aria-label="collapsedLabel"
    :title="collapsedLabel"
    data-testid="e2ee-notice-collapsed"
    @click="expandNotice">
    <svg class="e2ee-notice-collapsed__icon" aria-hidden="true">
      <use href="#encrypted-lock"></use>
    </svg>
    <span class="e2ee-notice-collapsed__text">{{ collapsedLabel }}</span>
  </button>

  <div v-else-if="isEncrypted && showBanner" class="e2ee-banner" role="status">
    <div class="e2ee-banner__content">
      <svg class="e2ee-banner__lock-icon" aria-hidden="true">
        <use href="#encrypted-lock"></use>
      </svg>
      <div class="e2ee-banner__text">
        <span class="e2ee-banner__title">{{ t('e2ee.banner.title') }}</span>
        <span class="e2ee-banner__desc">{{ t('e2ee.banner.desc') }}</span>
      </div>
    </div>
    <button type="button" class="e2ee-banner__close" :aria-label="t('common.close')" @click="dismiss">
      <svg class="e2ee-banner__close-icon" aria-hidden="true">
        <use href="#close"></use>
      </svg>
    </button>
  </div>
  <div v-else-if="isEncrypted" class="e2ee-indicator" :title="t('e2ee.banner.title')">
    <svg class="e2ee-indicator__icon" aria-hidden="true">
      <use href="#encrypted-lock"></use>
    </svg>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEncryption } from '@/composables/encryption/useEncryption'
import { useRoomStrictness } from '@/composables/encryption/useRoomStrictness'
import {
  type CrossSigningState,
  classifyCrossSigningState,
  isCrossSigningKeysLost
} from '@/services/matrix/crypto/crossSigningState'

const { t } = useI18n()

const props = defineProps<{
  roomId: string
}>()

const emit = defineEmits<{
  manageDevices: []
  resetCrossSigning: []
}>()

const { isRoomEncrypted, getCrossSigningStatus } = useEncryption()
const { unverifiedCount, unverifiedBreakdown, status, strictActive, roomOverride, setRoomStrict, refresh } =
  useRoomStrictness(() => props.roomId || null)

const isEncrypted = ref(false)
/** 交叉签名健康状态（O-6）：公钥存在但私钥丢失时提示重置，而不是笼统说「未验证」 */
const crossSigningState = ref<CrossSigningState>('unknown')
const crossSigningKeysLost = computed(() => isCrossSigningKeysLost(crossSigningState.value))
const dismissed = ref(false)
/**
 * 未验证设备提示折叠状态按房间持久化：折叠后仍保留紧凑的安全提示，
 * 避免一次点击永久静音，同时降低重复大横幅的干扰。
 */
const noticeCollapsed = ref(false)
const COLLAPSED_PREFIX = 'tjg-e2ee-unverified-collapsed-'

const STORAGE_KEY = computed(() => `tjg-e2ee-banner-dismissed-${props.roomId}`)

const hasUnverified = computed(() => status.value === 'ready' && (unverifiedCount.value ?? 0) > 0)
const noticeVisible = computed(
  () => !noticeCollapsed.value && (hasUnverified.value || status.value === 'failed' || crossSigningKeysLost.value)
)
const collapsedNoticeVisible = computed(
  () => noticeCollapsed.value && (hasUnverified.value || status.value === 'failed' || crossSigningKeysLost.value)
)
const showBanner = computed(() => !dismissed.value)

const noticeTitle = computed(() => {
  if (crossSigningKeysLost.value) return t('e2ee.unverified.title_keys_lost')
  if (status.value === 'failed') return t('e2ee.unverified.query_failed_title')
  if ((unverifiedBreakdown.value?.currentDeviceCount ?? 0) > 0) return t('e2ee.unverified.title_self')
  return t('e2ee.unverified.title', { count: unverifiedCount.value ?? 0 })
})

const breakdownText = computed(() => {
  if (crossSigningKeysLost.value) return ''
  if (status.value !== 'ready' || !unverifiedBreakdown.value) return ''
  const breakdown = unverifiedBreakdown.value
  return t('e2ee.unverified.breakdown', {
    self: breakdown.currentDeviceCount,
    history: breakdown.historicalDeviceCount,
    peers: breakdown.peerDeviceCount
  })
})

const noticeDesc = computed(() => {
  if (crossSigningKeysLost.value) return t('e2ee.unverified.desc_keys_lost')
  if (status.value === 'failed') return t('e2ee.unverified.query_failed_desc')
  if (strictActive.value) {
    return t('e2ee.unverified.strict_on_desc', { count: unverifiedCount.value ?? 0 })
  }
  return t('e2ee.unverified.desc')
})

const collapsedLabel = computed(() => {
  if (crossSigningKeysLost.value) return t('e2ee.unverified.title_keys_lost')
  if (status.value === 'failed') return t('e2ee.unverified.query_failed_title')
  return t('e2ee.unverified.collapsed', { count: unverifiedCount.value ?? 0 })
})

async function loadCrossSigningState() {
  if (typeof getCrossSigningStatus !== 'function') return
  try {
    crossSigningState.value = classifyCrossSigningState(await getCrossSigningStatus())
  } catch {
    crossSigningState.value = 'unknown'
  }
}

function dismiss() {
  dismissed.value = true
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(STORAGE_KEY.value, '1')
  }
}

function collapsedKey(roomId: string) {
  return `${COLLAPSED_PREFIX}${roomId}`
}

function dismissNotice() {
  noticeCollapsed.value = true
  if (props.roomId && typeof localStorage !== 'undefined') {
    localStorage.setItem(collapsedKey(props.roomId), '1')
  }
}

function expandNotice() {
  noticeCollapsed.value = false
  if (props.roomId && typeof localStorage !== 'undefined') {
    localStorage.removeItem(collapsedKey(props.roomId))
  }
}

function readDismissed(roomId: string) {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(`tjg-e2ee-banner-dismissed-${roomId}`) === '1'
}

function readCollapsed(roomId: string) {
  if (!roomId || typeof localStorage === 'undefined') return false
  return localStorage.getItem(collapsedKey(roomId)) === '1'
}

onMounted(async () => {
  dismissed.value = readDismissed(props.roomId)
  noticeCollapsed.value = readCollapsed(props.roomId)
  void loadCrossSigningState()
  if (props.roomId) {
    isEncrypted.value = await isRoomEncrypted(props.roomId)
  }
})

watch(
  () => props.roomId,
  async (newId) => {
    // 折叠状态按房间隔离：每个房间读取自己的持久化状态
    noticeCollapsed.value = readCollapsed(newId)
    if (!newId) {
      isEncrypted.value = false
      return
    }
    dismissed.value = readDismissed(newId)
    isEncrypted.value = await isRoomEncrypted(newId)
  }
)
</script>

<style scoped>
.e2ee-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  margin: 0 12px 8px;
  border-radius: 10px;
  background: var(--tjg-color-warning-100, var(--tjg-color-primary-100));
  border: 1px solid var(--tjg-color-warning-300, var(--tjg-color-primary-200));
}

.e2ee-notice__content {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.e2ee-notice__icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--tjg-color-warning-500, var(--tjg-color-primary-500));
}

.e2ee-notice__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.e2ee-notice__title {
  font-size: 13px;
  font-weight: 500;
}

.e2ee-notice__breakdown {
  font-size: 12px;
  color: var(--tjg-text-secondary);
}

.e2ee-notice__desc {
  font-size: 11px;
  color: var(--tjg-text-tertiary);
}

.e2ee-notice-collapsed {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 6px;
  margin: 0 12px 8px;
  padding: 3px 8px;
  border: 1px solid var(--tjg-color-warning-400);
  border-radius: 6px;
  background: var(--tjg-color-warning-100);
  color: var(--tjg-color-warning-700);
  font-size: 12px;
  cursor: pointer;
}

.e2ee-notice-collapsed__icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.e2ee-notice-collapsed__text {
  white-space: nowrap;
}

.e2ee-notice__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.e2ee-notice__action {
  padding: 2px 8px;
  border: 1px solid var(--tjg-color-primary-200);
  border-radius: 6px;
  background: transparent;
  color: var(--tjg-text-secondary);
  font-size: 12px;
  cursor: pointer;
}

.e2ee-notice__action--primary {
  border-color: var(--tjg-color-primary-500);
  color: var(--tjg-color-primary-500);
}

.e2ee-notice__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tjg-text-tertiary);
  cursor: pointer;
}

.e2ee-notice__close-icon {
  width: 12px;
  height: 12px;
}

.e2ee-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 14px;
  margin: 0 12px 8px;
  border-radius: 10px;
  background: linear-gradient(135deg, var(--tjg-color-primary-100) 0%, var(--tjg-color-primary-50) 100%);
  border: 1px solid var(--tjg-color-primary-200);
}

.e2ee-banner__content {
  display: flex;
  align-items: center;
  gap: 10px;
}

.e2ee-banner__lock-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--tjg-color-primary-500);
}

.e2ee-banner__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.e2ee-banner__title {
  font-size: 13px;
  font-weight: 500;
  color: var(--tjg-color-primary-500);
}

.e2ee-banner__desc {
  font-size: 11px;
  color: var(--tjg-text-tertiary);
}

.e2ee-banner__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tjg-text-tertiary);
  cursor: pointer;
  flex-shrink: 0;
}

.e2ee-banner__close:hover {
  background: var(--tjg-color-primary-100);
  color: var(--tjg-text-primary);
}

.e2ee-banner__close-icon {
  width: 12px;
  height: 12px;
}

.e2ee-indicator {
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
}

.e2ee-indicator__icon {
  width: 14px;
  height: 14px;
  color: var(--tjg-color-primary-500);
  opacity: 0.7;
}
</style>
