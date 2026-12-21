<template>
  <n-modal
    :show="show"
    :mask-closable="true"
    class="rounded-8px"
    transform-origin="center"
    role="dialog"
    aria-modal="true"
    @update:show="handleShowUpdate">
    <div class="beacon-history-modal">
      <div class="beacon-history-modal__header">
        <MacCloseButton v-if="isMac()" class="beacon-history-modal__mac-close" @click="close" />
        <span class="beacon-history-modal__title">{{ t('chat.beacon.history_title') }}</span>
        <svg
          v-if="!isMac()"
          class="beacon-history-modal__close"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          :aria-label="t('common.close')"
          role="button"
          tabindex="0"
          @click="close"
          @keydown.enter="close">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </div>

      <div v-if="loading" class="beacon-history-modal__state">
        <n-spin :size="32" />
        <span>{{ t('chat.beacon.history_loading') }}</span>
      </div>

      <div v-else-if="error" class="beacon-history-modal__state">
        <span>{{ t('chat.beacon.history_load_failed') }}</span>
        <n-button size="small" @click="retry">{{ t('chat.location.retry') }}</n-button>
      </div>

      <div v-else-if="isEmpty" class="beacon-history-modal__state">
        <span>{{ t('chat.beacon.history_empty') }}</span>
      </div>

      <template v-else>
        <BeaconHistoryMap :points="points" :current-index="currentIndex" :height="280" />

        <div class="beacon-history-modal__meta">
          <span class="beacon-history-modal__time">{{ currentTimeText }}</span>
          <span v-if="currentMetaText">{{ currentMetaText }}</span>
        </div>

        <div class="beacon-history-modal__controls">
          <n-button size="small" type="primary" secondary :disabled="points.length < 2" @click="togglePlayback">
            {{ playing ? t('chat.beacon.history_pause') : t('chat.beacon.history_play') }}
          </n-button>
          <n-slider
            class="beacon-history-modal__slider"
            :min="0"
            :max="Math.max(points.length - 1, 0)"
            :step="1"
            :value="currentIndex"
            :tooltip="false"
            :disabled="points.length < 2"
            @update:value="handleSeek" />
          <span class="beacon-history-modal__progress">
            {{ t('chat.beacon.history_progress', { current: progress, total }) }}
          </span>
        </div>

        <div v-if="hasMore" class="beacon-history-modal__more">
          <n-button size="tiny" :loading="loadingMore" @click="loadMore">
            {{ t('chat.beacon.history_load_more') }}
          </n-button>
        </div>
      </template>
    </div>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import MacCloseButton from '@/components/common/MacCloseButton.vue'
import { useBeaconHistory } from '@/composables/chat/useBeaconHistory'
import { formatBeaconPointTime } from '@/utils/beacon'
import { isMac } from '@/utils/PlatformConstants'
import BeaconHistoryMap from './BeaconHistoryMap.vue'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    show: boolean
    roomId?: string | undefined
    beaconInfoEventId?: string | undefined
  }>(),
  { show: false }
)

const emit = defineEmits<{
  'update:show': [show: boolean]
}>()

const {
  points,
  loading,
  loadingMore,
  error,
  hasMore,
  currentIndex,
  currentPoint,
  total,
  progress,
  playing,
  load,
  loadMore,
  retry,
  seek,
  togglePlayback,
  stopPlayback
} = useBeaconHistory()

const isEmpty = computed(() => points.value.length === 0)

const currentTimeText = computed(() =>
  currentPoint.value ? formatBeaconPointTime(currentPoint.value.timestamp) : '--'
)

const currentMetaText = computed(() => {
  const point = currentPoint.value
  if (!point) return ''
  const parts: string[] = []
  if (typeof point.uncertainty === 'number' && Number.isFinite(point.uncertainty)) {
    parts.push(t('chat.beacon.history_accuracy', { value: Math.round(point.uncertainty) }))
  }
  if (typeof point.altitude === 'number' && Number.isFinite(point.altitude)) {
    parts.push(t('chat.beacon.history_altitude', { value: point.altitude.toFixed(1) }))
  }
  return parts.join(' · ')
})

const handleShowUpdate = (value: boolean) => {
  if (!value) stopPlayback()
  emit('update:show', value)
}

const close = () => handleShowUpdate(false)

const handleSeek = (value: number) => {
  seek(value)
}

watch(
  () => [props.show, props.roomId, props.beaconInfoEventId] as const,
  ([show, roomId, beaconInfoEventId]) => {
    if (show && roomId && beaconInfoEventId) {
      void load(roomId, beaconInfoEventId)
    } else if (!show) {
      stopPlayback()
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.beacon-history-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 460px;
  max-width: calc(100vw - 32px);
  box-sizing: border-box;
  padding: 12px 16px 16px;
  border-radius: var(--tjg-radius-md);
  background-color: var(--tjg-surface-panel-muted);

  &__header {
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
  }

  &__mac-close {
    position: absolute;
    left: 0;
    top: 0;
  }

  &__title {
    font-size: var(--tjg-font-size-base);
    font-weight: var(--tjg-font-weight-medium);
    color: var(--tjg-text-primary);
    user-select: none;
  }

  &__close {
    position: absolute;
    right: 0;
    top: 0;
    width: 16px;
    height: 16px;
    color: var(--tjg-text-secondary);
    cursor: pointer;

    &:hover {
      color: var(--tjg-text-primary);
    }
  }

  &__state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    height: 260px;
    color: var(--tjg-text-secondary);
    font-size: var(--tjg-font-size-sm);
  }

  &__meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: var(--tjg-font-size-sm);
    color: var(--tjg-text-secondary);
  }

  &__time {
    color: var(--tjg-text-primary);
    font-variant-numeric: tabular-nums;
  }

  &__controls {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  &__slider {
    flex: 1;
    min-width: 0;
  }

  &__progress {
    flex-shrink: 0;
    font-size: var(--tjg-font-size-sm);
    color: var(--tjg-text-tertiary);
    font-variant-numeric: tabular-nums;
  }

  &__more {
    display: flex;
    justify-content: center;
  }
}
</style>
