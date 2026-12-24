import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import MobileSettings from '../MobileSettings.vue'
import StatusSettings from '../StatusSettings.vue'

const localeRef = ref<'zh-CN' | 'en'>('zh-CN')

const STATUS_TRANSLATIONS: Record<'zh-CN' | 'en', Record<string, string>> = {
  'zh-CN': {
    'mobile_setting.status_online': '在线',
    'mobile_setting.status_away': '离开',
    'mobile_setting.status_busy': '忙碌',
    'mobile_setting.status_offline': '离线',
    'mobile_status.status.online': '在线',
    'mobile_status.status.away': '离开',
    'mobile_status.status.busy': '忙碌',
    'mobile_status.status.offline': '离线'
  },
  en: {
    'mobile_setting.status_online': 'Online',
    'mobile_setting.status_away': 'Away',
    'mobile_setting.status_busy': 'Busy',
    'mobile_setting.status_offline': 'Offline',
    'mobile_status.status.online': 'Online',
    'mobile_status.status.away': 'Away',
    'mobile_status.status.busy': 'Busy',
    'mobile_status.status.offline': 'Offline'
  }
}

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => {
      const currentLocale = localeRef.value
      return STATUS_TRANSLATIONS[currentLocale][key] ?? key
    },
    locale: localeRef
  })
}))

vi.mock('pinia', () => ({
  storeToRefs: () => ({ isTrayMenuShow: ref(false) })
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}))

vi.mock('vant', () => ({
  showDialog: vi.fn(),
  showToast: vi.fn()
}))

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', template: '<i />', props: ['icon', 'width', 'color', 'style'] }
}))

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn()
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => ({ isTrayMenuShow: false })
}))

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => ({
    themeContent: 'light',
    languagePreference: 'zh-CN',
    toggleTheme: vi.fn(),
    toggleLogin: vi.fn()
  })
}))

vi.mock('@/stores/domains/user/userStatus', () => ({
  useUserStatusStore: () => ({
    stateId: 'online',
    currentState: { title: '在线' },
    presenceExpiresAt: null
  })
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({ userInfo: { uid: '@alice:matrix.test', activeStatus: 1, userStateId: '1' } })
}))

vi.mock('@/services/matrix/user/MatrixPresenceService', () => ({
  matrixPresenceService: {
    setPresence: vi.fn().mockResolvedValue('online'),
    getCurrentPresence: vi.fn().mockResolvedValue({
      user_id: '@alice:matrix.test',
      presence: 'online',
      status_msg: null
    })
  }
}))

vi.mock('@/composables/user/useMobileLogout', () => ({
  useMobileLogout: () => ({ isLoggingOut: ref(false), handleLogout: vi.fn() })
}))

vi.mock('@/services/matrix/MatrixCapabilityService', async () => {
  const { ref: createRef } = await import('vue')
  return {
    useServerCapability: () => ({
      isLoaded: createRef(false),
      isCapabilityAvailable: () => true
    })
  }
})

vi.mock('@/mobile/components/chat-room/AutoFixHeightPage.vue', () => ({
  default: {
    name: 'AutoFixHeightPage',
    template: '<div><slot name="header" /><slot name="container" /></div>',
    props: ['showFooter']
  }
}))

vi.mock('@/mobile/components/chat-room/HeaderBar.vue', () => ({
  default: {
    name: 'HeaderBar',
    template: '<div />',
    props: ['border', 'isOfficial', 'hiddenRight', 'roomName']
  }
}))

const VanCellStub = {
  name: 'VanCell',
  props: ['title', 'label', 'isLink'],
  template: `
    <div class="van-cell">
      <span class="van-cell__title">{{ title }}</span>
      <span v-if="label" class="van-cell__label">{{ label }}</span>
      <slot name="icon" />
      <slot name="value" />
      <slot name="right-icon" />
    </div>
  `
}

const sharedStubs = {
  'van-cell-group': { template: '<div><slot /></div>' },
  'van-cell': VanCellStub,
  'van-tag': { template: '<span><slot /></span>', props: ['type', 'size'] },
  'van-radio-group': { template: '<div><slot /></div>', props: ['modelValue', 'direction'] },
  'van-radio': { template: '<label><slot /></label>', props: ['name'] },
  'van-icon': { template: '<i />', props: ['name', 'color'] },
  'van-field': { template: '<textarea />', props: ['modelValue', 'label', 'placeholder'] },
  'van-button': { template: '<button><slot /></button>', props: ['type', 'block', 'disabled', 'loading'] }
}

describe('K-77 切换英文后状态文案不残留中文', () => {
  beforeEach(() => {
    localeRef.value = 'zh-CN'
  })

  it('MobileSettings 的在线状态值随 locale 响应式更新为英文', async () => {
    const wrapper = mount(MobileSettings, { global: { stubs: sharedStubs } })

    const statusCell = () => wrapper.findAll('.van-cell').find((cell) => cell.text().includes('mobile_setting.status'))
    expect(statusCell()?.text()).toContain('在线')

    localeRef.value = 'en'
    await nextTick()

    expect(statusCell()?.text()).toContain('Online')
    expect(statusCell()?.text()).not.toContain('在线')
  })

  it('StatusSettings 的状态选项文案随 locale 响应式更新为英文', async () => {
    const wrapper = mount(StatusSettings, { global: { stubs: sharedStubs } })
    await flushPromises()

    expect(wrapper.text()).toContain('在线')
    expect(wrapper.text()).not.toContain('Online')

    localeRef.value = 'en'
    await nextTick()

    expect(wrapper.text()).toContain('Online')
    expect(wrapper.text()).not.toContain('在线')
  })
})
