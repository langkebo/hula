import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

const platform = vi.hoisted(() => ({ mac: true, win: false }))
const pinFocus = vi.hoisted(() => vi.fn())

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/utils/PlatformConstants', () => ({
  isMac: () => platform.mac,
  isWindows: () => platform.win
}))

vi.mock('naive-ui', () => ({
  NModal: {
    name: 'NModal',
    props: ['show', 'maskClosable', 'transformOrigin'],
    emits: ['update:show'],
    template: '<div v-if="show" class="n-modal-stub"><slot /></div>'
  },
  NFlex: { name: 'NFlex', template: '<div><slot /></div>' },
  NButton: {
    name: 'NButton',
    props: ['loading', 'disabled'],
    template: '<button class="n-button-stub" :disabled="disabled"><slot /></button>'
  }
}))

vi.mock('@/components/atomic/PinInput.vue', () => ({
  default: {
    name: 'PinInput',
    props: ['modelValue'],
    emits: ['update:modelValue', 'complete'],
    setup() {
      return { focus: pinFocus }
    },
    template: '<input class="pin-input-stub" />'
  }
}))

vi.mock('@/components/common/MacCloseButton.vue', () => ({
  default: {
    name: 'MacCloseButton',
    emits: ['click'],
    template: '<button class="mac-close-stub" @click="$emit(\'click\')" />'
  }
}))

import RegisterBackLink from '../RegisterBackLink.vue'
import RegisterBrandLogo from '../RegisterBrandLogo.vue'
import RegisterEmailCodeModal from '../RegisterEmailCodeModal.vue'
import RegisterPasswordHints from '../RegisterPasswordHints.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

describe('RegisterBackLink', () => {
  it('渲染无障碍返回链接，点击与 Enter 均触发 back', async () => {
    const wrapper = mount(RegisterBackLink)
    const key = 'auth.register.actions.back_to_login'

    expect(wrapper.text()).toContain(resolved(key))
    expect(wrapper.attributes('role')).toBe('button')
    expect(wrapper.attributes('aria-label')).toBe(resolved(key))

    await wrapper.trigger('click')
    await wrapper.trigger('keydown.enter')

    expect(wrapper.emitted('back')).toHaveLength(2)
  })
})

describe('RegisterBrandLogo', () => {
  it('渲染品牌标题与强调文本，不泄漏裸键', () => {
    const wrapper = mount(RegisterBrandLogo)

    expect(wrapper.text()).toContain(resolved('auth.register.title'))
    expect(wrapper.find('.accent').text()).toBe(resolved('auth.register.title_accent'))
    expect(wrapper.text()).not.toContain('auth.register')
    expect(wrapper.find('svg').attributes('aria-hidden')).toBe('true')
  })
})

describe('RegisterPasswordHints', () => {
  it('密码为空时不渲染提示列表', () => {
    const wrapper = mount(RegisterPasswordHints, { props: { password: '' } })

    expect(wrapper.find('.pwd-hints').exists()).toBe(false)
  })

  it('逐条标记不满足的规则', () => {
    const wrapper = mount(RegisterPasswordHints, { props: { password: 'abc' } })
    const hints = wrapper.findAll('.pwd-hint')

    expect(hints).toHaveLength(3)
    expect(hints.every((hint) => !hint.classes().includes('valid'))).toBe(true)
  })

  it('仅同时满足三条规则时全部点亮', async () => {
    const wrapper = mount(RegisterPasswordHints, { props: { password: 'Abcdefg1' } })
    let hints = wrapper.findAll('.pwd-hint')
    expect(hints[0].classes()).toContain('valid')
    expect(hints[1].classes()).toContain('valid')
    expect(hints[2].classes()).not.toContain('valid')

    await wrapper.setProps({ password: 'Abcdefg1!' })
    hints = wrapper.findAll('.pwd-hint')
    expect(hints.every((hint) => hint.classes().includes('valid'))).toBe(true)
  })
})

describe('RegisterEmailCodeModal', () => {
  const mountModal = (props: Record<string, unknown> = {}) => {
    const wrapper = mount(RegisterEmailCodeModal, {
      props: {
        show: true,
        email: 'test@tjg.im',
        loading: false,
        code: '',
        ...props
      },
      global: {
        directives: { clickable: {} }
      }
    })
    return { wrapper, focusSpy: pinFocus }
  }

  beforeEach(() => {
    platform.mac = true
    platform.win = false
  })

  it('展示标题、描述（含邮箱）与提交按钮', () => {
    const { wrapper } = mountModal()

    expect(wrapper.find('.n-modal-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain(resolved('auth.register.email_modal.title'))
    expect(wrapper.text()).toContain(interpolate(resolved('auth.register.email_modal.desc'), { email: 'test@tjg.im' }))
  })

  it('验证码不足 6 位时提交按钮禁用，满 6 位后可用', async () => {
    const { wrapper } = mountModal({ code: '12345' })
    expect(wrapper.find('.n-button-stub').attributes('disabled')).toBeDefined()

    await wrapper.setProps({ code: '123456' })
    expect(wrapper.find('.n-button-stub').attributes('disabled')).toBeUndefined()
  })

  it('PIN 输入完成、点击提交按钮均触发 submit；v-model 回传 code', async () => {
    const { wrapper } = mountModal({ code: '123456' })

    await wrapper.findComponent({ name: 'PinInput' }).vm.$emit('complete')
    await wrapper.find('.n-button-stub').trigger('click')
    await wrapper.findComponent({ name: 'PinInput' }).vm.$emit('update:modelValue', '654321')

    expect(wrapper.emitted('submit')).toHaveLength(2)
    expect(wrapper.emitted('update:code')).toEqual([['654321']])
  })

  it('macOS 点击关闭按钮、n-modal 自身关闭均回传 update:show', async () => {
    const { wrapper } = mountModal()

    await wrapper.find('.mac-close-stub').trigger('click')
    await wrapper.findComponent({ name: 'NModal' }).vm.$emit('update:show', false)

    expect(wrapper.emitted('update:show')).toEqual([[false], [false]])
  })

  it('Windows 显示关闭图标并可关闭；非 macOS 不渲染 Mac 关闭按钮', async () => {
    platform.mac = false
    platform.win = true
    const { wrapper } = mountModal()

    expect(wrapper.find('.mac-close-stub').exists()).toBe(false)
    const closeIcon = wrapper.find('svg.w-12px')
    expect(closeIcon.exists()).toBe(true)

    await closeIcon.trigger('click')
    expect(wrapper.emitted('update:show')).toEqual([[false]])
  })

  it('暴露 focus 方法并转发到 PinInput', () => {
    pinFocus.mockClear()
    const { wrapper, focusSpy } = mountModal()

    ;(wrapper.vm as unknown as { focus: () => void }).focus()
    expect(focusSpy).toHaveBeenCalledTimes(1)
  })
})
