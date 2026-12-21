<template>
  <div ref="container" class="beacon-history-map" :style="{ height: `${height}px` }">
    <template v-if="viewport && !mapFailed">
      <StaticProxyMap
        :key="`${viewport.zoom}-${mapRenderKey}`"
        :location="mapLocation"
        :zoom="viewport.zoom"
        :height="height"
        :draggable="false"
        :controls="false"
        @map-error="handleMapError" />

      <svg
        class="beacon-history-map__overlay"
        :viewBox="`0 0 ${width} ${height}`"
        :width="width"
        :height="height"
        aria-hidden="true">
        <polyline
          v-if="trackPath"
          class="beacon-history-map__path"
          :points="trackPath"
          fill="none"
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round" />
        <polyline
          v-if="traveledPath"
          class="beacon-history-map__path is-traveled"
          :points="traveledPath"
          fill="none"
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round" />
        <circle v-if="startMarker" class="beacon-history-map__start" :cx="startMarker.x" :cy="startMarker.y" r="4" />
        <circle
          v-if="currentMarker"
          class="beacon-history-map__current"
          :cx="currentMarker.x"
          :cy="currentMarker.y"
          r="6" />
      </svg>
    </template>

    <div v-else-if="mapFailed" class="beacon-history-map__fallback">
      <span>{{ t('chat.location.map_load_failed') }}</span>
      <button type="button" class="beacon-history-map__retry" @click="handleRetry">
        {{ t('chat.location.retry') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BeaconHistoryPoint } from '@/composables/chat/useBeaconHistory'
import {
  computeTrackViewport,
  projectTrackPoint,
  simplifyTrackPath,
  type TrackPixel
} from '@/utils/location/beaconTrack'
import StaticProxyMap from './StaticProxyMap.vue'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    points: BeaconHistoryPoint[]
    currentIndex: number
    height?: number
  }>(),
  { height: 300 }
)

const FALLBACK_WIDTH = 320

const container = ref<HTMLElement | null>(null)
const measuredWidth = ref(0)
const mapFailed = ref(false)
const mapRenderKey = ref(0)
let resizeObserver: ResizeObserver | undefined

const width = computed(() => measuredWidth.value || FALLBACK_WIDTH)
const height = computed(() => Math.max(100, props.height))

const updateWidth = () => {
  const next = container.value?.clientWidth ?? 0
  if (next > 0) measuredWidth.value = next
}

const viewport = computed(() => computeTrackViewport(props.points, width.value, height.value))

// 地图始终以整条轨迹的包围盒为中心，回放时无需重复请求静态图
const mapLocation = computed(() => ({
  latitude: viewport.value?.centerLatitude ?? 0,
  longitude: viewport.value?.centerLongitude ?? 0
}))

const projectedPoints = computed<TrackPixel[]>(() => {
  const vp = viewport.value
  if (!vp) return []
  return props.points.map((point) => projectTrackPoint(point, vp, width.value, height.value))
})

const toPolylinePoints = (pixels: TrackPixel[]) =>
  simplifyTrackPath(pixels)
    .map((pixel) => `${pixel.x},${pixel.y}`)
    .join(' ')

const trackPath = computed(() => {
  if (projectedPoints.value.length < 2) return ''
  return toPolylinePoints(projectedPoints.value)
})

const traveledPath = computed(() => {
  if (props.currentIndex < 1) return ''
  return toPolylinePoints(
    projectedPoints.value.slice(0, Math.min(props.currentIndex + 1, projectedPoints.value.length))
  )
})

const startMarker = computed<TrackPixel | null>(() => projectedPoints.value[0] ?? null)

const currentMarker = computed<TrackPixel | null>(() => {
  if (!projectedPoints.value.length) return null
  const index = Math.min(Math.max(props.currentIndex, 0), projectedPoints.value.length - 1)
  return projectedPoints.value[index] ?? projectedPoints.value[0] ?? null
})

const handleMapError = () => {
  mapFailed.value = true
}

const handleRetry = () => {
  mapFailed.value = false
  mapRenderKey.value += 1
}

onMounted(() => {
  updateWidth()
  if (typeof ResizeObserver !== 'undefined' && container.value) {
    resizeObserver = new ResizeObserver(updateWidth)
    resizeObserver.observe(container.value)
  }
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  resizeObserver = undefined
})
</script>

<style scoped lang="scss">
.beacon-history-map {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: var(--tjg-radius-md);

  &__overlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  &__path {
    stroke: var(--tjg-color-primary-500);
    opacity: 0.4;

    &.is-traveled {
      opacity: 1;
    }
  }

  &__start {
    fill: var(--tjg-color-primary-500);
    opacity: 0.7;
  }

  &__current {
    fill: var(--tjg-color-primary-500);
    stroke: var(--tjg-surface-panel);
    stroke-width: 2;
  }

  &__fallback {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    height: 100%;
    border-radius: var(--tjg-radius-md);
    background-color: var(--tjg-surface-muted);
    color: var(--tjg-text-secondary);
    font-size: var(--tjg-font-size-sm);
  }

  &__retry {
    padding: 4px 12px;
    border: 1px solid var(--tjg-color-primary-500);
    border-radius: 999px;
    background-color: transparent;
    color: var(--tjg-color-primary-500);
    font-size: var(--tjg-font-size-sm);
    cursor: pointer;
  }
}
</style>
