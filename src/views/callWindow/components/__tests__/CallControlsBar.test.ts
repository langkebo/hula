import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { CallTypeEnum } from '@/enums'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import CallControlsBar from '@/views/callWindow/components/CallControlsBar.vue'

const text = (key: string) => interpolate(resolveMessage(key) ?? key)

const mountBar = (props: Partial<Record<string, unknown>> = {}) =>
  mount(CallControlsBar, {
    props: {
      callType: CallTypeEnum.VIDEO,
      isMuted: false,
      isSpeakerOn: true,
      isVideoEnabled: true,
      isScreensharing: false,
      ...props
    }
  })

describe('CallControlsBar', () => {
  it('视频通话展示五个控制按钮及对应图标文案', () => {
    const wrapper = mountBar()

    const labels = [
      text('message.call_window.mic_on'),
      text('message.call_window.speaker_on'),
      text('message.call_window.camera_disable'),
      text('message.call_window.screenshare_enable'),
      text('message.call_window.hangup')
    ]
    for (const label of labels) {
      expect(wrapper.text()).toContain(label)
    }

    const hrefs = wrapper.findAll('svg use').map((use) => use.attributes('href'))
    expect(hrefs).toEqual(['#voice', '#volume-notice', '#video-one', '#screen-share', '#PhoneHangup'])
    expect(wrapper.findAll('.cursor-pointer')).toHaveLength(5)
  })

  it('视频通话点击五个按钮分别派发 toggle-mute / toggle-speaker / toggle-video / toggle-screenshare / hangup', async () => {
    const wrapper = mountBar()
    const buttons = wrapper.findAll('.cursor-pointer')

    await buttons[0]?.trigger('click')
    await buttons[1]?.trigger('click')
    await buttons[2]?.trigger('click')
    await buttons[3]?.trigger('click')
    await buttons[4]?.trigger('click')

    expect(wrapper.emitted('toggle-mute')).toHaveLength(1)
    expect(wrapper.emitted('toggle-speaker')).toHaveLength(1)
    expect(wrapper.emitted('toggle-video')).toHaveLength(1)
    expect(wrapper.emitted('toggle-screenshare')).toHaveLength(1)
    expect(wrapper.emitted('hangup')).toHaveLength(1)
  })

  it('静音/扬声器关闭/摄像头关闭时切换文案与图标', () => {
    const wrapper = mountBar({ isMuted: true, isSpeakerOn: false, isVideoEnabled: false })

    expect(wrapper.text()).toContain(text('message.call_window.mic_off'))
    expect(wrapper.text()).toContain(text('message.call_window.speaker_off'))
    expect(wrapper.text()).toContain(text('message.call_window.camera_enable'))

    const hrefs = wrapper.findAll('svg use').map((use) => use.attributes('href'))
    expect(hrefs).toEqual(['#voice-off', '#volume-mute', '#monitor-off', '#screen-share', '#PhoneHangup'])
  })

  it('屏幕共享中展示停止共享文案与激活图标', () => {
    const wrapper = mountBar({ isScreensharing: true })

    expect(wrapper.text()).toContain(text('message.call_window.screenshare_disable'))
    const hrefs = wrapper.findAll('svg use').map((use) => use.attributes('href'))
    expect(hrefs[3]).toBe('#screen-sharing')
  })

  it('语音通话只展示静音、扬声器与挂断三个按钮', async () => {
    const wrapper = mountBar({ callType: CallTypeEnum.AUDIO })

    expect(wrapper.text()).not.toContain(text('message.call_window.camera_disable'))
    expect(wrapper.text()).not.toContain(text('message.call_window.camera_enable'))

    const buttons = wrapper.findAll('.cursor-pointer')
    expect(buttons).toHaveLength(3)

    await buttons[0]?.trigger('click')
    await buttons[1]?.trigger('click')
    await buttons[2]?.trigger('click')

    expect(wrapper.emitted('toggle-mute')).toHaveLength(1)
    expect(wrapper.emitted('toggle-speaker')).toHaveLength(1)
    expect(wrapper.emitted('toggle-video')).toBeUndefined()
    expect(wrapper.emitted('hangup')).toHaveLength(1)
  })
})
