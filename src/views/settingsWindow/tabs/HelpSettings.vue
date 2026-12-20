<template>
  <div class="help-settings">
    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.help_about.about') }}</h3>
      <div class="about-info">
        <div class="app-logo">
          <img src="@/assets/img/win.png" alt="Logo" width="64" height="64" />
        </div>
        <div class="app-info">
          <div class="app-name">Tjg</div>
          <div class="app-version">{{ t('setting.help_about.version') }} {{ appVersion }}</div>
          <div class="sdk-version">
            {{ t('setting.help_about.matrix_sdk_version') }} {{ sdkVersion ? `v${sdkVersion}` : '-' }}
          </div>
        </div>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.help_about.check_update') }}</h3>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.help_about.current_version') }}</span>
          <span class="setting-desc">{{ appVersion }}</span>
        </div>
        <n-button size="small" @click="handleCheckUpdate">
          {{ t('setting.help_about.check_update') }}
        </n-button>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.help_about.links') }}</h3>
      <div class="link-list">
        <div v-for="link in links" :key="link.url" v-clickable class="link-item" @click="openLink(link.url)">
          <Icon :icon="link.icon" :width="20" />
          <span>{{ t(link.label) }}</span>
          <Icon icon="mdi:open-in-new" :width="14" class="link-arrow" />
        </div>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.help_about.support') }}</h3>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.help_about.submit_feedback') }}</span>
          <span class="setting-desc">{{ t('setting.help_about.feedback_desc') }}</span>
        </div>
        <n-button size="small" @click="handleFeedback">
          <template #icon><Icon icon="mdi:bug-outline" :width="16" /></template>
          {{ t('setting.help_about.feedback_action') }}
        </n-button>
      </div>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.help_about.view_logs') }}</span>
          <span class="setting-desc">{{ t('setting.help_about.view_logs_desc') }}</span>
        </div>
        <n-button size="small" @click="handleOpenLogs">
          <template #icon><Icon icon="mdi:folder-outline" :width="16" /></template>
          {{ t('setting.help_about.open') }}
        </n-button>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.help_about.technical_info') }}</h3>
      <div class="tech-info">
        <div class="tech-item">
          <span class="tech-label">{{ t('setting.help_about.runtime_platform') }}</span>
          <span class="tech-value">{{ platform }}</span>
        </div>
        <div class="tech-item">
          <span class="tech-label">{{ t('setting.help_about.tauri_version') }}</span>
          <span class="tech-value">{{ tauriVersion }}</span>
        </div>
        <div class="tech-item">
          <span class="tech-label">{{ t('setting.help_about.vue_version') }}</span>
          <span class="tech-value">{{ vueVersion || '-' }}</span>
        </div>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.diagnostics.title') }}</h3>
      <DiagnosticsPanel />
    </div>
  </div>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { NButton, NDivider } from 'naive-ui'
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import DiagnosticsPanel from '@/components/settings/DiagnosticsPanel.vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { openExternalUrl } from '@/composables/common/useLinkSegments'
import { usePlatform } from '@/composables/usePlatform'
import { createLogger } from '@/utils/Logger'
import sdkPin from '~/meta/sdk-pin.json'
import pkg from '~/package.json'

const logger = createLogger('HelpSettings')

defineOptions({
  name: 'HelpSettings'
})

const { showFeedback } = useActionFeedback()
const { t } = useI18n()
const { isDesktop: isDesktopPlatform } = usePlatform()

// 读取失败时保持「未知」，不得回落到伪造版本号
const appVersion = ref('-')
const sdkVersion = ref('')
const vueVersion = ref('')
const tauriVersion = ref('-')
const platform = ref('-')

const links = [
  { url: 'https://matrix.org', icon: 'mdi:web', label: 'setting.help_about.matrix_website' },
  { url: 'https://spec.matrix.org', icon: 'mdi:book-open-variant', label: 'setting.help_about.matrix_spec' },
  {
    url: 'https://github.com/nichuanfang/nichuanfang.github.io',
    icon: 'mdi:github',
    label: 'setting.help_about.project_home'
  },
  { url: 'https://element-hq.github.io/synapse/latest/', icon: 'mdi:server', label: 'setting.help_about.synapse_docs' }
] as const

onMounted(async () => {
  await loadVersionInfo()
})

async function loadVersionInfo() {
  try {
    platform.value = isDesktopPlatform ? t('setting.help_about.platform_desktop') : t('setting.help_about.platform_web')

    // 构建期静态导入 package.json / SDK pin，避免 Tauri 运行时 fetch 协议受限
    if (pkg.version) {
      appVersion.value = pkg.version
    }
    if (sdkPin.sdk_version) {
      sdkVersion.value = sdkPin.sdk_version
    }
    if (pkg.dependencies?.vue) {
      vueVersion.value = pkg.dependencies.vue.replace(/^[\^~]/, '')
    }

    if (isDesktopPlatform) {
      try {
        const { getVersion } = await import('@tauri-apps/api/app')
        appVersion.value = await getVersion()
      } catch (error) {
        logger.warn('Failed to read app version:', error)
      }

      try {
        const { getTauriVersion } = await import('@tauri-apps/api/app')
        tauriVersion.value = await getTauriVersion()
      } catch (error) {
        logger.warn('Failed to read tauri version:', error)
      }
    } else {
      tauriVersion.value = '-'
    }
  } catch (error) {
    logger.error('Failed to load version info:', error)
  }
}

function handleCheckUpdate() {
  showFeedback(t('message.check_update.not_configured'), 'info')
}

function openLink(url: string) {
  return openExternalUrl(url)
}

function handleFeedback() {
  void openLink('https://github.com/nichuanfang/nichuanfang.github.io/issues')
}

async function handleOpenLogs() {
  if (isDesktopPlatform) {
    try {
      const { openPath } = await import('@tauri-apps/plugin-opener')
      const { appDataDir } = await import('@tauri-apps/api/path')
      const logPath = await appDataDir()
      await openPath(logPath)
    } catch (error) {
      showFeedback(t('setting.help_about.open_logs_failed'), 'error')
    }
  } else {
    showFeedback(t('setting.help_about.open_logs_unsupported'), 'info')
  }
}
</script>

<style scoped>
.help-settings {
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

.about-info {
  display: flex;
  align-items: center;
  gap: var(--tjg-space-4);
  padding: var(--tjg-space-4);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
}

.app-logo img {
  border-radius: 12px;
}

.app-info {
  display: flex;
  flex-direction: column;
}

.app-name {
  font-size: 20px;
  font-weight: 600;
}

.app-version {
  font-size: var(--tjg-font-size-base);
  color: var(--tjg-text-secondary);
  margin-top: var(--tjg-space-1);
}

.sdk-version {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
  margin-top: 2px;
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

.update-info {
  margin-top: var(--tjg-space-3);
  padding: var(--tjg-space-3);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
}

.update-available {
  display: flex;
  align-items: center;
  gap: var(--tjg-space-2);
  color: var(--tjg-color-info-500);
}

.update-latest {
  display: flex;
  align-items: center;
  gap: var(--tjg-space-2);
  color: var(--tjg-color-success-500);
}

.link-list {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
}

.link-item {
  display: flex;
  align-items: center;
  gap: var(--tjg-space-3);
  padding: var(--tjg-space-3) var(--tjg-space-4);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
  cursor: pointer;
  transition: background-color var(--tjg-motion-duration-normal) var(--tjg-motion-ease-standard);
}

.link-item:hover {
  background-color: var(--tjg-settings-card-bg-hover);
}

.link-arrow {
  margin-left: auto;
  color: var(--tjg-text-quaternary);
}

.tech-info {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
  padding: var(--tjg-space-4);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
}

.tech-item {
  display: flex;
  justify-content: space-between;
}

.tech-label {
  font-size: var(--tjg-font-size-base);
  color: var(--tjg-text-secondary);
}

.tech-value {
  font-size: var(--tjg-font-size-base);
  font-weight: var(--tjg-font-weight-medium);
  color: var(--tjg-text-primary);
}
</style>
