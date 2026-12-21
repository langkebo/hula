<template>
  <Teleport to="body">
    <!-- 事件加密信息浮层（只读）；覆盖已加密、无法解密与明文事件 -->
    <div
      v-if="visible"
      class="fixed inset-0 z-900 flex items-center justify-center p-16px"
      role="dialog"
      aria-modal="true"
      :aria-label="t('message.event_encryption_info.title')"
      data-testid="event-encryption-overlay">
      <div
        class="absolute inset-0 bg-[--tjg-overlay-mask-default]"
        data-testid="event-encryption-mask"
        @click="close" />
      <section
        class="relative w-420px max-w-full max-h-80vh flex flex-col overflow-hidden rounded-12px bg-[--tjg-surface-panel] shadow-lg">
        <header
          class="flex items-center justify-between gap-8px px-16px py-12px border-b border-[--tjg-border-default]">
          <div class="flex items-center gap-8px min-w-0">
            <svg class="size-16px shrink-0 color-[--tjg-color-primary-500]" aria-hidden="true">
              <use href="#lock"></use>
            </svg>
            <div class="flex flex-col min-w-0">
              <span class="text-[length:var(--text-base)] font-medium color-[--tjg-text-primary] truncate">
                {{ t('message.event_encryption_info.title') }}
              </span>
              <span class="text-[length:var(--text-xs)] color-[--tjg-text-tertiary] truncate">
                {{ t('message.event_encryption_info.subtitle') }}
              </span>
            </div>
          </div>
          <button
            type="button"
            class="shrink-0 flex items-center justify-center size-24px rounded-[var(--tjg-radius-md)] bg-transparent border-none cursor-pointer hover:bg-[--tjg-menu-hover]"
            :aria-label="t('common.close')"
            data-testid="event-encryption-close"
            @click="close">
            <svg class="size-14px color-[--tjg-text-secondary]" aria-hidden="true">
              <use href="#close"></use>
            </svg>
          </button>
        </header>

        <div class="flex flex-col gap-12px p-16px overflow-auto">
          <p
            v-if="state === 'loading'"
            class="text-[length:var(--text-sm)] color-[--tjg-text-tertiary]"
            data-testid="event-encryption-status">
            {{ t('message.event_encryption_info.loading') }}
          </p>
          <p
            v-else-if="state === 'unencrypted'"
            class="text-[length:var(--text-sm)] color-[--tjg-text-tertiary]"
            data-testid="event-encryption-status">
            {{ t('message.event_encryption_info.unencrypted') }}
          </p>
          <p
            v-else-if="state === 'empty'"
            class="text-[length:var(--text-sm)] color-[--tjg-text-tertiary]"
            data-testid="event-encryption-status">
            {{ t('message.event_encryption_info.empty') }}
          </p>
          <p
            v-else-if="state === 'error'"
            class="text-[length:var(--text-sm)] color-[--tjg-color-danger-500]"
            data-testid="event-encryption-status">
            {{ t('message.event_encryption_info.error') }}
          </p>

          <template v-else-if="(state === 'ok' || state === 'undecryptable') && info">
            <p
              v-if="state === 'undecryptable'"
              class="m-0 rounded-8px p-12px text-[length:var(--text-sm)] color-[--tjg-color-warning-700] bg-[--tjg-surface-search]"
              data-testid="event-encryption-warning">
              {{ t('message.event_encryption_info.undecryptable_hint') }}
            </p>

            <dl class="flex flex-col gap-6px m-0">
              <div
                v-for="row in rows"
                :key="row.key"
                class="flex items-start justify-between gap-12px rounded-8px px-12px py-8px bg-[--tjg-surface-search]"
                data-testid="event-encryption-row">
                <dt class="shrink-0 text-[length:var(--text-xs)] color-[--tjg-text-tertiary]">
                  {{ row.label }}
                </dt>
                <dd
                  class="m-0 min-w-0 text-right text-[length:var(--text-xs)] color-[--tjg-text-secondary] break-all"
                  :data-testid="`event-encryption-${row.key}`"
                  :title="row.value">
                  {{ row.value }}
                </dd>
              </div>
            </dl>

            <p
              v-if="reasonText"
              class="m-0 text-[length:var(--text-xs)] color-[--tjg-color-warning-700]"
              data-testid="event-encryption-reason">
              {{ reasonText }}
            </p>
          </template>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'
import { useTypedI18n } from '@/plugins/i18n'
import type { EventKeyStatus, RoomEventEncryptionInfo } from '@/services/matrix/room/eventEncryptionInfo'
import { matrixRoomReadFacade } from '@/services/matrix/room/RoomFacade'

interface EncryptionPayload {
  roomId?: string
  eventId?: string
}

type EncryptionState = 'loading' | 'ok' | 'undecryptable' | 'unencrypted' | 'empty' | 'error'

const { t } = useTypedI18n()
const visible = ref(false)
const state = ref<EncryptionState>('loading')
const info = ref<RoomEventEncryptionInfo | null>(null)
/** 关闭/重新打开时递增，丢弃过期的异步结果 */
let requestSeq = 0

const unknownText = (): string => t('message.event_encryption_info.unknown')

const keyStatusText = (status: EventKeyStatus): string => {
  switch (status) {
    case 'verified':
      return t('message.event_encryption_info.status.verified')
    case 'unverified':
      return t('message.event_encryption_info.status.unverified')
    case 'warning':
      return t('message.event_encryption_info.status.warning')
    case 'missing':
      return t('message.event_encryption_info.status.missing')
    default:
      return t('message.event_encryption_info.status.unknown')
  }
}

const reasonText = computed<string>(() => {
  switch (info.value?.shieldReason) {
    case 1:
      return t('message.event_encryption_info.reason.unverified_identity')
    case 2:
      return t('message.event_encryption_info.reason.unsigned_device')
    case 3:
      return t('message.event_encryption_info.reason.unknown_device')
    case 4:
      return t('message.event_encryption_info.reason.authenticity_not_guaranteed')
    case 5:
      return t('message.event_encryption_info.reason.verification_violation')
    case 6:
      return t('message.event_encryption_info.reason.mismatched_sender')
    default:
      return ''
  }
})

const rows = computed(() => {
  const current = info.value
  if (!current) return []
  return [
    {
      key: 'algorithm',
      label: t('message.event_encryption_info.algorithm'),
      value: current.algorithm ?? unknownText()
    },
    {
      key: 'sender-device',
      label: t('message.event_encryption_info.sender_device'),
      value: current.senderDeviceId ?? unknownText()
    },
    {
      key: 'key-status',
      label: t('message.event_encryption_info.key_status'),
      value: keyStatusText(current.keyStatus)
    },
    {
      key: 'sender',
      label: t('message.event_encryption_info.sender'),
      value: current.sender ?? unknownText()
    },
    {
      key: 'sender-key',
      label: t('message.event_encryption_info.sender_key'),
      value: current.senderKey ?? unknownText()
    },
    {
      key: 'session-id',
      label: t('message.event_encryption_info.session_id'),
      value: current.sessionId ?? unknownText()
    }
  ]
})

const close = () => {
  requestSeq += 1
  visible.value = false
}

const load = async (roomId: string, eventId: string) => {
  const seq = ++requestSeq
  state.value = 'loading'
  info.value = null
  const outcome = await matrixRoomReadFacade.getRoomEventEncryptionInfo(roomId, eventId)
  if (seq !== requestSeq) return
  if (outcome.status === 'ok' || outcome.status === 'undecryptable') {
    info.value = outcome.info
    state.value = outcome.status
    return
  }
  state.value = outcome.status
}

useMitt.on(MittEnum.OPEN_EVENT_ENCRYPTION_INFO, (payload) => {
  const data = payload as EncryptionPayload
  if (!data?.roomId || !data?.eventId) return
  visible.value = true
  void load(data.roomId, data.eventId)
})

const handleKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && visible.value) close()
}

window.addEventListener('keydown', handleKeydown)
onUnmounted(() => window.removeEventListener('keydown', handleKeydown))

defineExpose({ state, info, visible })
</script>
