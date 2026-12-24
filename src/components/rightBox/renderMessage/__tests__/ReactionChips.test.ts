import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface ReactionItem {
  key: string
  count: number
  me?: boolean
}

const mockState = vi.hoisted(() => ({
  reactions: [] as ReactionItem[]
}))

vi.mock('@/composables/messaging/useReactionFlow', async () => {
  const { ref } = await import('vue')
  return {
    useReactionFlow: () => ({
      reactions: ref([...mockState.reactions]),
      loading: ref(false),
      getReactions: vi.fn(),
      hydrateReactions: vi.fn(),
      toggleReaction: vi.fn()
    })
  }
})

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: { on: vi.fn() }
}))

vi.mock('@/services/matrix/messaging/MatrixReactionService', () => ({
  matrixReactionService: {
    getReactionsForEvent: vi.fn(() => [...mockState.reactions])
  }
}))

import ReactionChips from '../ReactionChips.vue'

describe('renderMessage/ReactionChips', () => {
  beforeEach(() => {
    mockState.reactions = []
  })

  it('历史数字 key 反应渲染为字形且 aria-label 使用字形', () => {
    mockState.reactions = [{ key: '1', count: 1 }]

    const wrapper = mount(ReactionChips, {
      props: { roomId: '!room:matrix.test', eventId: '$event' }
    })

    const chip = wrapper.find('.reaction-chip')
    expect(chip.exists()).toBe(true)
    expect(chip.attributes('aria-label')).toBe('👍 1')
    expect(chip.find('.chip-emoji').text()).toBe('👍')
    expect(chip.find('.chip-text').exists()).toBe(false)
    expect(chip.find('.chip-count').text()).toBe('1')
  })

  it('语义 key 与普通文本 key 的 aria-label 分别使用字形与原文本', () => {
    mockState.reactions = [
      { key: 'like', count: 2 },
      { key: 'custom-text', count: 1 }
    ]

    const wrapper = mount(ReactionChips, {
      props: { roomId: '!room:matrix.test', eventId: '$event' }
    })

    const labels = wrapper.findAll('.reaction-chip').map((chip) => chip.attributes('aria-label'))
    expect(labels).toEqual(['👍 2', 'custom-text 1'])
  })
})
