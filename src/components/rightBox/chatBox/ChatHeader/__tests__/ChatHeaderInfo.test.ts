import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { RoomTypeEnum } from '@/enums'
import { IsAllUserEnum } from '@/services/types'
import ChatHeaderInfo from '../ChatHeaderInfo.vue'

// naive-ui 与内部重组件 stub，聚焦联邦图标渲染
vi.mock('naive-ui', async () => {
  const { defineComponent: dc, h: hh } = await import('vue')
  const passthrough = (name: string) =>
    dc({
      name,
      setup:
        (_, { slots }) =>
        () =>
          hh('div', { class: `n-${name.toLowerCase()}` }, [slots.default?.()])
    })
  return { NTag: passthrough('NTag') }
})

vi.mock('@/components/atomic/TjgAvatar.vue', () => ({
  default: defineComponent({ name: 'TjgAvatarStub', template: '<div class="tjg-avatar-stub"></div>' })
}))
vi.mock('@/components/encryption/EncryptionStatus.vue', () => ({
  default: defineComponent({ name: 'EncryptionStatusStub', template: '<div class="enc-stub"></div>' })
}))
vi.mock('@/components/encryption/UserVerificationShield.vue', async () => {
  const { defineComponent: dc, h } = await import('vue')
  return {
    default: dc({
      name: 'UserVerificationShieldStub',
      props: { userId: { type: String, required: true } },
      setup: (props) => () => h('span', { class: 'user-verification-shield-stub', 'data-user-id': props.userId })
    })
  }
})
vi.mock('@/composables/chat/useTyping', () => ({
  useTyping: () => ({ getTypingUsersText: () => '' })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    locale: { value: 'zh-CN' }
  })
}))

const mountInfo = (props: Record<string, unknown> = {}) =>
  mount(ChatHeaderInfo, {
    props: {
      name: '测试房间',
      avatar: '',
      type: RoomTypeEnum.GROUP,
      memberCount: 3,
      isOnline: false,
      statusIcon: '',
      statusTitle: '',
      isBotUser: false,
      ...props
    }
  })

describe('ChatHeaderInfo · 联邦图标', () => {
  it('非联邦房间不渲染 globe 图标', () => {
    const wrapper = mountInfo({ isFederated: false })
    expect(wrapper.find('.federation-icon').exists()).toBe(false)
  })

  it('联邦房间渲染 globe 图标并带无障碍标签', () => {
    const wrapper = mountInfo({ isFederated: true, federationServer: 'matrix.remote' })
    const icon = wrapper.find('.federation-icon')
    expect(icon.exists()).toBe(true)
    expect(icon.attributes('role')).toBe('img')
    expect(icon.attributes('aria-label')).toBe('home.chat_header.federated')
  })

  it('tooltip 包含 server 名称', () => {
    const wrapper = mountInfo({ isFederated: true, federationServer: 'matrix.remote' })
    expect(wrapper.find('.federation-icon').attributes('title')).toContain('matrix.remote')
  })
})

describe('ChatHeaderInfo · 用户级验证盾', () => {
  it('单聊且带 userId 时渲染验证盾并透传 userId', () => {
    const wrapper = mountInfo({ type: RoomTypeEnum.SINGLE, userId: '@alice:example.com' })
    const shield = wrapper.find('.user-verification-shield-stub')
    expect(shield.exists()).toBe(true)
    expect(shield.attributes('data-user-id')).toBe('@alice:example.com')
  })

  it('群聊不渲染验证盾', () => {
    const wrapper = mountInfo({ type: RoomTypeEnum.GROUP, userId: '@alice:example.com' })
    expect(wrapper.find('.user-verification-shield-stub').exists()).toBe(false)
  })

  it('频道不渲染验证盾', () => {
    const wrapper = mountInfo({
      type: RoomTypeEnum.SINGLE,
      hotFlag: IsAllUserEnum.Yes,
      userId: '@alice:example.com'
    })
    expect(wrapper.find('.user-verification-shield-stub').exists()).toBe(false)
  })

  it('缺少 userId 时不渲染验证盾', () => {
    const wrapper = mountInfo({ type: RoomTypeEnum.SINGLE, userId: null })
    expect(wrapper.find('.user-verification-shield-stub').exists()).toBe(false)
  })
})
