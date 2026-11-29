import { MarkEnum } from '@/enums'

export interface QuickReactionEmoji {
  /** 用于 active 判定的枚举值 */
  value: MarkEnum
  /** Matrix reaction 协议标识（历史沿用的中文回执 key，勿修改） */
  key: string
  /** 展示用本地化文案 */
  title: string
  /** 展示用 Unicode 表情字形（直接交给系统 emoji 字体渲染，避免依赖图片资源） */
  emoji: string
}

export const createQuickReactionEmojis = (t: (key: string) => string): QuickReactionEmoji[] => [
  { value: MarkEnum.LIKE, key: '点赞', title: t('chat.reaction.like'), emoji: '👍' },
  { value: MarkEnum.HEART, key: '爱心', title: t('chat.reaction.heart'), emoji: '❤️' },
  { value: MarkEnum.LOL, key: '笑哭', title: t('chat.reaction.lol'), emoji: '😂' },
  { value: MarkEnum.ANGRY, key: '愤怒', title: t('chat.reaction.angry'), emoji: '😡' },
  { value: MarkEnum.ROCKET, key: '火箭', title: t('chat.reaction.rocket'), emoji: '🚀' },
  { value: MarkEnum.FLOWER, key: '鲜花', title: t('chat.reaction.flower'), emoji: '💐' }
]
