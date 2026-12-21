<template>
  <van-popup :show="show" position="bottom" round closeable safe-area-inset-bottom @update:show="handleShowUpdate">
    <div class="beacon-history-popup">
      <div class="beacon-history-popup__title">{{ t('chat.beacon.history_title') }}</div>

      <div v-if="loading" class="beacon-history-popup__state">
        <van-loading size="24" />
        <span>{{ t('chat.beacon.history_loading') }}</span>
      </div>

      <div v-else-if="error" class="beacon-history-popup__state">
        <span>{{ t('chat.beacon.history_load_failed') }}</span>
        <van-button size="small" type="primary" plain round @click="retry">
          {{ t('chat.location.retry') }}
        </van-button>
      </div>

      <div v-else-if="isEmpty" class="beacon-history-popup__state">
        <span>{{ t('chat.beacon.history_empty') }}</span>
      </div>

      <template v-else>
        <BeaconHistoryMap :points="points" :current-index="currentIndex" :height="220" />

        <div class="beacon-history-popup__meta">
          <span class="beacon-history-popup__time">{{ currentTimeText }}</span>
          <span v-if="currentMetaText">{{ currentMetaText }}</span>
        </div>

        <div class="beacon-history-popup__controls">
          <van-button size="small" type="primary" plain round :disabled="points.length < 2" @click="togglePlayback">
            {{ playing ? t('chat.beacon.history_pause') : t('chat.beacon.history_play') }}
          </van-button>
          <van-slider
            class="beacon-history-popup__slider"
            :min="0"
            :max="Math.max(points.length - 1, 0)"
            :step="1"
            :model-value="currentIndex"
            :disabled="points.length < 2"
            @update:model-value="handleSeek" />
          <span class="beacon-history-popup__progress">
            {{ t('chat.beacon.history_progress', { current: progress, total }) }}
          </span>
        </div>

        <div v-if="hasMore" class="beacon-history-popup__more">
          <van-button size="small" type="primary" plain round :loading="loadingMore" @click="loadMore">
            {{ t('chat.beacon.history_load_more') }}
          </van-button>
        </div>
      </template>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BeaconHistoryMap from '@/components/rightBox/location/BeaconHistoryMap.vue'
import { useBeaconHistory } from '@/composables/chat/useBeaconHistory'
import { formatBeaconPointTime } from '@/utils/beacon'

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
.beacon-history-popup {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;

  &__title {
    padding: 0 24px;
    text-align: center;
    font-size: var(--tjg-font-size-base);
    font-weight: var(--tjg-font-weight-medium);
    color: var(--tjg-text-primary);
  }

  &__state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 180px;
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
