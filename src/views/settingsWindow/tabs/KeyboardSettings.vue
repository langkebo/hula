<template>
  <div class="keyboard-settings">
    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.keyboard.global_title') }}</h3>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.keyboard.global_label') }}</span>
          <span class="setting-desc">{{ t('setting.keyboard.global_desc') }}</span>
        </div>
        <n-switch v-model:value="globalEnabled" @update:value="handleGlobalShortcutChange" />
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.keyboard.list_title') }}</h3>
      <div class="shortcut-list">
        <div v-for="shortcut in shortcuts" :key="shortcut.id" class="shortcut-item">
          <div class="shortcut-info">
            <span class="shortcut-action">{{ shortcut.action }}</span>
            <span class="shortcut-desc">{{ shortcut.description }}</span>
          </div>
          <div class="shortcut-keys">
            <kbd v-for="key in shortcut.keys" :key="key" class="key">{{ key }}</kbd>
          </div>
        </div>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.keyboard.custom_title') }}</h3>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.keyboard.screenshot_label') }}</span>
          <span class="setting-desc">{{ t('setting.keyboard.screenshot_desc') }}</span>
        </div>
        <n-input
          :value="shortcutsStore.screenshot"
          readonly
          class="shortcut-input"
          @click="handleEditShortcut('screenshot')" />
      </div>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.keyboard.open_main_panel_label') }}</span>
          <span class="setting-desc">{{ t('setting.keyboard.open_main_panel_desc') }}</span>
        </div>
        <n-input
          :value="shortcutsStore.openMainPanel"
          readonly
          class="shortcut-input"
          @click="handleEditShortcut('openMainPanel')" />
      </div>
      <div class="reset-section">
        <n-button @click="resetShortcuts">{{ t('setting.keyboard.reset') }}</n-button>
      </div>
    </div>
  </div>

  <n-drawer v-model:show="editingShortcut" placement="right" :width="380">
    <n-drawer-content :title="t('setting.keyboard.edit_title')" closable>
      <div class="shortcut-editor">
        <p>{{ t('setting.keyboard.edit_hint') }}</p>
        <div class="current-keys">
          <kbd v-for="key in currentEditingKeys" :key="key" class="key">{{ key }}</kbd>
        </div>
      </div>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup lang="ts">
import { NButton, NDivider, NDrawer, NDrawerContent, NInput, NSwitch } from 'naive-ui'
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { normalizeShortcut } from '@/composables/common/shortcutNormalizer'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { isMac } from '@/utils/PlatformConstants'

defineOptions({
  name: 'KeyboardSettings'
})

const { showFeedback } = useActionFeedback()
const { t } = useI18n()
const settingStore = useSettingStore()

const shortcutsStore = reactive({
  screenshot: settingStore.screenshotShortcut,
  openMainPanel: settingStore.openMainPanelShortcut
})

const globalEnabled = computed({
  get: () => settingStore.globalShortcutEnabled,
  set: (value: boolean) => handleGlobalShortcutChange(value)
})

const shortcuts = computed(() => {
  // macOS 上对应桌面快捷键由 Command 触发，静态展示同步使用 Cmd（D-09）
  const mod = isMac() ? 'Cmd' : 'Ctrl'
  return [
    {
      id: 1,
      action: t('setting.keyboard.actions.send_message'),
      description: t('setting.keyboard.descriptions.send_message'),
      keys: ['Enter']
    },
    {
      id: 2,
      action: t('setting.keyboard.actions.new_line'),
      description: t('setting.keyboard.descriptions.new_line'),
      keys: ['Shift', 'Enter']
    },
    {
      id: 3,
      action: t('setting.keyboard.actions.search'),
      description: t('setting.keyboard.descriptions.search'),
      keys: [mod, 'F']
    },
    {
      id: 4,
      action: t('setting.keyboard.actions.new_session'),
      description: t('setting.keyboard.descriptions.new_session'),
      keys: [mod, 'N']
    },
    {
      id: 5,
      action: t('setting.keyboard.actions.close_session'),
      description: t('setting.keyboard.descriptions.close_session'),
      keys: [mod, 'W']
    },
    {
      id: 6,
      action: t('setting.keyboard.actions.settings'),
      description: t('setting.keyboard.descriptions.settings'),
      keys: [mod, ',']
    },
    {
      id: 7,
      action: t('setting.keyboard.actions.quit_app'),
      description: t('setting.keyboard.descriptions.quit_app'),
      keys: [mod, 'Q']
    },
    {
      id: 8,
      action: t('setting.keyboard.actions.fullscreen'),
      description: t('setting.keyboard.descriptions.fullscreen'),
      // 与原生菜单加速键保持一致：macOS 为 Ctrl+Cmd+F，其余平台为 F11
      keys: isMac() ? ['Ctrl', 'Cmd', 'F'] : ['F11']
    }
  ]
})
const editingShortcut = ref(false)
const currentEditingType = ref('')
const currentEditingKeys = ref<string[]>([])

function handleGlobalShortcutChange(value: boolean) {
  settingStore.setGlobalShortcutEnabled(value)
  showFeedback(value ? t('setting.keyboard.enabled') : t('setting.keyboard.disabled'), 'success')
}

function handleEditShortcut(type: string) {
  currentEditingType.value = type
  currentEditingKeys.value = []
  editingShortcut.value = true
}

function handleKeyDown(event: KeyboardEvent) {
  if (!editingShortcut.value) return

  event.preventDefault()

  const keys: string[] = []
  if (isMac()) {
    // macOS 的 Command 键即主修饰键，按平台语义录制为 Cmd（D-09）
    if (event.metaKey) keys.push('Cmd')
    if (event.ctrlKey) keys.push('Ctrl')
  } else {
    if (event.ctrlKey) keys.push('Ctrl')
    if (event.metaKey) keys.push('Meta')
  }
  if (event.altKey) keys.push('Alt')
  if (event.shiftKey) keys.push('Shift')

  const key = event.key.toUpperCase()
  if (!['CONTROL', 'ALT', 'SHIFT', 'META'].includes(key)) {
    keys.push(key)
  }

  currentEditingKeys.value = keys

  if (keys.length >= 2) {
    const shortcutStr = keys.join('+')
    // 校验与冲突检测统一按插件可接受形式比较；落库仍保留录制原始值，注册时再归一化（C-10）
    const normalized = normalizeShortcut(shortcutStr)
    if (!normalized) {
      showFeedback(t('setting.keyboard.invalid_error'), 'error')
      return
    }

    // Conflict detection
    const conflictingShortcut = Object.entries(shortcutsStore).find(
      ([key, value]) => key !== currentEditingType.value && normalizeShortcut(value) === normalized
    )

    if (conflictingShortcut) {
      showFeedback(t('setting.keyboard.conflict_error'), 'error')
      return
    }

    if (currentEditingType.value === 'screenshot') {
      shortcutsStore.screenshot = shortcutStr
      settingStore.setScreenshotShortcut(shortcutStr)
    } else if (currentEditingType.value === 'openMainPanel') {
      shortcutsStore.openMainPanel = shortcutStr
      settingStore.setOpenMainPanelShortcut(shortcutStr)
    }
    editingShortcut.value = false
    showFeedback(t('setting.keyboard.updated'), 'success')
  }
}

function resetShortcuts() {
  settingStore.resetGlobalShortcuts()
  shortcutsStore.screenshot = settingStore.screenshotShortcut
  shortcutsStore.openMainPanel = settingStore.openMainPanelShortcut
  showFeedback(t('setting.keyboard.reset_success'), 'success')
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown)
})
</script>

<style scoped>
.keyboard-settings {
  padding: 0 var(--tjg-space-2);
}

.settings-section {
  margin-bottom: var(--tjg-space-4);
}

.section-title {
  font-size: var(--tjg-font-size-lg);
  font-weight: var(--tjg-font-weight-medium);
  margin-bottom: var(--tjg-space-4);
  color: var(--tjg-text-primary);
}

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-3) 0;
  border-bottom: 1px solid var(--tjg-settings-divider);
}

.setting-info {
  display: flex;
  flex-direction: column;
}

.setting-label {
  font-size: var(--tjg-font-size-base);
  color: var(--tjg-text-primary);
}

.setting-desc {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
  margin-top: var(--tjg-space-1);
}

.shortcut-list {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
}

.shortcut-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-3) var(--tjg-space-4);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
}

.shortcut-info {
  display: flex;
  flex-direction: column;
}

.shortcut-action {
  font-size: var(--tjg-font-size-base);
  color: var(--tjg-text-primary);
}

.shortcut-desc {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
  margin-top: 2px;
}

.shortcut-keys {
  display: flex;
  gap: var(--tjg-space-1);
}

.key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 24px;
  padding: 0 var(--tjg-space-2);
  font-size: var(--tjg-font-size-sm);
  font-family: monospace;
  background-color: var(--tjg-surface-panel);
  border: 1px solid var(--tjg-border-default);
  border-radius: var(--tjg-radius-xs);
  box-shadow: var(--tjg-shadow-sm);
}

.shortcut-input {
  width: 150px;
}

.reset-section {
  margin-top: var(--tjg-space-4);
}

.shortcut-editor {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--tjg-space-4);
  padding: 20px;
}

.current-keys {
  display: flex;
  gap: var(--tjg-space-2);
}
</style>
