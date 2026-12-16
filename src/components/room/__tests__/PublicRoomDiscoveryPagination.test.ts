import { shallowMount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import PublicRoomDiscovery from '../PublicRoomDiscovery.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue')
  const stub = (name: string) =>
    defineComponent({
      name,
      props: { show: { type: Boolean, default: false }, value: { type: String, default: '' } },
      setup(_, { slots }) {
        return () => h('div', { class: name.toLowerCase() }, slots.default?.())
      }
    })
  return {
    NInput: stub('NInput'),
    NSpin: stub('NSpin'),
    NEmpty: stub('NEmpty'),
    NCard: stub('NCard'),
    NButton: stub('NButton')
  }
})

describe('PublicRoomDiscovery pagination', () => {
  it('exposes a nextBatch ref via defineExpose', () => {
    const wrapper = shallowMount(PublicRoomDiscovery, {
      props: { rooms: [], loading: false }
    })
    expect(wrapper.vm.nextBatch).toBeDefined()
  })

  it('exposes a loadMore function via defineExpose', () => {
    const wrapper = shallowMount(PublicRoomDiscovery, {
      props: { rooms: [], loading: false }
    })
    expect(typeof wrapper.vm.loadMore).toBe('function')
  })

  it('syncs nextBatch from props and emits cursor on loadMore', async () => {
    const wrapper = shallowMount(PublicRoomDiscovery, {
      props: { rooms: [], loading: false, nextBatch: 'cursor-1' }
    })

    await wrapper.setProps({ nextBatch: 'cursor-2' })
    ;(wrapper.vm.loadMore as () => void)()

    expect(wrapper.emitted('loadMore')).toEqual([['cursor-2']])
  })

  it('does not emit loadMore when cursor is absent or loading', () => {
    const emptyCursor = shallowMount(PublicRoomDiscovery, {
      props: { rooms: [], loading: false }
    })
    ;(emptyCursor.vm.loadMore as () => void)()
    expect(emptyCursor.emitted('loadMore')).toBeUndefined()

    const loadingWrapper = shallowMount(PublicRoomDiscovery, {
      props: { rooms: [], loading: true, nextBatch: 'cursor-1' }
    })
    ;(loadingWrapper.vm.loadMore as () => void)()
    expect(loadingWrapper.emitted('loadMore')).toBeUndefined()
  })
})
