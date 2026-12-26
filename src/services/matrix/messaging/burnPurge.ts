import { warn as logWarn } from '@tauri-apps/plugin-log'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum, TauriCommand } from '@/enums'
import { matrixWorkerHost } from '@/services/matrix/MatrixWorkerHost'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { type BurnLedgerEntry, getBurnEntry, markBurnPurgeAttempt, markBurnPurged } from '@/utils/burnLedger'
import { invokeWithResult } from '@/utils/TauriInvokeHandler'

/** 到期后先展示「已焚毁/本机已移除」遮罩的停留时长，再执行清理（K-67）。 */
export const BURNED_NOTICE_MS = 2500

export type BurnPurgeReason = 'local-deadline' | 'server-redaction' | 'manual'

/** 清理动作的依赖端口，测试可整体替换；默认实现见 {@link createDefaultBurnPurgePorts}。 */
export interface BurnPurgePorts {
  removeFromMemory: (entries: BurnLedgerEntry[]) => void
  deleteLocalRows: (eventIds: string[], roomId: string) => Promise<void>
  redactSearch: (eventIds: string[]) => Promise<void>
  purgeMedia: (urls: string[]) => Promise<void>
  markPurged: (userId: string, eventId: string) => void
  markPurgeAttempt: (userId: string, eventId: string) => number
  /** 焚毁消息已被消费：从本机未读账本与本房间浮动角标里结算掉，避免角标偏大。 */
  settleConsumed: (userId: string, roomId: string, count: number) => void
}

/**
 * UI 侧清理钩子：由应用入口在 Pinia 激活后注入（见 main.ts）。
 *
 * 服务层不直接 import Pinia store；未注入时（worker / 脚本 / 单测）保持空操作，
 * 仅执行与 UI 无关的持久化清理步骤。
 */
export interface BurnPurgeStoreHooks {
  removeFromMemory: (entries: BurnLedgerEntry[]) => void
  purgeMedia: (urls: string[]) => Promise<void>
  settleConsumed: (userId: string, roomId: string, count: number) => void
}

const noopBurnPurgeStoreHooks: BurnPurgeStoreHooks = {
  removeFromMemory: () => {},
  purgeMedia: async () => {},
  settleConsumed: () => {}
}

let burnPurgeStoreHooks: BurnPurgeStoreHooks = noopBurnPurgeStoreHooks

/** 注入 UI 侧清理钩子；调用方需在 app.mount 之前完成注册。 */
export function registerBurnPurgeStoreHooks(hooks: BurnPurgeStoreHooks): void {
  burnPurgeStoreHooks = hooks
}

async function runStep(label: string, run: () => Promise<void>): Promise<boolean> {
  try {
    await run()
    return true
  } catch (err) {
    logWarn(`[BurnPurge] ${label} failed: ${String(err)}`)
    return false
  }
}

/**
 * 阅后即焚的统一清理管线。
 *
 * 顺序固定：内存 → SQLite → 搜索索引 → 媒体缓存 → 账本标记。
 * 每一步失败只记录，不打断后续步骤；账本最后落 `purged`，避免重启后重复调度。
 */
export class BurnPurgeService {
  constructor(private readonly ports: BurnPurgePorts = createDefaultBurnPurgePorts()) {}

  /**
   * 清理一批账本条目对应的消息。
   *
   * 幂等：同一批里重复 eventId 只处理一次；空输入直接返回。
   * 返回是否全部持久化步骤成功：失败时保留 `pending` 并累计失败次数，
   * 由调度器退避重试，避免消息被 sync 复活后却已标记为已清理。
   */
  async purge(userId: string, entries: BurnLedgerEntry[], _reason: BurnPurgeReason): Promise<boolean> {
    const unique = [...new Map(entries.map((e) => [e.eventId, e])).values()]
    if (unique.length === 0) return true

    const eventIds = unique.map((e) => e.eventId)
    const urls = [...new Set(unique.flatMap((e) => e.mediaUrls))]

    // 1. 先断内存，保证 UI 立刻不渲染；后续步骤都是持久化清理。
    // 跨房间消息必须带各自 roomId，否则只在当前会话里删不到。
    let ok = await runStep('removeFromMemory', async () => this.ports.removeFromMemory(unique))

    // 2. 按房间批量删 SQLite。
    const byRoom = new Map<string, string[]>()
    for (const e of unique) {
      if (!e.roomId) continue
      const list = byRoom.get(e.roomId) ?? []
      list.push(e.eventId)
      byRoom.set(e.roomId, list)
    }
    for (const [roomId, ids] of byRoom) {
      ok = (await runStep(`deleteLocalRows:${roomId}`, () => this.ports.deleteLocalRows(ids, roomId))) && ok
    }

    // 3. 搜索索引、4. 媒体缓存。
    ok = (await runStep('redactSearch', () => this.ports.redactSearch(eventIds))) && ok
    ok = (await runStep('purgeMedia', () => this.ports.purgeMedia(urls))) && ok

    // 5. 任一步失败：保留 pending 供调度器退避重试，不写 purged。
    if (!ok) {
      for (const e of unique) this.ports.markPurgeAttempt(userId, e.eventId)
      return false
    }

    // 6. 全部成功才落 purged，避免重启后重复调度。
    for (const e of unique) this.ports.markPurged(userId, e.eventId)

    // 7. 焚毁消息在语义上已被阅读方消费：把「他人发来的」条数从本机未读账本与
    //    浮动角标中结算掉，否则角标会继续显示已经不存在的消息。自己发送的消息
    //    从不计入本机未读，必须排除，避免误扣同房间其它真实未读。
    for (const roomId of byRoom.keys()) {
      if (!roomId) continue
      const received = unique.filter((e) => e.roomId === roomId && e.senderId !== userId).length
      if (received > 0) this.ports.settleConsumed(userId, roomId, received)
    }

    // 8. 通知各房间刷新会话预览：焚毁的若是末条，预览要回退到上一条。
    for (const roomId of byRoom.keys()) {
      if (roomId) useMitt.emit(MittEnum.UPDATE_SESSION_LAST_MSG, { roomId })
    }

    // 9. 广播清理完成，供通知等独立持有消息副本的订阅方按 eventId 剔除。
    // 通知清理走广播而非端口：桌面系统通知没有移除 API，移动端应用内通知由订阅方自行剔除。
    useMitt.emit(MittEnum.BURN_PURGED, {
      eventIds,
      roomIds: [...byRoom.keys()]
    })
    return true
  }
}

function createDefaultBurnPurgePorts(): BurnPurgePorts {
  return {
    removeFromMemory: (entries) => {
      burnPurgeStoreHooks.removeFromMemory(entries)
    },
    deleteLocalRows: async (eventIds, roomId) => {
      if (!hasTauriRuntime()) return
      const result = await invokeWithResult(TauriCommand.DELETE_MESSAGES, { messageIds: eventIds, roomId })
      if (result.isErr()) throw result.error
    },
    redactSearch: async (eventIds) => {
      for (const id of eventIds) await matrixWorkerHost.redactSearchEvent(id)
    },
    purgeMedia: async (urls) => {
      await burnPurgeStoreHooks.purgeMedia(urls)
    },
    markPurged: (userId, eventId) => markBurnPurged(userId, eventId),
    markPurgeAttempt: (userId, eventId) => markBurnPurgeAttempt(userId, eventId),
    settleConsumed: (userId, roomId, count) => {
      burnPurgeStoreHooks.settleConsumed(userId, roomId, count)
    }
  }
}

export const burnPurgeService = new BurnPurgeService()

/**
 * 若 eventId 属于本用户的焚毁账本，则执行本地彻底清理并返回 true。
 *
 * 调用方（撤回事件处理）据此跳过「已撤回」占位渲染：焚毁语义是消息彻底消失，
 * 而不是显示撤回占位。账本无记录返回 false，保持普通撤回 UI。
 * 已 `purged` 的条目仍返回 true 并再次幂等清理，避免 sync 残留的 redaction 触发占位。
 *
 * @param userId 当前登录用户
 * @param eventId 被 redact 的事件 ID
 * @param roomId 事件所在房间（账本已有 roomId 时以账本为准）
 * @param reason 清理原因，写入日志用于区分本地到期与服务端 redaction
 * @param service 清理管线实例，测试可注入
 */
export async function purgeIfBurnTarget(
  userId: string,
  eventId: string,
  roomId: string | undefined,
  reason: BurnPurgeReason,
  service: BurnPurgeService = burnPurgeService
): Promise<boolean> {
  if (!userId || !eventId) return false
  const entry = getBurnEntry(userId, eventId)
  if (!entry) return false
  await service.purge(userId, [{ ...entry, roomId: entry.roomId || roomId || '' }], reason)
  return true
}

/**
 * 倒计时到点后的统一清理入口。
 *
 * 与 {@link purgeIfBurnTarget} 的区别：账本缺失（历史消息、账本被清理）时仍用当前
 * 消息元数据合成条目，保证 SQLite、搜索索引与通知不因账本缺失而残留。
 *
 * @param userId 当前登录用户
 * @param eventId 到期事件 ID
 * @param roomId 事件所在房间（SQLite 删除必须按房间执行）
 * @param mediaUrls 账本缺失时由消息体解析出的媒体 URL，避免媒体缓存残留
 * @param service 清理管线实例，测试可注入
 */
export async function purgeLocalDeadline(
  userId: string,
  eventId: string,
  roomId: string,
  mediaUrls: string[] = [],
  service: BurnPurgeService = burnPurgeService,
  reason: BurnPurgeReason = 'local-deadline'
): Promise<void> {
  if (!userId || !eventId || !roomId) return
  const entry = getBurnEntry(userId, eventId)
  await service.purge(
    userId,
    [
      entry
        ? { ...entry, roomId: entry.roomId || roomId }
        : {
            eventId,
            roomId,
            senderId: '',
            ttlMs: 0,
            deleteAt: 0,
            state: 'pending',
            mediaUrls,
            updatedAt: Date.now()
          }
    ],
    reason
  )
}
