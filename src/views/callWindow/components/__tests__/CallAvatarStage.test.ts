import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import CallAvatarStage from '@/views/callWindow/components/CallAvatarStage.vue'

vi.mock('naive-ui', () => ({
  NAvatar: {
    name: 'NAvatar',
    props: ['src', 'size', 'color', 'fallbackSrc'],
    template: '<div class="n-avatar" :data-src="src" :data-size="String(size)" />'
  }
}))

describe('CallAvatarStage', () => {
  it('渲染对方头像、用户名与通话状态文本', () => {
    const wrapper = mount(CallAvatarStage, {
      props: {
        avatarSrc: 'https://cdn.example/avatar-a.png',
        remoteUserName: '张三',
        callStatusText: '正在呼叫...'
      }
    })

    const avatar = wrapper.find('.n-avatar')
    expect(avatar.exists()).toBe(true)
    expect(avatar.attributes('data-src')).toBe('https://cdn.example/avatar-a.png')
    expect(avatar.attributes('data-size')).toBe('140')
    expect(wrapper.text()).toContain('张三')
    expect(wrapper.text()).toContain('正在呼叫...')
  })

  it('props 更新后同步刷新头像与文案', async () => {
    const wrapper = mount(CallAvatarStage, {
      props: {
        avatarSrc: 'https://cdn.example/avatar-a.png',
        remoteUserName: '张三',
        callStatusText: '正在呼叫...'
      }
    })

    await wrapper.setProps({
      avatarSrc: 'https://cdn.example/avatar-b.png',
      remoteUserName: '李四',
      callStatusText: '通话中 00:12'
    })

    expect(wrapper.find('.n-avatar').attributes('data-src')).toBe('https://cdn.example/avatar-b.png')
    expect(wrapper.text()).toContain('李四')
    expect(wrapper.text()).toContain('通话中 00:12')
  })
})
