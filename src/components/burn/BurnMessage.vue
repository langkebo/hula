<template>
  <div
    ref="rootEl"
    class="burn-message"
    :class="{ 'burn-message--burning': internalIsBurning, 'burn-message--burned': internalIsBurned }">
    <div class="burn-message__content">
      <slot></slot>
    </div>
    <div class="burn-message__footer">
      <BurnIndicator
        v-if="showIndicator"
        :status="indicatorStatus"
        :remaining-seconds="internalRemainingSeconds"
        :total-seconds="burnDuration || 60" />
    </div>
    <Transition name="burn-fade">
      <div v-if="internalIsBurned" class="burn-message__overlay">
        <svg class="burn-message__burned-icon" aria-hidden="true">
          <use href="#burned"></use>
        </svg>
        <span class="burn-message__burned-text">{{ t('chat.burn.message_destroyed') }}</span>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBurnAfterRead } from '@/composables/useBurnAfterRead'
import { BURNED_NOTICE_MS, purgeLocalDeadline } from '@/services/matrix/messaging/burnPurge'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useUserStore } from '@/stores/domains/user/user'
import { markEventBurned } from '@/utils/burnedMessages'
import { clearPendingBurnRead, getPendingBurnRead } from '@/utils/pendingBurnReads'
import BurnIndicator from './BurnIndicator.vue'

const { t } = useI18n()

const props = defineProps<{
  msgId: string
  burnAfterRead?: boolean
  burnDuration?: number
  remainingSeconds?: number | undefined
  isBurning?: boolean | undefined
  isBurned?: boolean | undefined
  roomId?: string
  eventId?: string
  senderId?: string
  /** 消息体解析出的媒体 URL；账本缺失时用于清理媒体缓存。 */
  mediaUrls?: string[]
}>()

const burnAfterReadApi = useBurnAfterRead()
const chatStore = useChatStore()
const userStore = useUserStore()

const internalIsBurning = ref(props.isBurning || false)
const internalIsBurned = ref(props.isBurned || false)
const internalRemainingSeconds = ref(props.remainingSeconds || props.burnDuration || 60)

// 虚拟列表（DynamicScroller）会回收复用组件实例，msgId/eventId 变化时 props 已指向新消息，
// 必须先把旧消息的清理上下文快照下来，才能在不误伤新消息的前提下完成旧消息收尾。
let boundTarget = {
  msgId: props.msgId,
  eventId: props.eventId || props.msgId,
  roomId: props.roomId || '',
  mediaUrls: props.mediaUrls ?? []
}

let countdownTimer: ReturnType<typeof setInterval> | null = null
let burnedFinalizeTimer: ReturnType<typeof setTimeout> | null = null
const hasMarkedRead = ref(false)
let intersectionObserver: IntersectionObserver | null = null

const rootEl = ref<HTMLElement | null>(null)

// Fix 5: 消息进入视口时触发 markBurnRead，而非倒计时结束后。
// 正确流程：用户看到消息 → markBurnRead 通知后端 → 成功后设 isBurning=true → 启动倒计时。
onMounted(() => {
  // 挂载时 isBurning 已为 true（重进会话、或发送端收到对端已读回执后重渲染），
  // watch 只在变化时触发，这里必须主动补启动倒计时，否则会永远停在「燃烧中」。
  // 回执先到、消息后到（该房间此前未加载）时，以落盘的回执时间为起点补算，
  // 否则倒计时会从「打开房间」才开始，消息实际存活时间被拉长。
  const pendingReadAt = readPendingReadBaseline()
  if (internalIsBurning.value && !internalIsBurned.value) {
    startCountdown(pendingReadAt ?? Date.now())
  }
  if (!rootEl.value || typeof IntersectionObserver === 'undefined') return
  intersectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && !hasMarkedRead.value && !internalIsBurned.value && !internalIsBurning.value) {
          hasMarkedRead.value = true
          handleMessageVisible()
        }
      }
    },
    { threshold: 0.5 }
  )
  intersectionObserver.observe(rootEl.value)
})

async function handleMessageVisible() {
  if (!props.roomId || !props.eventId) return
  // T6: 发送方不调用 markBurnRead（应由接收方触发）。
  // 发送方的倒计时由 BURN_MESSAGE_READ 事件驱动（接收方阅读后后端通知）。
  const currentUserId = userStore.userInfo?.uid
  if (props.senderId && currentUserId && props.senderId === currentUserId) return
  const success = await burnAfterReadApi.markMessageRead(props.eventId, props.roomId)
  if (success) {
    // Fix 4: 标记成功后设 isBurning=true，触发 watch → startCountdown
    chatStore.updateMsg({ msgId: props.msgId, isBurning: true })
  }
}

watch(
  () => [props.msgId, props.eventId] as const,
  ([msgId, eventId]) => {
    const nextEventId = eventId || msgId
    if (msgId === boundTarget.msgId && nextEventId === boundTarget.eventId) return
    // 旧消息仍处于「已焚毁」遮罩停留窗口：先按旧消息上下文收尾，避免复用实例丢失清理
    if (burnedFinalizeTimer) finalizeBurn()
    clearCountdown()
    boundTarget = {
      msgId,
      eventId: nextEventId,
      roomId: props.roomId || '',
      mediaUrls: props.mediaUrls ?? []
    }
    internalIsBurning.value = props.isBurning || false
    internalIsBurned.value = props.isBurned || false
    internalRemainingSeconds.value = props.remainingSeconds || props.burnDuration || 60
    hasMarkedRead.value = false
    const pendingReadAt = readPendingReadBaseline()
    if (internalIsBurned.value) {
      internalIsBurning.value = false
      scheduleBurnedFinalize()
    } else if (internalIsBurning.value) {
      startCountdown(pendingReadAt ?? Date.now())
    }
    // 复用同一 DOM 节点时 IntersectionObserver 不会重新派发 entry，重新 observe 触发首检
    if (rootEl.value) {
      intersectionObserver?.unobserve(rootEl.value)
      intersectionObserver?.observe(rootEl.value)
    }
  }
)

watch(
  () => props.isBurning,
  (val) => {
    // 已在本组件内启动过倒计时时不要重新计时（例如 onMounted 已按回执时间补算后，
    // 又把 isBurning 写回 store 触发本 watch），否则剩余时长会被重置。
    if (!val || internalIsBurned.value || internalIsBurning.value) return
    internalIsBurning.value = true
    startCountdown(readPendingReadBaseline() ?? Date.now())
  }
)

watch(
  () => props.isBurned,
  (val) => {
    if (val) {
      internalIsBurned.value = true
      internalIsBurning.value = false
      clearCountdown()
      scheduleBurnedFinalize()
    }
  }
)

watch(
  () => props.remainingSeconds,
  (val) => {
    if (val !== undefined) {
      internalRemainingSeconds.value = val
    }
  }
)

/**
 * 读取「已读回执先于消息到达」时落盘的回执时间。
 *
 * 倒计时只应发生在发送端，而 `BURN_MESSAGE_READ` 由路由器校验过「事件存在、
 * 发送者是本人、带 m.burn_after_read」，因此这里的登记天然只属于本人消息。
 * 返回回执时间用于补算起点；无登记返回 null（走默认「从当前时刻开始」）。
 */
function readPendingReadBaseline(): number | null {
  const eventId = props.eventId || props.msgId
  if (!eventId) return null
  if (internalIsBurned.value || props.isBurned) {
    // 已焚毁的消息不再需要回执登记，顺手清掉陈旧条目。
    clearPendingBurnRead(eventId)
    return null
  }
  const readAt = getPendingBurnRead(eventId)
  if (!readAt) return null
  internalIsBurning.value = true
  // 写回 store，保证组件重建（虚拟滚动回收）后仍以同一回执时间为起点。
  chatStore.updateMsg({ msgId: props.msgId, isBurning: true })
  return readAt
}

function startCountdown(startAt: number = Date.now()) {
  clearCountdown()
  const duration = props.burnDuration || 60
  // 服务端下发的剩余秒数是权威基准（consume 响应 / 落盘状态），优先于本地回执时间推算，
  // 避免设备时钟偏差或消息延迟加载导致倒计时被拉长；没有该值时才按回执时间兜底。
  const serverRemaining = props.remainingSeconds
  const remaining =
    typeof serverRemaining === 'number' && Number.isFinite(serverRemaining)
      ? Math.max(0, Math.min(duration, Math.floor(serverRemaining)))
      : Math.max(0, duration - Math.floor((Date.now() - startAt) / 1000))
  if (remaining <= 0) {
    // 回执时间距今已超过存活时长（消息晚于回执很久才加载）：立即焚毁。
    internalRemainingSeconds.value = 0
    completeBurn()
    return
  }
  internalRemainingSeconds.value = remaining

  const deadline = Date.now() + remaining * 1000
  countdownTimer = setInterval(() => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
    internalRemainingSeconds.value = left

    if (left <= 0) {
      clearCountdown()
      completeBurn()
    }
  }, 1000)
}

function completeBurn() {
  if (internalIsBurned.value) return
  internalIsBurning.value = false
  internalIsBurned.value = true
  internalRemainingSeconds.value = 0
  // 持久化 burned 状态到 store，防止组件重建后重复触发
  chatStore.updateMsg({
    msgId: props.msgId,
    isBurning: false,
    isBurned: true,
    burnRemainingSeconds: 0
  })
  // K-67：到期消息不瞬间消失，先展示「已焚毁/本机已移除」遮罩，稍后再执行清理落盘。
  scheduleBurnedFinalize()
}

function scheduleBurnedFinalize() {
  if (burnedFinalizeTimer) return
  burnedFinalizeTimer = setTimeout(() => finalizeBurn(), BURNED_NOTICE_MS)
}

function finalizeBurn() {
  if (burnedFinalizeTimer) {
    clearTimeout(burnedFinalizeTimer)
    burnedFinalizeTimer = null
  }
  // 倒计时到点与服务端 redaction 都走统一清理管线：内存、SQLite、搜索索引、
  // 媒体缓存、通知与账本一次收口。只删内存会留下可检索的持久层残留。
  const { msgId, eventId, roomId, mediaUrls } = boundTarget
  markEventBurned(eventId)
  clearPendingBurnRead(eventId)
  const userId = userStore.userInfo?.uid
  if (userId && roomId) {
    void purgeLocalDeadline(userId, eventId, roomId, mediaUrls)
  } else {
    // 缺少用户或房间上下文时无法定位持久层数据，退化为仅移除内存视图。
    chatStore.deleteMsg(msgId)
  }
}

function clearCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

onUnmounted(() => {
  clearCountdown()
  // 遮罩停留期间被虚拟滚动回收时立即收尾，避免清理与黑名单落盘丢失。
  if (burnedFinalizeTimer) finalizeBurn()
  intersectionObserver?.disconnect()
})

const showIndicator = computed(() => props.burnAfterRead)

const indicatorStatus = computed(() => {
  if (internalIsBurned.value) return 'burned'
  if (internalIsBurning.value) return 'burning'
  return 'waiting'
})
</script>

<style scoped>
.burn-message {
  position: relative;
  background: var(--tjg-surface-elevated);
  border-radius: 12px;
  padding: 12px;
  border: 1px solid var(--tjg-border-default);
  transition:
    color var(--tjg-motion-duration-slow) ease,
    background-color var(--tjg-motion-duration-slow) ease,
    border-color var(--tjg-motion-duration-slow) ease,
    box-shadow var(--tjg-motion-duration-slow) ease,
    opacity var(--tjg-motion-duration-slow) ease,
    transform var(--tjg-motion-duration-slow) ease;
}

.burn-message--burning {
  border-color: color-mix(in srgb, var(--tjg-color-danger-500) 50%, transparent);
  box-shadow: 0 0 12px color-mix(in srgb, var(--tjg-color-danger-500) 20%, transparent);
}

.burn-message--burned {
  opacity: 0.6;
  filter: grayscale(0.5);
}

.burn-message__content {
  position: relative;
  z-index: 1;
}

.burn-message__footer {
  margin-top: 8px;
  display: flex;
  justify-content: flex-end;
}

.burn-message__overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* 消息行禁用模糊（§9.2），90% 底色已足够遮挡 */
  background: color-mix(in srgb, var(--tjg-surface-panel) 90%, transparent);
  border-radius: 12px;
  z-index: 10;
}

.burn-message__burned-icon {
  width: 32px;
  height: 32px;
  color: var(--tjg-text-tertiary);
  margin-bottom: 8px;
}

.burn-message__burned-text {
  font-size: 12px;
  color: var(--tjg-text-tertiary);
}

.burn-fade-enter-active,
.burn-fade-leave-active {
  transition: opacity var(--tjg-motion-duration-xslow) ease;
}

.burn-fade-enter-from,
.burn-fade-leave-to {
  opacity: 0;
}
</style>
