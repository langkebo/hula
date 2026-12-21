<template>
  <van-popup
    :show="props.show"
    position="bottom"
    round
    closeable
    :close-on-popstate="true"
    @update:show="handleShowUpdate">
    <div class="location-share">
      <!-- 标题 -->
      <div class="header">
        <span class="title">{{ t('location_share.title') }}</span>
        <span class="description">{{ t('location_share.description') }}</span>
      </div>

      <!-- 当前坐标 -->
      <van-cell-group inset>
        <van-cell :title="t('location_share.my_location')">
          <template #value>
            <span v-if="currentLocation" class="coords">
              {{
                t('location_share.lat_lng', {
                  lat: currentLocation.latitude,
                  lng: currentLocation.longitude
                })
              }}
            </span>
            <span v-else class="placeholder">{{ t('location_share.no_sharing') }}</span>
          </template>
        </van-cell>

        <van-cell v-if="roomSharing" :title="t('location_share.beacon_info')">
          <template #value>
            <span class="sharing-badge">{{ t('location_share.sharing') }}</span>
          </template>
        </van-cell>
      </van-cell-group>

      <!-- 地图预览（腾讯静态图，需 GCJ-02 坐标） -->
      <div v-if="mapLocation" class="map-preview">
        <StaticProxyMap
          v-if="!mapFailed"
          :key="mapRenderKey"
          :location="mapLocation"
          :zoom="16"
          :height="160"
          :draggable="false"
          :controls="false"
          @map-error="handleMapError" />
        <div v-else class="map-fallback">
          <span>{{ t('chat.location.map_load_failed') }}</span>
          <van-button size="small" type="primary" plain round data-test="retry-map" @click="handleRetryMap">
            {{ t('chat.location.retry') }}
          </van-button>
        </div>
      </div>

      <!-- 共享时长选择(未共享时显示) -->
      <div v-if="!roomSharing" class="duration-row">
        <div class="duration-label">{{ t('location_share.live_duration') }}</div>
        <div class="duration-options">
          <van-button
            v-for="opt in durationOptions"
            :key="opt.value"
            size="small"
            :type="selectedDuration === opt.value ? 'primary' : 'default'"
            plain
            round
            @click="selectedDuration = opt.value">
            {{ opt.label }}
          </van-button>
        </div>
      </div>

      <!-- 操作按钮 -->
      <div class="actions">
        <van-button block :loading="locating" @click="handleGetCurrentPosition">
          {{ t('location_share.my_location') }}
        </van-button>

        <van-button block type="primary" :disabled="!currentLocation" :loading="sending" @click="handleSendOnce">
          {{ t('location_share.share_once') }}
        </van-button>

        <van-button v-if="!roomSharing" block type="success" :loading="starting" @click="handleStartBeacon">
          {{ t('location_share.start_share') }}
        </van-button>
        <van-button v-else block type="danger" :loading="stopping" @click="handleStopBeacon()">
          {{ t('location_share.stop_share') }}
        </van-button>
      </div>

      <!-- 错误提示 -->
      <div v-if="error" class="error-text">
        {{ error }}
      </div>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import StaticProxyMap from '@/components/rightBox/location/StaticProxyMap.vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useGeolocation } from '@/composables/common/useGeolocation'
import { type LocationData, matrixLocationService } from '@/services/matrix/media/MatrixLocationService'
import { useLocationStore } from '@/stores/domains/chat/location'
import { wgs84ToGcj02 } from '@/utils/CoordinateTransform'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('LocationShare')

const props = defineProps<{
  show: boolean
  roomId: string | null
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'sent'): void
}>()

const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const { getLocationWithTransform, isLoading: locating } = useGeolocation()

// 接入 store（C2）：统一管理 beacon 开/停、位置监听、周期发布与恢复
const locationStore = useLocationStore()
const { ownLiveBeaconIds, currentLocation: storeLocation } = storeToRefs(locationStore)

// 本地 UI 状态
const currentLocation = ref<LocationData | null>(null)
/** 地图预览用的 GCJ-02 坐标（发送仍用 WGS-84 的 currentLocation） */
const mapLocation = ref<{ latitude: number; longitude: number } | null>(null)
const error = ref<string | null>(null)
/** 静态地图代理不可用时降级为文案占位，不阻塞位置发送与共享 */
const mapFailed = ref(false)
/** 重试时通过 key 重新挂载地图组件，触发重新加载静态图 */
const mapRenderKey = ref(0)

const handleMapError = () => {
  mapFailed.value = true
}

const handleRetryMap = () => {
  mapRenderKey.value += 1
  mapFailed.value = false
}

// 当前房间内属于本地的 live 信标（恢复后同样可停止，不依赖组件内临时 ID）
const activeBeaconId = computed<string | null>(() => {
  const ids = ownLiveBeaconIds.value
  if (!props.roomId) return ids[0] ?? null
  return ids.find((id) => locationStore.activeBeacons.get(id)?.roomId === props.roomId) ?? null
})
const roomSharing = computed(() => activeBeaconId.value !== null)

// 共享时长选项(毫秒)
const durationOptions = [
  { label: t('location_share.duration_15min'), value: 15 * 60 * 1000 },
  { label: t('location_share.duration_1hour'), value: 60 * 60 * 1000 },
  { label: t('location_share.duration_8hour'), value: 8 * 60 * 60 * 1000 }
]

const DURATION_STORAGE_KEY = 'hula.mobile.location_share.duration'

const readSavedDuration = () => {
  try {
    const saved = Number(localStorage.getItem(DURATION_STORAGE_KEY))
    if (durationOptions.some((option) => option.value === saved)) {
      return saved
    }
  } catch {
    // 读取失败回退默认值
  }
  return durationOptions[1].value
}
const selectedDuration = ref(readSavedDuration())

// 记住上次选择的共享时长，下次打开面板不再回落到默认值
watch(selectedDuration, (value) => {
  try {
    localStorage.setItem(DURATION_STORAGE_KEY, String(value))
  } catch {
    // 隐私模式 / 存储配额受限时忽略，保持默认值即可
  }
})

const sending = ref(false)
const starting = ref(false)
const stopping = ref(false)

const toLocationData = (pos: GeolocationPosition): LocationData => ({
  latitude: pos.coords.latitude,
  longitude: pos.coords.longitude,
  accuracy: pos.coords.accuracy,
  timestamp: pos.timestamp
})

// popup 显隐同步
const handleShowUpdate = (val: boolean) => {
  emit('update:show', val)
}

// 单次获取当前位置（发送面板预览）
const refreshPosition = async (): Promise<LocationData | null> => {
  try {
    const transformed = await getLocationWithTransform()
    currentLocation.value = toLocationData(transformed.position)
    mapFailed.value = false
    mapLocation.value = { latitude: transformed.transformed.lat, longitude: transformed.transformed.lng }
    error.value = null
    return currentLocation.value
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    error.value = msg
    showFeedback(msg, 'error')
    return null
  }
}

// 打开面板时若尚无位置则自动获取一次
watch(
  () => props.show,
  (val) => {
    if (val && !currentLocation.value) {
      void refreshPosition()
    }
  }
)

// 切换房间时停止当前 beacon 并清理监听
watch(
  () => props.roomId,
  () => {
    if (activeBeaconId.value) {
      void handleStopBeacon({ silent: true })
    }
  }
)

const handleGetCurrentPosition = async () => {
  await refreshPosition()
}

const handleSendOnce = async () => {
  const roomId = props.roomId
  const current = currentLocation.value
  if (!roomId || !current) return
  sending.value = true
  try {
    await matrixLocationService.sendLocation(roomId, current)
    showFeedback(t('location_share.send_success'), 'success')
    emit('sent')
    emit('update:show', false)
  } catch (err) {
    logger.error('Failed to send location', err)
    showFeedback(t('location_share.send_failed'), 'error')
  } finally {
    sending.value = false
  }
}

// store 位置监听更新时同步本地预览（发送仍使用全精度 WGS-84 坐标）
watch(storeLocation, (loc) => {
  if (!loc) return
  currentLocation.value = loc
  const gcj = wgs84ToGcj02(loc.latitude, loc.longitude)
  mapFailed.value = false
  mapLocation.value = { latitude: gcj.lat, longitude: gcj.lng }
})

const handleStartBeacon = async () => {
  const roomId = props.roomId
  if (!roomId) return
  starting.value = true
  try {
    await locationStore.startLiveShare(roomId, undefined, selectedDuration.value)
    showFeedback(t('location_share.start_success'), 'success')
  } catch (err) {
    logger.error('Failed to start location sharing', err)
    showFeedback(t('location_share.start_failed'), 'error')
  } finally {
    starting.value = false
  }
}

const handleStopBeacon = async (opts?: { silent?: boolean }) => {
  const silent = opts?.silent ?? false
  const beaconId = activeBeaconId.value
  if (!beaconId) return
  stopping.value = true
  try {
    await locationStore.stopLiveShare(beaconId)
    if (!silent) {
      showFeedback(t('location_share.stop_success'), 'success')
    }
  } catch (err) {
    logger.error('Failed to stop location sharing', err)
    if (!silent) {
      showFeedback(t('location_share.stop_failed'), 'error')
    }
  } finally {
    stopping.value = false
  }
}

// 组件卸载时停止当前房间的 beacon（store 同步清理位置监听与周期发布定时器）
onUnmounted(() => {
  if (activeBeaconId.value) {
    void locationStore.stopLiveShare(activeBeaconId.value).catch(() => {})
  }
})
</script>

<style lang="scss" scoped>
.location-share {
  padding: 16px 12px 20px;
  background-color: var(--tjg-surface-panel);
}

.header {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  padding: 4px 4px 12px;

  .title {
    font-size: 16px;
    font-weight: 600;
    color: var(--tjg-text-primary);
  }

  .description {
    margin-top: 4px;
    font-size: 12px;
    color: var(--tjg-text-tertiary);
  }
}

.coords {
  color: var(--tjg-text-primary);
  font-size: 13px;
}

.placeholder {
  color: var(--tjg-text-tertiary);
  font-size: 13px;
}

.sharing-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 10px;
  background-color: var(--tjg-color-success-bg);
  color: var(--tjg-color-success-500);
  font-size: 12px;
}

.map-preview {
  margin: 12px 16px;
  overflow: hidden;
  border-radius: var(--tjg-radius-sm);
  border: 1px solid var(--tjg-border-default);
}

.map-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 160px;
  padding: 12px;
  font-size: 12px;
  text-align: center;
  color: var(--tjg-text-tertiary);
}

.duration-row {
  margin: 12px 16px;

  .duration-label {
    font-size: 13px;
    color: var(--tjg-text-secondary);
    margin-bottom: 8px;
  }

  .duration-options {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 12px 4px;
}

.error-text {
  margin-top: 8px;
  padding: 0 4px;
  font-size: 12px;
  color: var(--tjg-color-danger-500);
}
</style>
