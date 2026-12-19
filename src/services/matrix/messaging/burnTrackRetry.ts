import {
  getBurnEntry,
  getPendingBurnTracks,
  markBurnTrackAttempt,
  markBurnTracked,
  markBurnTrackFailed,
  upsertBurnEntry
} from '@/utils/burnLedger'
import { createLogger } from '@/utils/Logger'
import { clearPendingBurnRead, getPendingBurnRead } from '@/utils/pendingBurnReads'
import { matrixClientService } from '../MatrixClientService'
import { BurnScheduler } from './BurnScheduler'
import { BURNED_NOTICE_MS, burnPurgeService } from './burnPurge'
import { matrixBurnAfterReadService } from './MatrixBurnAfterReadService'

const logger = createLogger('BurnTrackRetry')

/** track 补偿的最大重试次数，超过后停止自动重试并保留告警。 */
export const MAX_TRACK_ATTEMPTS = 5

export interface BurnTrackInput {
  roomId: string
  eventId: string
  ttlMs: number
  mediaUrls: string[]
}

/**
 * 向服务端登记焚毁计时，失败时保留账本 `pending` 状态等待补偿。
 *
 * 成功后若本地已收到更早的已读回执（回执先于 track 到达），
 * 立即用「已读时刻 + TTL」回写账本 `deleteAt`，让本地截止时间与
 * 服务端保持一致，不必等待下一次快照同步。
 */
export async function registerBurnTrack(userId: string, input: BurnTrackInput): Promise<boolean> {
  if (!userId || !input.roomId || !input.eventId || input.ttlMs <= 0) return false

  const tracked = await matrixBurnAfterReadService.trackBurn(input.roomId, {
    eventId: input.eventId,
    ttlMs: input.ttlMs,
    media: input.mediaUrls.map((url) => ({ url }))
  })

  if (!tracked) {
    // 账本保持 pending，由 {@link flushBurnTrackRetries} 在下次调度时重试。
    logger.warn(`[BurnTrack] 登记失败，等待补偿: ${input.eventId}`)
    return false
  }

  markBurnTracked(userId, input.eventId)
  backfillDeleteAtFromPendingRead(userId, input.eventId, input.ttlMs)
  return true
}

/**
 * 重试所有待登记条目，由 BurnScheduler 在每次 drain 前调用。
 *
 * 离线期间发送的焚毁消息在恢复后自动补登记，避免服务端缺失注册表
 * 导致「本地已删、对端永不焚毁」。
 */
export async function flushBurnTrackRetries(userId: string): Promise<void> {
  if (!userId) return

  for (const entry of getPendingBurnTracks(userId)) {
    const attempts = markBurnTrackAttempt(userId, entry.eventId)
    if (attempts > MAX_TRACK_ATTEMPTS) {
      markBurnTrackFailed(userId, entry.eventId)
      logger.warn(`[BurnTrack] 重试耗尽，停止补偿: ${entry.eventId}`)
      continue
    }

    await registerBurnTrack(userId, {
      roomId: entry.roomId,
      eventId: entry.eventId,
      ttlMs: entry.ttlMs,
      mediaUrls: entry.mediaUrls
    })
  }
}

/** 客户端焚毁调度器单例：到期清理走 burnPurge，track 补偿走 {@link flushBurnTrackRetries}。 */
export const burnScheduler = new BurnScheduler({
  getUserId: () => matrixClientService.getClient()?.getUserId() ?? null,
  purge: (userId, entries, reason) => burnPurgeService.purge(userId, entries, reason),
  flushTrackRetries: (userId) => flushBurnTrackRetries(userId),
  // 给 BurnMessage 的 2500ms 遮罩留出余量；组件未挂载时由该兜底定时完成清理。
  noticeMs: BURNED_NOTICE_MS + 1000
})

function backfillDeleteAtFromPendingRead(userId: string, eventId: string, ttlMs: number): void {
  const readAt = getPendingBurnRead(eventId)
  if (!readAt || ttlMs <= 0) return

  const entry = getBurnEntry(userId, eventId)
  // 服务端下发的正数 deleteAt 已是权威值，不覆盖；已清理条目不再复活。
  if (!entry || entry.state === 'purged' || entry.deleteAt > 0) return

  upsertBurnEntry(userId, { ...entry, deleteAt: readAt + ttlMs })
  clearPendingBurnRead(eventId)
}
