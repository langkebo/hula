<template>
  <div class="app-shell-root w-100vw">
    <NaiveProvider :message-max="3" :notific-max="3" class="h-full flex flex-col">
      <ConnectionStatusBanner
        :state="connectionState"
        :retry-count="connectionRetryCount"
        @retry="handleConnectionRetry" />
      <GuestModeBanner v-if="matrixStore.isGuest" @upgrade="showGuestUpgrade = true" />
      <SplashScreen
        v-if="showSplash"
        :visible="showSplash"
        :percentage="bootstrapProgress"
        :loading-text="bootstrapMessage"
        :show-error="!!bootstrapError"
        :error-message="bootstrapError ?? undefined"
        :retryable="true"
        @retry="handleBootstrapRetry" />
      <div v-else-if="!isLock" class="flex-1 min-h-0">
        <router-view />
      </div>
      <LockScreen v-else />
      <component :is="secretChatUnlockDialog" />
      <LocalUnlockDialog />
      <GuestUpgradeModal v-model:show="showGuestUpgrade" />
      <GlobalAriaLive />
    </NaiveProvider>
    <MemoryMonitor v-if="isDev && showMemoryMonitor && isHomeDesktopWindow" />
  </div>
  <component :is="mobileRtcCallFloatCell" v-if="mobileRtcCallFloatCell" />
</template>

<script setup lang="ts">
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { exit } from '@tauri-apps/plugin-process'
import { showDialog } from 'vant'
import { useI18n } from 'vue-i18n'
import GuestModeBanner from '@/components/common/GuestModeBanner.vue'
import LocalUnlockDialog from '@/components/secure/LocalUnlockDialog.vue'
import { createInvitePolicyReadySync, useInvitePolicyEnforcement } from '@/composables/app/useInvitePolicyEnforcement'
import { useOfflineQueueReplay } from '@/composables/app/useOfflineQueueReplay'
import { useWsEventHandler } from '@/composables/app/useWsEventHandler'
import {
  consumePendingDeepLinkRoom,
  installSecurityGuards,
  registerShellBridgeListeners,
  syncMacTrayMenuLabels,
  uninstallSecurityGuards
} from '@/composables/common/desktopShellBridge'
import { useGlobalShortcut } from '@/composables/common/useGlobalShortcut'
import { useMitt } from '@/composables/common/useMitt'
import { useNetworkStatus } from '@/composables/common/useNetworkStatus'
import { useWindow } from '@/composables/common/useWindow'
import { useSecretChatAutoLock } from '@/composables/secretChat/useSecretChatAutoLock'
import { useLocalStorePlaintextWarning } from '@/composables/secure/useLocalStorePlaintextWarning'
import { runLocalUnlockPreflight } from '@/composables/secure/useLocalUnlockGate'
import { useSecureStorageDegradedNotice } from '@/composables/secure/useSecureStorageDegradedNotice'
import { useLockScreen } from '@/composables/settings/useLockScreen'
import { useBootstrap } from '@/composables/useBootstrap'
import { useConnectionStatus } from '@/composables/useConnectionStatus'
import { useIsMobile } from '@/composables/usePlatform'
import { useVoIPIncomingCall } from '@/composables/useVoIPIncomingCall'
import { MittEnum, ThemeEnum } from '@/enums'
import { getPlatformBoot } from '@/platform/platformBoot'
import { applyMediaUploadPreferences } from '@/services/matrix/media/mediaUploadPreferences'
import { burnScheduler } from '@/services/matrix/messaging/burnTrackRetry'
import { createContactStateResolver } from '@/services/matrix/user/contactStateResolver'
import { loadInvitePolicy } from '@/services/matrix/user/invitePolicy'
import { createInvitePolicyEnforcer } from '@/services/matrix/user/invitePolicyEnforcer'
import { useMatrixStore } from '@/stores/domains/chat/matrix'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { applyBubbleStyle, loadBubbleStyle } from '@/utils/bubbleStyle'
import { applyFontScale, loadFontScale } from '@/utils/fontScale'
import { createLogger } from '@/utils/Logger'
import { isDesktop, isWindows10 } from '@/utils/PlatformConstants'
import { endPerfSpan, runAfterFirstPaint } from '@/utils/startupScheduling'
import { isNonMatrixWindow } from '@/utils/windowLabels'

const logger = createLogger('App')

const { t } = useI18n()
const matrixStore = useMatrixStore()
const showGuestUpgrade = ref(false)

const LockScreen = defineAsyncComponent(() => import('@/views/LockScreen.vue'))
// K-07 残余：访客升级弹窗依赖 MatrixAuthService / MatrixVerificationService 等重服务链，
// 仅访客点击升级时才会展示，改为按需加载避免把 auth/crypto SDK 子树拖入首屏静态闭包。
const GuestUpgradeModal = defineAsyncComponent(() => import('@/components/common/GuestUpgradeModal.vue'))
const MemoryMonitor = defineAsyncComponent(() => import('@/components/common/MemoryMonitor.vue'))
const SplashScreen = defineAsyncComponent(() => import('@/components/common/SplashScreen.vue'))

// 平台在运行期恒定：探测一次后复用
const isMobilePlatform = useIsMobile()

// 平台启动收尾（已进入组件上下文）：移动端在此启动图标角标监听
getPlatformBoot().afterAppSetup?.()

const DesktopSecretChatUnlockDialog = defineAsyncComponent(
  () => import('@/components/secretChat/SecretChatUnlockDialog.vue')
)
const MobileSecretChatUnlockDialog = defineAsyncComponent(
  () => import('@/mobile/components/secretChat/MobileSecretChatUnlockDialog.vue')
)
const secretChatUnlockDialog = isMobilePlatform.value ? MobileSecretChatUnlockDialog : DesktopSecretChatUnlockDialog

const mobileRtcCallFloatCell = isMobilePlatform.value
  ? defineAsyncComponent(() => import('@/mobile/components/RtcCallFloatCell.vue'))
  : null

const isDev = import.meta.env.DEV
const tauriRuntimeAvailable = hasTauriRuntime()
const showMemoryMonitor = ref(true)
const appWindow = tauriRuntimeAvailable ? WebviewWindow.getCurrent() : null
const isHomeDesktopWindow = computed(() => isDesktop() && appWindow?.label === 'home')
// 非 Matrix 窗口（截图/托盘/通知/更新）跳过 Matrix 运行时初始化
const skipMatrixInit = isNonMatrixWindow()

// ========== Bootstrap ==========
const {
  state: bootstrapState,
  loadingMessage: bootstrapMessage,
  loadingProgress: bootstrapProgress,
  error: bootstrapError,
  bootstrap
} = useBootstrap()

// ========== Connection ==========
const { state: connectionState, retryCount: connectionRetryCount, retry: handleConnectionRetry } = useConnectionStatus()
const showSplash = computed(() => bootstrapState.value === 'initializing' || bootstrapState.value === 'idle')

const handleBootstrapRetry = () => void bootstrap()

// ========== Stores ==========
const settingStore = useSettingStore()

// ========== Lock screen ==========
const { isLock } = useLockScreen()

// ========== Window & global shortcuts (desktop only) ==========
const windowApi = isDesktop() ? useWindow() : null
const ensureCheckUpdateWindow = windowApi?.ensureCheckUpdateWindow ?? (async () => null)
const createWebviewWindow = windowApi?.createWebviewWindow ?? (async () => null)
const { initializeGlobalShortcut, cleanupGlobalShortcut } = useGlobalShortcut()

// VoIP 来电监听：收到 Call.incoming 时创建来电通知窗口
useVoIPIncomingCall({ createRtcCallWindow: windowApi?.createRtcCallWindow })

// ========== Lazy service loaders (used by composables) ==========
function createLazyLoader<T, K extends keyof T>(importFn: () => Promise<T>, key: K): () => Promise<T[K]> {
  let cached: T[K] | undefined
  let loaded = false
  return async () => {
    if (!loaded) {
      const mod = await importFn()
      cached = mod[key]
      loaded = true
    }
    return cached as T[K]
  }
}

const getMatrixClientService = createLazyLoader(
  () => import('@/services/matrix/MatrixClientService'),
  'matrixClientService'
)
const getMatrixMessageService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixMessageService'),
  'matrixMessageService'
)
const getMatrixReceiptService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixReceiptService'),
  'matrixReceiptService'
)
const getMatrixReactionService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixReactionService'),
  'matrixReactionService'
)
const getMatrixRoomService = createLazyLoader(
  () => import('@/services/matrix/room/RoomFacade'),
  'matrixRoomActionFacade'
)
const getMatrixRoomCreationService = createLazyLoader(
  () => import('@/services/matrix/room/CreationService'),
  'matrixRoomCreationService'
)
const getRoomOperations = createLazyLoader(() => import('@/services/matrix/room/RoomOperations'), 'roomOperations')
const friendModule = () => import('@/services/matrix/friends/MatrixFriendService')
const getMatrixFriendService = createLazyLoader(friendModule, 'matrixFriendService')
const getMatrixFriendOperations = createLazyLoader(friendModule, 'matrixFriendOperations')
const getMatrixBurnAfterReadService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixBurnAfterReadService'),
  'matrixBurnAfterReadService'
)
const getMatrixWidgetService = createLazyLoader(
  () => import('@/services/matrix/widget/MatrixWidgetService'),
  'matrixWidgetService'
)

// ========== Offline queue (delegates to composable) ==========
const { initOfflineQueue } = useOfflineQueueReplay({
  getMatrixClientService,
  getMatrixMessageService,
  getMatrixReceiptService,
  getMatrixReactionService,
  getMatrixRoomService,
  getMatrixRoomCreationService,
  getRoomOperations,
  getFriendOperations: getMatrixFriendOperations,
  getMatrixBurnAfterReadService,
  getMatrixWidgetService
})

// 联系人三态解析器：查询失败返回 unknown，绝不把失败当"陌生人"
// （MatrixFriendService.isFriend 失败时返回 false，不可区分）
const contactStateResolver = createContactStateResolver({
  isFriend: async (userId) => {
    const friendService = await getMatrixFriendService()
    return friendService.isFriend(userId)
  }
})

// ========== Invite policy enforcement ==========
// 账号级邀请策略只能在客户端强制（后端无账号级策略强制点，见 invitePolicy.ts 说明）。
// 自动拒邀后给一次可撤回的提示：静默拒邀一旦判错，用户无从察觉。
const invitePolicyEnforcement = useInvitePolicyEnforcement({
  // 强制点必须同步建好：start() 依赖 on/off 立刻注册，异步工厂会漏掉首批事件
  createEnforcer: (options) =>
    createInvitePolicyEnforcer({
      ...options,
      // 联系人查询失败返回 unknown → 判定 fail-open，不会误拒好友
      resolveContactState: (userId) => contactStateResolver.resolve(userId)
    }),
  getCurrentUserId: () => matrixStore.userId ?? undefined,
  // 缓存按 userId 隔离；早期还没拿到 user id 时返回默认策略（不会读到别人的缓存）
  getPolicy: () => loadInvitePolicy(matrixStore.userId ?? undefined),
  /** 写路径严格重读：`syncContacts()` 只有 `contacts`，其余字段必须来自服务端；读取失败则跳过写入。 */
  getPolicyStrict: async () => {
    const account = await import('@/services/matrix/user/MatrixAccountService')
    return account.matrixAccountService.getInvitePolicyStrict()
  },
  savePolicy: async (policy) => {
    // `setInvitePolicy` 成功后才写本地缓存，避免 PUT 失败时缓存先被污染
    const account = await import('@/services/matrix/user/MatrixAccountService')
    return account.matrixAccountService.setInvitePolicy(policy)
  },
  getContacts: async () => {
    const friends = await (await getMatrixFriendService()).getFriends()
    return friends.map((friend) => friend.user_id).filter(Boolean)
  },
  onDeclined: (info) => {
    // 不用 Toast 的 action 按钮：Vant 4.10 的 ToastOptions 类型没有 action 字段
    // （运行时支持，类型不支持），用 Dialog 走完全类型化的路径，同时更显眼。
    showDialog({
      title: t('invite_policy.declined_title'),
      message: t('invite_policy.declined_message'),
      showCancelButton: true,
      confirmButtonText: t('invite_policy.undo'),
      cancelButtonText: t('invite_policy.dismiss'),
      closeOnClickOverlay: true
    })
      .then(() => {
        void invitePolicyEnforcement.undo(info.roomId).then((ok) => {
          if (!ok) {
            logger.warn('Failed to revoke auto-decline:', info.roomId)
          }
        })
      })
      .catch(() => {
        // 用户选择不撤回，符合预期
      })
  }
})

// bootstrap 完成、Matrix 运行时真正启动前不触发会话恢复（避免绕过本地解锁流程）。
let matrixRuntimeStarted = false

// D-12：邀请策略的启动与联系人同步都依赖客户端就绪。统一由调度器等待本窗口会话就绪后
// 再执行；连接状态推进时重复触发会被合并，`syncContacts()` 在联系人未变化时不写服务端。
const invitePolicyReadySync = createInvitePolicyReadySync({
  ensureSessionReady: async () => {
    const { useWindowSessionReady } = await import('@/composables/common/useWindowSessionReady')
    return useWindowSessionReady().ensureSessionReady()
  },
  start: () => invitePolicyEnforcement.start(),
  syncContacts: () => invitePolicyEnforcement.syncContacts(),
  isEnabled: () => matrixRuntimeStarted && !skipMatrixInit,
  onError: (err) => logger.warn('Invite policy ready sync failed:', err)
})

// 冷启动/重连窗口里客户端可能还没就绪，不能直接 start()/syncContacts()（会读到
// “客户端未初始化”并跳过联系人同步）；连接状态每次推进都请求一次，由调度器等待就绪。
watch(
  () => matrixStore.connectionState,
  (state) => {
    if (skipMatrixInit || state === 'DISCONNECTED' || state === 'CONNECTING' || state === 'ERROR') {
      return
    }
    invitePolicyReadySync.request()
  },
  // 会话恢复后连接状态可能在建 watch 之前就已推进（整页 reload 场景），
  // immediate 保证这种情况下也能补上启动；运行期未开始前调度器为空操作。
  { immediate: true }
)

// ========== WS event handler（含 Presence 单一管线） ==========
const wsEventHandler = useWsEventHandler()

// ========== Network status (desktop) ==========
if (isDesktop()) {
  useNetworkStatus()
}

// ========== Window event handlers (desktop) ==========
async function setupWindowHandlers() {
  if (!isDesktop() || !tauriRuntimeAvailable || !appWindow) return

  useMitt.on(MittEnum.CHECK_UPDATE, async () => {
    const checkUpdateWindow = await ensureCheckUpdateWindow()
    await checkUpdateWindow?.show()
  })
  useMitt.on<{ close: string }>(MittEnum.DO_UPDATE, async (event) => {
    await createWebviewWindow('update', 'update', 490, 335, '', false, 490, 335, false, true)
    const closeWindow = await WebviewWindow.getByLabel(event.close)
    closeWindow?.close()
  })
  // Listen for exit event
  const { useTauriListener } = await import('@/composables/common/useTauriListener')
  const { addListener } = useTauriListener()
  const { EventEnum } = await import('@/enums')
  addListener(
    appWindow.listen(EventEnum.EXIT, async () => {
      await exit(0)
    }),
    'app-exit'
  )

  registerShellBridgeListeners({ window: appWindow, addListener, translate: t })
}

// ========== Theme & style initialization ==========
function initPlatformStyles() {
  if (isWindows10() && appWindow) {
    void appWindow.setShadow(false).catch((error) => {
      logger.warn('disable window shadow failed:', error)
    })
  }

  if (isDesktop()) {
    import('@/styles/scss/global/desktop.scss').catch((e) => logger.warn('load desktop styles failed:', e))
    import('@/styles/scss/theme/simple.scss')
      .then(() => {
        document.querySelector('#app')?.classList.add('simple')
      })
      .catch((e) => logger.warn('load simple styles failed:', e))
  }

  if (isMobilePlatform.value) {
    import('@/styles/scss/global/mobile.scss').catch((e) => logger.warn('load mobile styles failed:', e))
  }

  settingStore.ensureThemeReady(ThemeEnum.OS)
}

// ========== Security: install event listeners ==========
function installSecurityListeners() {
  installSecurityGuards()

  // Init global shortcuts on desktop main window
  if (isDesktop() && appWindow?.label === 'home') {
    initializeGlobalShortcut()
  }
}

function uninstallSecurityListeners() {
  uninstallSecurityGuards()
}

// ========== Mobile re-login listener ==========
const setupMobileReLoginListener = async () => {
  if (!isMobilePlatform.value) return
  try {
    const { useLoginFlow } = await import('@/shared/composables/useLoginFlow')
    const { useTauriListener } = await import('@/composables/common/useTauriListener')
    const { listen } = await import('@tauri-apps/api/event')
    const { addListener } = useTauriListener()
    const { logout } = useLoginFlow()
    addListener(
      listen('relogin', async () => {
        logger.info('received re-login event')
        await logout()
      }),
      'mobile-relogin'
    )
  } catch (e) {
    logger.warn('setupMobileReLoginListener failed:', e)
  }
}

// ========== Theme reactivity watchers ==========
function setupThemeWatchers() {
  watch(
    () => settingStore.pageShadowEnabled,
    (val) => {
      if (isMobilePlatform.value) {
        document.documentElement.style.setProperty('--shadow-enabled', '1')
      } else {
        document.documentElement.style.setProperty('--shadow-enabled', val ? '0' : '1')
      }
    },
    { immediate: true }
  )

  watch(
    () => settingStore.pageBlurEnabled,
    (val) => {
      document.documentElement.setAttribute('data-blur', val ? '1' : '0')
    },
    { immediate: true }
  )

  watch(
    () => settingStore.pageFontFamily,
    (val) => {
      document.documentElement.style.setProperty('--tjg-font-family', val)
    },
    { immediate: true }
  )

  watch(
    () => settingStore.languagePreference,
    (lang) => {
      void import('@/services/i18n').then(({ loadLanguage }) => loadLanguage(lang))
    }
  )
}

/** 预热联系人状态缓存：后台任务，好友列表加载失败不影响启动（缓存为空只会退化为逐个查询 + fail-open）。 */
async function seedContactStateCache(): Promise<void> {
  try {
    const friendService = await getMatrixFriendService()
    const friends = await friendService.getFriends()
    contactStateResolver.seed(friends.map((friend) => friend.user_id).filter(Boolean))
  } catch (err) {
    logger.warn('Failed to warm contact presence cache (ignored):', err)
  }
}

/**
 * 解锁门禁完成后立即把原生账号上下文对齐到前端持久化的当前用户（K-48）。
 *
 * 锁定态冷启动时门禁阶段用户库加密凭证无法解密，原生可能仍停留在旧账号；
 * 解锁后立即切库并水合令牌，避免等到首帧恢复阶段才切换。
 */
async function alignPersistedAccountAfterUnlock(): Promise<void> {
  if (!hasTauriRuntime() || skipMatrixInit) return
  try {
    const { sessionOrchestrator } = await import('@/services/matrix/auth/SessionOrchestrator')
    await sessionOrchestrator.alignStoredTokensWithPersistedUser()
  } catch (err) {
    logger.warn('Align persisted account after unlock failed:', err)
  }
}

/** 冷启动会话恢复的最大尝试次数（有界，避免无会话时无限重试）。 */
const COLD_START_SESSION_RECOVERY_ATTEMPTS = 5

/**
 * 冷启动恢复会话（D12）：有界退避重试，**平台无关**。
 *
 * 整页 reload / WebView 重建 / dev HMR 全量重载时没有任何登录流程会跑，也没有窗口级
 * 入口负责恢复 ⇒ 页面停在「已登录但无 client」（路由放行、界面正常，`getClient()` 恒 null，
 * sync/crypto 都不启动）。原先只对移动端生效，桌面 home 的整页 reload 无人恢复
 * （桌面只有打开设置窗口才触发 `useWindowSessionReady`）。已改为两平台都跑。
 *
 * 重试：必要修复是「平台无关」（变异自证：改回仅移动端 ⇒ 用例红）。
 * 「no-session 也重试」只是兜底（当前用例无法证明其必要性），最多 5 次 / 退避 1-4s。
 */
async function recoverColdStartSession(): Promise<void> {
  const { useWindowSessionReady } = await import('@/composables/common/useWindowSessionReady')
  const session = useWindowSessionReady()
  for (let attempt = 1; attempt <= COLD_START_SESSION_RECOVERY_ATTEMPTS; attempt += 1) {
    const state = await session.ensureSessionReady().catch((err) => {
      logger.warn(`Cold-start session recovery attempt ${attempt} failed:`, err)
      return 'error' as const
    })
    if (state === 'ready') {
      if (attempt > 1) logger.info(`Cold-start session recovered on attempt ${attempt}`)
      return
    }
    logger.info(`Cold-start session recovery attempt ${attempt}: ${state}`)
    if (attempt < COLD_START_SESSION_RECOVERY_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    }
  }
}

// ========== Lifecycle ==========
/** 私密聊天自动锁定的清理句柄（`onMounted` 中接入，`onUnmounted` 中释放）。 */
let disposeSecretChatAutoLock: (() => void) | null = null

/** 系统唤醒/窗口重新聚焦时重算焚毁 deadline（休眠会暂停 setTimeout）。 */
const rescanBurns = () => burnScheduler.rescan()

/**
 * 首帧后执行的 Matrix 运行时初始化：窗口裁剪（`skipMatrixInit`）仍在前置判断，
 * 非 Matrix 窗口不注册任何监听、不启动离线队列。
 */
async function initMatrixRuntimeAfterFirstPaint(): Promise<void> {
  performance.mark('tjg-matrix-init-start')
  try {
    // 登录类窗口已归入 NON_MATRIX_WINDOW_LABELS，本函数在它们里面不会被调用，
    // 所以这里不需要再判窗口 —— 保留一个 `if (!isLoginWindow())` 只会是永远为真的死条件。
    matrixStore.claimClientOwnership()
    await initOfflineQueue()
    matrixRuntimeStarted = true
    // D12：冷启动（整页 reload / WebView 进程重建）不经过任何登录或窗口级恢复入口。
    // 两个平台都要跑（桌面 home 的整页 reload 同样无人恢复）；无会话时立即返回。
    // 恢复完成后重算：start() 执行时 userId 可能尚未就绪，账本会被整体跳过，
    // 不 rescan 就要等到下一次 focus/visibility 才 arm 定时器。
    void recoverColdStartSession()
      .then(() => {
        // 会话恢复成功后补触发，确保冷启动/重登录也完成邀请策略启动与联系人同步（D-12）
        invitePolicyReadySync.request()
      })
      .catch((err) => {
        logger.warn('Cold-start session recovery failed:', err)
      })
      .finally(() => burnScheduler.rescan())
    wsEventHandler.registerHandlers()
    burnScheduler.start()
    window.addEventListener('focus', rescanBurns)
    document.addEventListener('visibilitychange', rescanBurns)
    // D-12：邀请策略启动与联系人同步依赖客户端就绪，等待会话就绪后再执行
    invitePolicyReadySync.request()
    // 用同一份好友列表预热联系人状态缓存，省掉逐个查询
    await seedContactStateCache()
  } catch (err) {
    logger.error('Deferred matrix init failed:', err)
  } finally {
    endPerfSpan('tjg-matrix-init')
  }
}

onMounted(async () => {
  // 尽早接入：即使后面 bootstrap 失败提前 return，自动锁定也必须生效
  disposeSecretChatAutoLock = useSecretChatAutoLock().dispose

  // bootstrap 内部失败会 re-throw，必须 catch 避免未处理 rejection 中断后续初始化。
  // bootstrap 内部已将错误存入 state.error，SplashScreen 会展示重试入口。
  await runLocalUnlockPreflight()
  await alignPersistedAccountAfterUnlock()
  try {
    await bootstrap()
  } catch (err) {
    logger.error('Bootstrap failed, skipping init-dependent steps:', err)
    return
  }
  initPlatformStyles()
  syncMacTrayMenuLabels(t)
  installSecurityListeners()
  await setupWindowHandlers()
  consumePendingDeepLinkRoom(appWindow?.label ?? '')
  await setupMobileReLoginListener()
  setupThemeWatchers()
  // 字体缩放不是响应式 store：启动时读一次 localStorage 并写到 :root，供字号 token 消费
  applyFontScale(loadFontScale())
  // 气泡样式同理：读一次存储写到根元素 data 属性，由 render-message.scss 消费
  applyBubbleStyle(loadBubbleStyle())
  // 媒体上传偏好（压缩/质量/分块）同步到服务层，设置页修改后也会即时重放
  applyMediaUploadPreferences()
  // 非 Matrix 窗口（截图/托盘/通知/更新）跳过 Matrix 运行时初始化：
  // 离线消息队列、WebSocket 事件处理、在线状态轮询均无意义且会重复注册监听。
  if (!skipMatrixInit) {
    // P-03：Matrix 运行时初始化延后到首帧之后；本机密钥库未加密提示同属非首屏必需
    runAfterFirstPaint(async () => {
      await useLocalStorePlaintextWarning().warnIfNeeded()
      // B3：降级 / 恢复各告知一次（明文落盘那条链路不在这里）
      await useSecureStorageDegradedNotice().notifyIfNeeded()
      await initMatrixRuntimeAfterFirstPaint()
    })
  }
})

onUnmounted(async () => {
  disposeSecretChatAutoLock?.()
  disposeSecretChatAutoLock = null
  window.removeEventListener('focus', rescanBurns)
  document.removeEventListener('visibilitychange', rescanBurns)
  burnScheduler.stop()
  wsEventHandler.cleanup()
  invitePolicyEnforcement.stop()
  contactStateResolver.clear()
  uninstallSecurityListeners()
  if (isDesktop() && appWindow?.label === 'home') {
    await cleanupGlobalShortcut()
  }
})
</script>

<style lang="scss">
.n-base-selection,
.n-base-select-menu,
.n-base-select-menu .n-base-select-option .n-base-select-option__content,
.n-base-select-menu .n-base-select-option::before {
  border-radius: 8px;
  font-size: 12px;
}

img {
  user-select: none;
  -webkit-user-select: none;
}

input,
button,
a {
  user-select: auto;
  cursor: auto;
}
</style>
