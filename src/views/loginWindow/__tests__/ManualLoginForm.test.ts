import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createI18nMock, resolveMessage } from '~/tests/i18n-messages'

const hoisted = vi.hoisted(() => ({
  removeLoginHistory: vi.fn(),
  store: null as null | {
    loginHistories: Array<Record<string, string>>
    removeLoginHistory: ReturnType<typeof vi.fn>
  }
}))

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@/utils/AvatarUtils', () => ({
  AvatarUtils: { getAvatarUrl: (value: string) => `avatar://${value}` }
}))

vi.mock('@/stores/domains/user/loginHistory', async () => {
  const { reactive: createReactive, ref } = await import('vue')
  const state = createReactive({
    loginHistories: ref([] as Array<Record<string, string>>),
    removeLoginHistory: hoisted.removeLoginHistory
  })
  hoisted.store = state as unknown as typeof hoisted.store
  return { useLoginHistoriesStore: () => state }
})

vi.mock('@/views/loginWindow/LoginHomeserverField.vue', () => ({
  default: {
    name: 'LoginHomeserverField',
    props: ['homeserverUrl'],
    template: '<div class="homeserver-stub" />'
  }
}))

vi.mock('naive-ui', () => ({
  NAvatar: { name: 'NAvatar', props: ['src', 'color'], template: '<div class="n-avatar-stub" />' },
  NInput: {
    name: 'NInput',
    props: ['value', 'placeholder', 'type', 'inputProps', 'showPasswordOn', 'clearable', 'size'],
    emits: ['update:value', 'focus', 'blur'],
    template:
      '<div class="n-input-stub"><input class="n-input-el" :value="value" :placeholder="placeholder" @input="$emit(\'update:value\', $event.target.value)" @focus="$emit(\'focus\')" @blur="$emit(\'blur\')" /><slot name="suffix" /></div>'
  },
  NScrollbar: { name: 'NScrollbar', template: '<div><slot /></div>' },
  NCheckbox: {
    name: 'NCheckbox',
    props: ['checked'],
    emits: ['update:checked'],
    template:
      '<input type="checkbox" class="n-checkbox-stub" :checked="checked" @change="$emit(\'update:checked\', $event.target.checked)" />'
  },
  NButton: {
    name: 'NButton',
    props: ['loading', 'disabled', 'size', 'type', 'tertiary'],
    emits: ['click'],
    template: '<button class="n-button-stub" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
  }
}))

import ManualLoginForm from '../ManualLoginForm.vue'

enableAutoUnmount(afterEach)

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

const historyItem = {
  account: 'alice',
  password: 'secret1',
  avatar: 'https://example.com/alice.png',
  name: 'Alice',
  uid: '@alice:tjg.im'
}

const mountForm = (propOverrides: Record<string, unknown> = {}) => {
  const loginInfo = reactive({
    account: '',
    password: '',
    avatar: '/logo.png',
    name: '',
    uid: ''
  })
  const protocol = reactive({ value: true })
  const wrapper = mount(ManualLoginForm, {
    props: {
      loading: false,
      loginDisabled: false,
      loginText: '登录',
      loginStatus: 'idle',
      lastLoginError: null,
      loginInfo,
      protocol: true,
      homeserverUrl: 'http://localhost:8008',
      'onUpdate:loginInfo': (value: typeof loginInfo) => Object.assign(loginInfo, value),
      'onUpdate:protocol': (value: boolean) => {
        protocol.value = value
      },
      'onUpdate:homeserverUrl': vi.fn(),
      ...propOverrides
    },
    global: {
      directives: { clickable: {} }
    }
  })
  return { wrapper, loginInfo, protocol }
}

describe('ManualLoginForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.store?.loginHistories.splice(0)
    localStorage.clear()
  })

  it('渲染服务器地址输入、登录按钮与协议勾选', () => {
    const { wrapper } = mountForm()

    expect(wrapper.find('.homeserver-stub').exists()).toBe(true)
    expect(wrapper.find('.n-button-stub').text()).toBe('登录')
    expect(wrapper.findAll('input.n-input-el')).toHaveLength(2)
    expect(wrapper.find('.n-checkbox-stub').attributes('aria-label')).toBe(resolved('login.term.checkout.text1'))
  })

  it('点击登录按钮触发 login 事件，协议勾选可更新 v-model', async () => {
    const { wrapper, protocol } = mountForm()

    await wrapper.find('.n-button-stub').trigger('click')
    await wrapper.find('.n-checkbox-stub').setValue(false)

    expect(wrapper.emitted('login')).toHaveLength(1)
    expect(protocol.value).toBe(false)
  })

  it('loginStatus=failed 且有错误时显示重试区域并触发 retry', async () => {
    const { wrapper } = mountForm({
      loginStatus: 'failed',
      lastLoginError: '密码错误，请重试'
    })

    expect(wrapper.find('.login-error-retry__message').text()).toBe('密码错误，请重试')
    await wrapper.find('.login-error-retry .n-button-stub').trigger('click')

    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('非失败状态不展示重试区域', () => {
    const { wrapper } = mountForm({ loginStatus: 'idle', lastLoginError: '残留错误' })
    expect(wrapper.find('.login-error-retry').exists()).toBe(false)
  })

  it('点击服务协议与隐私协议链接分别触发对应事件', async () => {
    const { wrapper } = mountForm()
    const links = wrapper.findAll('.agreement span.cursor-pointer')

    expect(links).toHaveLength(2)
    await links[0].trigger('click')
    await links[1].trigger('click')

    expect(wrapper.emitted('open-service-agreement')).toHaveLength(1)
    expect(wrapper.emitted('open-privacy-agreement')).toHaveLength(1)
  })

  it('有登录历史时可展开历史下拉，选择历史回填账号密码并收起', async () => {
    hoisted.store!.loginHistories.push(historyItem)
    const { wrapper, loginInfo } = mountForm()

    const toggle = wrapper.find('.login-history-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')

    expect(wrapper.find('.login-history-row').exists()).toBe(true)
    expect(toggle.attributes('aria-expanded')).toBe('true')

    await wrapper.find('.login-history-item').trigger('click')

    expect(loginInfo.account).toBe('alice')
    expect(loginInfo.password).toBe('secret1')
    expect(loginInfo.avatar).toBe(historyItem.avatar)
    expect(loginInfo.uid).toBe('@alice:tjg.im')
    expect(wrapper.find('.login-history-row').exists()).toBe(false)
  })

  it('删除历史会调用 store 并清空登录信息', async () => {
    hoisted.store!.loginHistories.push(historyItem)
    const { wrapper, loginInfo } = mountForm()
    loginInfo.account = 'alice'
    loginInfo.password = 'secret1'

    await wrapper.find('.login-history-toggle').trigger('click')
    await wrapper.find('.login-history-delete').trigger('click')

    expect(hoisted.removeLoginHistory).toHaveBeenCalledWith(historyItem)
    expect(loginInfo.account).toBe('')
    expect(loginInfo.password).toBe('')
    expect(loginInfo.avatar).toBe('/logo.png')
  })

  it('输入账号时匹配历史记录更新头像', async () => {
    hoisted.store!.loginHistories.push(historyItem)
    const { wrapper, loginInfo } = mountForm()

    await wrapper.findAll('input.n-input-el')[0].setValue('alice')
    await flushPromises()
    expect(loginInfo.account).toBe('alice')
    expect(loginInfo.avatar).toBe(historyItem.avatar)

    await wrapper.findAll('input.n-input-el')[0].setValue('unknown')
    await flushPromises()
    expect(loginInfo.avatar).toBe('/logo.png')
  })

  it('点击历史下拉区域外部自动收起', async () => {
    hoisted.store!.loginHistories.push(historyItem)
    const { wrapper } = mountForm()

    await wrapper.find('.login-history-toggle').trigger('click')
    expect(wrapper.find('.login-history-row').exists()).toBe(true)

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.login-history-row').exists()).toBe(false)
  })
})
