<template>
  <main class="location-message" @dblclick.stop="handleLocationClick">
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

    <!-- 地图预览区域 -->
    <div class="relative rounded-[var(--tjg-radius-md)] overflow-hidden bg-[--tjg-surface-app] h-120px flex-center">
      <StaticProxyMap
        v-if="body && !mapFailed"
        :key="mapRenderKey"
        :location="locationData"
        :zoom="18"
        :height="120"
        :draggable="false"
        :controls="false"
        @map-error="handleMapError" />
      <div v-else class="flex-col-center gap-8px">
        <svg class="size-32px color-[--tjg-text-quaternary]" aria-hidden="true">
          <use href="#cloudError"></use>
        </svg>
        <span class="text-[length:var(--tjg-font-size-sm)] color-[--tjg-text-quaternary]">
          {{ mapFailed ? t('chat.location.map_load_failed') : t('chat.location.cannot_display') }}
        </span>
        <button
          v-if="mapFailed"
          type="button"
          data-test="retry-map"
          class="text-[length:var(--tjg-font-size-sm)] color-[--tjg-color-primary-500] bg-transparent border-(1px solid --tjg-color-primary-500) rounded-4px px-8px py-2px cursor-pointer"
          @click.stop="handleRetryMap">
          {{ t('chat.location.retry') }}
        </button>
      </div>
    </div>
  </main>

  <!-- 位置详情弹窗 -->
  <LocationModal v-model:show="modalVisible" />
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { LocationBody } from '@/services/types'
import { wgs84ToGcj02 } from '@/utils/CoordinateTransform'
import { isWindows } from '@/utils/PlatformConstants'
import LocationModal from '../location/LocationModal.vue'
import StaticProxyMap from '../location/StaticProxyMap.vue'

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

// 响应式状态
const modalVisible = ref(false)

// 计算属性
const locationData = computed(() => {
  const latitude = Number(props.body?.latitude)
  const longitude = Number(props.body?.longitude)
  // 收到的 geo URI 存 WGS-84，腾讯地图显示前转 GCJ-02（仅中国境内坐标会被转换）
  const gcj = wgs84ToGcj02(latitude, longitude)
  return {
    latitude: gcj.lat,
    longitude: gcj.lng,
    address: props.body?.address,
    timestamp: Number(props.body?.timestamp) || Date.now()
  }
})

/** 静态地图代理不可用时降级为占位与重试，不留空白区域 */
const mapFailed = ref(false)
const mapRenderKey = ref(0)

const handleMapError = () => {
  mapFailed.value = true
}

const handleRetryMap = () => {
  mapFailed.value = false
  mapRenderKey.value += 1
}

watch(locationData, () => {
  mapFailed.value = false
})

// 点击位置消息
const handleLocationClick = () => {
  if (!isWindows()) return
  modalVisible.value = true
}
</script>

<style scoped lang="scss">
.location-message {
  cursor: default;
  user-select: none;
  @apply: w-260px flex flex-col h-fit bg-[--tjg-surface-muted]
  border-(1px solid [--tjg-border-default])
  hover:bg-[--tjg-fill-hover] rounded-8px p-8px box-border
  custom-shadow transition-colors duration-200;
}
</style>
