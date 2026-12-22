import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import FooterOverlays from '../FooterOverlays.vue'

vi.mock('@/plugins/i18n', () => ({
  useTypedI18n: () => ({
    t: (key: string) => key
  })
}))

const mountOverlay = (props: Record<string, unknown> = {}) =>
  mount(FooterOverlays, {
    props: {
      isSingleChat: false,
      isSessionTargetPending: false,
      isFriend: true,
      isRoomReadonly: true,
      footerHeight: 240,
      ...props
    },
    global: {
      stubs: {
        'n-flex': {
          template: '<div><slot /></div>'
        },
        'n-icon': true
      }
    }
  })

describe('FooterOverlays', () => {
  it('renders readonly notice without invite actions by default', () => {
    const wrapper = mountOverlay()

    expect(wrapper.text()).toContain('editor.room_readonly')
    expect(wrapper.find('[data-testid="room-invite-actions"]').exists()).toBe(false)
  })

  it('renders accept and reject actions for invited rooms and emits events', async () => {
    const wrapper = mountOverlay({ isInvited: true })

    expect(wrapper.text()).toContain('editor.room_invite_prompt')
    expect(wrapper.text()).not.toContain('editor.room_readonly')

    await wrapper.find('[data-testid="room-invite-accept"]').trigger('click')
    await wrapper.find('[data-testid="room-invite-reject"]').trigger('click')

    expect(wrapper.emitted('accept-invite')).toHaveLength(1)
    expect(wrapper.emitted('reject-invite')).toHaveLength(1)
  })

  it('disables invite actions while an invite request is pending', async () => {
    const wrapper = mountOverlay({ isInvited: true, invitePending: true })

    expect(wrapper.find('[data-testid="room-invite-accept"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="room-invite-reject"]').attributes('disabled')).toBeDefined()
  })
})
