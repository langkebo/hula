import { CLIENT_READY_TIMEOUT_MS } from '@/common/constants'
import { startPresenceHeartbeat } from '@/composables/user/usePresenceHeartbeat'
import { MsgEnum, SexEnum } from '@/enums'
import { resolveMatrixSessionEndpointConfig } from '@/services/backend/config'
import { switchUserDatabase } from '@/services/backend/tauriCommand'
import { useI18nGlobal } from '@/services/i18n'
import { reconcileContactAliases } from '@/services/matrix/aliases/applyContactAlias'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixWorkerHost } from '@/services/matrix/MatrixWorkerHost'
import { matrixWsBridge } from '@/services/matrix/MatrixWsBridge'
import { matrixNotificationService } from '@/services/matrix/notifications/MatrixNotificationService'
import { matrixPresenceService, type PresenceState } from '@/services/matrix/user/MatrixPresenceService'
import { getOrCreateCryptoStorageKey } from '@/services/secure/cryptoStorageKey'
import { deriveSearchIndexKey } from '@/services/secure/searchIndexCrypto'
import type { RoomInfo, UserInfoType } from '@/services/types'
import type { MessageType } from '@/types/message'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { reportExtensionDegradationToUi, reportSearchIndexDegraded } from '@/utils/extensionHealth'
import { createLogger } from '@/utils/Logger'
import { isDesktop } from '@/utils/PlatformConstants'
import { mapPresenceToOnlineStatus } from '@/utils/presenceStatus'
import { toLocalpart } from '@/utils/userIdentity'
import type { SearchEventDoc, SearchRoomDoc } from '@/workers/matrixWorkerTypes'
import type { MatrixPostLoginBootstrapOptions, SessionRuntimeHost, SessionRuntimeState } from './sessionRuntimeInternal'

const logger = createLogger('SessionBootstrapService')

/** 登录后 bootstrap 整体超时，同时用于等待 client 就绪（登录后 SDK 异步初始化，需比默认 10s 更宽） */
const BOOTSTRAP_TIMEOUT_MS = 30_000

/**
 * Post-login bootstrap: ensure client ready, wait for sync, set up rooms / presence /
 * search index, and start background pipelines (WS bridge, worker host, emoji cache).
 *
 * The bootstrap is guarded by an IdempotencyGuard so concurrent or serial re-invocations
 * (e.g. login flow + useLoginFlow.init) share a single in-flight pipeline.
 */
export class SessionBootstrapService {
  private searchRuntimeStarted = false

  constructor(
    private readonly host: SessionRuntimeHost,
    private readonly state: SessionRuntimeState
  ) {}

  /**
   * Ensure the MatrixClient is initialized and ready for use.
   * Unlike `bootstrapPostLoginState`, this only restores the session
   * (creates the client) without waiting for sync, presence, or search index.
   * Useful for standalone WebViews (e.g., security settings window).
   */
  async ensureClientReady(options?: MatrixPostLoginBootstrapOptions): Promise<void> {
    await this.ensureClientReadyForBootstrap(options)

    // 冷启动（整页 reload / WebView 进程重建）与独立 WebView 只走这条轻量恢复路径，
    // 不会执行 bootstrapPostLoginState，因此房间实时监听器（timeline/name/avatar/member）
    // 与 Sliding Sync 回调从未挂到当前 client 上：sync 明明拿到了新消息，UI 却永远不更新。
    // setupEventListeners 自带 listenersInitialized 幂等闸门，重复调用零成本。
    if (this.host.port.matrix.getClient()) {
      await this.host.port.room.setupEventListeners()
      // D-14：冷启动/独立 WebView 不走 bootstrapPostLoginState，若这里不启动搜索索引
      // worker，MatrixEventRouter 会持续等待 worker ready 直至 30s 超时并丢弃索引事件。
      this.startSearchRuntimeOnce()
    }
  }

  /** 幂等触发搜索索引运行时，避免冷启动与登录 bootstrap 在同一实例重复灌入索引。 */
  private startSearchRuntimeOnce(): void {
    if (this.searchRuntimeStarted) return
    this.searchRuntimeStarted = true
    void this.ensureSearchRuntime()
  }

  /**
   * Bootstrap post-login state: sync, presence, search index, and UI.
   *
   * @throws {Error} if the user id is missing or any sub-step fails.
   */
  async bootstrapPostLoginState(options: MatrixPostLoginBootstrapOptions = {}): Promise<void> {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined

    // bootstrapTask 完成时才标记 settled（超时/失败不标记，允许后续重试）
    // IdempotencyGuard 负责：settled 短路 + in-flight Promise 复用
    const bootstrapTask = () => {
      const task = this.doBootstrapPostLoginState(options)

      // 整体超时保护：防止单个步骤卡住导致登录流程永不返回
      const timeoutPromise = new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(() => {
          logger.warn(`bootstrapPostLoginState 整体超时 ${BOOTSTRAP_TIMEOUT_MS}ms，强制完成（部分功能可能在后台继续）`)
          resolve()
        }, BOOTSTRAP_TIMEOUT_MS)
      })

      return Promise.race([task, timeoutPromise]).finally(() => {
        if (timeoutHandle) clearTimeout(timeoutHandle)
        // 防止孤儿 Promise：若超时胜出，task 仍在后台运行
        task.catch((err) => {
          logger.warn('bootstrapPostLoginState 超时后后台任务失败（已忽略）:', err)
        })
      })
    }

    return this.state.bootstrapGuard.run(bootstrapTask)
  }

  /**
   * Restore the client if not yet created, using runtime or stored tokens.
   * Used by both `ensureClientReady` and `doBootstrapPostLoginState`.
   */
  private async ensureClientReadyForBootstrap(options: MatrixPostLoginBootstrapOptions = {}): Promise<void> {
    const port = this.host.port

    if (port.matrix.getClient()) {
      return
    }

    // 获取 uid——优先从运行时读取，若 Pinia store 未初始化（如独立 WebView），
    // 则从后端存储的 token 记录中获取。
    let uid = port.matrix.getUserId() ?? port.user.getUserInfo()?.uid ?? ''

    // 走到这里说明 `port.matrix.getClient()` 为 null（函数开头就 return 了）。
    // port 的 accessToken 与 client **同源**（B1 起直接从 SDK client 现取，不再有 store 副本），
    // 所以运行时不可能有可用凭证，只能读后端存储；refreshToken 同样没有副本可读
    // （它只在登录响应里出现一次，刷新后由 Rust 侧保管）。
    let storedTokens = await this.host.getStoredTokens()

    // 如果 uid 为空但后端返回了 uid，则使用后端 uid
    if (!uid && storedTokens.uid) {
      uid = storedTokens.uid
    }

    // Rust 侧默认库可能水合出其他账号（如上次活跃用户）的 token，与本地持久化的
    // uid 不一致时切到当前用户库重读；绝不能把他人 token 用于恢复本账号会话。
    if (uid && storedTokens.token && storedTokens.uid && storedTokens.uid !== uid) {
      logger.warn(`后端存储 token 归属 ${storedTokens.uid} 与当前 uid ${uid} 不一致，切换用户库重读`)
      await switchUserDatabase(uid)
      storedTokens = await this.host.getStoredTokens()
      if (!storedTokens.token || (storedTokens.uid && storedTokens.uid !== uid)) {
        throw new Error(useI18nGlobal().t('matrix_error.auth.session_restore_failed'))
      }
    }

    if (!storedTokens.token) {
      // 无可用凭证：没有会话可恢复，交给上层按 no-session 处理（此处静默返回是正确语义）
      if (!uid) {
        return
      }
      throw new Error(useI18nGlobal().t('matrix_error.auth.access_token_missing'))
    }

    // token 有效但本地 uid 丢失（store 未就绪 / 后端记录缺失）时用 whoami 恢复身份。
    // 直接 return 会让 useWindowSessionReady 判成 no-session 并停止重试，
    // 页面停在「已登录但无 client」（D2/D12）；恢复失败则抛错进入可重试的 error 态。
    if (!uid) {
      const homeserverUrl = port.matrix.getHomeserverUrl() ?? resolveMatrixSessionEndpointConfig().homeserverUrl
      const identity = await matrixClientService.resolveIdentityByWhoami(storedTokens.token, homeserverUrl)
      uid = identity.userId ?? ''
      if (!uid) {
        throw new Error(useI18nGlobal().t('matrix_error.auth.user_id_missing'))
      }
      logger.info('本地 uid 缺失，已通过 whoami 恢复身份')
    }

    const userInfo = port.user.getUserInfo()
    const restoredClient =
      options.client || (userInfo?.client === 'PC' || userInfo?.client === 'MOBILE' ? userInfo.client : undefined)

    await this.host.restoreWithAccessToken({
      uid,
      accessToken: storedTokens.token,
      refreshToken: storedTokens.refreshToken ?? undefined,
      displayName: options.displayName || userInfo?.name,
      account: options.account || userInfo?.account || userInfo?.email,
      avatar: options.avatar || userInfo?.avatar,
      client: restoredClient,
      persistTokens: false,
      persistUserInfo: false,
      switchDatabase: false,
      bootstrapAfterRestore: false
    })

    // D12：会话恢复只创建 client + loginWithToken，不会启动 sync / crypto。
    // 冷启动（整页 reload / WebView 进程重建）没有任何登录流程会补这一步，
    // 若不在这里启动，页面会停在「已登录但无 client 生命周期」：getClient() 有值却
    // 不同步、crypto 未初始化，「连接失败，请重试」也救不回来。
    // startClient 由 startClientGuard 串行化且幂等，登录主路径重复调用无副作用。
    await matrixClientService.startClient()
  }

  private async doBootstrapPostLoginState(options: MatrixPostLoginBootstrapOptions): Promise<void> {
    const port = this.host.port
    try {
      const uid = port.matrix.getUserId() ?? port.user.getUserInfo()?.uid ?? ''

      if (!uid) {
        throw new Error(useI18nGlobal().t('matrix_error.auth.user_id_missing_for_init'))
      }

      await this.ensureClientReadyForBootstrap(options)
      // 等待 client 真正就绪后再等 sync prepared。
      // ensureClientReadyForBootstrap 仅创建 client + loginWithToken，但 client 可能在异步
      // 初始化过程中；waitForClientReady 轮询确认 client 实例可用，避免 waitSyncPrepared
      // 等待一个永远不到的 sync 事件。
      await matrixClientService.waitForClientReady({ timeoutMs: BOOTSTRAP_TIMEOUT_MS })
      await this.host.waitSyncPrepared()

      // 仅勿扰时段跨设备：账号数据此时已同步（读取走本地账号数据存储，不发网络请求），
      // 非阻塞拉一次并写回本地镜像。展示配置是设备本地偏好，刻意不在这里拉。
      // 失败只记警告，不能影响 bootstrap（冲突规则见 syncDndFromAccountData）。
      void matrixNotificationService.syncDndFromAccountData().catch((err) => {
        logger.warn(`[login] 拉取服务端勿扰时段失败: ${err}`)
      })

      this.host.clearUserLocalStorage()
      this.host.clearMessageCache()

      const homeserverUrl = port.matrix.getHomeserverUrl()
      const identityServerUrl = resolveMatrixSessionEndpointConfig().identityServerUrl
      const account: UserInfoType = {
        uid,
        name: this.host.resolveDisplayName(uid, options.displayName, options.account),
        account: toLocalpart(options.account || uid),
        email: '',
        avatar: AvatarUtils.getAvatarUrl(options.avatar),
        modifyNameChance: -1,
        sex: SexEnum.MAN,
        userStateId: '',
        avatarUpdateTime: 0,
        client: options.client || (isDesktop() ? 'PC' : 'MOBILE'),
        resume: '',
        ...(options.isGuest ? { isGuest: true } : {}),
        ...(homeserverUrl ? { homeserverUrl } : {}),
        ...(identityServerUrl ? { identityServerUrl } : {})
      }

      // 先落当前账号身份再拉房间/会话：session 列表同步会把未读账本写到
      // userStore.userInfo.uid 名下，晚设会让换号后的首次写入落到旧账号（K-34）。
      port.user.setUserInfo(account)
      port.loginHistory.addLoginHistory(account)

      port.room.resetState()
      await port.room.setupEventListeners()
      port.group.clearGroupDetails()
      await port.room.loadRooms()
      await port.chat.getSessionList(true)
      if (!port.global.getCurrentSessionRoomId() && port.chat.getSessionListValue().length > 0) {
        port.global.updateCurrentSessionRoomId(port.chat.getSessionListValue()[0].roomId)
      }

      await this.startPresencePipeline(uid)

      matrixWsBridge.start()

      // K-66 / K-56：worker 握手在移动端可能耗时到 30s 超时。这里不阻塞登录 bootstrap，
      // 且必须先等 worker ready 再发索引请求，启动失败直接跳过（不再空等 30s 请求超时）。
      this.startSearchRuntimeOnce()

      void port.emoji.initEmojis().catch(() => {
        logger.warn('[login] 初始化表情失败')
      })

      void port.emoji.prefetchEmojiToLocal().catch(() => {
        logger.warn('[login] 预热表情缓存失败')
      })

      // O3: 启动就绪后检测扩展降级状态，通过 toast 向用户暴露
      reportExtensionDegradationToUi()
    } catch (err) {
      logger.error(`初始化登录状态失败: ${err}`)
      throw err
    }
  }

  private async startPresencePipeline(uid: string): Promise<void> {
    const port = this.host.port
    try {
      const profile = await port.user.fetchUserProfile(uid)
      if (profile) {
        const fields: Partial<Pick<UserInfoType, 'name' | 'avatar'>> = {}
        if (profile.displayName) fields.name = profile.displayName
        if (profile.avatarUrl) fields.avatar = profile.avatarUrl
        if (Object.keys(fields).length > 0) {
          port.user.updateProfileFields(fields)
        }
      }
    } catch (err) {
      logger.warn(`fetchUserProfile 失败，使用本地 displayName: ${err}`)
    }

    // 「允许其他用户看到您的在线状态」关闭时不得上报 online：这里只传 online 意图，
    // 门控由唯一写入点 matrixPresenceService.setPresence 统一完成，并用返回的生效值
    // 镜像本地 activeStatus，避免本地显示在线而对端看不到（开关在 PrivacySettingsSection 暴露）。
    // 上报失败时保守地按离线处理，不乐观显示在线。
    let effective: PresenceState = 'offline'

    try {
      // 确保 client 就绪后再设置 presence，避免登录时序竞态导致 "客户端未初始化"
      await matrixClientService.waitForClientReady({ timeoutMs: CLIENT_READY_TIMEOUT_MS })
      effective = await matrixPresenceService.setPresence('online')
    } catch (err) {
      logger.warn(`setPresence(online) 失败：${err}`)
    }

    port.user.updateProfileFields({
      activeStatus: mapPresenceToOnlineStatus(effective),
      lastOptTime: Date.now()
    })

    // 实时 presence 变更的 store 写入由 app 层 `wsPresenceHandler` 的
    // `writePresenceToStores` 单管线负责（见 UI 优化方案 §5.2），
    // 本服务只负责首帧 online 上报与本地用户镜像，不再注册第二条写 store 的监听。

    startPresenceHeartbeat()

    if (typeof window !== 'undefined' && !this.state.beforeUnloadRegistered) {
      window.addEventListener('beforeunload', this.state.onBeforeUnload)
      this.state.beforeUnloadRegistered = true
    }
  }

  /**
   * 把 crypto storageKey 派生出的搜索索引密钥交给 worker（F-4 / D3）。
   *
   * 派生用 HKDF（`info` 区分用途），不复用主密钥本身，避免跨用途密钥重用。
   * 失败一律传 null：宁可不落盘，也不写明文。
   */
  /**
   * F-6：登录后重放别名（房间级 m.room.member 不随账号数据同步）。
   * 单个联系人失败不影响登录，整体 try/catch。
   */
  private async reconcileContactAliasesBestEffort(): Promise<void> {
    try {
      await reconcileContactAliases()
    } catch (err) {
      logger.warn('[bootstrap] 重放联系人别名失败（忽略）:', err)
    }
  }

  private async configureSearchIndexKey(): Promise<void> {
    try {
      const userId = matrixClientService.getUserId()
      const deviceId = matrixClientService.getDeviceId()
      if (!userId || !deviceId) {
        await matrixWorkerHost.setSearchIndexKey(null)
        return
      }

      const storageKey = await getOrCreateCryptoStorageKey(userId, deviceId)
      if (!storageKey) {
        await matrixWorkerHost.setSearchIndexKey(null)
        return
      }

      const searchKey = await deriveSearchIndexKey(storageKey)
      await matrixWorkerHost.setSearchIndexKey(searchKey)
      searchKey.fill(0)
    } catch (err) {
      logger.warn('[bootstrapSearchIndex] 配置索引加密密钥失败，索引将不落盘:', err)
      await matrixWorkerHost.setSearchIndexKey(null).catch(() => {})
    }
  }

  /**
   * 启动 worker 并在 ready 后灌入搜索索引（K-66）。
   *
   * worker 启动失败/超时时标记搜索索引降级并直接返回：此时任何 `request()` 都会再等
   * ready 超时（30s）或抛 worker.not_started，继续 bootstrapSearchIndex 没有意义。
   */
  private async ensureSearchRuntime(): Promise<void> {
    try {
      await matrixWorkerHost.start()
    } catch (err) {
      logger.warn(`[login] MatrixWorkerHost 启动失败，搜索索引降级: ${err}`)
      reportSearchIndexDegraded()
      return
    }
    await this.bootstrapSearchIndex().catch((err) => {
      logger.warn(`[login] 初始化 Worker 搜索索引失败: ${err}`)
    })
  }

  private async bootstrapSearchIndex(): Promise<void> {
    const port = this.host.port
    const client = matrixClientService.getClient()
    if (!client) {
      logger.warn('[bootstrapSearchIndex] Matrix 客户端未初始化，跳过索引初始化')
      return
    }

    // F-4 / D3：索引落盘前必须先给出加密密钥。
    // 拿不到 storageKey（安全存储不可用且未设置本地解锁密码）时传 null ——
    // worker 侧会**停止落盘**并清掉旧的明文库，而不是退回明文。
    await this.configureSearchIndexKey()
    await this.reconcileContactAliasesBestEffort()
    const allRooms = port.room.getRoomList()

    const searchRoomDocs: SearchRoomDoc[] = allRooms.map((roomInfo: RoomInfo) => {
      const room = client.getRoom(roomInfo.roomId)
      const avatarUrl = roomInfo.avatarUrl || undefined
      const memberCount = roomInfo.detail?.joinedCount || room?.getJoinedMembers().length || undefined
      return {
        roomId: roomInfo.roomId,
        name: roomInfo.name,
        ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        ...(memberCount !== undefined ? { memberCount } : {})
      }
    })

    if (searchRoomDocs.length > 0) {
      await matrixWorkerHost.bootstrapSearchRooms(searchRoomDocs)
      logger.info(`[bootstrapSearchIndex] 批量灌入 ${searchRoomDocs.length} 个房间到 Worker 搜索索引`)
    }

    const searchEventDocs: SearchEventDoc[] = []
    for (const roomInfo of allRooms) {
      const roomMessages = port.room.getMessages(roomInfo.roomId) || []
      const roomEvents = roomMessages
        .filter((msg: MessageType) => msg.message.type === MsgEnum.TEXT && typeof msg.message.body === 'string')
        .map((msg: MessageType) => ({
          eventId: msg.message.id,
          roomId: msg.message.roomId,
          sender: msg.fromUser?.uid ?? '',
          timestamp: msg.message.sendTime,
          msgtype: 'm.text',
          body: msg.message.body as typeof msg.message.body & string
        }))
      searchEventDocs.push(...roomEvents)
    }

    if (searchEventDocs.length > 0) {
      await matrixWorkerHost.bootstrapSearchEvents(searchEventDocs)
      logger.info(`[bootstrapSearchIndex] 批量灌入 ${searchEventDocs.length} 条消息到 Worker 搜索索引`)
    }
  }
}
