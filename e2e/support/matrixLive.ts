/// <reference types="node" />
import { expect, type Page } from '@playwright/test'
import {
  E2E_STORAGE_KEYS,
  MATRIX_HOMESERVER_STORAGE_KEY,
  MATRIX_IDENTITY_SERVER_STORAGE_KEY,
  MATRIX_SESSION_HOMESERVER_STORAGE_KEY,
  MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY
} from '../../src/utils/storageKeys'
import {
  autoDismissLocalUnlockGate,
  autoUnlockLocalGateWithPassword,
  dismissLocalUnlockDialog,
  unlockLocalGateWithPassword
} from './localUnlockGate'

const E2E_STORAGE_KEY = E2E_STORAGE_KEYS.enabled
const PLATFORM_STORAGE_KEY = E2E_STORAGE_KEYS.platform
const MOCK_AUTH_STORAGE_KEY = E2E_STORAGE_KEYS.mockAuth
const GUIDE_STORAGE_KEY = 'guide'

export type MatrixLiveAuthStrategy = 'password-api' | 'restore-token' | 'ui'

export interface MatrixLiveEnv {
  enabled: boolean
  authStrategy: MatrixLiveAuthStrategy
  homeserverUrl: string
  appUrl: string
  identityServerUrl: string
  username: string
  password: string
  userId: string
  accessToken: string
  refreshToken: string
  displayName: string
  roomId: string
  roomName: string
  expectedTimelineText: string
  messagePrefix: string
  peerUsername: string
  peerPassword: string
  peerUserId: string
  peerAccessToken: string
  peerRefreshToken: string
  peerDisplayName: string
  /**
   * 浏览器态设置本地解锁密码的明文。留空则沿用旧行为（点「稍后」放行），
   * 本次会话 crypto fail-closed；填了才能跑 E2EE 用例。
   */
  localUnlockPassword: string
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let pendingPasswordLoginSlot: Promise<void> = Promise.resolve()
let nextPasswordLoginAllowedAt = 0

const isRateLimitError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error)
  return /429|Too Many Requests|M_LIMIT_EXCEEDED|retry[_ -]?after/i.test(message)
}

const getRateLimitDelayMs = (error: unknown, attempt: number): number => {
  const message = error instanceof Error ? error.message : String(error)
  const retryAfterMatch = message.match(/retry[_ -]?after(?:_ms)?["':=\s]+(\d+)/i)
  const parsedDelay = retryAfterMatch ? Number.parseInt(retryAfterMatch[1], 10) : NaN
  if (Number.isFinite(parsedDelay) && parsedDelay > 0) {
    return parsedDelay
  }
  return Math.max(1200 * attempt, 1200)
}

const withPasswordLoginSlot = async <T>(task: () => Promise<T>): Promise<T> => {
  const previousSlot = pendingPasswordLoginSlot
  let releaseSlot = () => {}
  pendingPasswordLoginSlot = new Promise<void>((resolve) => {
    releaseSlot = resolve
  })

  await previousSlot

  try {
    const delay = nextPasswordLoginAllowedAt - Date.now()
    if (delay > 0) {
      await sleep(delay)
    }

    const result = await task()
    nextPasswordLoginAllowedAt = Date.now() + 1200
    return result
  } finally {
    releaseSlot()
  }
}

const readEnv = (name: string): string => process.env[name]?.trim() ?? ''

const isEnabledFlag = (value: string): boolean => value === '1' || value.toLowerCase() === 'true'

const resolveBrowserProxyHomeserverUrl = (homeserverUrl: string, appUrl: string): string => {
  if (!homeserverUrl || !appUrl) {
    return homeserverUrl
  }

  try {
    const homeserver = new URL(homeserverUrl)
    const app = new URL(appUrl)
    if (!/^https?:$/i.test(app.protocol) || !/^https?:$/i.test(homeserver.protocol)) {
      return homeserverUrl
    }

    if (homeserver.origin === app.origin) {
      return homeserverUrl
    }

    return app.origin
  } catch {
    return homeserverUrl
  }
}

export const readMatrixLiveEnv = (): MatrixLiveEnv => ({
  enabled: isEnabledFlag(readEnv('MATRIX_LIVE_E2E')),
  authStrategy: (readEnv('MATRIX_LIVE_AUTH_STRATEGY') || 'password-api') as MatrixLiveAuthStrategy,
  homeserverUrl: resolveBrowserProxyHomeserverUrl(
    readEnv('MATRIX_LIVE_HOMESERVER_URL'),
    readEnv('MATRIX_LIVE_APP_URL') || readEnv('PLAYWRIGHT_TEST_BASE_URL') || 'http://127.0.0.1:5210'
  ),
  appUrl: readEnv('MATRIX_LIVE_APP_URL') || readEnv('PLAYWRIGHT_TEST_BASE_URL') || 'http://127.0.0.1:5210',
  identityServerUrl: readEnv('MATRIX_LIVE_IDENTITY_SERVER_URL'),
  username: readEnv('MATRIX_LIVE_USERNAME'),
  password: readEnv('MATRIX_LIVE_PASSWORD'),
  userId: readEnv('MATRIX_LIVE_USER_ID'),
  accessToken: readEnv('MATRIX_LIVE_ACCESS_TOKEN'),
  refreshToken: readEnv('MATRIX_LIVE_REFRESH_TOKEN'),
  displayName: readEnv('MATRIX_LIVE_DISPLAY_NAME'),
  roomId: readEnv('MATRIX_LIVE_ROOM_ID'),
  roomName: readEnv('MATRIX_LIVE_ROOM_NAME'),
  expectedTimelineText: readEnv('MATRIX_LIVE_EXPECTED_TIMELINE_TEXT'),
  messagePrefix: readEnv('MATRIX_LIVE_MESSAGE_PREFIX') || '[pw-matrix-live]',
  peerUsername: readEnv('MATRIX_LIVE_PEER_USERNAME'),
  peerPassword: readEnv('MATRIX_LIVE_PEER_PASSWORD'),
  peerUserId: readEnv('MATRIX_LIVE_PEER_USER_ID'),
  peerAccessToken: readEnv('MATRIX_LIVE_PEER_ACCESS_TOKEN'),
  peerRefreshToken: readEnv('MATRIX_LIVE_PEER_REFRESH_TOKEN'),
  peerDisplayName: readEnv('MATRIX_LIVE_PEER_DISPLAY_NAME'),
  localUnlockPassword: readEnv('MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD')
})

export const getMatrixLiveSkipReason = (env: MatrixLiveEnv): string | null => {
  if (!env.enabled) {
    return '未启用 MATRIX_LIVE_E2E'
  }

  if (!env.homeserverUrl) {
    return '缺少 MATRIX_LIVE_HOMESERVER_URL'
  }

  if (env.authStrategy === 'restore-token') {
    if (!env.userId) {
      return 'restore-token 模式缺少 MATRIX_LIVE_USER_ID'
    }
    if (!env.accessToken) {
      return 'restore-token 模式缺少 MATRIX_LIVE_ACCESS_TOKEN'
    }
    return null
  }

  if (!env.username) {
    return '缺少 MATRIX_LIVE_USERNAME'
  }

  if (!env.password) {
    return '缺少 MATRIX_LIVE_PASSWORD'
  }

  return null
}

/**
 * 需要访问具体房间的 live 用例前置检查。
 * 未配置目标房间时跳过并给出明确提示，避免回落任意房间导致用例在错误上下文中执行。
 */
export const getMatrixLiveRoomSkipReason = (env: MatrixLiveEnv): string | null => {
  if (!env.roomId && !env.roomName) {
    return '缺少 MATRIX_LIVE_ROOM_ID 或 MATRIX_LIVE_ROOM_NAME，无法定位 live 目标房间'
  }
  return null
}

export const getMatrixLivePeerSkipReason = (env: MatrixLiveEnv): string | null => {
  if (env.authStrategy === 'restore-token') {
    if (!env.peerUserId) {
      return '双账号 restore-token 模式缺少 MATRIX_LIVE_PEER_USER_ID'
    }
    if (!env.peerAccessToken) {
      return '双账号 restore-token 模式缺少 MATRIX_LIVE_PEER_ACCESS_TOKEN'
    }
    return null
  }

  if (!env.peerUsername) {
    return '缺少 MATRIX_LIVE_PEER_USERNAME'
  }

  if (!env.peerPassword) {
    return '缺少 MATRIX_LIVE_PEER_PASSWORD'
  }

  return null
}

type MatrixLiveActor = 'primary' | 'peer'

interface MatrixLiveActorCredentials {
  username: string
  password: string
  userId: string
  accessToken: string
  refreshToken: string
  displayName: string
}

const resolveActorCredentials = (env: MatrixLiveEnv, actor: MatrixLiveActor): MatrixLiveActorCredentials => {
  if (actor === 'peer') {
    return {
      username: env.peerUsername,
      password: env.peerPassword,
      userId: env.peerUserId,
      accessToken: env.peerAccessToken,
      refreshToken: env.peerRefreshToken,
      displayName: env.peerDisplayName
    }
  }

  return {
    username: env.username,
    password: env.password,
    userId: env.userId,
    accessToken: env.accessToken,
    refreshToken: env.refreshToken,
    displayName: env.displayName
  }
}

/**
 * 处理 F-10 本地解锁门禁（启动与 `page.reload()` 后都要执行）。
 *
 * 不放行会卡在 splash（`useLocalUnlockGate().ensureReady()` 阻断路由就绪）；
 * 设了 `MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD` 才能初始化 rust crypto（E2EE 用例必需）。
 */
export const settleLocalUnlockGate = async (page: Page, env: MatrixLiveEnv): Promise<void> => {
  if (env.localUnlockPassword) {
    await unlockLocalGateWithPassword(page, env.localUnlockPassword, 3_000)
  } else {
    await dismissLocalUnlockDialog(page, 3_000)
  }
}

export const bootstrapMatrixLivePage = async (page: Page, env: MatrixLiveEnv): Promise<void> => {
  await page.addInitScript(
    ({
      homeserverUrl,
      identityServerUrl,
      storageKeys,
      e2eKeys
    }: {
      homeserverUrl: string
      identityServerUrl: string
      storageKeys: { homeserver: string; sessionHomeserver: string; identity: string; sessionIdentity: string }
      e2eKeys: { enabled: string; platform: string; mockAuth: string; guide: string }
    }) => {
      const runtimeWindow = window as Window & {
        __TAURI_INTERNALS__?: {
          metadata: {
            currentWindow: { label: string }
            currentWebview: { label: string }
          }
          invoke: (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>
          transformCallback: (callback: unknown, once?: boolean) => number
          unregisterCallback: (id: number) => void
          convertFileSrc: (filePath: string, protocol?: string) => string
          callbacks?: Map<number, (data: unknown) => void>
          runCallback?: (id: number, data: unknown) => void
        }
        __TJG_TAURI_CALLBACKS__?: Map<number, unknown>
        __TJG_TAURI_CALLBACK_ID__?: number
        __TJG_TAURI_EVENT_LISTENERS__?: Map<string, Set<number>>
        __TAURI_EVENT_PLUGIN_INTERNALS__?: {
          unregisterListener: (event: string, eventId: number) => void
        }
      }

      if (!runtimeWindow.__TAURI_INTERNALS__) {
        runtimeWindow.__TJG_TAURI_CALLBACKS__ = new Map()
        runtimeWindow.__TJG_TAURI_CALLBACK_ID__ = 0
        runtimeWindow.__TJG_TAURI_EVENT_LISTENERS__ = new Map()
        const unregisterCallback = (id: number) => {
          runtimeWindow.__TJG_TAURI_CALLBACKS__?.delete(id)
        }
        const unregisterListener = (event: string, eventId: number) => {
          runtimeWindow.__TJG_TAURI_EVENT_LISTENERS__?.get(event)?.delete(eventId)
          unregisterCallback(eventId)
        }
        const emitEvent = (event: string, payload?: unknown) => {
          const listenerIds = runtimeWindow.__TJG_TAURI_EVENT_LISTENERS__?.get(event)
          if (!listenerIds?.size) {
            return
          }
          listenerIds.forEach((listenerId) => {
            const callback = runtimeWindow.__TJG_TAURI_CALLBACKS__?.get(listenerId)
            if (typeof callback === 'function') {
              ;(callback as (data: unknown) => void)({
                event,
                id: listenerId,
                payload
              })
            }
          })
        }
        runtimeWindow.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
          unregisterListener
        }
        runtimeWindow.__TAURI_INTERNALS__ = {
          metadata: {
            currentWindow: { label: 'home' },
            currentWebview: { label: 'home' }
          },
          async invoke(cmd: string, args?: Record<string, unknown>) {
            if (cmd === 'is_app_state_ready') {
              return true
            }
            if (cmd === 'plugin:window|get_all_windows' || cmd === 'plugin:webview|get_all_webviews') {
              return []
            }
            if (cmd === 'plugin:window|title') {
              return 'HuLa'
            }
            if (cmd === 'plugin:event|listen') {
              const event = typeof args?.event === 'string' ? args.event : ''
              const handlerId = typeof args?.handler === 'number' ? args.handler : 0
              if (!event || !handlerId) {
                return handlerId
              }
              const listeners = runtimeWindow.__TJG_TAURI_EVENT_LISTENERS__?.get(event) ?? new Set<number>()
              listeners.add(handlerId)
              runtimeWindow.__TJG_TAURI_EVENT_LISTENERS__?.set(event, listeners)
              return handlerId
            }
            if (cmd === 'plugin:event|unlisten') {
              const event = typeof args?.event === 'string' ? args.event : ''
              const eventId = typeof args?.eventId === 'number' ? args.eventId : 0
              if (event && eventId) {
                unregisterListener(event, eventId)
              }
              return null
            }
            if (cmd === 'plugin:event|emit' || cmd === 'plugin:event|emit_to') {
              const event = typeof args?.event === 'string' ? args.event : ''
              if (event) {
                emitEvent(event, args?.payload)
              }
              return null
            }
            if (
              cmd.includes('register_listener') ||
              cmd.includes('registerListener') ||
              cmd.includes('remove_listener')
            ) {
              return null
            }
            // 管理员身份判定：真机由 Rust 侧 `check_admin_status` 打同一条管理 API
            // （`src-tauri/src/command/admin_command.rs::verify_admin_via_matrix`）。
            // 浏览器态没有 Rust，但 app 同源代理了 `/_synapse`，照抄同一判据即可，
            // 否则 admin 门控用例会因「invoke 返回 undefined」恒判非管理员（假红）。
            if (cmd === 'check_admin_status') {
              const userId = typeof args?.userId === 'string' ? args.userId : ''
              const accessToken = typeof args?.accessToken === 'string' ? args.accessToken : ''
              const homeserverUrl = typeof args?.homeserverUrl === 'string' ? args.homeserverUrl : ''
              if (!userId || !accessToken) {
                throw new Error('ADMIN_NOT_LOGGED_IN')
              }
              const response = await fetch(`${homeserverUrl}/_synapse/admin/v1/users/${encodeURIComponent(userId)}`, {
                headers: { Authorization: `Bearer ${accessToken}` }
              })
              if (!response.ok) {
                return { is_admin: false, user_id: userId }
              }
              const body = (await response.json()) as { admin?: boolean } | null
              return { is_admin: body?.admin === true, user_id: userId }
            }
            return undefined
          },
          transformCallback(callback: unknown) {
            const nextId = (runtimeWindow.__TJG_TAURI_CALLBACK_ID__ ?? 0) + 1
            runtimeWindow.__TJG_TAURI_CALLBACK_ID__ = nextId
            runtimeWindow.__TJG_TAURI_CALLBACKS__?.set(nextId, callback)
            return nextId
          },
          unregisterCallback,
          callbacks: runtimeWindow.__TJG_TAURI_CALLBACKS__ as Map<number, (data: unknown) => void>,
          runCallback(id: number, data: unknown) {
            const callback = runtimeWindow.__TJG_TAURI_CALLBACKS__?.get(id)
            if (typeof callback === 'function') {
              ;(callback as (data: unknown) => void)(data)
            }
          },
          convertFileSrc(filePath: string) {
            return filePath
          }
        }
      }

      // 注意：这段代码在**浏览器上下文**执行，不能引用本模块的 Node 常量
      // （`E2E_STORAGE_KEY` 之类会直接 ReferenceError，导致后面所有播种都跳过）。
      window.localStorage.setItem(e2eKeys.enabled, '1')
      window.localStorage.setItem(e2eKeys.platform, 'desktop')
      window.localStorage.removeItem(e2eKeys.mockAuth)
      window.localStorage.setItem(e2eKeys.guide, JSON.stringify({ isGuideCompleted: true }))
      window.localStorage.setItem(storageKeys.homeserver, homeserverUrl)
      window.localStorage.setItem(storageKeys.sessionHomeserver, homeserverUrl)
      if (identityServerUrl) {
        window.localStorage.setItem(storageKeys.identity, identityServerUrl)
        window.localStorage.setItem(storageKeys.sessionIdentity, identityServerUrl)
      } else {
        window.localStorage.removeItem(storageKeys.identity)
        window.localStorage.removeItem(storageKeys.sessionIdentity)
      }
    },
    {
      homeserverUrl: env.homeserverUrl,
      identityServerUrl: env.identityServerUrl,
      storageKeys: {
        homeserver: MATRIX_HOMESERVER_STORAGE_KEY,
        sessionHomeserver: MATRIX_SESSION_HOMESERVER_STORAGE_KEY,
        identity: MATRIX_IDENTITY_SERVER_STORAGE_KEY,
        sessionIdentity: MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY
      },
      e2eKeys: {
        enabled: E2E_STORAGE_KEY,
        platform: PLATFORM_STORAGE_KEY,
        mockAuth: MOCK_AUTH_STORAGE_KEY,
        guide: GUIDE_STORAGE_KEY
      }
    }
  )

  // 「设置本地解锁密码」门禁（F-10）在 App 启动与 crypto 初始化阶段都可能弹出。
  // 未配置解锁密码时安装常驻自动放行，覆盖多次弹出；单次 dismiss 只能放行第一次，
  // 第二次弹出会把启动卡死在 splash（见 12.4 matrix-live 门禁）。
  const autoSkipUnlockGate = !env.localUnlockPassword
  if (autoSkipUnlockGate) {
    await autoDismissLocalUnlockGate(page)
  } else {
    await autoUnlockLocalGateWithPassword(page, env.localUnlockPassword)
  }

  await page.goto(env.appUrl)
  await page.waitForSelector('#app', { state: 'visible' })
  // 「设置本地解锁密码」门禁（F-10）：纯浏览器没有 Tauri 密钥库时
  // `useLocalUnlockGate().ensureReady()` 会**阻断启动**（splash 停在 0%、路由不就绪），
  // 此前每个 live 用例都得自己处理，漏掉就卡死。
  //
  // 两条出路：
  // - 默认：点「稍后」放行，本次会话 crypto fail-closed，E2EE 用例不可用；
  // - `MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD`：设置解锁密码后放行，rust crypto 可正常
  //   初始化（加密房间 / 密钥请求用例必须走这条）。
  // 未配置密码时已由 autoDismissLocalUnlockGate 持续放行，此处只处理设置密码的分支。
  if (!autoSkipUnlockGate) {
    await settleLocalUnlockGate(page, env)
    await page.evaluate(() => {
      ;(window as Window & { __TJG_AUTO_UNLOCK_ENABLED__?: boolean }).__TJG_AUTO_UNLOCK_ENABLED__ = true
    })
  }
  await waitForTjgAppReady(page)
  await waitForPinia(page)
  await page.evaluate(async () => {
    const runtimeWindow = window as Window & { pinia?: unknown }

    if (runtimeWindow.pinia == null) {
      throw new Error('Pinia is not available on window. Cannot bootstrap guide store.')
    }

    const modulePath = '/src/stores/domains/settings/guide.ts'
    const { useGuideStore } = (await import(/* @vite-ignore */ modulePath)) as {
      useGuideStore: (pinia?: unknown) => { markGuideCompleted: () => void }
    }
    useGuideStore(runtimeWindow.pinia).markGuideCompleted()
    document
      .querySelectorAll('.driver-overlay, .driver-popover, .driver-popover-footer, .driver-active-element')
      .forEach((node) => node.remove())
  })
}

const waitForTjgAppReady = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => (window as Window & { __TJG_APP_READY__?: boolean }).__TJG_APP_READY__ === true,
    undefined,
    {
      timeout: 120_000
    }
  )
}

const waitForPinia = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () =>
      (window as Window & { __TJG_PINIA_READY__?: boolean; pinia?: unknown }).__TJG_PINIA_READY__ === true &&
      (window as Window & { pinia?: unknown }).pinia != null,
    undefined,
    {
      timeout: 30_000
    }
  )
}

const waitForMatrixLoggedIn = async (page: Page): Promise<void> => {
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const runtimeWindow = window as Window & { pinia?: unknown }
          const matrixStoreModulePath = '/src/stores/domains/chat/matrix.ts'
          const matrixClientServiceModulePath = '/src/services/matrix/MatrixClientService.ts'
          const sessionStateModulePath = '/src/services/matrix/matrixSessionState.ts'
          const currentUserStateModulePath = '/src/common/currentUserState.ts'
          const { useMatrixStore } = (await import(/* @vite-ignore */ matrixStoreModulePath)) as {
            useMatrixStore: (pinia?: unknown) => {
              isLoggedIn: boolean
              userId?: string | null
              accessToken?: string | null
            }
          }
          const { matrixClientService } = (await import(/* @vite-ignore */ matrixClientServiceModulePath)) as {
            matrixClientService: {
              getClient: () => {
                getUserId?: () => string | null
                getAccessToken?: () => string | null
              } | null
            }
          }
          const { getMatrixSessionSnapshot } = (await import(/* @vite-ignore */ sessionStateModulePath)) as {
            getMatrixSessionSnapshot: () => { userId: string | null; accessToken: string | null }
          }
          const { getCurrentUserInfo } = (await import(/* @vite-ignore */ currentUserStateModulePath)) as {
            getCurrentUserInfo: () => { uid?: string | null } | undefined
          }
          const matrixStore = useMatrixStore(runtimeWindow.pinia)
          const sessionSnapshot = getMatrixSessionSnapshot()
          const currentUser = getCurrentUserInfo()
          const client = matrixClientService.getClient()
          const accessToken =
            matrixStore.accessToken ?? sessionSnapshot.accessToken ?? client?.getAccessToken?.() ?? null
          const userId =
            matrixStore.userId ?? sessionSnapshot.userId ?? client?.getUserId?.() ?? currentUser?.uid ?? null
          return Boolean(
            client &&
              accessToken &&
              userId &&
              (matrixStore.isLoggedIn || Boolean(sessionSnapshot.userId) || Boolean(currentUser?.uid))
          )
        }),
      {
        timeout: 120_000,
        message: '等待 Matrix 登录状态完成'
      }
    )
    .toBe(true)
}

const loginWithPasswordApi = async (page: Page, env: MatrixLiveEnv, actor: MatrixLiveActor): Promise<void> => {
  const credentials = resolveActorCredentials(env, actor)
  await waitForTjgAppReady(page)
  await waitForPinia(page)

  const loginOptions = {
    username: credentials.username,
    password: credentials.password,
    displayName: credentials.displayName,
    homeserverUrl: env.homeserverUrl,
    identityServerUrl: env.identityServerUrl
  }

  const maxAttempts = 4

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await withPasswordLoginSlot(async () => {
        await page.evaluate(async (options: Record<string, string>) => {
          const runtimeWindow = window as Window & { pinia?: unknown }

          if (runtimeWindow.pinia == null) {
            throw new Error('Pinia is not available on window. Cannot login with password.')
          }

          const modulePath = '/src/services/matrix/auth/SessionOrchestrator.ts'
          const { sessionOrchestrator } = (await import(/* @vite-ignore */ modulePath)) as {
            sessionOrchestrator: {
              loginWithPassword: (options: Record<string, unknown>) => Promise<unknown>
            }
          }

          await sessionOrchestrator.loginWithPassword({
            username: options.username,
            password: options.password,
            homeserverUrl: options.homeserverUrl,
            identityServerUrl: options.identityServerUrl,
            deviceName: 'HuLa Playwright Matrix Live',
            account: options.username,
            displayName: options.displayName || options.username,
            client: 'PC',
            persistTokens: false,
            persistUserInfo: false,
            switchDatabase: false
          })

          const initialSyncModulePath = '/src/stores/domains/chat/initialSync.ts'
          const currentUserStateModulePath = '/src/common/currentUserState.ts'
          const { useInitialSyncStore } = (await import(/* @vite-ignore */ initialSyncModulePath)) as {
            useInitialSyncStore: (pinia?: unknown) => { markSynced: (uid: string) => void }
          }
          const { getCurrentUserInfo } = (await import(/* @vite-ignore */ currentUserStateModulePath)) as {
            getCurrentUserInfo: () => { uid?: string | null } | undefined
          }
          const currentUserId = getCurrentUserInfo()?.uid ?? ''
          if (currentUserId && runtimeWindow.pinia != null) {
            useInitialSyncStore(runtimeWindow.pinia).markSynced(currentUserId)
          }
        }, loginOptions)
      })
      return
    } catch (error) {
      if (!isRateLimitError(error) || attempt === maxAttempts) {
        throw error
      }

      const retryDelay = getRateLimitDelayMs(error, attempt)
      nextPasswordLoginAllowedAt = Date.now() + retryDelay
      await sleep(retryDelay)
    }
  }
}

const restoreWithAccessToken = async (page: Page, env: MatrixLiveEnv, actor: MatrixLiveActor): Promise<void> => {
  const credentials = resolveActorCredentials(env, actor)
  await waitForTjgAppReady(page)
  await waitForPinia(page)

  await page.evaluate(
    async (options: Record<string, string>) => {
      const runtimeWindow = window as Window & {
        pinia?: unknown
        __MATRIX_LIVE_RESTORE_STAGE__?: string
      }

      if (runtimeWindow.pinia == null) {
        throw new Error('Pinia is not available on window. Cannot restore session.')
      }

      const modulePath = '/src/services/matrix/auth/SessionOrchestrator.ts'
      const matrixStoreModulePath = '/src/stores/domains/chat/matrix.ts'
      runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'loading-session-orchestrator'
      const { sessionOrchestrator } = (await import(/* @vite-ignore */ modulePath)) as {
        sessionOrchestrator: {
          restoreWithAccessToken: (options: Record<string, unknown>) => Promise<unknown>
        }
      }
      runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'session-orchestrator-loaded'
      const { useMatrixStore } = (await import(/* @vite-ignore */ matrixStoreModulePath)) as {
        useMatrixStore: (pinia?: unknown) => {
          initialize: (options: Record<string, unknown>) => Promise<void>
          loginWithToken: (accessToken: string, userId: string, refreshToken?: string) => Promise<boolean>
        }
      }
      const matrixStore = useMatrixStore(runtimeWindow.pinia)
      const originalInitialize = matrixStore.initialize.bind(matrixStore)
      const originalLoginWithToken = matrixStore.loginWithToken.bind(matrixStore)

      matrixStore.initialize = async (config: Record<string, unknown>) => {
        runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'matrix-store.initialize:start'
        try {
          const result = await originalInitialize(config)
          runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'matrix-store.initialize:done'
          return result
        } catch (error) {
          runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = `matrix-store.initialize:error:${String(error)}`
          throw error
        }
      }

      matrixStore.loginWithToken = async (accessToken: string, userId: string, refreshToken?: string) => {
        runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'matrix-store.loginWithToken:start'
        try {
          const result = await originalLoginWithToken(accessToken, userId, refreshToken)
          runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = `matrix-store.loginWithToken:done:${String(result)}`
          return result
        } catch (error) {
          runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = `matrix-store.loginWithToken:error:${String(error)}`
          throw error
        }
      }

      window.localStorage.setItem(options.homeserverStorageKey, options.homeserverUrl)
      window.localStorage.setItem(options.sessionHomeserverStorageKey, options.homeserverUrl)
      if (options.identityServerUrl) {
        window.localStorage.setItem(options.identityStorageKey, options.identityServerUrl)
        window.localStorage.setItem(options.sessionIdentityStorageKey, options.identityServerUrl)
      } else {
        window.localStorage.removeItem(options.identityStorageKey)
        window.localStorage.removeItem(options.sessionIdentityStorageKey)
      }

      runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'session-orchestrator.restore:start'
      await Promise.race([
        sessionOrchestrator.restoreWithAccessToken({
          uid: options.userId,
          accessToken: options.accessToken,
          // Skip refresh-token bootstrap in browser Playwright runs; token refresh is not
          // required for the immediate live-session validation and can stall on real backends.
          refreshToken: undefined,
          displayName: options.displayName || options.username || options.userId,
          account: options.username || options.userId,
          client: 'PC',
          persistTokens: false,
          persistUserInfo: false,
          switchDatabase: false,
          // Bootstrap rooms and sessions immediately so SlidingSync listeners are
          // registered and the session list populates before the test proceeds.
          bootstrapAfterRestore: true
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(new Error(`restoreWithAccessToken stage timeout: ${runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__}`))
          }, 45_000)
        })
      ])
      runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ = 'session-orchestrator.restore:done'

      const initialSyncModulePath = '/src/stores/domains/chat/initialSync.ts'
      const { useInitialSyncStore } = (await import(/* @vite-ignore */ initialSyncModulePath)) as {
        useInitialSyncStore: (pinia?: unknown) => { markSynced: (uid: string) => void }
      }
      if (options.userId && runtimeWindow.pinia != null) {
        useInitialSyncStore(runtimeWindow.pinia).markSynced(options.userId)
      }
    },
    {
      username: credentials.username,
      userId: credentials.userId,
      accessToken: credentials.accessToken,
      refreshToken: credentials.refreshToken,
      displayName: credentials.displayName,
      homeserverUrl: env.homeserverUrl,
      identityServerUrl: env.identityServerUrl,
      homeserverStorageKey: MATRIX_HOMESERVER_STORAGE_KEY,
      identityStorageKey: MATRIX_IDENTITY_SERVER_STORAGE_KEY,
      sessionHomeserverStorageKey: MATRIX_SESSION_HOMESERVER_STORAGE_KEY,
      sessionIdentityStorageKey: MATRIX_SESSION_IDENTITY_SERVER_STORAGE_KEY
    }
  )
}

const loginViaUi = async (page: Page, env: MatrixLiveEnv, actor: MatrixLiveActor): Promise<void> => {
  const credentials = resolveActorCredentials(env, actor)
  const accountInput = page.locator('input').nth(0)
  const passwordInput = page.locator('input').nth(1)
  const loginButton = page.locator('button.gradient-button')

  await accountInput.fill(credentials.username)
  await passwordInput.fill(credentials.password)
  await loginButton.click()
}

export const loginToMatrixLive = async (
  page: Page,
  env: MatrixLiveEnv,
  actor: MatrixLiveActor = 'primary'
): Promise<void> => {
  if (env.authStrategy === 'restore-token') {
    await restoreWithAccessToken(page, env, actor)
  } else if (env.authStrategy === 'ui') {
    await loginViaUi(page, env, actor)
  } else {
    await loginWithPasswordApi(page, env, actor)
  }

  await waitForMatrixLoggedIn(page)
}

export const openMessageWorkspace = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    const modulePath = '/src/router/index.ts'
    const routerModule = (await import(/* @vite-ignore */ modulePath)) as {
      default: { push: (path: string) => Promise<unknown> }
    }
    await routerModule.default.push('/message')
  })

  await expect(page).toHaveURL(/\/message(?:\?.*)?$/)
  await expect(page.locator('.message-list-page')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.message-session-toolbar')).toBeVisible({ timeout: 30_000 })
}

type BrowserChatMessageBody = string | { content?: string; body?: string }

interface BrowserChatMessageItem {
  message: { id?: string; type?: unknown; body?: BrowserChatMessageBody; sendTime?: number }
  fromUser?: { uid?: string }
}

interface BrowserRoomSummary {
  roomId: string
  name?: string
}

interface BrowserSessionSummary {
  roomId: string
  name?: string
  type?: unknown
  unreadCount?: number
  highlightCount?: number
  isInvite?: boolean
}

interface BrowserStateEventLike {
  getContent?: () => Record<string, unknown>
}

interface BrowserTimelineEventLike {
  getId?: () => string
  getType?: () => string
  getContent?: () => Record<string, unknown>
  getTs?: () => number
  getSender?: () => string
}

interface BrowserTimelineLike {
  getEvents?: () => BrowserTimelineEventLike[]
}

interface BrowserRoomLike {
  roomId: string
  name?: string
  currentState?: { getStateEvents?: (type: string, stateKey: string) => BrowserStateEventLike | null }
  hasEncryptionStateEvent?: () => boolean
  isEncrypted?: () => boolean
  getPendingEvents?: () => unknown[]
  getLiveTimeline?: () => BrowserTimelineLike | null
}

interface BrowserMatrixClientLike {
  getRoom?: (id: string) => BrowserRoomLike | null
  getRooms?: () => BrowserRoomLike[]
  getCrypto?: () => unknown
  getUserId?: () => string | null
  getDeviceId?: () => string | null
  initRustCrypto?: () => Promise<unknown>
  isCryptoEnabled?: () => boolean
}

interface BrowserMatrixClientServiceLike {
  getClient: () => BrowserMatrixClientLike | null
  getRustCryptoDebugState: () => Record<string, unknown>
  getEventDecryptedDebugState: () => Record<string, unknown>
}

interface BrowserMatrixStoreLike {
  isLoggedIn?: boolean
  userId?: string
  deviceId?: string | null
  accessToken?: string
  connectionState?: unknown
  syncState?: unknown
  lastError?: unknown
}

interface BrowserRoomStoreLike {
  roomList: BrowserRoomSummary[]
}

interface BrowserSessionStoreLike {
  sessionList: BrowserSessionSummary[]
}

interface BrowserGlobalStoreLike {
  currentSessionRoomId?: string | null
}

interface BrowserChatStoreLike {
  chatMessageListByRoomId: (roomId: string) => BrowserChatMessageItem[]
}

export const collectMatrixLiveSessionDebugSnapshot = async (
  page: Page,
  requestedRoomId?: string
): Promise<Record<string, unknown>> => {
  return page.evaluate(
    async ({ targetRoomId: requestedRoomId }) => {
      const runtimeWindow = window as Window & { pinia?: unknown; __MATRIX_LIVE_RESTORE_STAGE__?: string }
      const importBrowserModule = <T>(modulePath: string): Promise<T> =>
        import(/* @vite-ignore */ modulePath) as Promise<T>
      const [
        { useMatrixStore },
        { useRoomStore },
        { useSessionStore },
        { useGlobalStore },
        { useChatStore },
        { matrixClientService },
        { getMatrixSessionSnapshot },
        { getCurrentUserInfo },
        { resolveMatrixRuntimeEndpointConfig, resolveMatrixSessionEndpointConfig },
        { errorTracker }
      ] = await Promise.all([
        importBrowserModule<{ useMatrixStore: (pinia?: unknown) => BrowserMatrixStoreLike }>(
          '/src/stores/domains/chat/matrix.ts'
        ),
        importBrowserModule<{ useRoomStore: (pinia?: unknown) => BrowserRoomStoreLike }>(
          '/src/stores/domains/chat/room/index.ts'
        ),
        importBrowserModule<{ useSessionStore: (pinia?: unknown) => BrowserSessionStoreLike }>(
          '/src/stores/domains/chat/chat/session.ts'
        ),
        importBrowserModule<{ useGlobalStore: (pinia?: unknown) => BrowserGlobalStoreLike }>(
          '/src/stores/domains/widget/global.ts'
        ),
        importBrowserModule<{ useChatStore: (pinia?: unknown) => BrowserChatStoreLike }>(
          '/src/stores/domains/chat/chat/index.ts'
        ),
        importBrowserModule<{ matrixClientService: BrowserMatrixClientServiceLike }>(
          '/src/services/matrix/MatrixClientService.ts'
        ),
        importBrowserModule<{ getMatrixSessionSnapshot: () => unknown }>('/src/services/matrix/matrixSessionState.ts'),
        importBrowserModule<{ getCurrentUserInfo: () => unknown }>('/src/common/currentUserState.ts'),
        importBrowserModule<{
          resolveMatrixRuntimeEndpointConfig: () => unknown
          resolveMatrixSessionEndpointConfig: () => unknown
        }>('/src/services/backend/config.ts'),
        importBrowserModule<{
          errorTracker: {
            getTopErrors: (limit: number) => Array<{
              type: string
              message: string
              context?: Record<string, unknown>
            }>
          }
        }>('/src/utils/ErrorTracker.ts')
      ])

      const matrixStore = useMatrixStore(runtimeWindow.pinia)
      const roomStore = useRoomStore(runtimeWindow.pinia)
      const sessionStore = useSessionStore(runtimeWindow.pinia)
      const globalStore = useGlobalStore(runtimeWindow.pinia)
      const chatStore = useChatStore(runtimeWindow.pinia)
      const client = matrixClientService.getClient()
      const crypto = client?.getCrypto?.() ?? null
      const activeRoomId = requestedRoomId || globalStore.currentSessionRoomId || null
      const activeRoom = activeRoomId ? (client?.getRoom?.(activeRoomId) ?? null) : null
      const encryptionStateEvent = activeRoom?.currentState?.getStateEvents?.('m.room.encryption', '') ?? null
      const chatMessages = activeRoomId ? chatStore.chatMessageListByRoomId(activeRoomId) : []
      const roomTimelineEvents = activeRoom?.getLiveTimeline?.()?.getEvents?.() ?? []

      return {
        route: `${window.location.pathname}${window.location.search}`,
        stage: runtimeWindow.__MATRIX_LIVE_RESTORE_STAGE__ ?? null,
        browser: {
          origin: window.location.origin,
          indexedDBAvailable: typeof globalThis.indexedDB !== 'undefined',
          cryptoSubtleAvailable: typeof globalThis.crypto?.subtle !== 'undefined'
        },
        matrix: {
          isLoggedIn: matrixStore.isLoggedIn,
          userId: matrixStore.userId,
          deviceId: matrixStore.deviceId ?? null,
          accessTokenPresent: !!matrixStore.accessToken,
          connectionState: matrixStore.connectionState,
          syncState: matrixStore.syncState,
          lastError: matrixStore.lastError,
          clientReady: Boolean(client),
          clientUserId: client?.getUserId?.() ?? null,
          clientDeviceId: client?.getDeviceId?.() ?? null,
          hasInitRustCrypto: typeof client?.initRustCrypto === 'function',
          isCryptoEnabled: typeof client?.isCryptoEnabled === 'function' ? client.isCryptoEnabled() : null,
          cryptoAvailable: Boolean(crypto),
          cryptoBackendType:
            crypto && typeof crypto === 'object'
              ? ((crypto as { constructor?: { name?: string } }).constructor?.name ?? 'object')
              : crypto === null
                ? null
                : typeof crypto,
          rustCryptoDebug: matrixClientService.getRustCryptoDebugState(),
          eventDecryptedDebug: matrixClientService.getEventDecryptedDebugState()
        },
        sessionSnapshot: getMatrixSessionSnapshot(),
        currentUser: getCurrentUserInfo(),
        global: {
          currentSessionRoomId: globalStore.currentSessionRoomId ?? null
        },
        endpoints: {
          runtime: resolveMatrixRuntimeEndpointConfig(),
          session: resolveMatrixSessionEndpointConfig(),
          storedHomeserverUrl: window.localStorage.getItem('tjg-homeserver-url'),
          storedSessionHomeserverUrl: window.localStorage.getItem('tjg-session-homeserver-url')
        },
        rooms: {
          count: roomStore.roomList.length,
          sample: roomStore.roomList.slice(0, 5).map((room: { roomId: string; name?: string }) => ({
            roomId: room.roomId,
            name: room.name ?? ''
          }))
        },
        sessions: {
          count: sessionStore.sessionList.length,
          sample: sessionStore.sessionList
            .slice(0, 5)
            .map(
              (session: {
                roomId: string
                name?: string
                type?: unknown
                unreadCount?: number
                highlightCount?: number
                isInvite?: boolean
              }) => ({
                roomId: session.roomId,
                name: session.name ?? '',
                type: session.type ?? null,
                unreadCount: session.unreadCount ?? 0,
                highlightCount: session.highlightCount ?? 0,
                isInvite: Boolean(session.isInvite)
              })
            )
        },
        targetRoom: {
          requestedRoomId: requestedRoomId ?? null,
          activeRoomId,
          found: Boolean(activeRoom),
          name: activeRoom?.name ?? null,
          hasEncryptionStateEvent: activeRoom?.hasEncryptionStateEvent?.() ?? false,
          isEncrypted: activeRoom?.isEncrypted?.() ?? false,
          encryptionEventContent: encryptionStateEvent?.getContent?.() ?? null,
          pendingEventCount: activeRoom?.getPendingEvents?.().length ?? null,
          timelineEventCount: roomTimelineEvents.length,
          timelineSample: roomTimelineEvents
            .slice(-5)
            .map(
              (event: {
                getId?: () => string
                getType?: () => string
                getContent?: () => Record<string, unknown>
                getTs?: () => number
                getSender?: () => string
              }) => ({
                eventId: event.getId?.() ?? null,
                type: event.getType?.() ?? null,
                sender: event.getSender?.() ?? null,
                timestamp: event.getTs?.() ?? null,
                content: event.getContent?.() ?? null
              })
            )
        },
        chatMessages: {
          count: chatMessages.length,
          sample: chatMessages
            .slice(-5)
            .map(
              (item: {
                message: { id?: string; type?: unknown; body?: unknown; sendTime?: number }
                fromUser?: { uid?: string }
              }) => ({
                eventId: item.message.id ?? null,
                sender: item.fromUser?.uid ?? null,
                type: item.message.type ?? null,
                sendTime: item.message.sendTime ?? null,
                body: item.message.body ?? null
              })
            )
        },
        runtimeErrors: errorTracker.getTopErrors(5).map((error) => ({
          type: error.type,
          message: error.message,
          context: error.context ?? {}
        })),
        dom: {
          sessionItems: document.querySelectorAll('[role="list"] [role="listitem"]').length,
          bodyText: document.body.innerText.slice(0, 800)
        }
      }
    },
    { targetRoomId: requestedRoomId }
  )
}

export const waitForLiveSessions = async (page: Page): Promise<void> => {
  try {
    await expect
      .poll(() => page.locator('[role="list"] [role="listitem"]').count(), {
        timeout: 120_000,
        message: '等待消息会话列表加载'
      })
      .toBeGreaterThan(0)
  } catch (error) {
    const snapshot = await collectMatrixLiveSessionDebugSnapshot(page)
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${message}\nmatrix-live snapshot: ${JSON.stringify(snapshot)}`)
  }
}

const resolveMatrixLiveRoomCandidates = async (
  page: Page,
  roomId?: string,
  roomName?: string
): Promise<{
  currentSessionRoomId: string | null
  requestedRoom: {
    clientHasRoom: boolean
    sessionHasRoom: boolean
    roomStoreHasRoom: boolean
  } | null
  roomNameMatches: string[]
}> => {
  return page.evaluate(
    async ({
      targetRoomId,
      targetRoomName
    }: {
      targetRoomId?: string | undefined
      targetRoomName?: string | undefined
    }) => {
      const runtimeWindow = window as Window & { pinia?: unknown }
      const importBrowserModule = <T>(modulePath: string): Promise<T> =>
        import(/* @vite-ignore */ modulePath) as Promise<T>
      const [{ useRoomStore }, { useSessionStore }, { useGlobalStore }, { matrixClientService }] = await Promise.all([
        importBrowserModule<{ useRoomStore: (pinia?: unknown) => BrowserRoomStoreLike }>(
          '/src/stores/domains/chat/room/index.ts'
        ),
        importBrowserModule<{ useSessionStore: (pinia?: unknown) => BrowserSessionStoreLike }>(
          '/src/stores/domains/chat/chat/session.ts'
        ),
        importBrowserModule<{ useGlobalStore: (pinia?: unknown) => BrowserGlobalStoreLike }>(
          '/src/stores/domains/widget/global.ts'
        ),
        importBrowserModule<{ matrixClientService: BrowserMatrixClientServiceLike }>(
          '/src/services/matrix/MatrixClientService.ts'
        )
      ])

      const roomStore = useRoomStore(runtimeWindow.pinia)
      const sessionStore = useSessionStore(runtimeWindow.pinia)
      const globalStore = useGlobalStore(runtimeWindow.pinia)
      const client = matrixClientService.getClient()
      const currentSessionRoomId = globalStore.currentSessionRoomId || null

      const requestedRoom = targetRoomId
        ? {
            clientHasRoom: Boolean(client?.getRoom?.(targetRoomId)),
            sessionHasRoom: sessionStore.sessionList.some(
              (session: { roomId: string }) => session.roomId === targetRoomId
            ),
            roomStoreHasRoom: roomStore.roomList.some((room: { roomId: string }) => room.roomId === targetRoomId)
          }
        : null

      const roomNameMatches = targetRoomName
        ? (Array.from(
            new Set([
              ...sessionStore.sessionList
                .filter((session: { roomId: string; name?: string }) => session.name === targetRoomName)
                .map((session: { roomId: string }) => session.roomId),
              ...roomStore.roomList
                .filter((room: { roomId: string; name?: string }) => room.name === targetRoomName)
                .map((room: { roomId: string }) => room.roomId),
              ...(client?.getRooms?.() ?? [])
                .filter((room: { roomId: string; name?: string }) => room.name === targetRoomName)
                .map((room: { roomId: string }) => room.roomId)
            ])
          ) as string[])
        : []

      return {
        currentSessionRoomId,
        requestedRoom,
        roomNameMatches
      }
    },
    { targetRoomId: roomId, targetRoomName: roomName }
  )
}

export const getCurrentSessionRoomId = async (page: Page): Promise<string> => {
  return page.evaluate(async () => {
    const runtimeWindow = window as Window & { pinia?: unknown }
    const modulePath = '/src/stores/domains/widget/global.ts'
    const { useGlobalStore } = (await import(/* @vite-ignore */ modulePath)) as {
      useGlobalStore: (pinia?: unknown) => { currentSessionRoomId: string }
    }
    return useGlobalStore(runtimeWindow.pinia).currentSessionRoomId
  })
}

const selectRoomById = async (page: Page, targetRoomId: string): Promise<void> => {
  await page.evaluate(async (roomId: string) => {
    const runtimeWindow = window as Window & { pinia?: unknown }
    const modulePath = '/src/stores/domains/widget/global.ts'
    const { useGlobalStore } = (await import(/* @vite-ignore */ modulePath)) as {
      useGlobalStore: (pinia?: unknown) => { updateCurrentSessionRoomId: (roomId: string) => void }
    }
    useGlobalStore(runtimeWindow.pinia).updateCurrentSessionRoomId(roomId)

    // Also push the route to /message/:roomId so the chat view renders.
    // The message workspace's watch on currentSessionInfo has a guard that skips
    // onMsgClick when newVal.roomId === globalStore.currentSessionRoomId, which is
    // always true when we set the room ID programmatically. So we must navigate
    // the route ourselves, just like onMsgClick does.
    const routerPath = '/src/router/index.ts'
    const routerModule = (await import(/* @vite-ignore */ routerPath)) as {
      default: { push: (to: { name: string; params: { roomId: string } }) => Promise<unknown> }
    }
    try {
      await routerModule.default.push({ name: 'message', params: { roomId } })
    } catch (e) {
      console.error('[selectRoomById] router.push failed:', e)
    }
  }, targetRoomId)
}

/**
 * 解析 live 目标房间 roomId。
 * - 配置了 MATRIX_LIVE_ROOM_ID 且在当前账号会话中可见：直接采用；
 * - 仅配置 MATRIX_LIVE_ROOM_NAME：按名称在客户端 / 会话 / 房间列表中精确匹配；
 * - 任一配置均未命中时抛出带配置值的明确错误，不再静默回落任意房间。
 */
export const resolveConfiguredRoomId = async (page: Page, env: MatrixLiveEnv): Promise<string> => {
  const roomSkipReason = getMatrixLiveRoomSkipReason(env)
  if (roomSkipReason) {
    throw new Error(roomSkipReason)
  }

  const candidates = await resolveMatrixLiveRoomCandidates(page, env.roomId, env.roomName)
  const requestedRoomExists = Boolean(
    candidates.requestedRoom &&
      (candidates.requestedRoom.clientHasRoom ||
        candidates.requestedRoom.sessionHasRoom ||
        candidates.requestedRoom.roomStoreHasRoom)
  )

  if (env.roomId && requestedRoomExists) {
    return env.roomId
  }

  if (env.roomId) {
    if (env.roomName) {
      const fallbackRoomId = candidates.roomNameMatches[0]
      if (fallbackRoomId) {
        return fallbackRoomId
      }
    }
    throw new Error(`已配置 MATRIX_LIVE_ROOM_ID=${env.roomId}，但当前账号的客户端 / 会话 / 房间列表中均未找到该房间`)
  }

  const nameRoomId = candidates.roomNameMatches[0]
  if (nameRoomId) {
    return nameRoomId
  }

  throw new Error(
    `已配置 MATRIX_LIVE_ROOM_NAME=${env.roomName}，但当前账号的客户端 / 会话 / 房间列表中未匹配到同名房间`
  )
}

export const openConfiguredRoom = async (page: Page, env: MatrixLiveEnv): Promise<string> => {
  const targetRoomId = await resolveConfiguredRoomId(page, env)

  // Always use selectRoomById — the data-test selector contains the room ID
  // which has special characters (!, :) that can cause click failures.
  // selectRoomById sets the store + pushes the route, which reliably
  // triggers the chat view to render.
  await selectRoomById(page, targetRoomId)

  await expect
    .poll(() => getCurrentSessionRoomId(page), {
      timeout: 120_000,
      message: env.roomId ? '等待前端按 roomId 完成会话切换' : '等待前端按 roomName 匹配到实际 roomId 并完成会话切换'
    })
    .toBe(targetRoomId)

  // Debug: verify the route includes roomId
  const currentUrl = page.url()
  if (!currentUrl.includes(targetRoomId)) {
    console.warn(
      `[openConfiguredRoom] URL does not contain roomId after selectRoomById. URL: ${currentUrl}, expected roomId: ${targetRoomId}`
    )
  }

  return targetRoomId
}

export const sendTextMessageToRoom = async (page: Page, roomId: string, text: string): Promise<string> => {
  try {
    const result = await page.evaluate(
      async ({ targetRoomId, body }: { targetRoomId: string; body: string }) => {
        try {
          const modulePath = '/src/services/matrix/MatrixEventService.ts'
          const { matrixEventService } = (await import(/* @vite-ignore */ modulePath)) as {
            matrixEventService: {
              sendTextMessage: (roomId: string, body: string) => Promise<string>
            }
          }
          const eventId = await matrixEventService.sendTextMessage(targetRoomId, body)
          return { ok: true as const, eventId }
        } catch (error) {
          const plainError =
            error instanceof Error
              ? {
                  name: error.name,
                  message: error.message,
                  stack: error.stack ?? null
                }
              : {
                  name: 'NonError',
                  message: String(error),
                  stack: null
                }
          return { ok: false as const, error: plainError }
        }
      },
      { targetRoomId: roomId, body: text }
    )
    if (!result.ok) {
      throw new Error(`${result.error.name}: ${result.error.message}`)
    }
    return result.eventId
  } catch (error) {
    const snapshot = await collectMatrixLiveSessionDebugSnapshot(page, roomId)
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${message}\nmatrix-live snapshot: ${JSON.stringify(snapshot)}`)
  }
}

export const roomContainsMessage = async (page: Page, roomId: string, text: string): Promise<boolean> => {
  return page.evaluate(
    async ({ targetRoomId, expectedText }: { targetRoomId: string; expectedText: string }) => {
      const runtimeWindow = window as Window & { pinia?: unknown }
      const modulePath = '/src/stores/domains/chat/chat/index.ts'
      const { useChatStore } = (await import(/* @vite-ignore */ modulePath)) as {
        useChatStore: (pinia?: unknown) => {
          chatMessageListByRoomId: (roomId: string) => Array<{
            message: {
              body:
                | string
                | {
                    content?: string
                    body?: string
                  }
            }
          }>
        }
      }
      const chatStore = useChatStore(runtimeWindow.pinia)

      return chatStore
        .chatMessageListByRoomId(targetRoomId)
        .some((item: { message: { body: string | { content?: string; body?: string } } }) => {
          const body = item.message.body
          if (typeof body === 'string') {
            return body.includes(expectedText)
          }
          if (body && typeof body === 'object') {
            const candidate =
              typeof body.content === 'string' ? body.content : typeof body.body === 'string' ? body.body : ''
            return candidate.includes(expectedText)
          }
          return false
        })
    },
    { targetRoomId: roomId, expectedText: text }
  )
}

export const resolveLiveTimelineTextCandidate = async (
  page: Page,
  roomId: string,
  preferredText?: string
): Promise<string | null> => {
  return page.evaluate(
    async ({ targetRoomId, configuredText }: { targetRoomId: string; configuredText?: string | undefined }) => {
      const runtimeWindow = window as Window & { pinia?: unknown }
      const importBrowserModule = <T>(modulePath: string): Promise<T> =>
        import(/* @vite-ignore */ modulePath) as Promise<T>
      const [{ useChatStore }, { matrixClientService }] = await Promise.all([
        importBrowserModule<{ useChatStore: (pinia?: unknown) => BrowserChatStoreLike }>(
          '/src/stores/domains/chat/chat/index.ts'
        ),
        importBrowserModule<{ matrixClientService: BrowserMatrixClientServiceLike }>(
          '/src/services/matrix/MatrixClientService.ts'
        )
      ])

      const chatStore = useChatStore(runtimeWindow.pinia)
      const client = matrixClientService.getClient()
      const room = client?.getRoom?.(targetRoomId)
      const chatMessages = chatStore.chatMessageListByRoomId(targetRoomId) ?? []
      const timelineEvents = room?.getLiveTimeline?.()?.getEvents?.() ?? []

      const normalizeText = (value: unknown): string => {
        if (typeof value === 'string') {
          return value.trim()
        }
        return ''
      }
      const isUsableText = (value: string): boolean => {
        return Boolean(value) && !value.includes('Unable to decrypt')
      }

      if (configuredText) {
        const normalizedConfiguredText = normalizeText(configuredText)
        const configuredExistsInChat = chatMessages.some(
          (item: { message: { body?: string | { content?: string; body?: string } } }) => {
            const body = item.message.body
            const candidate =
              typeof body === 'string'
                ? body
                : typeof body?.content === 'string'
                  ? body.content
                  : typeof body?.body === 'string'
                    ? body.body
                    : ''
            return candidate.includes(normalizedConfiguredText)
          }
        )
        if (configuredExistsInChat) {
          return normalizedConfiguredText
        }
      }

      const timelineCandidate = [...timelineEvents]
        .reverse()
        .map((event: { getType?: () => string; getContent?: () => Record<string, unknown> }) => {
          const content = event.getContent?.() ?? {}
          if (event.getType?.() !== 'm.room.message') {
            return ''
          }
          return normalizeText(content.body)
        })
        .find(isUsableText)

      if (timelineCandidate) {
        return timelineCandidate
      }

      const chatCandidate = [...chatMessages]
        .reverse()
        .map((item: { message: { body?: string | { content?: string; body?: string } } }) => {
          const body = item.message.body
          return normalizeText(
            typeof body === 'string'
              ? body
              : typeof body?.content === 'string'
                ? body.content
                : typeof body?.body === 'string'
                  ? body.body
                  : ''
          )
        })
        .find(isUsableText)

      return chatCandidate ?? null
    },
    { targetRoomId: roomId, configuredText: preferredText }
  )
}

export const createLiveProbeMessage = (env: MatrixLiveEnv): string => {
  return `${env.messagePrefix} ${new Date().toISOString()}`
}
