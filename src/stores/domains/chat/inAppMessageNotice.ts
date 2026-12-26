import { defineStore } from 'pinia'
import { ref } from 'vue'

/** 应用内新消息提示条（G4 / D-08）展示数据。 */
export interface InAppMessageNotice {
  /** `${roomId}:${messageId}`，用于同一条消息去重与关闭定位 */
  id: string
  roomId: string
  messageId: string
  roomName: string
  senderName: string
  preview: string
  mention: boolean
  createdAt: number
}

export interface InAppMessageNoticeInput {
  roomId: string
  messageId: string
  roomName?: string
  senderName: string
  preview: string
  mention?: boolean
}

/** 每条提示条自动消失时间（毫秒）。 */
export const IN_APP_NOTICE_DURATION_MS = 5000
/** 同屏最多保留的提示条数量，超出时淘汰最旧一条。 */
export const IN_APP_NOTICE_MAX = 3

/**
 * 应用内新消息提示条状态（G4 / D-08）。
 *
 * 应用处于前台且窗口聚焦、但用户不在消息来源会话时，由
 * `dispatchNewMessageNotification` 写入；提示条点击跳转到来源会话。
 * 仅驻留内存，不做持久化：重启后不重放历史提示。
 */
export const useInAppMessageNoticeStore = defineStore('inAppMessageNotice', () => {
  const notices = ref<InAppMessageNotice[]>([])
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const clearTimer = (id: string) => {
    const timer = timers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.delete(id)
    }
  }

  const dismiss = (id: string) => {
    clearTimer(id)
    notices.value = notices.value.filter((notice) => notice.id !== id)
  }

  const clearAll = () => {
    for (const id of timers.keys()) clearTimeout(timers.get(id) as ReturnType<typeof setTimeout>)
    timers.clear()
    notices.value = []
  }

  const push = (input: InAppMessageNoticeInput): InAppMessageNotice | null => {
    if (!input.roomId || !input.messageId) return null
    const id = `${input.roomId}:${input.messageId}`
    // 同一条消息（含解密回填补发路径）只提示一次
    if (notices.value.some((notice) => notice.id === id)) return null
    const notice: InAppMessageNotice = {
      id,
      roomId: input.roomId,
      messageId: input.messageId,
      roomName: input.roomName ?? '',
      senderName: input.senderName,
      preview: input.preview,
      mention: Boolean(input.mention),
      createdAt: Date.now()
    }
    const retained = notices.value.slice(-(IN_APP_NOTICE_MAX - 1))
    notices.value = [...retained, notice]
    const timer = setTimeout(() => dismiss(id), IN_APP_NOTICE_DURATION_MS)
    timers.set(id, timer)
    return notice
  }

  return { notices, push, dismiss, clearAll }
})
