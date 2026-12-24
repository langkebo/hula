import type { I18nParams } from '@/services/matrix/BaseMatrixService'
import {
  type NotificationDecisionPreferences,
  type NotificationMessageInput,
  shouldNotify
} from './notificationDecision'
import {
  loadNotificationDisplayPreferences,
  materializeNotificationContent,
  type NotificationDisplayPreferences
} from './notificationDisplayPreferences'

/**
 * 通知展示文案的取词函数：由服务注入 `t`，纯函数模块不直接依赖 i18n 单例。
 */
type NotificationTranslator = (key: string, params?: I18nParams) => string

/**
 * 消息到达时的统一通知决策门：汇总细粒度事件开关、关键词展示偏好与勿扰状态后委托纯函数。
 *
 * 自己发送的消息由调用方先排除（发送路径还持有 userStore 身份）。
 *
 * @param input 消息的提及 / 线程 / 正文三元组
 * @param events 服务的 `config.events` 细粒度事件开关
 * @param dndActive 当前是否处于勿扰窗口
 * @param background 应用当前是否处于后台（后台时非提及消息也提醒）
 */
export function shouldNotifyMessage(
  input: NotificationMessageInput,
  events: Record<string, boolean> | undefined,
  dndActive: boolean,
  background = false
): boolean {
  const preferences = loadNotificationDisplayPreferences()
  const decisionPreferences: NotificationDecisionPreferences = {
    events,
    keywordNotifications: preferences.keywordNotifications,
    keywords: preferences.keywords,
    dndActive,
    background
  }
  return shouldNotify(input, decisionPreferences)
}

/**
 * 供消息到达时决定通知标题与正文，`messageMutations` 的桌面通知路径消费此处结果。
 *
 * 合并两处偏好：账号级 `showMessageContent` 先并入本地展示偏好，
 * 再由优先级裁定（high 可突破账号级开关，low 强制折叠）。
 *
 * **标题始终保持调用点传入的干净值**（发送者名或 `message.notify.new_messages`）：
 * 系统通知标题不应塞入 `[•]` / `[*]` 这类非 i18n 符号，否则会污染系统通知中心的排版
 * 与无障碍朗读。折叠 / 关键词命中的可见信号改由正文承载
 * （`message.notify.folded` / `message.notify.keyword_hit`），既保留「偏好不静默失效」
 * 的承诺，又不污染标题。
 *
 * @param title 调用点传入的干净标题
 * @param body 正文
 * @param contentSummaryEnabled 账号级「显示消息内容」开关
 * @param t i18n 取词函数（折叠 / 关键词命中信号）
 * @param options 展示附加约束（`encrypted=true` 表示加密消息：通知正文强制折叠，不输出明文；
 *   `mention=true` 在正文前加「@我」标记以区分普通消息与提及，不泄漏正文）
 */
export function renderNotificationDisplay(
  title: string,
  body: string,
  contentSummaryEnabled: boolean,
  t: NotificationTranslator,
  options?: { encrypted?: boolean; mention?: boolean }
): { title: string; body: string } {
  // 系统通知正文兜底非空（D-02）：空 android.text 在通知栏只显示发送者，用户看不到任何摘要
  const finalizeBody = (text: string): string => {
    const base = text.trim() ? text : t('message.notify.new_message')
    return options?.mention ? `${t('message.message_list.mention_tag')} ${base}` : base
  }

  // 加密消息本地解密后的明文只用于界面渲染，不得进入系统通知（否则锁屏/通知中心泄密）。
  // 无条件折叠优先级高于 contentSummary / keywordHighlight 等展示偏好。
  if (options?.encrypted) {
    return { title, body: finalizeBody(t('message.notify.folded')) }
  }

  const preferences: NotificationDisplayPreferences = loadNotificationDisplayPreferences()
  const decision = materializeNotificationContent(
    { title, body },
    { ...preferences, contentSummary: preferences.contentSummary && contentSummaryEnabled }
  )

  if (!decision.contentVisible) {
    return { title, body: finalizeBody(t('message.notify.folded')) }
  }

  if (decision.highlighted) {
    return { title, body: finalizeBody(t('message.notify.keyword_hit', { body: decision.body })) }
  }

  return { title, body: finalizeBody(decision.body) }
}
