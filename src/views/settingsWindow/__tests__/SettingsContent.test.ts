import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSettingsTabLabel } from '@/stores/domains/settings/settingsTab'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import SettingsContent from '@/views/settingsWindow/SettingsContent.vue'

vi.mock('naive-ui', () => ({
  NButton: {
    name: 'NButton',
    props: ['size', 'ghost'],
    emits: ['click'],
    template: '<button class="n-button" @click="$emit(\'click\')"><slot name="icon" /><slot /></button>'
  },
  NIcon: { name: 'NIcon', props: ['size'], template: '<span class="n-icon"><slot /></span>' },
  NSpin: { name: 'NSpin', props: ['size'], template: '<div class="n-spin" />' }
}))

const loaderState = vi.hoisted(() => ({ failingTab: '', throwingTab: '' }))

vi.mock('@/views/settingsWindow/tabComponentLoaders', async () => {
  const { defineComponent, h } = await import('vue')
  const ids = [
    'account',
    'sessions',
    'appearance',
    'notifications',
    'preferences',
    'keyboard',
    'voiceVideo',
    'securityPrivacy',
    'encryption',
    'mjolnir',
    'helpAbout',
    'friends',
    'burnAfterRead',
    'storage'
  ]
  const loaders: Record<string, () => Promise<unknown>> = {}
  for (const id of ids) {
    loaders[id] = () => {
      if (loaderState.failingTab === id) {
        return Promise.reject(new Error(`${id} chunk load failed`))
      }
      if (loaderState.throwingTab === id) {
        return Promise.resolve(
          defineComponent({
            name: `Throwing-${id}`,
            setup() {
              return () => {
                throw new Error(`${id} render boom`)
              }
            }
          })
        )
      }
      return Promise.resolve(
        defineComponent({
          name: `Stub-${id}`,
          setup: () => () => h('div', { class: 'tab-stub', 'data-tab': id })
        })
      )
    }
  }
  return { SETTINGS_TAB_COMPONENT_LOADERS: loaders }
})

const t = (key: string, params?: Record<string, unknown>) => {
  const message = resolveMessage(key) ?? key
  return interpolate(message, params)
}

afterEach(() => {
  loaderState.failingTab = ''
  loaderState.throwingTab = ''
})

describe('SettingsContent', () => {
  it('账户页签为手动保存模式，且无未保存提示时不渲染 dirty 状态', () => {
    const wrapper = mount(SettingsContent, { props: { activeTab: 'account' } })

    expect(wrapper.find('.settings-content-title').text()).toBe(getSettingsTabLabel('account', t))
    const saveMode = wrapper.find('.settings-save-mode')
    expect(saveMode.text()).toBe(t('setting.dialog.save_mode_manual'))
    expect(saveMode.classes()).toContain('settings-save-mode--manual')
    expect(wrapper.find('.settings-dirty-status').exists()).toBe(false)
  })

  it('即时保存页签展示 dirty 状态与可配置的 tabpanel 元信息', () => {
    const wrapper = mount(SettingsContent, {
      props: { activeTab: 'appearance', hasDirtyTabs: true, contentId: 'custom-panel' }
    })

    expect(wrapper.find('.settings-save-mode').text()).toBe(t('setting.dialog.save_mode_instant'))
    expect(wrapper.find('.settings-save-mode').classes()).not.toContain('settings-save-mode--manual')

    const dirty = wrapper.find('.settings-dirty-status')
    expect(dirty.exists()).toBe(true)
    expect(dirty.attributes('role')).toBe('status')
    expect(dirty.attributes('aria-live')).toBe('polite')
    expect(dirty.text()).toBe(t('setting.dialog.dirty_status'))

    const panel = wrapper.find('#custom-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('role')).toBe('tabpanel')
    expect(panel.attributes('title')).toBeUndefined()
    expect(panel.attributes('aria-labelledby')).toBe('settings-tab-appearance')
    expect(panel.attributes('aria-label')).toBe(
      t('setting.dialog.content_aria_label', { label: getSettingsTabLabel('appearance', t) })
    )
  })

  it('返回按钮具备可访问名称，点击后派发 close', async () => {
    const wrapper = mount(SettingsContent, { props: { activeTab: 'account' } })

    const back = wrapper.find('.settings-back-btn')
    expect(back.attributes('aria-label')).toBe(t('setting.dialog.back_aria_label'))

    await back.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('异步页签加载完成后在 tab-wrap 内渲染对应组件', async () => {
    const wrapper = mount(SettingsContent, { props: { activeTab: 'friends' } })

    await vi.waitFor(() => {
      expect(wrapper.find('.settings-tab-wrap .tab-stub[data-tab="friends"]').exists()).toBe(true)
    })
  })

  it('动态导入失败时展示加载失败兜底而不是空白', async () => {
    loaderState.failingTab = 'mjolnir'
    const wrapper = mount(SettingsContent, { props: { activeTab: 'mjolnir' } })

    await vi.waitFor(() => {
      expect(wrapper.find('.settings-error-fallback').exists()).toBe(true)
    })

    const text = wrapper.find('.settings-error-fallback').text()
    expect(text).toContain(t('setting.dialog.tab_load_failed', { tab: 'mjolnir' }))
    expect(text).toContain('mjolnir chunk load failed')
  })

  it('子组件渲染抛错时捕获错误并在切换页签后恢复', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    loaderState.throwingTab = 'helpAbout'
    const wrapper = mount(SettingsContent, { props: { activeTab: 'helpAbout' } })

    await vi.waitFor(() => {
      expect(wrapper.find('.settings-error-fallback').exists()).toBe(true)
    })
    expect(wrapper.find('.settings-error-fallback').text()).toContain(
      t('setting.dialog.tab_load_failed', { tab: 'helpAbout' })
    )
    expect(wrapper.find('.settings-error-fallback').text()).toContain('helpAbout render boom')

    await wrapper.setProps({ activeTab: 'friends' })
    await flushPromises()

    await vi.waitFor(() => {
      expect(wrapper.find('.settings-error-fallback').exists()).toBe(false)
      expect(wrapper.find('.tab-stub[data-tab="friends"]').exists()).toBe(true)
    })
    consoleErrorSpy.mockRestore()
  })
})
