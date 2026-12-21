<template>
  <main class="beacon-message" @dblclick.stop="handleBeaconClick">
    <!-- 位置图标和标题 -->
    <n-flex align="center" justify="space-between" class="pb-8px">
      <div class="flex-y-center gap-8px">
        <svg class="size-14px color-[--tjg-color-warning-400]" aria-hidden="true">
          <use href="#local"></use>
        </svg>
        <p class="text-[length:var(--tjg-font-size-base)] font-medium color-[--tjg-text-primary]">
          {{ t('chat.beacon.live_location') }}
        </p>
      </div>

      <div class="flex-y-center gap-4px">
        <span v-if="isActive" class="status-dot active"></span>
        <span v-else class="status-dot inactive"></span>
        <p
          class="text-[length:var(--tjg-font-size-xs)]"
          :class="isActive ? 'color-[--tjg-color-primary-500]' : 'color-[--tjg-text-quaternary]'">
          {{ isActive ? t('chat.beacon.status_active') : t('chat.beacon.status_finished') }}
        </p>
      </div>
    </n-flex>

    <!-- 描述信息 -->
    <div class="text-(12px [--tjg-text-tertiary]) pb-8px leading-5 line-clamp-2">
      {{ body?.description || t('chat.beacon.description_default') }}
    </div>

    <!-- 状态面板 -->
    <div
      class="relative rounded-[var(--tjg-radius-md)] overflow-hidden bg-[--tjg-surface-app] min-h-80px py-8px flex-col-center gap-8px">
      <template v-if="isActive">
        <p class="text-[length:var(--tjg-font-size-sm)] color-[--tjg-text-secondary]">
          {{ t('chat.beacon.remaining_time') }} {{ remainingTimeText }}
        </p>
        <n-flex :size="8" justify="center">
          <n-button size="small" type="primary" secondary @click.stop="handleJoinClick">
            {{ t('chat.beacon.view_location') }}
          </n-button>
          <n-button v-if="canViewHistory" size="small" secondary @click.stop="openHistory">
            {{ t('chat.beacon.history_view') }}
          </n-button>
        </n-flex>
      </template>
      <template v-else>
        <svg class="size-24px color-[--tjg-text-quaternary]" aria-hidden="true">
          <use href="#time-out"></use>
        </svg>
        <span class="text-[length:var(--tjg-font-size-sm)] color-[--tjg-text-quaternary]">
          {{ t('chat.beacon.ended') }}
        </span>
        <n-button v-if="canViewHistory" size="small" secondary @click.stop="openHistory">
          {{ t('chat.beacon.history_view') }}
        </n-button>
      </template>
    </div>

    <div v-if="historyVisible" @dblclick.stop>
      <BeaconHistoryModal
        :show="historyVisible"
        :room-id="props.message?.roomId"
        :beacon-info-event-id="props.message?.id"
        @update:show="historyVisible = $event" />
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { openExternalUrl } from '@/composables/common/useLinkSegments'
import { matrixBeaconService } from '@/services/matrix/media/MatrixBeaconService'
import { matrixLocationService } from '@/services/matrix/media/MatrixLocationService'
import type { BeaconBody } from '@/services/types'
import { padZero } from '@/utils/StringUtils'
import { useTimerManager } from '@/utils/TimerManager'

defineOptions({
  inheritAttrs: false
})

const { t } = useI18n()

/**
 * Beacon 消息组件 - 用于显示实时位置共享消息
 * Matrix MSC3672: https://github.com/matrix-org/matrix-spec-proposals/pull/3672
 *
 * @remarks
 * Beacon 是一种实时位置共享功能，允许用户分享他们的实时位置给房间成员。
 * 组件支持：
 * - 显示位置共享的实时状态（共享中/已结束）
 * - 倒计时显示剩余共享时间
 * - 点击查看实时位置地图
 *
 * @example
 * ```vue
 * <Beacon :body="beaconData" />
 * ```
 */
const props = withDefaults(
  defineProps<{
    /** Beacon 事件的消息体 */
    body?: BeaconBody
    /** 消息元数据（roomId + beacon_info 事件 id），用于「查看位置」时聚合最新实时位置兜底 */
    message?: {
      id: string
      roomId: string
    }
  }>(),
  {}
)

/**
 * Beacon 数据结构说明：
 * - description: 位置共享的描述信息
 * - isLive: 是否正在实时共享
 * - lastUpdateTs: 最后更新时间戳
 * - timeout: 共享持续时间（毫秒）
 * - uri: 位置的 URI (geo:latitude,longitude 格式)
 * - timestamp: 共享开始时间戳
 */

/**
 * 当前时间引用，用于实时更新倒计时
 */
const BeaconHistoryModal = defineAsyncComponent(() => import('@/components/rightBox/location/BeaconHistoryModal.vue'))

const now = ref(Date.now())
const timerManager = useTimerManager()
let timer: number | undefined
const { showFeedback } = useActionFeedback()

const historyVisible = ref(false)
const canViewHistory = computed(() => !!props.message?.roomId && !!props.message?.id)

const openHistory = () => {
  if (!canViewHistory.value) return
  historyVisible.value = true
}

const isActive = computed(() => {
  if (!props.body?.isLive) return false
  const startTime = props.body.lastUpdateTs || Date.now()
  return now.value < startTime + (props.body.timeout || 0)
})

const remainingTimeText = computed(() => {
  if (!props.body) return '00:00'
  const startTime = props.body.lastUpdateTs || Date.now()
  const endTime = startTime + (props.body.timeout || 0)
  const diff = Math.max(0, Math.floor((endTime - now.value) / 1000))

  if (diff <= 0) return '00:00'

  const h = Math.floor(diff / 3600)
  const m = Math.floor((diff % 3600) / 60)
  const s = diff % 60

  if (h > 0) {
    return `${padZero(h)}:${padZero(m)}:${padZero(s)}`
  }
  return `${padZero(m)}:${padZero(s)}`
})

/**
 * 从 URI 解析位置数据
 */
const parseGeoUri = (uri: string): { latitude: number; longitude: number; timestamp: number } | null => {
  if (!uri) return null
  const match = uri.match(/geo:([-\d.]+),([-\d.]+)/)
  if (match) {
    return {
      latitude: parseFloat(match[1]),
      longitude: parseFloat(match[2]),
      timestamp: Date.now()
    }
  }
  return null
}

/**
 * 获取最新位置 URI：
 * beacon_info content 不含 m.location，`body.uri` 恒为 undefined，
 * 因此从 SDK Room.currentState.beacons 按 beacon_info 事件 ID 读取发送者最新位置兜底。
 */
const getLatestUri = (): string | undefined => {
  const roomId = props.message?.roomId
  const beaconInfoEventId = props.message?.id
  if (!roomId || !beaconInfoEventId) return undefined
  return matrixBeaconService.getBeaconLatestUri(roomId, beaconInfoEventId)
}

/**
 * 打开地图查看位置
 */
const handleBeaconClick = () => {
  if (!isActive.value) {
    showFeedback(t('chat.beacon.ended_cannot_view'), 'info')
    return
  }

  const uri = props.body?.uri ?? getLatestUri()
  if (!uri) {
    showFeedback(t('chat.beacon.no_location'), 'info')
    return
  }

  const location = parseGeoUri(uri)
  if (!location) {
    showFeedback(t('chat.beacon.invalid_format'), 'info')
    return
  }

  // OSM 为 WGS-84，不转换；仅腾讯 StaticProxyMap 显示才需要 GCJ-02
  const mapsUrl = matrixLocationService.getOpenStreetMapUrl(location)
  void openExternalUrl(mapsUrl)
}

const handleJoinClick = () => {
  handleBeaconClick()
}

/**
 * 停止 1s 倒计时刷新。
 *
 * 已结束的 Beacon 文案不再变化，继续每秒 setInterval 只是空转：
 * 长历史消息里每条已结束的 Beacon 都会常驻一个定时器。
 */
const stopTicker = () => {
  if (timer) {
    timerManager.clearInterval(timer)
    timer = undefined
  }
}

/**
 * 启动 1s 倒计时刷新：仅在实时共享中启动，倒计时结束后自动停止。
 */
const startTicker = () => {
  stopTicker()
  if (!props.body?.isLive) return

  now.value = Date.now()
  timer = timerManager.setInterval(() => {
    now.value = Date.now()
    // 共享到期后 isActive 转为 false，此时不再需要每秒刷新
    if (!isActive.value) stopTicker()
  }, 1000)
}

onMounted(startTicker)
watch(() => props.body?.isLive, startTicker)
onUnmounted(stopTicker)
</script>

<style scoped lang="scss">
.beacon-message {
  cursor: default;
  user-select: none;
  @apply: w-260px flex flex-col h-fit bg-[--tjg-surface-muted]
  border-(1px solid [--tjg-border-default])
  hover:bg-[--tjg-fill-hover] rounded-8px p-8px box-border
  custom-shadow transition-colors duration-200;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  display: inline-block;

  &.active {
    background-color: var(--tjg-color-primary-500);
    box-shadow: 0 0 4px var(--tjg-color-primary-500);
    animation: pulse 2s infinite;
  }

  &.inactive {
    background-color: var(--tjg-text-quaternary);
  }
}

@keyframes pulse {
  0% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.5;
    transform: scale(1.2);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}
</style>
