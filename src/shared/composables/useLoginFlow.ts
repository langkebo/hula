/**
 * 登录页 UI 编排层（桌面端 + 移动端共享）。
 *
 * 该 composable 仅负责表单状态、平台跳转和触发统一会话服务，
 * 不再直接承载底层 Matrix 登录、会话恢复或退出编排实现。
 *
 * 桌面端通过 useLoginOrchestrator 间接调用，
 * 移动端 login.vue 直接调用。
 */

import { useNetwork } from '@vueuse/core'
import { useRouter } from 'vue-router'
import { translateMatrixError } from '@/common/matrixErrorTranslator'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { useIsMobile } from '@/composables/usePlatform'
import { MittEnum } from '@/enums'
import { getMobileLastChatRoom } from '@/mobile/platform/lastChatRoomStorage'
import { resolveMatrixRuntimeEndpointConfig } from '@/services/backend'
import { useI18nGlobal } from '@/services/i18n'
import { isAuthRejectionError } from '@/services/matrix/auth/authErrors'
import { sessionOrchestrator } from '@/services/matrix/auth/SessionOrchestrator'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import type { UserInfoType } from '@/services/types'
import { useMatrixStore } from '@/stores/domains/chat/matrix'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useLoginHistoriesStore } from '@/stores/domains/user/loginHistory'
import { useUserStore } from '@/stores/domains/user/user'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { ensureAppStateReady } from '@/utils/AppStateReady'
import { createLogger } from '@/utils/Logger'
import { isDesktop } from '@/utils/PlatformConstants'
import { invokeSilently } from '@/utils/TauriInvokeHandler'
import { isMfaChallengeError } from './loginMfaGuard'

export { isMfaChallengeError } from './loginMfaGuard'

const logger = createLogger('useLoginFlow')

/**
 * 登录重入锁（模块级）：桌面端按钮点击 + 回车键、自动登录 + 手动重试都可能并发触发。
 * 放在模块级而非 composable 内，确保不同组件实例（桌面 orchestrator / 移动端 login.vue）之间也互斥。
 */
let loginInFlight = false

/**
 * 是否有登录流程正在进行。
 *
 * 供会话失效兜底（`SESSION_AUTH_INVALID`）判定：登录换新 token 期间，
 * 旧会话遗留请求返回的 401 不应打断正在进行的新登录。
 */
export const isLoginInFlight = () => loginInFlight

export const useLoginFlow = () => {
  const settingStore = useSettingStore()
  const userStore = useUserStore()
  const matrixStore = useMatrixStore()
  const loginHistoriesStore = useLoginHistoriesStore()

  const { t } = useI18nGlobal()
  const { showFeedback } = useActionFeedback()

  // 平台在运行期恒定：探测一次后复用，避免在多个分支中重复调用平台探测
  const isMobilePlatform = useIsMobile()

  let router: ReturnType<typeof useRouter> | null = null
  try {
    router = useRouter()
  } catch {
    void logger.info('[useLoginFlow] 无法获取 router 实例,可能不在组件上下文中')
  }

  /** 移动端专用：隐藏启动屏并跳回移动端登录页（自动登录失效/失败时复用） */
  const returnToMobileLogin = async () => {
    await invokeSilently('hide_splash_screen')
    router?.replace('/mobile/login')
  }

  const { isOnline } = useNetwork()
  const loading = ref(false)
  const loginText = ref(isOnline.value ? t('login.button.login.default') : t('login.button.login.network_error'))
  const loginDisabled = ref(!isOnline.value)
  /** 登录状态：idle（空闲）/ connecting（连接中）/ success（成功）/ failed（失败） */
  const loginStatus = ref<'idle' | 'connecting' | 'success' | 'failed'>('idle')
  /** 最近一次登录错误信息，用于失败时展示重试选项 */
  const lastLoginError = ref<string | null>(null)
  /** 服务端开启 ADMIN_MFA_REQUIRED 时为 true，登录页据此弹出 TOTP 输入框 */
  const mfaRequired = ref(false)
  /** MFA 输入错误提示（验证码错误/格式错误） */
  const mfaError = ref<string | null>(null)
  /** 最近一次密码登录的凭据：MFA 二次提交时复用（自动登录失败后 info.password 可能为空） */
  let lastCredential: { account: string; password: string } | null = null
  /** 本次尝试携带的 MFA 验证码：非空说明用户已提交过码 */
  let pendingMfaCode: string | undefined
  /** 登录整体超时句柄，防止 SDK 卡住导致按钮永远显示"登录中" */
  let loginTimeoutHandle: ReturnType<typeof setTimeout> | undefined
  const LOGIN_TIMEOUT_MS = 30_000
  const matrixEndpointConfig = resolveMatrixRuntimeEndpointConfig()
  const info = ref({
    account: '',
    password: '',
    avatar: '',
    name: '',
    uid: ''
  })
  /**
   * 最近一次由「历史账号」填充到表单的身份标识。
   *
   * 用户通常先选中历史账号（昵称/头像随条目一起带出），再直接把账号输入框改成另一个账号登录。
   * 此时表单里的昵称/头像仍属于旧账号，若原样写入新账号的 userInfo，就会出现
   * 「账号 testuser2、昵称 testuser1」这类串号。因此只有表单账号与填充来源一致时才沿用这些资料。
   */
  const historyFillSource = ref<{ account: string; uid: string } | null>(null)

  /** 账号归一化：去掉 `@` 前缀与 `:server` 后缀，忽略大小写后比较。 */
  const normalizeAccount = (value?: string | null): string =>
    (value ?? '').trim().replace(/^@/, '').split(':')[0].toLowerCase()

  /** 当前表单账号是否仍与历史填充来源属于同一账号。 */
  const isHistoryFillInUse = (account?: string | null): boolean => {
    const source = historyFillSource.value
    const typed = normalizeAccount(account)
    if (!source || !typed) return false
    return typed === normalizeAccount(source.account) || typed === normalizeAccount(source.uid)
  }
  const uiState = ref<'manual' | 'auto'>('manual')
  const homeserverUrl = ref(matrixEndpointConfig.homeserverUrl)
  const identityServerUrl = ref(matrixEndpointConfig.identityServerUrl)

  const setLoginState = async () => {
    if (isMobilePlatform.value) {
      return
    }

    await sessionOrchestrator.applyDesktopLoginState()
  }

  const logout = async () => {
    await sessionOrchestrator.logoutCurrentSession()
  }

  const init = async () => {
    await sessionOrchestrator.bootstrapPostLoginState({
      account: info.value.account || userStore.userInfo?.account || userStore.userInfo?.email,
      displayName: info.value.name || userStore.userInfo?.name,
      avatar: info.value.avatar || userStore.userInfo?.avatar,
      client: isDesktop() ? 'PC' : 'MOBILE'
    })
    await setLoginState()
  }

  const routerOrOpenHomeWindow = async () => {
    if (isDesktop() && hasTauriRuntime()) {
      await sessionOrchestrator.completeDesktopLoginTransition()
    } else if (isDesktop()) {
      // 浏览器环境（非 Tauri）下 isDesktop() 也为 true，但无法打开 Tauri 窗口，
      // 需通过路由跳转到 PC 端主页。
      router?.push('/home')
    } else {
      const lastRoomId = getMobileLastChatRoom()
      if (lastRoomId) {
        router?.replace({ name: 'mobileChatMain', params: { roomId: lastRoomId } })
      } else {
        router?.push('/mobile/home')
      }
    }
  }

  const clearLoginTimeout = () => {
    if (loginTimeoutHandle) {
      clearTimeout(loginTimeoutHandle)
      loginTimeoutHandle = undefined
    }
  }

  /** 统一登录起点：重置 UI 状态并挂整体超时保护 */
  const beginLoginAttempt = () => {
    loading.value = true
    loginText.value = t('login.status.logging_in')
    loginDisabled.value = true
    loginStatus.value = 'connecting'
    lastLoginError.value = null

    // 整体超时保护：防止 SDK login/startClient 卡住导致按钮永远显示"登录中"
    if (loginTimeoutHandle) clearTimeout(loginTimeoutHandle)
    loginTimeoutHandle = setTimeout(() => {
      if (loginStatus.value === 'connecting') {
        logger.warn(`登录整体超时 ${LOGIN_TIMEOUT_MS}ms，强制复位为失败状态`)
        loading.value = false
        loginDisabled.value = false
        loginText.value = t('login.button.login.default')
        loginStatus.value = 'failed'
        lastLoginError.value = t('login.status.timeout')
        // 通过状态机更新连接状态，避免直接赋值绕过状态机约束
        matrixClientService.updateConnectionState('DISCONNECTED')
        // 清理底层会话：超时后底层 loginWithPassword 可能仍在运行，
        // client 可能已 startClient，需要 stopClient 清理资源。
        matrixClientService.stopClient().catch((err) => {
          logger.warn('登录超时后清理 client 失败:', err)
        })
        showFeedback(t('login.status.timeout'), 'error')
      }
    }, LOGIN_TIMEOUT_MS)
  }

  const markLoginSuccess = () => {
    loginDisabled.value = true
    loading.value = false
    loginText.value = t('login.status.success_redirect')
    loginStatus.value = 'success'
    clearLoginTimeout()
  }

  /** 统一登录失败处理：复位 UI/连接状态并清理底层 client */
  const handleLoginFailure = async (err: unknown) => {
    loading.value = false
    loginDisabled.value = false
    loginText.value = t('login.button.login.default')
    loginStatus.value = 'failed'
    clearLoginTimeout()
    // 登录失败时重置连接状态，避免 ConnectionStatusBanner 一直显示"正在重新连接"
    // matrixStore.connectionState 可能在 login()/startClient() 过程中被设为
    // 'CONNECTING' 或因 SDK sync 事件变为 'RECONNECTING'，失败后必须复位
    matrixStore.connectionState = 'DISCONNECTED'
    // 重置 isInitialized：initialize() 会设为 true，但 login 失败后客户端不可用，
    // 不重置会导致后续 checkSession/waitForReady 等误判客户端已就绪
    matrixStore.isInitialized = false
    const matrixErr = err as Error & { errcode?: string; httpStatus?: number; message?: string }
    // 管理员 MFA 挑战不是凭据错误：弹验证码输入框，不能提示「用户名或密码错误」。
    if (isMfaChallengeError(matrixErr)) {
      mfaRequired.value = true
      // 已提交过验证码仍被拒 ⇒ 验证码错误/过期；首次挑战则只提示输入。
      mfaError.value = pendingMfaCode ? t('login.mfa.invalid_code') : null
      pendingMfaCode = undefined
      lastLoginError.value = null
      try {
        await matrixClientService.stopClient()
      } catch (cleanupErr) {
        logger.warn('MFA 挑战后清理 client 异常:', cleanupErr)
      }
      return
    }
    const translated = translateMatrixError(matrixErr, { context: 'login' })
    // 429 可能只带 httpStatus（SDK 未透出 errcode），两种形态都要识别为限流。
    const isRateLimited = matrixErr.errcode === 'M_LIMIT_EXCEEDED' || matrixErr.httpStatus === 429
    if (isRateLimited) {
      // 登录统一走 SDK，429 由 SDK 抛出并携带 M_LIMIT_EXCEEDED / httpStatus=429；
      // 这里只负责提示，并按服务端 retry_after_ms 记录等待时长便于排查。
      logger.warn(`登录被限流，retryAfterMs=${translated.retryAfterMs ?? 'unknown'}`)
    }
    const userMessage = isRateLimited
      ? t('error.matrix.rate_limited')
      : translated.userMessage !== 'error.matrix.unknown'
        ? t(translated.userMessage)
        : matrixErr.message || t('matrix_error.auth.login_failed_check_network')
    lastLoginError.value = userMessage
    showFeedback(userMessage, 'error')
    // 失败路径必须 teardown：initialize()/login() 可能已创建并启动 client，
    // 不清理会让下次登录复用半初始化实例，或残留 sync 连接。
    try {
      await matrixClientService.stopClient()
    } catch (cleanupErr) {
      logger.warn('登录失败后清理 client 异常:', cleanupErr)
    }
  }

  const transitionToHome = async () => {
    useMitt.emit(MittEnum.MSG_INIT)

    if (isDesktop() && hasTauriRuntime()) {
      await sessionOrchestrator.completeDesktopLoginTransition()
    } else {
      await routerOrOpenHomeWindow()
    }
  }

  /**
   * 登录执行体：只允许由 normalLogin 的重入锁包裹后调用。
   * 拆成独立函数是为了让锁的 try/finally 覆盖所有提前 return 分支。
   */
  const performLogin = async (
    _deviceType: 'PC' | 'MOBILE',
    _syncRecentMessages: boolean,
    auto: boolean = settingStore.autoLoginEnabled,
    mfaCode?: string
  ) => {
    beginLoginAttempt()
    const loginInfo = auto && userStore.userInfo ? (userStore.userInfo as UserInfoType) : info.value
    const account = loginInfo?.account
    const password = loginInfo?.password ?? info.value.password
    const uid = loginInfo?.uid || userStore.userInfo?.uid || matrixStore.userId || ''

    if (auto && !uid && !account) {
      loading.value = false
      loginDisabled.value = false
      loginText.value = isOnline.value ? t('login.button.login.default') : t('login.button.login.network_error')
      uiState.value = 'manual'
      settingStore.setAutoLogin(false)
      logger.info('自动登录信息已失效，请手动登录')
      if (isMobilePlatform.value) {
        await returnToMobileLogin()
      }
      return
    }
    if (!auto && (!account || !password)) {
      loading.value = false
      loginDisabled.value = !isOnline.value
      loginText.value = isOnline.value ? t('login.button.login.default') : t('login.button.login.network_error')
      uiState.value = 'manual'
      showFeedback(t(account ? 'login.input.pass.required' : 'login.input.account.required'), 'warning')
      return
    }

    await ensureAppStateReady()

    // 记录凭据供 MFA 二次提交复用；自动登录失败后 info.password 可能已被清空。
    if (account && password) lastCredential = { account, password }

    try {
      if (auto && uid) {
        // 按当前持久化 uid 读取令牌：若默认库水合的是其他账号，先切换该用户库重读（K-36）
        const tokens = await sessionOrchestrator.getStoredTokensForUser(uid)
        // 后端存储的 token 可能属于其他账号（默认库为上次活跃用户），跨账号 token 不得用于恢复当前会话
        const tokenMatchesUser = !tokens.uid || tokens.uid === uid
        if (tokens.token && tokenMatchesUser) {
          await sessionOrchestrator.restoreWithAccessToken({
            uid,
            accessToken: tokens.token,
            refreshToken: tokens.refreshToken ?? undefined,
            displayName: loginInfo?.name || account,
            account,
            avatar: loginInfo?.avatar,
            client: isDesktop() ? 'PC' : 'MOBILE',
            bootstrapAfterRestore: true
          })
        } else {
          if (!account) {
            throw new Error('缺少账号信息，无法自动登录')
          }
          if (!password) {
            throw new Error('缺少访问令牌和密码，无法自动登录')
          }

          await sessionOrchestrator.loginWithPassword({
            username: account,
            password,
            homeserverUrl: homeserverUrl.value,
            identityServerUrl: identityServerUrl.value,
            deviceName: 'Tjg Client',
            mfaCode,
            account,
            displayName: loginInfo?.name || account,
            avatar: loginInfo?.avatar,
            client: isDesktop() ? 'PC' : 'MOBILE'
          })
        }
      } else {
        // 仅当账号未偏离历史填充来源时，才沿用历史条目里的昵称/头像，避免跨账号串号
        const reuseFilledProfile = isHistoryFillInUse(account)
        await sessionOrchestrator.loginWithPassword({
          username: account,
          password,
          homeserverUrl: homeserverUrl.value,
          identityServerUrl: identityServerUrl.value,
          deviceName: 'Tjg Client',
          mfaCode,
          account,
          displayName: (reuseFilledProfile ? info.value.name : '') || account,
          avatar: reuseFilledProfile ? info.value.avatar : undefined,
          client: isDesktop() ? 'PC' : 'MOBILE'
        })
      }

      // 登录成功：清理 MFA 挑战状态与凭据缓存
      mfaRequired.value = false
      mfaError.value = null
      pendingMfaCode = undefined
      lastCredential = null

      markLoginSuccess()

      // 任意平台手动登录成功后开启自动登录：冷重启时 useLoginOrchestrator 依赖该开关
      // 进入倒计时自动恢复会话，否则 macOS 冷启动会停留在登录页。
      if (!auto) {
        settingStore.setAutoLogin(true)
      }

      if (isMobilePlatform.value) {
        await invokeSilently('hide_splash_screen')
      }

      await transitionToHome()
    } catch (err: unknown) {
      await handleLoginFailure(err)
      if (auto) {
        uiState.value = 'manual'
        // 仅当服务端明确拒绝凭证（401/403）时才关闭自动登录；网络瞬断/超时等
        // 可恢复错误保留开关，下次冷启动继续尝试自动恢复会话。
        if (isAuthRejectionError(err)) {
          settingStore.setAutoLogin(false)
        }
        if (userStore.userInfo) {
          info.value.account = userStore.userInfo.account || userStore.userInfo.email || ''
          info.value.avatar = userStore.userInfo.avatar
          info.value.name = userStore.userInfo.name
          info.value.uid = userStore.userInfo.uid
          // 这些资料与持久化的 userInfo 同源，属于同一账号，可安全沿用
          historyFillSource.value = {
            account: info.value.account,
            uid: info.value.uid || ''
          }
        }
        if (isMobilePlatform.value) {
          await returnToMobileLogin()
        }
      }
    }
  }

  /**
   * 登录入口：重入锁保证同一时刻只有一次 login/startClient 在跑。
   * 连点按钮、回车键与自动登录同时触发时，后续调用直接忽略。
   */
  const normalLogin = async (
    _deviceType: 'PC' | 'MOBILE',
    _syncRecentMessages: boolean,
    auto: boolean = settingStore.autoLoginEnabled,
    mfaCode?: string
  ) => {
    if (loginInFlight) {
      logger.info('登录已在进行中，忽略重复触发')
      return
    }
    loginInFlight = true
    try {
      await performLogin(_deviceType, _syncRecentMessages, auto, mfaCode)
    } finally {
      loginInFlight = false
    }
  }

  /**
   * 提交管理员 MFA 验证码并用同一凭据重试登录。
   * 仅在服务端开启 ADMIN_MFA_REQUIRED 且上一次登录被 403 挑战时调用。
   */
  const submitMfaCode = async (code: string) => {
    const normalized = code.trim()
    if (!/^\d{6}$/.test(normalized)) {
      mfaError.value = t('login.mfa.invalid_format')
      return
    }
    mfaError.value = null
    pendingMfaCode = normalized
    // 自动登录失败后表单密码可能为空，用最近一次尝试的凭据补齐
    if (lastCredential) {
      if (!info.value.account) info.value.account = lastCredential.account
      if (!info.value.password) info.value.password = lastCredential.password
    }
    await normalLogin('PC', true, false, normalized)
  }

  /** 取消 MFA 输入（回到普通登录表单） */
  const cancelMfa = () => {
    mfaRequired.value = false
    mfaError.value = null
    pendingMfaCode = undefined
    loginStatus.value = 'idle'
  }

  /** 重试最近一次失败的登录 */
  const retryLogin = async () => {
    if (loginStatus.value !== 'failed') return
    loginStatus.value = 'idle'
    lastLoginError.value = null
    await normalLogin('PC', true, false)
  }

  /**
   * 无密码的令牌类登录共用编排（访客 / CAS SSO）：
   * 重入锁 → 统一登录起点 → 等服务就绪 → 换会话 → 成功跳转，失败统一收口。
   * 入口是否渲染由登录页的能力探测决定；本方法只在探测通过后被调用。
   */
  const runTokenLogin = async (label: string, run: () => Promise<unknown>) => {
    if (loginInFlight) {
      logger.info(`登录已在进行中，忽略重复${label}登录`)
      return
    }
    loginInFlight = true
    try {
      beginLoginAttempt()
      await ensureAppStateReady()
      await run()
      settingStore.setAutoLogin(true)
      markLoginSuccess()
      await transitionToHome()
    } catch (err) {
      await handleLoginFailure(err)
    } finally {
      loginInFlight = false
    }
  }

  /** 以访客身份继续 */
  const guestLogin = () =>
    runTokenLogin('访客', () =>
      sessionOrchestrator.loginAsGuest({
        deviceName: 'Tjg Client Guest',
        client: isDesktop() ? 'PC' : 'MOBILE'
      })
    )

  /** 以 CAS 单点登录拿到的 loginToken 完成登录 */
  const ssoLogin = (loginToken: string) =>
    runTokenLogin('SSO', () =>
      sessionOrchestrator.loginWithSsoToken({
        loginToken,
        client: isDesktop() ? 'PC' : 'MOBILE'
      })
    )

  /**
   * 选择历史账号并填充登录表单。
   * 桌面端和移动端共用此逻辑。
   */
  const selectAccount = (item: {
    account?: string
    password?: string
    avatar?: string
    name?: string
    uid?: string
  }) => {
    info.value.account = item.account || ''
    info.value.password = item.password || ''
    info.value.avatar = item.avatar || ''
    info.value.name = item.name || ''
    info.value.uid = item.uid || ''
    historyFillSource.value = { account: item.account || '', uid: item.uid || '' }
  }

  /**
   * 删除历史账号记录并清空登录表单。
   * 桌面端和移动端共用此逻辑。
   */
  const deleteAccountHistory = (item: UserInfoType) => {
    loginHistoriesStore.removeLoginHistory(item)
    info.value.account = ''
    info.value.password = ''
    info.value.avatar = ''
    info.value.name = ''
    info.value.uid = ''
    historyFillSource.value = null
  }

  return {
    logout,
    normalLogin,
    guestLogin,
    ssoLogin,
    retryLogin,
    selectAccount,
    deleteAccountHistory,
    loading,
    loginText,
    loginDisabled,
    loginStatus,
    lastLoginError,
    mfaRequired,
    mfaError,
    submitMfaCode,
    cancelMfa,
    info,
    uiState,
    init,
    homeserverUrl,
    identityServerUrl
  }
}
