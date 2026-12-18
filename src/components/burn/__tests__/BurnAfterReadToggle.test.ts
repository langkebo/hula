import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import BurnAfterReadToggle from '../BurnAfterReadToggle.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

describe('BurnAfterReadToggle', () => {
  it('renders toggle switch', () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: false }
    })
    expect(wrapper.find('[data-test="burn-toggle"]').exists()).toBe(true)
  })

  it('emits update:enabled when toggled', async () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: false }
    })
    await wrapper.find('[data-test="burn-toggle"]').trigger('click')
    expect(wrapper.emitted('update:enabled')![0]).toEqual([true])
  })

  it('shows duration options when enabled', () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: true }
    })
    expect(wrapper.find('[data-test="burn-durations"]').exists()).toBe(true)
  })

  it('emits select-duration when a duration is clicked', async () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: true }
    })
    await wrapper.find('[data-test="burn-duration-60"]').trigger('click')
    expect(wrapper.emitted('select-duration')![0]).toEqual([60])
  })

  it('highlights the duration provided by the room state', () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: true, duration: 30 }
    })
    expect(wrapper.find('[data-test="burn-duration-30"]').classes()).toContain('burn-duration-btn--selected')
    expect(wrapper.find('[data-test="burn-duration-60"]').classes()).not.toContain('burn-duration-btn--selected')
  })

  it('syncs the highlight when the room duration changes', async () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: true, duration: 60 }
    })
    await wrapper.setProps({ duration: 300 })
    expect(wrapper.find('[data-test="burn-duration-300"]').classes()).toContain('burn-duration-btn--selected')
    expect(wrapper.find('[data-test="burn-duration-60"]').classes()).not.toContain('burn-duration-btn--selected')
  })

  it('falls back to 60 seconds when duration is not provided', () => {
    const wrapper = mount(BurnAfterReadToggle, {
      props: { enabled: true }
    })
    expect(wrapper.find('[data-test="burn-duration-60"]').classes()).toContain('burn-duration-btn--selected')
  })
})
