import { vi } from 'vitest'
import { defineComponent, h } from 'vue'

// localStorage polyfill：Node 22+ 在未提供 --localstorage-file 时
// 不会自动注入 localStorage，happy-dom 也可能不提供。
// 此处提供最小实现，保证单元测试中 localStorage API 可用。
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>()
  const localStoragePolyfill: Storage = {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key)
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    }
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStoragePolyfill,
    writable: true,
    configurable: true
  })
}

vi.mock('colorthief', () => ({
  default: class Colorthief {
    getColor = vi.fn()
    getPalette = vi.fn()
  }
}))

// Mock vue-i18n
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        'encryption.device_verify_dialog.fingerprint_unavailable': '无法获取指纹',
        'encryption.verify_success': '设备验证成功',
        'encryption.restore_success': '恢复成功',
        'encryption.restore_backup_failed': '恢复失败',
        'encryption.device_verify_dialog.load_fingerprint_failed': '获取设备密钥失败',
        'encryption.device_verify_dialog.verify_failed': '验证失败',
        'encryption.recovery_key_required': '请输入恢复密钥',
        'encryption.backup_restore_dialog.restore_result_success': `成功恢复 ${params?.imported || 0} 个密钥`,
        'encryption.backup_restore_dialog.restore_result_failed': '恢复失败，请检查密钥是否正确',
        'encryption.backup_setup_dialog.dialog_title_show_key': '保存恢复密钥',
        'encryption.backup_setup_dialog.dialog_title_success': '设置完成',
        'encryption.backup_setup_dialog.copy_success': '恢复密钥已复制到剪贴板',
        'encryption.backup_setup_dialog.download_success': '恢复密钥已下载',
        'encryption.backup_setup_dialog.copy_manual': '请手动复制密钥',
        'encryption.backup_setup_dialog.verify_success': '密钥备份验证成功',
        'encryption.backup_setup_dialog.verify_failed': '密钥备份验证失败，请稍后重试',
        'encryption.backup_setup_dialog.create_failed': '创建密钥备份失败',
        'encryption.backup_setup_dialog.key_mismatch': '密钥不匹配，请重新输入',
        'encryption.backup.copy_success': '恢复密钥已复制到剪贴板',
        'encryption.backup.download_success': '恢复密钥已下载',
        'setting.burn_after_read.formats.seconds': `${params?.count}秒`,
        'setting.burn_after_read.formats.minutes': `${params?.count}分钟`,
        'setting.burn_after_read.formats.hours': `${params?.count}小时`,
        'setting.burn_after_read.formats.days': `${params?.count}天`,
        'setting.burn_after_read.durations.30_seconds': '30秒',
        'setting.burn_after_read.durations.1_minute': '1分钟',
        'setting.burn_after_read.durations.5_minutes': '5分钟',
        'setting.burn_after_read.durations.1_hour': '1小时',
        'setting.burn_after_read.durations.24_hours': '24小时',
        'setting.preferences.send_key_ctrl_enter': 'Ctrl + Enter',
        'setting.preferences.send_key_shift_enter': 'Shift + Enter',
        'setting.preferences.recall_2_minutes': '2 分钟',
        'setting.preferences.recall_5_minutes': '5 分钟',
        'setting.preferences.recall_10_minutes': '10 分钟',
        'setting.preferences.emoji_small': '小',
        'setting.preferences.emoji_medium': '中',
        'setting.preferences.emoji_large': '大'
      }
      return translations[key] || key
    },
    locale: { value: 'zh-CN' }
  }),
  createI18n: vi.fn()
}))

// Mock @iconify/vue：真实 <Icon> 会发起网络请求拉取图标集，
// happy-dom 在 teardown 时 abort 挂起的 fetch 会抛出 AbortError 并卡住 worker 退出。
vi.mock('@iconify/vue', () => ({
  Icon: defineComponent({
    name: 'IconStub',
    props: { icon: { type: String, default: '' } },
    setup: () => () => h('span')
  })
}))

// Mock Tauri API
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn()
}))

// Mock Tauri plugin-log
vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn()
}))

// Mock Tauri plugin-clipboard-manager
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  readText: vi.fn(),
  readImage: vi.fn(),
  writeText: vi.fn(),
  writeImage: vi.fn()
}))

// Mock Tauri plugin-fs
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: {
    AppData: 'AppData',
    AppCache: 'AppCache',
    Resource: 'Resource'
  },
  readFile: vi.fn(),
  writeFile: vi.fn(),
  readDir: vi.fn(),
  exists: vi.fn(),
  mkdir: vi.fn(),
  remove: vi.fn().mockResolvedValue(undefined)
}))
