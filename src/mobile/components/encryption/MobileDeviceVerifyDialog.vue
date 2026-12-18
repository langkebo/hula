<template>
  <van-dialog
    v-model:show="visible"
    :title="dialogTitle"
    :show-cancel-button="false"
    :show-confirm-button="false"
    close-on-click-overlay
    @closed="handleClose">
    <div class="px-4 py-4">
      <!-- intro: Select verification mode -->
      <div v-if="step === 'intro'" class="flex flex-col gap-3">
        <van-button block @click="() => startSas()">
          {{ $t('verification.methods.sas') }}
        </van-button>
      </div>

      <!-- pending: Loading spinner -->
      <div v-else-if="step === 'pending'" class="flex flex-col items-center gap-3">
        <van-loading />
        <span>{{ $t('verification.sas.waiting') }}</span>
        <van-button size="small" @click="cancel">{{ $t('common.cancel') }}</van-button>
      </div>

      <!-- showKey: SAS emoji display -->
      <div v-else-if="step === 'showKey'" class="flex flex-col items-center gap-4">
        <div class="grid grid-cols-4 gap-2">
          <div v-for="(emoji, i) in emojis" :key="i" class="text-center">
            <span class="text-2xl">{{ emoji.emoji }}</span>
            <p class="text-xs text-[--text-secondary]">{{ emoji.description }}</p>
          </div>
        </div>
        <div v-if="sasDecimal.length > 0" class="flex flex-col items-center gap-1">
          <span class="text-xs text-[--text-secondary]">
            {{ $t('setting.encryption.device_verify_dialog.sas_decimal_label') }}
          </span>
          <span class="font-mono text-base font-bold tracking-wider">{{ sasDecimal.join(' ') }}</span>
        </div>
        <div class="flex gap-3">
          <van-button type="danger" @click="mismatch">{{ $t('verification.sas.mismatch') }}</van-button>
          <van-button type="primary" @click="match">{{ $t('verification.sas.match') }}</van-button>
        </div>
      </div>

      <!-- success -->
      <div v-else-if="step === 'success'" class="flex flex-col items-center gap-3 py-8">
        <van-icon name="success" size="48" :color="successColor" />
        <span>{{ $t('verification.result.success_desc') }}</span>
      </div>

      <!-- awaiting: 本端已确认，但对端尚未确认（设备还未进入已验证状态） -->
      <div v-else-if="step === 'awaiting'" class="flex flex-col items-center gap-3 py-8">
        <van-icon name="clock-o" size="48" :color="warningColor" />
        <span>{{ $t('verification.result.awaiting_desc') }}</span>
      </div>

      <!-- failed: 明确失败并允许重试（不得静默成功或降级为指纹） -->
      <div v-else-if="step === 'failed'" class="flex flex-col items-center gap-3 py-8">
        <van-icon name="warning" size="48" :color="dangerColor" />
        <span>{{ errorMessage || $t('verification.result.failed_desc') }}</span>
        <div class="flex gap-3">
          <van-button size="small" @click="cancel">{{ $t('common.cancel') }}</van-button>
          <van-button v-if="canRetry" size="small" type="primary" @click="() => retry()">
            {{ $t('common.retry') }}
          </van-button>
        </div>
      </div>

      <!-- rejected / cancelled -->
      <div v-else-if="step === 'rejected' || step === 'cancelled'" class="flex flex-col items-center gap-3 py-8">
        <van-icon name="warning" size="48" :color="dangerColor" />
        <span>{{ errorMessage || $t('verification.result.failed_desc') }}</span>
        <van-button size="small" @click="visible = false">{{ $t('common.close') }}</van-button>
      </div>

      <!-- Pending requests list -->
      <div v-if="pendingRequests.length > 0" class="mt-4 border-t pt-3">
        <p class="text-sm font-medium mb-2">{{ $t('verification.pending_requests.title') }}</p>
        <div v-for="req in pendingRequests" :key="req.transactionId" class="flex items-center justify-between py-1">
          <span class="text-sm truncate flex-1 mr-2">{{ req.userId }}</span>
          <div class="flex gap-2 flex-shrink-0">
            <van-button size="small" type="danger" @click="rejectRequest(req.transactionId)">
              {{ $t('verification.actions.reject') }}
            </van-button>
            <van-button size="small" type="primary" @click="acceptRequest(req.transactionId)">
              {{ $t('verification.actions.accept') }}
            </van-button>
          </div>
        </div>
      </div>
    </div>
  </van-dialog>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDeviceVerifyFlow } from '@/composables/encryption/useDeviceVerifyFlow'
import { matrixVerificationService } from '@/services/matrix/crypto/MatrixVerificationService'

const { t } = useI18n()

const props = defineProps<{
  modelValue: boolean
  userId: string
  deviceId: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'verified'): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v)
})

const successColor = 'var(--tjg-color-success-500)'
const dangerColor = 'var(--tjg-color-danger-500)'
const warningColor = 'var(--tjg-color-warning-500)'

const {
  step,
  emojis,
  sasDecimal,
  pendingRequests,
  errorMessage,
  canRetry,
  startSas,
  confirmSas,
  retry,
  cancelVerification,
  acceptVerification,
  refreshPendingRequests,
  reset
} = useDeviceVerifyFlow({
  // 用 getter 读取 props：父组件复用同一个弹窗实例切换目标设备时，reset 能拿到最新目标
  get userId() {
    return props.userId
  },
  get deviceId() {
    return props.deviceId
  }
})

// 每次打开都回到初始态并刷新入站验证请求，避免上一轮残留的 step / transactionId
watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    reset()
    void refreshPendingRequests()
  },
  { immediate: true }
)

// 远端取消或本地取消后自动关闭 showKey / pending 弹窗，避免停留在已失效的事务上
watch(step, (value) => {
  if (value === 'cancelled' && props.modelValue) {
    visible.value = false
  }
})

const dialogTitle = computed(() => {
  switch (step.value) {
    case 'intro':
      return t('verification.title')
    case 'showKey':
      return t('verification.steps.show_key')
    case 'success':
      return t('verification.result.success_title')
    case 'awaiting':
      return t('verification.result.awaiting_title')
    default:
      return t('verification.title')
  }
})

async function match() {
  // 必须检查返回值：confirmSas 失败（无 SAS / 网络 / SDK 拒绝）时**不得** emit verified，
  // 否则父组件会弹出"验证成功"，而设备实际未被信任。
  const ok = await confirmSas(true)
  if (!ok) return
  emit('verified')
  visible.value = false
}

async function mismatch() {
  await confirmSas(false)
}

async function cancel() {
  await cancelVerification('user_cancelled')
}

function handleClose() {
  // `awaiting`：本端已 confirm，撤回确认只会让对端困惑；事务会自然过期，故不主动取消。
  if (step.value !== 'success' && step.value !== 'awaiting' && step.value !== 'cancelled') {
    cancelVerification('user_cancelled')
  }
}

async function acceptRequest(transactionId: string) {
  await acceptVerification(transactionId)
  await refreshPendingRequests()
}

async function rejectRequest(transactionId: string) {
  try {
    await matrixVerificationService.cancelVerification(transactionId, 'declined')
    await refreshPendingRequests()
  } catch (err) {
    // rejection errors are non-critical, swallow
  }
}
</script>
