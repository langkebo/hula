import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

const getThreadMock = vi.fn()
const onThreadTimelineEventMock = vi.fn()

vi.mock('@/services/matrix/messaging/MatrixThreadService', () => ({
  matrixThreadService: {
    getThread: (...args: unknown[]) => getThreadMock(...args)
  }
}))

vi.mock('@/services/matrix/room/RealtimeService', () => ({
  matrixRoomRealtimeService: {
    onThreadTimelineEvent: (...args: unknown[]) => onThreadTimelineEventMock(...args)
  }
}))

const { useThreadIndicator } = await import('@/composables/messaging/useThreadIndicator')

describe('useThreadIndicator', () => {
  beforeEach(() => {
    getThreadMock.mockReset()
    onThreadTimelineEventMock.mockReset()
  })

  it('读取线程回复数并派生 hasReplies', () => {
    getThreadMock.mockReturnValue({ replyCount: 3 })
    const { replyCount, hasReplies, loadThreadInfo } = useThreadIndicator(
      () => '!room:test',
      () => '$event:test'
    )

    loadThreadInfo()

    expect(getThreadMock).toHaveBeenCalledWith('!room:test', '$event:test')
    expect(replyCount.value).toBe(3)
    expect(hasReplies.value).toBe(true)
  })

  it('线程不存在时保持 0 且 hasReplies 为 false', () => {
    getThreadMock.mockReturnValue(null)
    const { replyCount, hasReplies, loadThreadInfo } = useThreadIndicator(
      () => '!room:test',
      () => '$event:test'
    )

    loadThreadInfo()

    expect(replyCount.value).toBe(0)
    expect(hasReplies.value).toBe(false)
  })

  it('响应式 roomId/eventId 变化后按最新值读取', () => {
    const roomId = ref('!a:test')
    const eventId = ref('$a:test')
    getThreadMock.mockReturnValue({ replyCount: 1 })
    const { loadThreadInfo } = useThreadIndicator(roomId, eventId)

    loadThreadInfo()
    expect(getThreadMock).toHaveBeenLastCalledWith('!a:test', '$a:test')

    roomId.value = '!b:test'
    eventId.value = '$b:test'
    loadThreadInfo()
    expect(getThreadMock).toHaveBeenLastCalledWith('!b:test', '$b:test')
  })

  it('R-13: 线程新回复到达时实时刷新回复数并释放订阅', async () => {
    const unsubscribe = vi.fn()
    let emitThreadEvent: ((data: { roomId: string; event: unknown }) => void) | undefined
    onThreadTimelineEventMock.mockImplementation((callback: (data: { roomId: string; event: unknown }) => void) => {
      emitThreadEvent = callback
      return unsubscribe
    })
    getThreadMock.mockReturnValue({ replyCount: 0 })

    const Host = defineComponent({
      setup() {
        const { replyCount, hasReplies } = useThreadIndicator(
          () => '!room:test',
          () => '$root:test'
        )
        return () => h('div', `${replyCount.value}:${hasReplies.value}`)
      }
    })
    const wrapper = mount(Host)

    expect(getThreadMock).toHaveBeenCalledWith('!room:test', '$root:test')
    expect(wrapper.text()).toBe('0:false')

    getThreadMock.mockReturnValue({ replyCount: 1 })
    emitThreadEvent?.({
      roomId: '!room:test',
      event: {
        threadRootId: '$root:test',
        getContent: () => ({ 'm.relates_to': { rel_type: 'm.thread', event_id: '$root:test' } })
      }
    })
    await nextTick()
    expect(wrapper.text()).toBe('1:true')
    expect(getThreadMock).toHaveBeenLastCalledWith('!room:test', '$root:test')

    getThreadMock.mockClear()
    emitThreadEvent?.({ roomId: '!other:test', event: { getContent: () => ({}) } })
    expect(getThreadMock).not.toHaveBeenCalled()

    wrapper.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
