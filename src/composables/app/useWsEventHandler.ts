import type { UnlistenFn } from '@tauri-apps/api/event'
import { listen } from '@tauri-apps/api/event'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'

import { computed } from 'vue'
import { useExtensionEventBridge } from '@/composables/app/useExtensionEventBridge'
import { createCallHandler } from '@/composables/app/wsCallHandler'
import { createMemberHandler } from '@/composables/app/wsMemberHandler'
import { createPresenceHandler } from '@/composables/app/wsPresenceHandler'
import { useMitt } from '@/composables/common/useMitt'
import { useWindow } from '@/composables/common/useWindow'
import { isDesktop } from '@/composables/usePlatform'
import { ChangeTypeEnum, MittEnum, OnlineEnum, WsResponseMessageType } from '@/enums'
import { getSessionEventStrategy } from '@/platform/sessionEventStrategy'
import type { LoginSuccessResType, OnStatusChangeType, WsTokenExpire } from '@/services/legacy/wsEventTypes'
import { isSessionLogoutInFlight } from '@/services/matrix/auth/sessionLogoutState'
import { BURNED_NOTICE_MS, purgeIfBurnTarget, purgeLocalDeadline } from '@/services/matrix/messaging/burnPurge'
import { burnScheduler } from '@/services/matrix/messaging/burnTrackRetry'
import type { MarkItemType, RevokedMsgType, UserItem } from '@/services/types.ts'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useSessionStore } from '@/stores/domains/chat/chat/session'
import { useContactStore } from '@/stores/domains/chat/contacts'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useUserStore } from '@/stores/domains/user/user'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { markEventBurned } from '@/utils/burnedMessages'
import { getBurnEntry, upsertBurnEntry } from '@/utils/burnLedger'
import { createLogger } from '@/utils/Logger'
import { recordPendingBurnRead } from '@/utils/pendingBurnReads'
import { normalizeMatrixUserId, toLocalpart } from '@/utils/userIdentity'

const logger = createLogger('WsEventHandler')

/** 会话失效处理中的幂等标记：一次 401 风暴只触发一次登出流程。 */
let sessionAuthInvalidHandling = false

type VideoCallRequestPayload = {
  callerUid: string
  isVideo: boolean
  [key: string]: unknown
}

export function useWsEventHandler() {
  const userStore = useUserStore()
  const contactStore = useContactStore()
  const groupStore = useGroupStore()
  const chatStore = useChatStore()
  const sessionStore = useSessionStore()
  const globalStore = useGlobalStore()
  const settingStore = useSettingStore()
  const { createRtcCallWindow } = useWindow()

  const userUid = computed(() => userStore.userInfo?.uid ?? '')

  // 到期/服务端撤回先让当前会话内的消息切到「已焚毁」遮罩，由 BurnMessage 停留 2500ms 后清理；
  // 未加载的消息走原有立即清理路径，避免服务端到期事件绕过 K-67 遮罩。
  const markBurnedNotice = (eventId: string): boolean => {
    if (!chatStore.getMessage(eventId)) return false
    chatStore.updateMsg({ msgId: eventId, isBurning: false, isBurned: true, burnRemainingSeconds: 0 })
    return true
  }

  let wsEventUnlisten: UnlistenFn | null = null

  const presenceHandler = createPresenceHandler({ userStore, contactStore, groupStore, chatStore, globalStore })
  const memberHandler = createMemberHandler({ userStore, sessionStore, groupStore, globalStore })
  const callHandler = createCallHandler({
    globalStore,
    chatStore,
    createRtcCallWindow,
    refreshActiveGroupMembers: presenceHandler.refreshActiveGroupMembers
  })

  const registerHandlers = () => {
    /**
     * WS 上下线事件只携带 activeStatus 与 lastOptTime，写入统一转发到
     * presenceHandler 的写入口（见 UI 优化方案 §5.2），禁止在此直接写 store。
     */
    const applyUserPresence = (uid: string, activeStatus: OnlineEnum, lastOptTime: number) => {
      if (!uid) return
      const normalizedUid = normalizeMatrixUserId(uid, userStore.userInfo?.uid) || uid
      presenceHandler.applyPresenceStatus(normalizedUid, activeStatus, lastOptTime)
    }

    useMitt.on<VideoCallRequestPayload>(WsResponseMessageType.VideoCallRequest, (event) => {
      logger.info(`收到通话请求：${JSON.stringify(event)}`)
      // 平台差异由策略决定：桌面开独立通话窗口，移动端忽略以等待 Matrix Call.incoming
      getSessionEventStrategy().handleLegacyVideoCall(event, callHandler)
    })

    useMitt.on(WsResponseMessageType.LOGIN_SUCCESS, async (data: LoginSuccessResType) => {
      const { ...rest } = data
      groupStore.updateOnlineNum({ uid: rest.uid, isAdd: true })
      groupStore.updateUserItem(rest.uid, {
        activeStatus: OnlineEnum.ONLINE,
        avatar: rest.avatar,
        account: rest.account,
        lastOptTime: Date.now(),
        name: rest.name,
        uid: rest.uid
      })
      if (userStore.userInfo) {
        userStore.userInfo.activeStatus = OnlineEnum.ONLINE
        userStore.userInfo.lastOptTime = Date.now()
      }
      await presenceHandler.handleLoginPresence()
      await presenceHandler.refreshActiveGroupMembers()
    })

    useMitt.on(WsResponseMessageType.MSG_RECALL, async (data: RevokedMsgType) => {
      // 服务端到期后以原作者身份发真实 redaction（Task 4/5）：若命中焚毁账本，
      // 必须彻底清理并跳过「已撤回」占位——焚毁语义是消息消失，不是显示撤回。
      const userId = userStore.userInfo?.uid
      if (userId && getBurnEntry(userId, data.msgId)) {
        if (markBurnedNotice(data.msgId)) return
        if (await purgeIfBurnTarget(userId, data.msgId, data.roomId, 'server-redaction')) {
          burnScheduler.rescan()
          return
        }
      }
      chatStore.updateRecallMsg(data)
    })

    useMitt.on(WsResponseMessageType.MY_ROOM_INFO_CHANGE, (data: { myName: string; roomId: string; uid: string }) => {
      groupStore.updateUserItem(data.uid, { myName: data.myName }, data.roomId)
    })

    useMitt.on(
      WsResponseMessageType.REQUEST_NEW_FRIEND,
      async (data: { uid: number; unReadCount4Friend: number; unReadCount4Group: number }) => {
        logger.debug('收到好友申请')
        globalStore.setUnreadCounts({ friend: data.unReadCount4Friend || 0, group: data.unReadCount4Group || 0 })
        globalStore.refreshUnreadBadge()
        await contactStore.getApplyPage('friend', true)
      }
    )

    useMitt.on(WsResponseMessageType.NOTIFY_EVENT, async () => {
      await contactStore.getApplyUnReadCount()
      await Promise.allSettled([contactStore.getApplyPage('friend', true), contactStore.getApplyPage('group', true)])
    })

    useMitt.on(
      WsResponseMessageType.WS_MEMBER_CHANGE,
      async (param: {
        roomId: string
        changeType: ChangeTypeEnum
        userList: UserItem[]
        totalNum: number
        onlineNum: number
      }) => {
        logger.info('监听到群成员变更消息')
        const isRemoveAction =
          param.changeType === ChangeTypeEnum.REMOVE || param.changeType === ChangeTypeEnum.EXIT_GROUP
        if (isRemoveAction) {
          await memberHandler.handleMemberRemove(param.userList, param.roomId)
        } else {
          await memberHandler.handleMemberAdd(param.userList, param.roomId)
        }
        groupStore.addGroupDetail(param.roomId)
        groupStore.updateGroupNumber(param.roomId, param.totalNum)
      }
    )

    useMitt.on(WsResponseMessageType.MSG_MARK_ITEM, async (data: { markList: MarkItemType[] }) => {
      logger.debug('收到消息标记更新:', data)
      if (data?.markList && Array.isArray(data.markList)) {
        await chatStore.updateMarkCount(data.markList)
      } else if (data && !Array.isArray(data)) {
        await chatStore.updateMarkCount([data as typeof data & MarkItemType])
      }
    })

    useMitt.on(WsResponseMessageType.REQUEST_APPROVAL_FRIEND, async () => {
      await contactStore.getContactList(true)
      await contactStore.getApplyUnReadCount()
      globalStore.refreshUnreadBadge()
    })

    useMitt.on(
      WsResponseMessageType.ROOM_INFO_CHANGE,
      async (data: { roomId: string; name: string; avatar: string }) => {
        const { roomId, name, avatar } = data
        sessionStore.updateSession(roomId, { name, avatar })
      }
    )

    useMitt.on(WsResponseMessageType.TOKEN_EXPIRED, async (wsTokenExpire: WsTokenExpire) => {
      // 用户标识统一按 localpart 比较：旧实现用 Number() 处理 MXID（如 "@testuser1:matrix.test"），
      // 双方都会得到 NaN，条件恒为 false，导致服务端吊销 token 后永远不会登出（会话卡在 401 故障态）。
      const currentLocalpart = toLocalpart(userUid.value).toLowerCase()
      const expiredLocalpart = toLocalpart(wsTokenExpire.uid).toLowerCase()
      const sameUser = Boolean(currentLocalpart) && currentLocalpart === expiredLocalpart
      const currentDevice = userStore.userInfo?.client ?? ''
      // 任一方缺失设备号时不阻断：否则旧数据/未写入 client 的场景会再次漏掉登出。
      const sameDevice = !currentDevice || !wsTokenExpire.client || currentDevice === wsTokenExpire.client
      if (sameUser && sameDevice) {
        const { useLoginFlow } = await import('@/shared/composables/useLoginFlow')
        const { logout } = useLoginFlow()
        await getSessionEventStrategy().handleRemoteLoginExpired({
          remoteIp: wsTokenExpire.ip,
          logout,
          onLoggedOut: () => settingStore.toggleLogin(false, false)
        })
      }
    })

    /**
     * REST 兜底：access token 被服务端吊销时，WS 的 TOKEN_EXPIRED 未必送达
     *（如重启后 sync 尚未建立），`runtimeFetch` 会在 401 M_UNKNOWN_TOKEN 时广播该事件。
     * 桌面端多窗口共用 App.vue，仅 home 窗口负责登出，避免重复清理。
     */
    useMitt.on(MittEnum.SESSION_AUTH_INVALID, async (payload?: { accessToken?: string | null }) => {
      if (sessionAuthInvalidHandling) return
      if (isDesktop() && hasTauriRuntime() && WebviewWindow.getCurrent().label !== 'home') return
      // 用户主动登出期间（清 token → /logout → stopClient），旧 client 的在途请求必然带回 401。
      // 这是预期结果，不是「异地登录 / 会话被吊销」；丢弃以免二次 logout 并弹异地登录提醒。
      if (isSessionLogoutInFlight()) {
        logger.info('登出进行中，忽略 401 会话失效广播')
        return
      }
      sessionAuthInvalidHandling = true
      try {
        const { isLoginInFlight } = await import('@/shared/composables/useLoginFlow')
        // 登录换新 token 期间，旧会话遗留请求的 401 不能打断正在进行的新登录
        if (isLoginInFlight()) {
          logger.warn('登录进行中，忽略旧会话的 401 失效广播')
          return
        }

        const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
        const currentToken = matrixClientService.getAccessToken()
        // 请求 token 与当前会话不一致 → 旧账号/旧 token 的残留 401，不登出当前会话
        if (payload?.accessToken && currentToken && payload.accessToken !== currentToken) {
          logger.warn('忽略非当前会话 token 的 401 失效广播')
          return
        }

        const { sessionOrchestrator } = await import('@/services/matrix/auth/SessionOrchestrator')
        if (!(await sessionOrchestrator.hasAuthenticatedSession())) return
        const { useLoginFlow } = await import('@/shared/composables/useLoginFlow')
        const { logout } = useLoginFlow()
        await getSessionEventStrategy().handleRemoteLoginExpired({
          logout,
          onLoggedOut: () => settingStore.toggleLogin(false, false)
        })
      } catch (error) {
        logger.error(`处理会话失效失败: ${error}`)
      } finally {
        sessionAuthInvalidHandling = false
      }
    })

    useMitt.on(WsResponseMessageType.INVALID_USER, (param: { uid: string }) => {
      logger.debug('无效用户')
      groupStore.removeUserItem(param.uid)
    })

    useMitt.on(WsResponseMessageType.ONLINE, async (onStatusChangeType: OnStatusChangeType) => {
      logger.debug('收到用户上线通知')
      if (onStatusChangeType.type === 1) {
        const { uid, roomId, lastOptTime } = onStatusChangeType
        groupStore.updateOnlineNum({ roomId, isAdd: true })
        applyUserPresence(uid, OnlineEnum.ONLINE, lastOptTime)
      }
    })

    useMitt.on(WsResponseMessageType.ROOM_DISSOLUTION, async (roomId: string) => {
      logger.debug('收到群解散通知', roomId)
      sessionStore.removeSession(roomId)
      groupStore.removeGroupDetail(roomId)
      if (globalStore.currentSessionRoomId === roomId) {
        globalStore.updateCurrentSessionRoomId(sessionStore.sessionList[0].roomId)
      }
    })

    useMitt.on(WsResponseMessageType.USER_STATE_CHANGE, async (data: { uid: string; userStateId: string }) => {
      logger.debug('收到用户状态改变', data)
      groupStore.updateUserItem(data.uid, { userStateId: data.userStateId })
    })

    useMitt.on<{ roomId: string; uids: string[]; status: number | boolean }>(
      WsResponseMessageType.GROUP_SET_ADMIN_SUCCESS,
      (event) => {
        logger.debug('设置群管理员---> ', event)
        groupStore.updateAdminStatus(event.roomId, event.uids, Boolean(event.status))
      }
    )

    useMitt.on(WsResponseMessageType.OFFLINE, async (onStatusChangeType: OnStatusChangeType) => {
      logger.debug('收到用户下线通知', onStatusChangeType)
      if (onStatusChangeType.type === 1) {
        const { uid, roomId, lastOptTime } = onStatusChangeType
        groupStore.updateOnlineNum({ roomId, isAdd: false })
        applyUserPresence(uid, OnlineEnum.OFFLINE, lastOptTime)
      }
    })

    // ===== Manager 事件 → store 联动 =====
    // 注意：好友相关事件已由 MatrixFriendSync 通过 MatrixFriendService 事件通道
    // 直接更新 contact store，此处仅补充 badge 刷新，避免重复全量重载导致请求风暴。
    useMitt.on(MittEnum.FRIEND_REQUEST_RECEIVED, async () => {
      logger.debug('[ManagerEvent] 收到好友请求')
      globalStore.refreshUnreadBadge()
    })

    useMitt.on(MittEnum.FRIEND_REQUEST_ACCEPTED, async () => {
      logger.debug('[ManagerEvent] 好友请求被接受')
      globalStore.refreshUnreadBadge()
    })

    useMitt.on(MittEnum.FRIEND_REMOVED, async () => {
      logger.debug('[ManagerEvent] 好友被移除')
      await contactStore.getContactList(true)
    })

    useMitt.on<{ eventId: string; burnedAt: number }>(MittEnum.BURN_MESSAGE_BURNED, async (payload) => {
      logger.debug('[ManagerEvent] 阅后即焚消息已焚毁', payload)
      if (!payload?.eventId) return
      if (markBurnedNotice(payload.eventId)) {
        const eventId = payload.eventId
        // 组件未挂载时没有 onUnmounted/finalize 定时器，这里兜底在遮罩停留后清理。
        window.setTimeout(async () => {
          if (!chatStore.getMessage(eventId)) return
          const uid = userStore.userInfo?.uid
          const roomId = chatStore.findMsgRoomId(eventId) || chatStore.getMessage(eventId)?.message.roomId || ''
          if (!uid || !roomId) return
          markEventBurned(eventId)
          await purgeLocalDeadline(uid, eventId, roomId)
          burnScheduler.rescan()
        }, BURNED_NOTICE_MS + 1000)
        return
      }
      const userId = userStore.userInfo?.uid
      if (userId && (await purgeIfBurnTarget(userId, payload.eventId, undefined, 'server-redaction'))) {
        burnScheduler.rescan()
        return
      }
      // 账本缺失（老客户端发出 / 账本被清理）时仍要清持久层：
      // 只删内存会让 SQLite、搜索索引残留，重载后消息复活。
      const roomId =
        chatStore.findMsgRoomId(payload.eventId) || chatStore.getMessage(payload.eventId)?.message.roomId || ''
      if (userId && roomId) {
        // 先落黑名单再清理：同一 sync 帧重投时不会再渲染出来。
        markEventBurned(payload.eventId)
        await purgeLocalDeadline(userId, payload.eventId, roomId)
        burnScheduler.rescan()
        return
      }
      // 房间也解析不到（消息从未加载）：只能落黑名单兜底，防止后续 sync 复活。
      markEventBurned(payload.eventId)
      chatStore.deleteMsg(payload.eventId)
    })

    // 接收方阅读 burn 消息后补发 m.read 回执，服务端经 Sliding Sync 广播回房间；
    // MatrixEventRouter.receiptListener 将其翻译成 BURN_MESSAGE_READ。
    // 发送方收到后启动倒计时（发送方自身不调 markBurnRead）。
    useMitt.on<{ eventId: string; readAt: number }>(MittEnum.BURN_MESSAGE_READ, (payload) => {
      logger.debug('[ManagerEvent] 阅后即焚消息已被对方阅读', payload)
      if (payload?.eventId) {
        // 回执可能先于消息到达本端 store（该房间从未加载过，updateMsg 找不到目标），
        // 先按 eventId 落盘回执时间，消息首次渲染时由 BurnMessage 补算倒计时。
        recordPendingBurnRead(payload.eventId, payload.readAt || Date.now())
        chatStore.updateMsg({ msgId: payload.eventId, isBurning: true })

        const userId = userStore.userInfo?.uid
        if (userId) {
          const existing = getBurnEntry(userId, payload.eventId)
          const msg = chatStore.getMessage(payload.eventId)
          const readAt = payload.readAt || Date.now()
          const ttlMs = existing?.ttlMs || (msg?.message.burnRemainingSeconds ?? 0) * 1000
          if (ttlMs > 0) {
            upsertBurnEntry(userId, {
              eventId: payload.eventId,
              roomId: existing?.roomId || msg?.message.roomId || '',
              senderId: existing?.senderId || userId,
              ttlMs,
              deleteAt: readAt + ttlMs,
              state: 'pending',
              mediaUrls: existing?.mediaUrls ?? [],
              updatedAt: Date.now()
            })
            // 账本写入只是登记 deleteAt，必须立刻重算，否则要等下一次 focus 才 arm。
            burnScheduler.rescan()
          }
        }
      }
    })

    useMitt.on(MittEnum.WIDGET_CREATED, (widget: unknown) => {
      logger.info('[ManagerEvent] Widget 已创建', widget)
    })
    useMitt.on(MittEnum.WIDGET_UPDATED, (widget: unknown) => {
      logger.info('[ManagerEvent] Widget 已更新', widget)
    })
    useMitt.on(MittEnum.WIDGET_DELETED, (widgetId: unknown) => {
      logger.info('[ManagerEvent] Widget 已删除', widgetId)
    })

    if (hasTauriRuntime()) {
      listen('websocket-event', callHandler.handleWebsocketEvent).then((unlisten) => {
        wsEventUnlisten = unlisten
      })
    }

    // Presence 唯一入口：关注用户集合变化由 presenceHandler 内部统一监听与写入
    presenceHandler.startPresenceWatch()
  }

  const cleanup = () => {
    presenceHandler.cleanup()
    if (wsEventUnlisten) {
      wsEventUnlisten()
      wsEventUnlisten = null
    }
  }

  return { registerHandlers, cleanup }
}

/**
 * 订阅 Matrix SDK Manager 事件（Friend / BurnAfterRead / Widget）并桥接到 mitt。
 *
 * 通过 `useExtensionEventBridge` 将三个 Manager 的 SDK 事件转发为 mitt 事件，
 * 供 `registerHandlers` 中的 store 联动监听器消费。
 *
 * @returns 取消订阅函数，调用后清理所有 Manager 事件订阅
 */
export async function subscribeManagerEvents(): Promise<() => void> {
  const { matrixClientService } = await import('@/services/matrix/MatrixClientService')
  await matrixClientService.waitForClientReady({ timeoutMs: 5000 })
  const client = matrixClientService.getClient()
  if (!client) {
    logger.warn('[subscribeManagerEvents] Matrix 客户端未就绪，跳过 Manager 事件订阅')
    return () => {}
  }

  const { cleanup } = useExtensionEventBridge(client as Parameters<typeof useExtensionEventBridge>[0])
  logger.info('[subscribeManagerEvents] Manager 事件订阅已注册（Friend / BurnAfterRead / Widget）')
  return cleanup
}
