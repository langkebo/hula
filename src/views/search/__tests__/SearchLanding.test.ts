import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import SearchLanding from '../SearchLanding.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string>) => {
      if (key === 'search.title') return 'Global Search'
      if (key === 'search.empty_hint') return 'Type to search'
      if (key === 'search.results_hint') return `View results for ${params?.query ?? ''} on the right`
      return key
    }
  })
}))

const buildRouter = () =>
  createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/search', name: 'search', component: { template: '<div/>' } }]
  })

const mountLanding = async (path: string) => {
  const router = buildRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(SearchLanding, {
    global: {
      plugins: [router],
      stubs: { EmptyState: true }
    }
  })
  return { wrapper, router }
}

describe('SearchLanding', () => {
  it('shows empty hint when no query is present', async () => {
    const { wrapper } = await mountLanding('/search')

    expect(wrapper.find('empty-state-stub').attributes('description')).toBe('Type to search')
  })

  it('shows results hint when route query q is present', async () => {
    const { wrapper } = await mountLanding('/search?q=alice')

    const description = wrapper.find('empty-state-stub').attributes('description')
    expect(description).toBe('View results for alice on the right')
    expect(description).not.toBe('Type to search')
  })

  it('reacts to query changes while mounted', async () => {
    const { wrapper, router } = await mountLanding('/search')
    await router.replace({ name: 'search', query: { q: 'bob' } })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('empty-state-stub').attributes('description')).toBe('View results for bob on the right')
  })
})
