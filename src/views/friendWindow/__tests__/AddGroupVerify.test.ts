import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createI18nMock } from '~/tests/i18n-messages'

const joinRoomMock = vi.hoisted(() => vi.fn())
const showFeedbackMock = vi.hoisted(() => vi.fn())
const showMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const closeMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

const target = reactive({
  addGroupTargetName: '',
  addGroupTargetAvatar: '',
  addGroupTargetAccount: ''
})

vi.mock('vue-i18n', () => createI18nMock())

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ show: showMock, close: closeMock }),
  WebviewWindow: { getCurrent: () => ({ label: 'addGroupVerify' }) }
}))

vi.mock('@/utils/AppHarness', () => ({ hasTauriRuntime: () => true }))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock })
}))

vi.mock('@/composables/common/useCommon', () => ({
  countGraphemes: (value: string) => Array.from(value).length
}))

vi.mock('@/services/matrix/room/MembershipService', () => ({
  matrixRoomMembershipService: { joinRoom: joinRoomMock }
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => target
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({ userInfo: { name: '张三' } })
}))

vi.mock('naive-ui', () => ({
  NFlex: { name: 'NFlex', template: '<div><slot /></div>' },
  NAvatar: { name: 'NAvatar', props: ['src'], template: '<div class="n-avatar-stub" />' },
  NInput: {
    name: 'NInput',
    props: ['value', 'placeholder'],
    emits: ['update:value'],
    template: '<div class="n-input-stub">{{ value }}</div>'
  },
  NButton: { name: 'NButton', template: '<button type="button"><slot /></button>' }
}))

vi.mock('@/components/windows/ActionBar.vue', () => ({
  default: { name: 'ActionBar', template: '<div data-test="action-bar" />' }
}))

import AddGroupVerify from '../AddGroupVerify.vue'

enableAutoUnmount(afterEach)

const mountVerify = async () => {
  const wrapper = mount(AddGroupVerify)
  await flushPromises()
  return wrapper
}

const send = async (wrapper: ReturnType<typeof mount>) => {
  await wrapper.find('button').trigger('click')
  await flushPromises()
}

describe('AddGroupVerify', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    joinRoomMock.mockResolvedValue(undefined)
    target.addGroupTargetName = '产品群'
    target.addGroupTargetAvatar = 'https://example.com/group.png'
    target.addGroupTargetAccount = '#group:tjg.im'
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('挂载后展示目标群信息、窗口标题并显示窗口（Tauri 环境）', async () => {
    const wrapper = await mountVerify()

    expect(wrapper.find('[data-test="action-bar"]').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'NAvatar' }).props('src')).toBe('https://example.com/group.png')
    expect(wrapper.text()).toContain('申请加群')
    expect(wrapper.text()).toContain('产品群')
    expect(wrapper.text()).toContain('#group:tjg.im')
    expect(showMock).toHaveBeenCalledTimes(1)
  })

  it('默认申请消息使用当前用户昵称填充', async () => {
    const wrapper = await mountVerify()

    const input = wrapper.findComponent({ name: 'NInput' })
    expect(input.props('value')).toContain('张三')
  })

  it('点击发送后加入目标群并提示成功，2 秒后关闭窗口', async () => {
    vi.useFakeTimers()
    const wrapper = await mountVerify()

    await send(wrapper)

    expect(joinRoomMock).toHaveBeenCalledWith('#group:tjg.im')
    expect(showFeedbackMock).toHaveBeenCalledWith(expect.any(String), 'success')
    expect(closeMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)
    expect(closeMock).toHaveBeenCalledTimes(1)
  })

  it('目标账号为空时不加入群、不提示、也不关闭窗口', async () => {
    target.addGroupTargetAccount = ''
    const wrapper = await mountVerify()

    await send(wrapper)

    expect(joinRoomMock).not.toHaveBeenCalled()
    expect(showFeedbackMock).not.toHaveBeenCalled()
    expect(closeMock).not.toHaveBeenCalled()
  })
})
