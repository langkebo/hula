import { computed, getCurrentInstance, type MaybeRefOrGetter, onBeforeUnmount, onMounted, ref, toValue } from 'vue'
import { matrixThreadService } from '@/services/matrix/messaging/MatrixThreadService'
import { matrixRoomRealtimeService } from '@/services/matrix/room/RealtimeService'

/**
 * 线程指示器共享逻辑（桌面 / 移动共用）。
 *
 * 两端只保留各自的 UI 差异（Naive UI / Vant），回复数读取与空态派生收敛在这里，
 * 避免同名组件的业务逻辑各自漂移。
 */
export function useThreadIndicator(roomId: MaybeRefOrGetter<string>, eventId: MaybeRefOrGetter<string>) {
  const replyCount = ref(0)

  const hasReplies = computed(() => replyCount.value > 0)

  const loadThreadInfo = () => {
    const thread = matrixThreadService.getThread(toValue(roomId), toValue(eventId))
    if (thread) {
      replyCount.value = thread.replyCount
    }
  }

  let unsubscribe: (() => void) | undefined

  if (getCurrentInstance()) {
    onMounted(() => {
      loadThreadInfo()
      // R-13：已有回复后入口文案需实时切换，不能只依赖 onMounted 首次快照。
      unsubscribe = matrixRoomRealtimeService.onThreadTimelineEvent(({ roomId: eventRoomId, event }) => {
        if (eventRoomId !== toValue(roomId)) return
        const relatesTo = (event.getContent() as { 'm.relates_to'?: { event_id?: string } } | null)?.['m.relates_to']
        const rootId = (event as { threadRootId?: string }).threadRootId ?? relatesTo?.event_id
        if (rootId !== toValue(eventId)) return
        loadThreadInfo()
      })
    })
    onBeforeUnmount(() => {
      unsubscribe?.()
      unsubscribe = undefined
    })
  }

  return { replyCount, hasReplies, loadThreadInfo }
}
