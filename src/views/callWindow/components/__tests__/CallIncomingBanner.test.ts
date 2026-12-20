import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { CallTypeEnum } from '@/enums'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import CallIncomingBanner from '@/views/callWindow/components/CallIncomingBanner.vue'

vi.mock('naive-ui', () => ({
  NAvatar: {
    name: 'NAvatar',
    props: ['src', 'size', 'color', 'fallbackSrc'],
    template: '<div class="n-avatar" :data-src="src" :data-size="String(size)" />'
  }
}))

const text = (key: string) => interpolate(resolveMessage(key) ?? key)

describe('CallIncomingBanner', () => {
  it('视频来电展示来电类型图标、视频状态与操作按钮', () => {
    const wrapper = mount(CallIncomingBanner, {
      props: {
        avatarSrc: 'https://cdn.example/avatar.png',
        callType: CallTypeEnum.VIDEO,
        remoteUserName: '张三'
      }
    })

    expect(wrapper.find('.n-avatar').attributes('data-src')).toBe('https://cdn.example/avatar.png')
    expect(wrapper.text()).toContain('张三')
    expect(wrapper.text()).toContain(
      `${text('message.call_window.incoming')} · ${text('message.call_window.video_call')}`
    )
    expect(wrapper.find('svg use').attributes('href')).toBe('#video-one')

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.attributes('aria-label')).toBe(text('message.call_window.reject'))
    expect(buttons[1]?.attributes('aria-label')).toBe(text('message.call_window.accept'))
  })

  it('语音来电使用语音图标，空用户名回落为未知用户', () => {
    const wrapper = mount(CallIncomingBanner, {
      props: {
        avatarSrc: '',
        callType: CallTypeEnum.AUDIO,
        remoteUserName: ''
      }
    })

    expect(wrapper.text()).toContain(text('message.call_window.unknown_user'))
    expect(wrapper.text()).toContain(
      `${text('message.call_window.incoming')} · ${text('message.call_window.voice_call')}`
    )
    expect(wrapper.find('svg use').attributes('href')).toBe('#phone-telephone')
  })

  it('点击接听与拒绝按钮分别派发 accept / reject', async () => {
    const wrapper = mount(CallIncomingBanner, {
      props: {
        avatarSrc: '',
        callType: CallTypeEnum.AUDIO,
        remoteUserName: '张三'
      }
    })

    const buttons = wrapper.findAll('button')
    await buttons[0]?.trigger('click')
    expect(wrapper.emitted('reject')).toHaveLength(1)

    await buttons[1]?.trigger('click')
    expect(wrapper.emitted('accept')).toHaveLength(1)
  })
})
