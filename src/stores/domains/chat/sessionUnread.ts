import { defineStore } from 'pinia'
import { ref } from 'vue'
import { StoresEnum } from '@/enums'
import { matrixReadStateService } from '@/services/matrix/messaging/MatrixReadStateService'
import type { SessionItem } from '@/stores/domains/chat/chat'
import { useSettingStore } from '@/stores/domains/settings/setting'
import type { UnreadCache } from './sessionUnreadLedger'
import {
  normalizeEntry,
  resolveCase2Ledger,
  resolveOpenRoomLedger,
  sanitizeCount,
  writeLocalEntry,
  writeReconciledEntry
} from './sessionUnreadLedger'

type CacheStore = Record<string, UnreadCache>
type LastReadActiveTimeCache = Record<string, Record<string, number>>

/**
 * 负责管理「每个账号 -> 会话未读数」的本地缓存
 */
export const useSessionUnreadStore = defineStore(
  StoresEnum.SESSION_UNREAD,
  () => {
    // cacheStore 结构为 { [uid]: { [roomId]: { count, updatedAt, settledServerCount? } } }
    const cacheStore = ref<CacheStore>({})
    // lastReadActiveTime 结构为 { [uid]: { [roomId]: activeTime } }
    const lastReadActiveTimeStore = ref<LastReadActiveTimeCache>({})

    // 根据 uid 获取对应的会话未读缓存，没有则初始化一个空对象
    const ensureUserCache = (uid?: string): UnreadCache | null => {
      if (!uid) {
        return null
      }
      if (!cacheStore.value[uid]) {
        cacheStore.value[uid] = {}
      }
      return cacheStore.value[uid]
    }

    // 根据 uid 获取对应的已读活跃时间缓存
    const ensureLastReadCache = (uid?: string): Record<string, number> | null => {
      if (!uid) return null
      if (!lastReadActiveTimeStore.value[uid]) {
        lastReadActiveTimeStore.value[uid] = {}
      }
      return lastReadActiveTimeStore.value[uid]
    }

    /**
     * 将缓存中的未读数应用到会话列表，并补齐缺失的缓存
     *
     * @param openRoomId 当前打开的会话（`globalStore.currentSessionRoomId`）。该房间的消息已经
     *   显示在视图里，服务端累计值不能折算成未读（见 resolveOpenRoomLedger）。
     * @returns 返回需要更新的会话映射 { roomId: newUnreadCount }
     */
    const apply = (uid: string | undefined, sessions: SessionItem[], openRoomId?: string): Record<string, number> => {
      const updates: Record<string, number> = {}

      if (!uid || sessions.length === 0) {
        return updates
      }
      const cache = ensureUserCache(uid)
      const lastReadCache = ensureLastReadCache(uid)
      if (!cache) {
        return updates
      }

      // 偏好必须在 apply 内读取（不得挪到 store 创建期）：会话中途切换开关要对下一次 apply 立即生效。
      const receiptsEnabled = useSettingStore().sendReadReceiptsEnabled

      sessions.forEach((session) => {
        const activeTime = session.activeTime || 0
        const lastReadTime = lastReadCache?.[session.roomId] || 0
        const currentUnread = sanitizeCount(session.unreadCount)
        const entry = normalizeEntry(cache[session.roomId])

        // 情况1：有lastReadTime记录，且activeTime <= lastReadTime（用户已读过所有消息）
        // 此时服务端返回的未读数可能是脏数据（已读状态同步延迟），应该清零
        if (lastReadTime > 0 && activeTime > 0 && activeTime <= lastReadTime) {
          // 如果服务端返回的未读数不为0，需要生成更新来修正它
          if (currentUnread !== 0) {
            updates[session.roomId] = 0
          }
          // 本机已读到最新：服务端当前计数全部计入已结算水位，本地未读为 0
          writeReconciledEntry(cache, session.roomId, 0, currentUnread)
          return
        }

        // 情况2：有lastReadTime记录，且activeTime > lastReadTime（有新消息产生）
        if (lastReadTime > 0 && activeTime > lastReadTime) {
          // 关闭「发送已读回执」时服务端收不到 m.read，unread_count 不会因本机已读而减少，
          // 累计值 = 已读部分 + 真实未读。此时账本是唯一可信计数，服务端快照只通过
          // settledServerCount 水位折算「关闭期间到达」的增量（规则与不变量见 resolveCase2Ledger）。
          if (!receiptsEnabled && entry) {
            const reconciled =
              openRoomId === session.roomId
                ? resolveOpenRoomLedger(entry, currentUnread)
                : resolveCase2Ledger(entry, currentUnread)
            if (currentUnread !== reconciled.count) {
              updates[session.roomId] = reconciled.count
            }
            writeReconciledEntry(cache, session.roomId, reconciled.count, reconciled.settledServerCount)
            return
          }

          // 回执开时以 SDK 未读摘要为单一数据源（允许向下修正账本历史偏差）；
          // SDK 暂不可用时退回「账本与服务端取较大值」，避免把本机已累计的未读清零。
          // 房间正开着时到达的消息已被本机看到，服务端累计包含它，不能折算成未读。
          const sdkUnread = receiptsEnabled ? matrixReadStateService.getUnreadCountIfReady(session.roomId) : null
          const ledgerOrServer =
            sdkUnread !== null ? Math.max(sdkUnread, currentUnread) : Math.max(entry?.count ?? 0, currentUnread)
          const reconciled =
            openRoomId === session.roomId && entry
              ? resolveOpenRoomLedger(entry, currentUnread)
              : { count: ledgerOrServer, settledServerCount: Math.max(0, currentUnread - ledgerOrServer) }
          if (currentUnread !== reconciled.count) {
            updates[session.roomId] = reconciled.count
          }
          writeReconciledEntry(cache, session.roomId, reconciled.count, reconciled.settledServerCount, currentUnread)
          return
        }

        // 情况3：如果activeTime为0（可能是旧数据或初始化状态），且有lastReadTime记录，清零
        if (lastReadTime > 0 && activeTime === 0) {
          // 如果服务端返回的未读数不为0，需要生成更新来修正它
          if (currentUnread !== 0) {
            updates[session.roomId] = 0
          }
          writeReconciledEntry(cache, session.roomId, 0, currentUnread)
          return
        }

        // 情况3：没有lastReadTime记录（首次加载或从未标记已读）
        // 回执开时服务端即真源，保持既有的 Math.max(账本, 服务端) 不变；回执关时多一条跨设备
        // 收敛路径：服务端更小说明别的设备已读过，采信服务端并写回账本。
        //
        // 收敛不能只看 `activeTime`：别的设备读完之后到来的事件同样会推进 `activeTime`，把它当
        // 唯一判据会把「服务端更小（别的设备已读）」误判成「有本机还没记的新消息」，于是把别的
        // 设备已经读掉的条数重新挂回角标（整分支评审 I1）。判据拆成两条，取或：
        // - `noNewerMessage`：账本写入之后没有服务端可见的新事件；
        // - `!localBeyondServer`：账本 `count` 没有超过最近一次观察到的服务端计数，即账本里的
        //   未读全部来自服务端快照，不存在「本机记了、服务端还不知道」的本地增量。
        // 只有「本机确实记了服务端不知道的未读，且账本之后已有新事件」时才退回 Math.max，
        // 保护真实未读不被更小的服务端值抹掉。
        const serverCount = sanitizeCount(session.unreadCount)
        const sdkUnread = receiptsEnabled ? matrixReadStateService.getUnreadCountIfReady(session.roomId) : null
        if (entry) {
          // 回执开且 SDK 可用时以 SDK 未读为真源，账本不再把偏大的历史计数挂回角标。
          if (sdkUnread !== null) {
            const finalCount = Math.max(sdkUnread, serverCount)
            if (session.unreadCount !== finalCount) {
              updates[session.roomId] = finalCount
            }
            writeReconciledEntry(cache, session.roomId, finalCount, Math.max(0, serverCount - finalCount), serverCount)
            return
          }
          const localBeyondServer = entry.observedServerCount === undefined || entry.count > entry.observedServerCount
          const noNewerMessage = activeTime <= entry.updatedAt
          const converged = !receiptsEnabled && serverCount < entry.count && (noNewerMessage || !localBeyondServer)
          const finalCount = converged ? serverCount : Math.max(entry.count, serverCount)
          if (session.unreadCount !== finalCount) {
            updates[session.roomId] = finalCount
          }
          writeReconciledEntry(cache, session.roomId, finalCount, serverCount - finalCount, serverCount)
        } else {
          const finalCount = serverCount
          if (session.unreadCount !== finalCount) {
            updates[session.roomId] = finalCount
          }
          writeReconciledEntry(cache, session.roomId, finalCount, 0, serverCount)
        }
      })

      return updates
    }

    /** 更新单个会话的未读数，并同步写入缓存映射 */
    const set = (uid: string | undefined, roomId: string, count: number) => {
      const cache = ensureUserCache(uid)
      if (!cache) {
        return
      }

      const normalized = sanitizeCount(count)
      if (normalizeEntry(cache[roomId])?.count === normalized) {
        return
      }
      writeLocalEntry(cache, roomId, normalized)
    }

    /**
     * 记录本机「已读到服务端当前计数」的水位：把读掉的条数计入 `settledServerCount`。
     *
     * 关闭已读回执时服务端 unread_count 不会因本机已读而减少，只有这个水位才能让 apply
     * 把服务端累计值折算成本机真实未读（含离线期间新增的消息）。
     *
     * **无条件推进水位是有意行为，不要「修」成按回执开关条件推进。**
     * 水位维护的是账本不变量「服务端 unread_count === settledServerCount + count」，与回执开关无关：
     * 回执开时服务端会因 m.read 自行把 unread_count 归零，水位随之被后续 apply 收敛掉，多记无害；
     * 回执关时它是唯一的已结算凭据。缺了这次推进，回执关下已经读过的条数会在下一次 apply 被服务端
     * 累计值重新算成未读（角标弹回），跨设备收敛也会失去可信基线（别的设备读小的值会被误判成本机
     * 仍有本地增量）。调用点据此也在本地清零时无条件调用（见 session.ts markSessionRead）。
     */
    const markRead = (uid: string | undefined, roomId: string, readCount: number) => {
      const cache = ensureUserCache(uid)
      if (!cache) {
        return
      }
      const existing = normalizeEntry(cache[roomId])
      const settledServerCount = sanitizeCount((existing?.settledServerCount ?? 0) + sanitizeCount(readCount))
      cache[roomId] = {
        count: 0,
        updatedAt: Date.now(),
        settledServerCount
      }
    }

    /**
     * 结算（消费掉）一部分本机未读，而不把整个会话清零。
     *
     * 焚毁消息在语义上已被阅读方消费，不能再计入未读；但它可能只是账本里的一部分，
     * 所以不能复用 `markRead`（那会把同房间其它真实未读一起清零）。
     *
     * 必须同时把扣掉的条数计入 `settledServerCount`，维持不变量
     * `服务端 unread_count === settledServerCount + count`：否则下一次 `apply` 的
     * `max(entry.count, currentUnread - settled)` 会把刚扣掉的未读重新算回来（角标弹回）。
     *
     * @returns 实际扣除的条数（受账本当前计数上限约束）
     */
    const settle = (uid: string | undefined, roomId: string, readCount: number) => {
      const cache = ensureUserCache(uid)
      if (!cache) return 0
      const existing = normalizeEntry(cache[roomId])
      if (!existing) return 0
      const deducted = Math.min(sanitizeCount(readCount), existing.count)
      if (deducted <= 0) return 0
      cache[roomId] = {
        count: existing.count - deducted,
        updatedAt: Date.now(),
        settledServerCount: sanitizeCount((existing.settledServerCount ?? 0) + deducted),
        observedServerCount: existing.observedServerCount
      }
      return deducted
    }

    /** 记录某个会话最后一次已读时的活跃时间 */
    const setLastRead = (uid: string | undefined, roomId: string, activeTime: number) => {
      const cache = ensureLastReadCache(uid)
      if (!cache) return
      if (!activeTime) return
      cache[roomId] = Math.max(activeTime, cache[roomId] || 0)
    }

    /** 删除某个会话的未读数缓存，在会话被移除或账号切换时调用 */
    const remove = (uid: string | undefined, roomId: string) => {
      const cache = ensureUserCache(uid)
      const lastReadCache = ensureLastReadCache(uid)
      if (!cache || !(roomId in cache)) {
        return
      }
      delete cache[roomId]
      if (lastReadCache && roomId in lastReadCache) {
        delete lastReadCache[roomId]
      }
      if (Object.keys(cache).length === 0 && uid) {
        delete cacheStore.value[uid]
        delete lastReadActiveTimeStore.value[uid]
      }
    }

    /**
     * 清空全部账号的未读账本（显式登出 / 账号重置用）。
     *
     * 只在 localStorage 上 `removeItem('sessionUnread')` 不够：store 持久化订阅的是内存状态，
     * 换号登录后任何一次写入都会把内存里的旧账号条目重新写回 localStorage（实测历史 uid 的
     * `cacheStore` 条目在登出后重新出现）。必须从内存状态清掉，下一次持久化才只剩当前账号数据。
     */
    const reset = () => {
      cacheStore.value = {}
      lastReadActiveTimeStore.value = {}
    }

    return {
      cacheStore,
      lastReadActiveTimeStore,
      apply,
      set,
      settle,
      markRead,
      setLastRead,
      remove,
      reset
    }
  },
  {
    // 未读账本整体持久化（本机计数 + 已读水位 + 结算水位 + 服务端观测值）：
    //
    // - `lastReadActiveTimeStore`：apply 的「情况 1」（activeTime <= lastReadTime 时清零并纠正
    //   服务端脏未读数）依赖它，丢了它冷启动就退回兜底逻辑，把已读房间的角标写回来。
    // - `cacheStore`：关闭「发送已读回执」时账本是唯一可信计数。不持久化的话，「读 3 条 →
    //   关闭期间来 1 条 → 重启」会在冷启动时退回服务端累计值，把已读的 3 条重新算进角标。
    //
    // 跨设备收敛由 apply 的「情况 3」显式处理（**仅回执关**，回执开时服务端即真源、行为不变）：
    // 服务端计数比账本更小、且账本没有本机未对账增量（`observedServerCount`）时判定为别的设备
    // 已读，采信服务端并写回账本；因此持久化账本不会像早期那样把「别的设备已读完」的房间角标
    // 永久顶住，也不会因为别的设备读完后到来的事件推进了 `activeTime` 就卡住（I1）。
    // uid 已作为一级键做账号隔离，登录态切换时的清除点是显式登出 / 账号重置（SessionLogoutService）。
    persist: {
      pick: ['cacheStore', 'lastReadActiveTimeStore']
    }
  }
)
