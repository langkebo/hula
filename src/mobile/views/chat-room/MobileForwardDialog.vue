<template>
  <van-popup
    :show="visible"
    position="bottom"
    round
    closeable
    close-on-click-overlay
    teleport=".app-shell-root"
    :style="{ maxHeight: '75vh' }"
    @update:show="handleUpdateShow"
    @close="handleClose">
    <div class="mobile-forward-dialog">
      <!-- 顶部标题 -->
      <div class="mobile-forward-dialog__header">
        <span class="mobile-forward-dialog__title">{{ t('message.forward.title') }}</span>
      </div>

      <!-- 源消息预览 -->
      <div class="mobile-forward-dialog__preview">
        <div v-if="loadingEvent" class="mobile-forward-dialog__loading">
          <van-loading size="16px" />
        </div>
        <template v-else-if="sourcePreview">
          <span class="mobile-forward-dialog__preview-label">
            {{
              merge
                ? t('message.multi_choose.merge_forward_preview')
                : isBatch
                  ? t('message.multi_choose.batch_forward_preview', { count: eventIds?.length ?? 0 })
                  : t('message_container.long_press.forward')
            }}:
          </span>
          <span class="mobile-forward-dialog__preview-text">{{ sourcePreview }}</span>
        </template>
      </div>

      <!-- 搜索框 -->
      <van-search v-model="searchQuery" :placeholder="t('message.forward.search_placeholder')" shape="round" />

      <!-- 房间列表 -->
      <div class="mobile-forward-dialog__list">
        <MobileAsyncState
          v-if="isEmptyRooms"
          state="empty"
          :empty-text="t('message.forward.no_rooms')"
          min-height="0" />
        <SmartVirtualList
          v-else
          class="flex-1 min-h-0"
          :items="filteredRooms"
          :item-height="56"
          :buffer="6"
          key-field="roomId">
          <template #default="{ item: room }">
            <van-cell
              clickable
              data-test="forward-room-item"
              :data-room-id="room.roomId"
              @click="handleToggleRoom(room.roomId)">
              <template #icon>
                <van-checkbox
                  :model-value="flow.isRoomSelected(room.roomId)"
                  shape="round"
                  class="mobile-forward-dialog__checkbox" />
              </template>
              <template #title>
                <div class="mobile-forward-dialog__room-info">
                  <van-image round width="36" height="36" :src="room.avatar || defaultAvatar" fit="cover" />
                  <span class="mobile-forward-dialog__room-name">{{ room.name }}</span>
                </div>
              </template>
            </van-cell>
          </template>
        </SmartVirtualList>
      </div>

      <!-- 底部操作栏 -->
      <div class="mobile-forward-dialog__footer">
        <span class="mobile-forward-dialog__count" data-test="forward-selected-count">
          {{ t('message.forward.selected_count', { count: flow.targetRoomIds.value.length }) }}
        </span>
        <van-button
          type="primary"
          size="small"
          :disabled="flow.targetRoomIds.value.length === 0 || flow.forwarding.value"
          :loading="flow.forwarding.value"
          data-test="forward-submit-btn"
          @click="handleSubmit">
          {{ t('message.forward.send') }}
        </van-button>
      </div>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMessageForward } from '@/composables/messaging/useMessageForward'
import MobileAsyncState from '@/mobile/components/common/MobileAsyncState.vue'
import SmartVirtualList from '@/mobile/components/virtual-scroll/SmartVirtualList.vue'
import { matrixMessageService } from '@/services/matrix/messaging/MatrixMessageService'
import { createLogger } from '@/utils/Logger'

defineOptions({ name: 'MobileForwardDialog' })

const logger = createLogger('MobileForwardDialog')

const props = defineProps<{
  visible: boolean
  /** 源消息 eventId(单条转发时使用) */
  eventId: string
  /** 源消息所在 roomId */
  roomId: string
  /**
   * 批量转发的 eventId 列表
   * - 提供时表示批量转发模式,使用 forwardMultiple 一次性转发所有 eventId
   * - 不提供或长度 = 1 时回退到单条 forward 行为
   */
  eventIds?: string[]
  /** 合并转发（D-18）：将选中消息打包为一条合并聊天记录发送 */
  merge?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'forwarded', roomIds: string[]): void
}>()

const { t } = useI18n()
const { showFeedback } = useActionFeedback()

// 默认头像
const defaultAvatar = '/logo.png'

// 通过服务返回类型推断源消息事件类型,避免组件直接依赖 matrix-js-sdk
type SourceEvent = NonNullable<Awaited<ReturnType<typeof matrixMessageService.getRoomMessage>>>

// 使用转发 composable,初始 sourceEvent 为 null,后续异步加载注入
const flow = useMessageForward({ sourceEvent: null })

// 源消息事件加载状态
const loadingEvent = ref(false)
// 源消息事件引用
const sourceEvent = ref<SourceEvent | null>(null)
// 搜索关键字
const searchQuery = ref('')

/**
 * 是否批量转发模式(eventIds 长度 > 1)
 */
const isBatch = computed(() => Array.isArray(props.eventIds) && props.eventIds.length > 1)

/**
 * 源消息预览文本
 * - 文本消息: 显示 body 内容(截断)
 * - 其他类型: 显示占位文本
 */
const sourcePreview = computed<string>(() => {
  const event = sourceEvent.value
  if (!event) return ''
  const content = event.getContent() as { body?: string; msgtype?: string }
  if (content?.body) {
    const body = String(content.body)
    return body.length > 60 ? `${body.slice(0, 60)}...` : body
  }
  return t('message.multi_choose.non_text_message')
})

/**
 * 可转发的房间：排除源消息所在房间（转发到源房间没有意义，且会被视为「已存在」）
 */
const availableRooms = computed(() => flow.recentRooms.value.filter((room) => room.roomId !== props.roomId))

/**
 * 根据搜索关键字过滤房间列表
 */
const filteredRooms = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return availableRooms.value
  return availableRooms.value.filter((room) => room.name.toLowerCase().includes(query))
})

/** 无可转发房间（含搜索无结果）：交给 MobileAsyncState 统一渲染 */
const isEmptyRooms = computed(() => filteredRooms.value.length === 0)

/**
 * 加载源消息事件
 */
const loadSourceEvent = async (): Promise<void> => {
  if (!props.roomId || !props.eventId) {
    sourceEvent.value = null
    flow.setSourceEvent(null)
    return
  }

  loadingEvent.value = true
  try {
    const event = await matrixMessageService.getRoomMessage(props.roomId, props.eventId)
    sourceEvent.value = event
    flow.setSourceEvent(event)
  } catch (err) {
    logger.error('Failed to load source message event:', err)
    sourceEvent.value = null
    flow.setSourceEvent(null)
  } finally {
    loadingEvent.value = false
  }
}

/**
 * 切换房间选中状态
 */
const handleToggleRoom = (roomId: string): void => {
  flow.toggleRoom(roomId)
}

/**
 * 提交转发
 * - 单条走 flow.forward()(转 sourceEvent)
 * - 多条走 flow.forwardMultiple()(转 eventIds 列表)
 */
const handleSubmit = async (): Promise<void> => {
  const selectedRoomIds = [...flow.targetRoomIds.value]
  if (selectedRoomIds.length === 0) return

  let successCount = 0
  if (props.merge && props.roomId) {
    const mergeIds = props.eventIds?.length ? props.eventIds : [props.eventId]
    successCount = await flow.forwardMerged(props.roomId, mergeIds)
  } else if (isBatch.value && props.eventIds && props.roomId) {
    const result = await flow.forwardMultiple(props.roomId, props.eventIds)
    successCount = result.success
  } else {
    successCount = await flow.forward()
  }

  if (successCount >= selectedRoomIds.length) {
    emit('forwarded', selectedRoomIds)
    emit('update:visible', false)
    return
  }

  // 逐条转发结果无法精确到房间，但能给出成功/总数，避免失败时弹窗静默不动
  if (successCount === 0) {
    // D-21：flow 已把服务层具体原因写入 error 并弹出反馈，这里仅在缺失时兜底
    if (!flow.error.value) showFeedback(t('message.forward.failed'), 'error')
    return
  }
  showFeedback(t('message.forward.partial_result', { success: successCount, total: selectedRoomIds.length }), 'warning')
  emit('forwarded', selectedRoomIds)
  emit('update:visible', false)
}

/**
 * 关闭弹窗时重置状态
 */
const handleClose = (): void => {
  emit('update:visible', false)
}

const handleUpdateShow = (value: boolean): void => {
  emit('update:visible', value)
}

// 监听 visible 和 eventId 变化,打开时加载源消息并重置选择
watch(
  () => [props.visible, props.eventId, props.roomId] as const,
  ([visible, eventId, roomId]) => {
    if (visible && eventId && roomId) {
      void loadSourceEvent()
      flow.reset()
      searchQuery.value = ''
    } else if (!visible) {
      flow.reset()
      searchQuery.value = ''
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.mobile-forward-dialog {
  display: flex;
  flex-direction: column;
  /* iOS WebKit 下仅 max-height 时 flex 子项高度不确定，虚拟列表百分比高度塌成 0 导致列表空白，需显式高度 */
  height: 75vh;
  max-height: 75vh;
  background: var(--tjg-surface-panel);

  &__header {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 48px;
    border-bottom: 1px solid var(--tjg-border-default);
  }

  &__title {
    font-size: 16px;
    font-weight: 600;
    color: var(--tjg-text-primary);
  }

  &__preview {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 16px;
    background: var(--tjg-surface-panel-muted);
    font-size: 13px;
    color: var(--tjg-text-secondary);
    min-height: 40px;
  }

  &__preview-label {
    flex-shrink: 0;
    color: var(--tjg-text-tertiary);
  }

  &__preview-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__loading {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
  }

  &__list {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  &__checkbox {
    margin-right: 12px;
  }

  &__room-info {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  &__room-name {
    font-size: 14px;
    color: var(--tjg-text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--tjg-border-default);
  }

  &__count {
    font-size: 13px;
    color: var(--tjg-text-secondary);
  }
}
</style>
