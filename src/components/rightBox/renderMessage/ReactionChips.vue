<template>
  <div v-if="reactions.length" class="reaction-chips" :class="{ 'justify-end': isMe }">
    <button
      v-for="reaction in reactions"
      :key="reaction.key"
      type="button"
      class="reaction-chip"
      :class="{ mine: reaction.me }"
      :disabled="loading"
      :aria-label="`${emojiGlyph(reaction.key) ?? reaction.key} ${reaction.count}`"
      @click.stop="handleToggle(reaction.key)">
      <span v-if="emojiGlyph(reaction.key)" class="chip-emoji">{{ emojiGlyph(reaction.key) }}</span>
      <span v-else class="chip-text">{{ reaction.key }}</span>
      <span class="chip-count">{{ reaction.count }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue'
import { resolveEmojiReactionKey } from '@/composables/chat/emojiMenuData'
import { useMitt } from '@/composables/common/useMitt'
import { useReactionFlow } from '@/composables/messaging/useReactionFlow'
import { MittEnum } from '@/enums'
import { matrixReactionService } from '@/services/matrix/messaging/MatrixReactionService'
import { createQuickReactionEmojis } from './quickReactionEmojis'

const props = defineProps<{
  roomId: string
  eventId: string
  isMe?: boolean
}>()

const { reactions, loading, getReactions, hydrateReactions, toggleReaction } = useReactionFlow({
  roomId: () => props.roomId,
  eventId: () => props.eventId
})

// 首屏同步读本地关系聚合：必须在首次渲染前填充，否则虚拟滚动测量行高时
// 拿不到 chip 高度（size-dependencies 里没有反应状态），chip 出现后行高不重算，
// 会被下一条消息行覆盖。这里刻意不用 onMounted。
// 只读本地聚合，避免为每条消息发一次 /relations 请求。
reactions.value = matrixReactionService.getReactionsForEvent(props.roomId, props.eventId)

const emojiMap = new Map(createQuickReactionEmojis((key) => key).map((item) => [item.key, item.emoji]))

/** 语义 key（早期跨端写法）到字形的兜底映射 */
const SEMANTIC_REACTION_GLYPHS: Record<string, string> = {
  like: '👍',
  love: '❤️',
  laugh: '😂',
  wow: '😮',
  sad: '😢',
  angry: '😡'
}

const emojiGlyph = (key: string): string | undefined => {
  const quick = emojiMap.get(key)
  if (quick) return quick
  if (SEMANTIC_REACTION_GLYPHS[key]) return SEMANTIC_REACTION_GLYPHS[key]
  if (/^\d+$/.test(key)) {
    const resolved = resolveEmojiReactionKey(key)
    if (resolved !== key) return resolved
  }
  return undefined
}

const handleToggle = (key: string): void => {
  void toggleReaction(key)
}

// 冷启动 / 新设备登录：本地时间线可能残留已撤回的回应，也可能缺失服务端已有反应。
// 已有本地 chip 时向服务端核验一次；本地为空时走节流补水，补齐历史反应
// （服务端是全量回应的权威来源）。两条路径都不会对每条消息无节制打接口。
onMounted(() => {
  if (reactions.value.length) {
    void getReactions({ forceRefresh: true })
    return
  }
  hydrateReactions()
})

// 房间内消息反应变更时刷新：仅处理与本条消息相关的反应事件/撤回。
useMitt.on<{ roomId: string; eventId?: string }>(MittEnum.MSG_REACTIONS_CHANGED, ({ roomId, eventId }) => {
  if (roomId !== props.roomId) return
  if (eventId && eventId !== props.eventId) return
  void getReactions({ forceRefresh: true })
})
</script>

<style scoped lang="scss">
.reaction-chips {
  @apply flex flex-wrap items-center gap-4px mt-2px;
}

.reaction-chip {
  @apply flex items-center gap-2px h-22px px-6px rounded-full cursor-pointer;
  background: var(--tjg-fill-hover);
  border: 1px solid transparent;
  color: var(--tjg-text-secondary);

  &.mine {
    background: color-mix(in srgb, var(--tjg-color-primary-500) 14%, transparent);
    border-color: var(--tjg-color-primary-500);
  }

  &:disabled {
    cursor: default;
    opacity: 0.7;
  }
}

.chip-emoji {
  @apply text-14px leading-none select-none;
}

.chip-text {
  @apply text-12px leading-none;
}

.chip-count {
  @apply text-11px leading-none;
  color: var(--tjg-text-tertiary);
}
</style>
