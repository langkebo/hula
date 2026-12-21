<template>
  <main class="location-message" role="button" :aria-label="t('chat.location.title')" @click.stop="handleOpenMap">
    <!-- 位置图标和标题 -->
    <n-flex align="center" justify="space-between" class="pb-8px">
      <div class="flex-y-center gap-8px">
        <svg class="size-14px color-[--tjg-color-primary-500]" aria-hidden="true">
          <use href="#local"></use>
        </svg>
        <p class="text-[length:var(--tjg-font-size-base)] font-medium color-[--tjg-text-primary]">
          {{ t('chat.location.title') }}
        </p>
      </div>

      <div class="text-(10px --tjg-color-primary-500) p-4px rounded-4px border-(1px solid --tjg-color-primary-500)">
        <p v-if="body?.precision">{{ body.precision }}</p>
      </div>
    </n-flex>

    <!-- 地址信息 -->
    <div class="text-(12px [--tjg-text-tertiary]) pb-8px leading-5 line-clamp-2">
      {{ body?.address || t('chat.location.error_short') }}
    </div>

    <!-- 无内置地图：展示坐标并提供外部地图打开入口 -->
    <div
      class="flex items-center justify-between gap-8px pt-6px border-t border-t-[--tjg-border-default] text-(10px [--tjg-text-tertiary])">
      <span class="truncate">{{ coordinatesText }}</span>
      <span class="shrink-0 color-[--tjg-color-primary-500]">{{ t('chat.location.open_in_map') }}</span>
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

const props = withDefaults(
  defineProps<{
    body?: LocationBody
  }>(),
  {}
)

const coordinates = computed(() => {
  const latitude = Number(props.body?.latitude)
  const longitude = Number(props.body?.longitude)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  return { latitude, longitude }
})

const coordinatesText = computed(() => {
  const value = coordinates.value
  if (!value) return t('chat.location.cannot_display')
  return `${value.latitude.toFixed(5)}, ${value.longitude.toFixed(5)}`
})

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
  cursor: pointer;
  user-select: none;
  @apply: w-260px flex flex-col h-fit bg-[--tjg-surface-muted]
  border-(1px solid [--tjg-border-default])
  hover:bg-[--tjg-fill-hover] rounded-8px p-8px box-border
  custom-shadow transition-colors duration-200;
}
</style>
