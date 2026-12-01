import { warn as logWarn } from '@tauri-apps/plugin-log'
import { TauriCommand } from '@/enums'
import { matrixWorkerHost } from '@/services/matrix/MatrixWorkerHost'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useThumbnailCacheStore } from '@/stores/domains/widget/thumbnailCache'
import { type BurnLedgerEntry, markBurnPurged } from '@/utils/burnLedger'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

export type BurnPurgeReason = 'local-deadline' | 'server-redaction' | 'manual'

/** 清理动作的依赖端口，测试可整体替换；默认实现见 {@link createDefaultBurnPurgePorts}。 */
export interface BurnPurgePorts {
  removeFromMemory: (eventIds: string[]) => void
  deleteLocalRows: (eventIds: string[], roomId: string) => Promise<void>
  redactSearch: (eventIds: string[]) => Promise<void>
  purgeMedia: (urls: string[]) => Promise<void>
  removeNotifications: (eventIds: string[]) => void
  markPurged: (userId: string, eventId: string) => void
}

async function settle(label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (err) {
    // 单步失败不能阻断焚毁：可见性优先于缓存一致性。
    logWarn(`[BurnPurge] ${label} failed: ${String(err)}`)
  }
}

/**
 * 阅后即焚的统一清理管线。
 *
 * 顺序固定：内存 → SQLite → 搜索索引 → 媒体缓存 → 通知 → 账本标记。
 * 每一步失败只记录，不打断后续步骤；账本最后落 `purged`，避免重启后重复调度。
 */
export class BurnPurgeService {
  constructor(private readonly ports: BurnPurgePorts = createDefaultBurnPurgePorts()) {}

  /**
   * 清理一批账本条目对应的消息。
   *
   * 幂等：同一批里重复 eventId 只处理一次；空输入直接返回。
   */
  async purge(userId: string, entries: BurnLedgerEntry[], _reason: BurnPurgeReason): Promise<void> {
    const unique = [...new Map(entries.map((e) => [e.eventId, e])).values()]
    if (unique.length === 0) return

    const eventIds = unique.map((e) => e.eventId)
    const urls = [...new Set(unique.flatMap((e) => e.mediaUrls))]

    // 1. 先断内存，保证 UI 立刻不渲染；后续步骤都是持久化清理。
    this.ports.removeFromMemory(eventIds)

    // 2. 按房间批量删 SQLite 并写 tombstone（防止下次 sync 复活）。
    const byRoom = new Map<string, string[]>()
    for (const e of unique) {
      if (!e.roomId) continue
      const list = byRoom.get(e.roomId) ?? []
      list.push(e.eventId)
      byRoom.set(e.roomId, list)
    }
    for (const [roomId, ids] of byRoom) {
      await settle(`deleteLocalRows:${roomId}`, () => this.ports.deleteLocalRows(ids, roomId))
    }

    // 3. 搜索索引、4. 媒体缓存、5. 通知。
    await settle('redactSearch', () => this.ports.redactSearch(eventIds))
    await settle('purgeMedia', () => this.ports.purgeMedia(urls))
    this.ports.removeNotifications(eventIds)

    // 6. 账本落 purged，避免重启后重新调度。
    for (const e of unique) this.ports.markPurged(userId, e.eventId)
  }
}

function createDefaultBurnPurgePorts(): BurnPurgePorts {
  return {
    removeFromMemory: (eventIds) => {
      const chatStore = useChatStore()
      for (const id of eventIds) chatStore.deleteMsg(id)
    },
    deleteLocalRows: async (eventIds, roomId) => {
      await invokeSilently(TauriCommand.DELETE_MESSAGES, { messageIds: eventIds, roomId })
    },
    redactSearch: async (eventIds) => {
      for (const id of eventIds) await matrixWorkerHost.redactSearchEvent(id)
    },
    purgeMedia: async (urls) => {
      await useThumbnailCacheStore().purgeMediaUrls(urls)
    },
    removeNotifications: () => {
      // 平台通知清理在 Task 14 接入；此处保留空实现，避免服务层依赖 UI 层。
    },
    markPurged: (userId, eventId) => markBurnPurged(userId, eventId)
  }
}

export const burnPurgeService = new BurnPurgeService()
