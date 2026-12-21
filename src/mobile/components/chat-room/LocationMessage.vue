<template>
  <main class="location-message" role="button" :aria-label="t('chat.location.title')" @click.stop="handleOpenMap">
    <!-- 位置图标和标题 -->
    <div class="location-message__header">
      <div class="location-message__title">
        <svg
          class="location-message__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true">
          <path d="M12 21s-7-5.1-7-11a7 7 0 0 1 14 0c0 5.9-7 11-7 11Z" />
          <circle cx="12" cy="10" r="2.5" />
        </svg>
        <span class="location-message__title-text">{{ t('chat.location.title') }}</span>
      </div>
      <van-tag
        v-if="body?.precision"
        plain
        round
        color="var(--tjg-color-primary-500)"
        text-color="var(--tjg-color-primary-500)">
        {{ body.precision }}
      </van-tag>
    </div>

    <!-- 地址信息 -->
    <div class="location-message__address">
      {{ body?.address || t('chat.location.cannot_display') }}
    </div>

    <!-- 无内置地图：提供外部地图打开提示 -->
    <div class="location-message__hint">
      <span>{{ formatCoordinates() }}</span>
      <span class="location-message__hint-action">{{ t('chat.location.open_in_map') }}</span>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { openExternalUrl } from '@/composables/common/useLinkSegments'
import { matrixLocationService } from '@/services/matrix/media/MatrixLocationService'
import type { LocationBody } from '@/services/types'

defineOptions({
  inheritAttrs: false
})

const { t } = useI18n()

const props = defineProps<{
  body?: LocationBody
}>()

const coordinates = computed(() => {
  const latitude = Number(props.body?.latitude)
  const longitude = Number(props.body?.longitude)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  return { latitude, longitude }
})

const formatCoordinates = () => {
  const value = coordinates.value
  if (!value) return t('chat.location.cannot_display')
  return `${value.latitude.toFixed(5)}, ${value.longitude.toFixed(5)}`
}

const handleOpenMap = () => {
  if (!coordinates.value) return
  // OSM 使用 WGS-84，不做 GCJ-02 转换
  void openExternalUrl(
    matrixLocationService.getOpenStreetMapUrl({
      ...coordinates.value,
      timestamp: Number(props.body?.timestamp) || Date.now()
    })
  )
}
</script>

<style scoped lang="scss">
.location-message {
  display: flex;
  flex-direction: column;
  width: 260px;
  max-width: 100%;
  padding: 8px;
  border-radius: var(--tjg-radius-md);
  border: 1px solid var(--tjg-border-default);
  background-color: var(--tjg-surface-muted);
  cursor: pointer;
  user-select: none;

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 8px;
  }

  &__title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  &__icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    color: var(--tjg-color-primary-500);
  }

  &__title-text {
    font-size: var(--tjg-font-size-base);
    font-weight: var(--tjg-font-weight-medium);
    color: var(--tjg-text-primary);
  }

  &__address {
    padding-bottom: 8px;
    font-size: var(--tjg-font-size-sm);
    line-height: 1.5;
    color: var(--tjg-text-tertiary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  &__hint {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--tjg-border-default);
    font-size: var(--tjg-font-size-xs);
    color: var(--tjg-text-tertiary);
  }

  &__hint-action {
    flex-shrink: 0;
    color: var(--tjg-color-primary-500);
  }
}
</style>
