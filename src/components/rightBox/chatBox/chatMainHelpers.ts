/** 处理聊天区域点击事件，用于清除回复样式和气泡激活状态 */
export const clearReplyOnChatAreaClick = (event: Event, clearActiveReply: () => void): void => {
  const target = event.target as Element

  // 检查点击目标是否为回复相关元素
  const isReplyElement =
    target.closest('.reply-bubble') || target.matches('.active-reply') || target.closest('.active-reply')

  // 如果点击的不是回复相关元素，清除activeReply样式
  if (!isReplyElement) {
    clearActiveReply()
  }
}
