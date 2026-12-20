import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('naive-ui', () => ({
  NFlex: { name: 'NFlex', template: '<div><slot /></div>' },
  NAvatar: { name: 'NAvatar', props: ['src', 'round', 'size', 'color'], template: '<div class="n-avatar-stub" />' },
  NEllipsis: { name: 'NEllipsis', template: '<div class="n-ellipsis-stub"><slot /></div>' },
  NButton: {
    name: 'NButton',
    props: ['loading', 'disabled'],
    emits: ['click'],
    template: '<button class="n-button-stub" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
  }
}))

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: { getAvatarUrl: (value: string) => `avatar://${value}` }
}))

import type { UserInfoType } from '@/services/types/user'

import AutoLoginForm from '../AutoLoginForm.vue'

const baseProps = {
  loading: false,
  loginDisabled: false,
  loginText: '登录',
  userInfo: { name: '张三', avatar: 'u1' } as unknown as UserInfoType
}

describe('AutoLoginForm', () => {
  it('渲染用户昵称、头像与登录按钮文案', () => {
    const wrapper = mount(AutoLoginForm, { props: baseProps })

    expect(wrapper.find('.n-ellipsis-stub').text()).toBe('张三')
    expect(wrapper.findComponent({ name: 'NAvatar' }).props('src')).toBe('avatar://u1')
    expect(wrapper.find('.n-button-stub').text()).toBe('登录')
  })

  it('缺少用户信息时昵称为空、头像回退为空串', () => {
    const wrapper = mount(AutoLoginForm, { props: { ...baseProps, userInfo: undefined } })

    expect(wrapper.find('.n-ellipsis-stub').text()).toBe('')
    expect(wrapper.findComponent({ name: 'NAvatar' }).props('src')).toBe('avatar://')
  })

  it('点击登录按钮触发 login 事件', async () => {
    const wrapper = mount(AutoLoginForm, { props: baseProps })

    await wrapper.find('.n-button-stub').trigger('click')

    expect(wrapper.emitted('login')).toHaveLength(1)
  })

  it('loginDisabled 时按钮禁用', () => {
    const wrapper = mount(AutoLoginForm, { props: { ...baseProps, loginDisabled: true } })

    expect(wrapper.find('.n-button-stub').attributes('disabled')).toBeDefined()
  })
})
