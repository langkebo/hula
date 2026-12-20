import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import { createI18nMock } from '~/tests/i18n-messages'

const loadDestinationsMock = vi.hoisted(() => vi.fn())
const adminState = reactive({ canShowAdminEntry: false })
const destinations = ref<Array<{ destination: string; failureTs?: number }>>([])
const destinationsLoading = ref(false)

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/composables/admin/useAdminFederation', () => ({
  useAdminFederation: () => ({
    destinations,
    destinationsLoading,
    loadDestinations: loadDestinationsMock
  })
}))

vi.mock('@/stores/domains/admin/admin', () => ({
  useAdminStore: () => adminState
}))

import FederationView from '../FederationView.vue'

enableAutoUnmount(afterEach)

const mountView = async () => {
  const wrapper = mount(FederationView, {
    global: {
      stubs: {
        EmptyState: {
          name: 'EmptyState',
          props: ['description'],
          template: '<div data-test="empty-state">{{ description }}</div>'
        }
      }
    }
  })
  await flushPromises()
  return wrapper
}

describe('FederationView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    adminState.canShowAdminEntry = false
    destinations.value = []
    destinationsLoading.value = false
  })

  it('非管理员不发起请求，刷新按钮禁用并展示空态', async () => {
    const wrapper = await mountView()

    expect(loadDestinationsMock).not.toHaveBeenCalled()
    expect(wrapper.find('.federation-page__refresh').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(true)
  })

  it('管理员挂载后加载一次目标服务器列表', async () => {
    adminState.canShowAdminEntry = true

    const wrapper = await mountView()

    expect(loadDestinationsMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.federation-page__refresh').attributes('disabled')).toBeUndefined()
  })

  it('展示正常与故障服务器的状态标记', async () => {
    adminState.canShowAdminEntry = true
    destinations.value = [{ destination: 'a.tld' }, { destination: 'b.tld', failureTs: 1_700_000_000_000 }]

    const wrapper = await mountView()

    const items = wrapper.findAll('.federation-page__item')
    expect(items).toHaveLength(2)
    expect(wrapper.find('[data-testid="federation-dest-a.tld"] .is-up').exists()).toBe(true)
    expect(wrapper.find('[data-testid="federation-dest-b.tld"] .is-down').exists()).toBe(true)
    expect(wrapper.text()).toContain('a.tld')
    expect(wrapper.text()).toContain('b.tld')
  })

  it('加载中展示状态提示而非列表', async () => {
    adminState.canShowAdminEntry = true
    destinationsLoading.value = true

    const wrapper = await mountView()

    expect(wrapper.find('.federation-page__loading').text()).toContain('正在加载')
    expect(wrapper.find('.federation-page__list').exists()).toBe(false)
  })

  it('点击刷新按钮重新加载', async () => {
    adminState.canShowAdminEntry = true
    const wrapper = await mountView()
    loadDestinationsMock.mockClear()

    await wrapper.find('.federation-page__refresh').trigger('click')

    expect(loadDestinationsMock).toHaveBeenCalledTimes(1)
  })

  it('管理员状态延迟就绪后自动补加载', async () => {
    await mountView()
    expect(loadDestinationsMock).not.toHaveBeenCalled()

    adminState.canShowAdminEntry = true
    await nextTick()

    expect(loadDestinationsMock).toHaveBeenCalledTimes(1)
  })
})
