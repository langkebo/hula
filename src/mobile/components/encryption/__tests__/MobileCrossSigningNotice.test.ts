import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createI18nMock } from '~/tests/i18n-messages'
import MobileCrossSigningNotice from '../MobileCrossSigningNotice.vue'

vi.mock('vue-i18n', () => createI18nMock())

const buttonStub = {
  props: ['size', 'type', 'block'],
  emits: ['click'],
  template: '<button type="button" @click="$emit(\'click\')"><slot /></button>'
}

function createWrapper(props: Record<string, unknown> = {}) {
  return mount(MobileCrossSigningNotice, {
    props,
    global: {
      stubs: {
        'van-button': buttonStub
      }
    }
  })
}

describe('MobileCrossSigningNotice', () => {
  it('默认（未设置）展示完成安全检查提示并抛出 setup', async () => {
    const wrapper = createWrapper()

    expect(wrapper.get('[data-test="cross-signing-notice-title"]').text()).toBe('还没完成安全检查')
    expect(wrapper.get('[data-test="cross-signing-notice-desc"]').text()).toContain('所有设备都会显示为「未验证」')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('setup')).toHaveLength(1)
  })

  it('O-6：keys-lost 模式展示私钥丢失与密码重置引导，按钮仍抛出 setup', async () => {
    const wrapper = createWrapper({ mode: 'keys-lost' })

    expect(wrapper.get('[data-test="cross-signing-notice-title"]').text()).toBe('交叉签名私钥丢失')
    expect(wrapper.get('[data-test="cross-signing-notice-desc"]').text()).toContain('请输入账号密码重置交叉签名')
    expect(wrapper.get('button').text()).toBe('重置交叉签名')
    expect(wrapper.classes()).toContain('cross-signing-notice--lost')

    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('setup')).toHaveLength(1)
  })
})
