export interface EmojiMenuItem {
  url: string
  value: number
  title: string
}

/**
 * 消息菜单表情 value -> Unicode 字形。
 * Matrix reaction 的 key 应发送可跨端识别的字形，不再发送旧版数字枚举（否则对方显示字面 "1"）；
 * 同时用于渲染历史遗留下的数字 key 反应。
 */
export const EMOJI_MENU_GLYPHS: Record<number, string> = {
  1: '👍',
  2: '😕',
  3: '❤️‍🔥',
  4: '😡',
  5: '🎉',
  6: '🚀',
  7: '😂',
  8: '👏',
  9: '🌹',
  10: '💣',
  11: '🤯',
  12: '✌️',
  13: '🔦',
  14: '🧧'
}

/** 把消息菜单表情 value 归一化为 reaction key（未命中时回退原字符串） */
export const resolveEmojiReactionKey = (value: number | string): string => {
  const num = Number(value)
  if (Number.isFinite(num) && EMOJI_MENU_GLYPHS[num]) {
    return EMOJI_MENU_GLYPHS[num]
  }
  return String(value)
}

export const createEmojiList = (t: (key: string) => string): EmojiMenuItem[] => [
  {
    url: '/msgAction/like.png',
    value: 1,
    title: t('home.chat_reaction.like')
  },
  {
    url: '/msgAction/slightly-frowning-face.png',
    value: 2,
    title: t('home.chat_reaction.unsatisfied')
  },
  {
    url: '/msgAction/heart-on-fire.png',
    value: 3,
    title: t('home.chat_reaction.heart')
  },
  {
    url: '/msgAction/enraged-face.png',
    value: 4,
    title: t('home.chat_reaction.angry')
  },
  {
    url: '/emoji/party-popper.webp',
    value: 5,
    title: t('home.chat_reaction.party')
  },
  {
    url: '/emoji/rocket.webp',
    value: 6,
    title: t('home.chat_reaction.rocket')
  },
  {
    url: '/msgAction/face-with-tears-of-joy.png',
    value: 7,
    title: t('home.chat_reaction.lol')
  },
  {
    url: '/msgAction/clapping.png',
    value: 8,
    title: t('home.chat_reaction.clap')
  },
  {
    url: '/msgAction/rose.png',
    value: 9,
    title: t('home.chat_reaction.flower')
  },
  {
    url: '/msgAction/bomb.png',
    value: 10,
    title: t('home.chat_reaction.bomb')
  },
  {
    url: '/msgAction/exploding-head.png',
    value: 11,
    title: t('home.chat_reaction.question')
  },
  {
    url: '/msgAction/victory-hand.png',
    value: 12,
    title: t('home.chat_reaction.victory')
  },
  {
    url: '/msgAction/flashlight.png',
    value: 13,
    title: t('home.chat_reaction.light')
  },
  {
    url: '/msgAction/pocket-money.png',
    value: 14,
    title: t('home.chat_reaction.red_envelope')
  }
]
