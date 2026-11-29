/**
 * 登出进行中标记（模块级单例，作用域 = 当前 webview）。
 *
 * 登出顺序是「先清本地 token → 调 /logout → 桌面端最后 stopClient」，
 * 窗口期内旧 client 的在途请求会用已失效 token 换回 401 `M_UNKNOWN_TOKEN`，
 * `runtimeFetch` 随即广播 `SESSION_AUTH_INVALID`。若不抑制，home 窗口会把
 * 用户主动登出误判为「会话被吊销 / 异地登录」，再走一次
 * `handleRemoteLoginExpired`（写 remoteLogin 载荷 + 二次 logout），
 * 登录页因此弹出「异地登录提醒」。
 *
 * 该标记只在 home 窗口的模块实例内生效 —— 401 广播的消费方就在 home，足够。
 * 跨窗口（登录 / 模态）不需要共享：它们不消费该广播。
 */
let logoutInFlight = false

/**
 * 标记登出流程进入「进行中」状态。
 *
 * 由 `SessionLogoutService.logoutCurrentSession` 在清理会话前调用；
 * 期间 `useWsEventHandler` 会忽略 `SESSION_AUTH_INVALID` 广播，避免主动登出
 * 被误判为会话被吊销。
 */
export function beginSessionLogout(): void {
  logoutInFlight = true
}

/**
 * 清除「登出进行中」状态。
 *
 * 由 `SessionLogoutService.logoutCurrentSession` 的 `finally` 调用，
 * 保证登出成功或抛错后标记都复位，不残留抑制。
 */
export function endSessionLogout(): void {
  logoutInFlight = false
}

/**
 * 查询当前是否处于登出进行中。
 *
 * `useWsEventHandler` 在处理 `SESSION_AUTH_INVALID` 前读取该值：为 true 时
 * 忽略广播，防止把主动登出的在途 401 当成异地登录提醒。
 */
export function isSessionLogoutInFlight(): boolean {
  return logoutInFlight
}
