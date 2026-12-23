/**
 * 移动端上次停留会话的记忆（K-70）。
 *
 * 冷启动时 WebView 总是重新加载入口并落到登录页，登录页只能按持久化记录恢复到上次
 * 所在的聊天页；用户主动返回消息列表时清除，避免冷启动被拉回旧会话。
 */
const LAST_CHAT_ROOM_KEY = 'tjg-mobile-last-chat-room'

export function rememberMobileLastChatRoom(roomId: string): void {
  const value = roomId.trim()
  if (!value) {
    clearMobileLastChatRoom()
    return
  }
  try {
    localStorage.setItem(LAST_CHAT_ROOM_KEY, value)
  } catch {
    // localStorage 不可用时放弃记忆，不影响正常进入会话
  }
}

export function getMobileLastChatRoom(): string {
  try {
    return localStorage.getItem(LAST_CHAT_ROOM_KEY)?.trim() || ''
  } catch {
    return ''
  }
}

export function clearMobileLastChatRoom(): void {
  try {
    localStorage.removeItem(LAST_CHAT_ROOM_KEY)
  } catch {
    // localStorage 不可用时无需清理
  }
}
