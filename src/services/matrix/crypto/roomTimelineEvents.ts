import type { MatrixEvent } from '@/services/matrix/sdk'

interface TimelineLike {
  getEvents?: () => MatrixEvent[]
}

interface TimelineSetLike {
  getTimelines?: () => TimelineLike[]
  getLiveTimeline?: () => TimelineLike | null
}

interface ThreadLike {
  timelineSet?: TimelineSetLike
}

/** 房间时间线来源（兼容 Room 与测试桩）。 */
export interface RoomTimelineSource {
  timeline?: MatrixEvent[]
  getUnfilteredTimelineSet?: () => TimelineSetLike | null
  getLiveTimeline?: () => TimelineLike | null
  getThreads?: () => ThreadLike[]
}

/**
 * 收集房间内全部已加载时间线的事件（主时间线 + 线程时间线），按 event_id 去重。
 *
 * UTD 密钥请求与本地 outgoing request 登记必须覆盖线程与历史分页时间线：
 * 只扫描 `room.timeline`（live timeline）会漏掉线程回复和历史事件，导致这些消息的
 * UTD 永远不会被请求密钥、也不会被自愈。
 */
export function collectRoomTimelineEvents(room: RoomTimelineSource): MatrixEvent[] {
  const events: MatrixEvent[] = []
  const seenIds = new Set<string>()
  const pushEvent = (event: MatrixEvent | undefined) => {
    if (!event) return
    const id = event.getId?.()
    if (id) {
      if (seenIds.has(id)) return
      seenIds.add(id)
    }
    events.push(event)
  }
  const pushTimelineSet = (timelineSet: TimelineSetLike | null | undefined) => {
    if (!timelineSet) return
    const timelines = typeof timelineSet.getTimelines === 'function' ? timelineSet.getTimelines() : []
    if (timelines.length === 0 && typeof timelineSet.getLiveTimeline === 'function') {
      const live = timelineSet.getLiveTimeline()
      if (live) timelines.push(live)
    }
    for (const timeline of timelines) {
      for (const event of timeline?.getEvents?.() ?? []) pushEvent(event)
    }
  }

  const mainSet = room.getUnfilteredTimelineSet?.()
  if (mainSet) {
    pushTimelineSet(mainSet)
  } else {
    const live = room.getLiveTimeline?.()
    if (live) {
      for (const event of live.getEvents?.() ?? []) pushEvent(event)
    }
    if (Array.isArray(room.timeline)) {
      for (const event of room.timeline) pushEvent(event)
    }
  }

  for (const thread of room.getThreads?.() ?? []) {
    pushTimelineSet(thread.timelineSet)
  }

  return events
}
