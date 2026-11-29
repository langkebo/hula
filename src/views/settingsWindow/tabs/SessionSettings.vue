<template>
  <div class="session-settings">
    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.sessions.current_device') }}</h3>
      <div class="current-device">
        <div class="device-info">
          <Icon icon="mdi:laptop" :width="32" />
          <div class="device-details">
            <div class="device-name">
              {{ currentDevice?.displayName || t('setting.sessions.current_device_fallback') }}
            </div>
            <div class="device-id">{{ currentDevice?.deviceId }}</div>
          </div>
        </div>
        <div class="device-actions">
          <n-button size="small" @click="showRenameDialog(currentDevice)">{{ t('setting.sessions.rename') }}</n-button>
          <n-button size="small" :aria-label="t('common.refresh')" @click="loadDevices">
            <template #icon><Icon icon="mdi:refresh" :width="16" /></template>
          </n-button>
        </div>
      </div>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.sessions.other_devices') }}</h3>
      <n-spin :show="loading">
        <div v-if="loadFailed" data-test="session-devices-error">
          <ErrorState compact :title="t('common.load_failed')" :retry-text="t('common.retry')" @retry="loadDevices" />
        </div>
        <div v-else-if="otherDevices.length > 0" class="device-list">
          <div v-for="device in otherDevices" :key="device.deviceId" class="device-item">
            <div class="device-info">
              <Icon :icon="getDeviceIcon(device)" :width="24" />
              <div class="device-details">
                <div class="device-name">
                  {{ device.displayName || t('setting.sessions.unnamed_device') }}
                  <n-tag v-if="device.deviceId === currentDeviceId" size="tiny" type="success" :bordered="false">
                    {{ t('setting.sessions.current') }}
                  </n-tag>
                </div>
                <div class="device-meta">
                  <span v-if="device.lastSeenIp">IP: {{ device.lastSeenIp }}</span>
                  <span v-if="device.lastSeenTs">
                    {{ t('setting.sessions.last_active') }}: {{ formatRelativeTime(device.lastSeenTs) }}
                  </span>
                </div>
              </div>
            </div>
            <div class="device-actions">
              <n-button size="tiny" @click="showRenameDialog(device)">{{ t('setting.sessions.rename') }}</n-button>
              <n-button size="tiny" type="error" @click="handleDeleteDevice(device)">
                {{ t('setting.sessions.logout') }}
              </n-button>
            </div>
          </div>
        </div>
        <n-empty v-else :description="t('setting.sessions.no_other_devices')" />
      </n-spin>
    </div>

    <n-divider />

    <div class="settings-section">
      <h3 class="section-title">{{ t('setting.sessions.security_actions') }}</h3>
      <div class="setting-item">
        <div class="setting-info">
          <span class="setting-label">{{ t('setting.sessions.logout_all_other_devices') }}</span>
          <span class="setting-desc">{{ t('setting.sessions.logout_all_other_devices_desc') }}</span>
        </div>
        <n-button size="small" type="warning" @click="handleLogoutAllDevices" :disabled="otherDevices.length === 0">
          {{ t('setting.sessions.logout_all_action') }}
        </n-button>
      </div>
    </div>
  </div>

  <n-drawer v-model:show="renameDialogVisible" placement="right" :width="380">
    <n-drawer-content :title="t('setting.sessions.rename_device_title')" closable>
      <n-form>
        <n-form-item :label="t('setting.sessions.device_name')">
          <n-input v-model:value="newDeviceName" :placeholder="t('setting.sessions.device_name_placeholder')" />
        </n-form-item>
      </n-form>
      <template #footer>
        <div class="flex justify-end gap-12px">
          <n-button @click="renameDialogVisible = false">{{ t('setting.common.cancel') }}</n-button>
          <n-button type="primary" @click="handleRenameDevice" :loading="renaming">
            {{ t('setting.common.confirm') }}
          </n-button>
        </div>
      </template>
    </n-drawer-content>
  </n-drawer>

  <n-modal
    v-model:show="passwordDialogVisible"
    preset="card"
    class="w-420px"
    :title="t('setting.sessions.uia_password_title')">
    <div class="uia-password-desc">{{ t('setting.sessions.uia_password_desc') }}</div>
    <n-input
      v-model:value="uiaPassword"
      type="password"
      show-password-on="click"
      :placeholder="t('setting.sessions.uia_password_placeholder')"
      @keyup.enter="submitUiaPassword" />
    <template #footer>
      <div class="flex justify-end gap-12px">
        <n-button @click="cancelUia">{{ t('setting.common.cancel') }}</n-button>
        <n-button type="primary" :loading="uiaSubmitting" @click="submitUiaPassword">
          {{ t('setting.common.confirm') }}
        </n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue'
import {
  NButton,
  NDivider,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSpin,
  NTag,
  useDialog
} from 'naive-ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import ErrorState from '@/components/common/ErrorState.vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useWindowSessionReady } from '@/composables/common/useWindowSessionReady'
import { useAccount } from '@/composables/user/useAccount'
import { type DeviceInfo, matrixAccountService } from '@/services/matrix/user/MatrixAccountService'
import { useMatrixStore } from '@/stores/domains/chat/matrix'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('SessionSettings')

defineOptions({
  name: 'SessionSettings'
})

const { showFeedback } = useActionFeedback()
const dialog = useDialog()
const { t, locale } = useI18n()
const { getDevices, deleteDevice, deleteDevices } = useAccount()
const matrixStore = useMatrixStore()
const { ensureSessionReady } = useWindowSessionReady()

const loading = ref(false)
// 读取失败不能落成空列表：否则「读不到设备」会被渲染成「没有其他设备」的假空态
const loadFailed = ref(false)
const renaming = ref(false)
const devices = ref<DeviceInfo[]>([])
const renameDialogVisible = ref(false)
const newDeviceName = ref('')
const editingDevice = ref<DeviceInfo | null>(null)

// UIA（User-Interactive Authentication）：服务端删除设备要求二次认证，
// 首次调用会抛 UIAError，这里收集设备与 session 后弹窗让用户输入密码重试。
const passwordDialogVisible = ref(false)
const uiaPassword = ref('')
const uiaSubmitting = ref(false)
const pendingDeleteIds = ref<string[]>([])
const pendingUiaSession = ref<string | undefined>(undefined)

interface UiaErrorLike {
  name?: string
  data?: { session?: string }
}

interface PasswordAuthData {
  type: string
  identifier: { type: string; user?: string }
  password: string
  session?: string
  [key: string]: unknown
}

function extractUiaData(error: unknown): { session?: string } | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as UiaErrorLike
  if (candidate.name !== 'UIAError') return null
  return candidate.data ?? {}
}

const currentDeviceId = computed(() => matrixStore.deviceId)

const currentDevice = computed(() => {
  return devices.value.find((d: DeviceInfo) => d.deviceId === currentDeviceId.value)
})

const otherDevices = computed(() => {
  return devices.value
    .filter((d: DeviceInfo) => d.deviceId !== currentDeviceId.value)
    .sort((a, b) => (b.lastSeenTs || 0) - (a.lastSeenTs || 0))
})

function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return t('setting.sessions.unknown')
  const now = Date.now()
  const diff = now - timestamp
  const minutes = Math.floor(diff / 60000)
  const hours = Math.floor(diff / 3600000)
  const days = Math.floor(diff / 86400000)

  if (minutes < 1) return t('setting.sessions.just_now')
  if (minutes < 60) return t('setting.sessions.minutes_ago', { count: minutes })
  if (hours < 24) return t('setting.sessions.hours_ago', { count: hours })
  if (days < 30) return t('setting.sessions.days_ago', { count: days })
  return formatDate(timestamp)
}

onMounted(async () => {
  // 独立 WebView 窗口需要先恢复 MatrixClient 实例，否则 getClient() 返回 null
  // 导致 BaseMatrixService.getClient() 抛出 client_not_initialized 错误。
  // 恢复统一走 `useWindowSessionReady()`（幂等、每窗口一次）。
  const sessionState = await ensureSessionReady()
  logger.info(`[SessionSettings] session state=${sessionState}; loading device list`)
  await loadDevices()
})

async function loadDevices() {
  loading.value = true
  loadFailed.value = false
  try {
    devices.value = await getDevices()
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    logger.error('[SessionSettings] Failed to load device list:', msg)
    // 有缓存时保留旧列表（仅提示失败），没有缓存才进入错误态，避免把「读不到」渲染成「没有其他设备」
    if (devices.value.length === 0) {
      loadFailed.value = true
    }
    showFeedback(t('setting.sessions.fetch_failed'), 'error')
  } finally {
    loading.value = false
  }
}

function getDeviceIcon(device: DeviceInfo): string {
  const ua = device.lastSeenUserAgent?.toLowerCase() || ''
  if (ua.includes('mobile') || ua.includes('android') || ua.includes('iphone')) {
    return 'mdi:cellphone'
  }
  if (ua.includes('tablet') || ua.includes('ipad')) {
    return 'mdi:tablet'
  }
  return 'mdi:laptop'
}

function formatDate(timestamp: number): string {
  if (!timestamp) return t('setting.sessions.unknown')
  const resolvedLocale = locale.value === 'en' ? 'en-US' : locale.value
  return new Date(timestamp).toLocaleString(resolvedLocale)
}

function showRenameDialog(device: DeviceInfo | undefined) {
  if (!device) return
  editingDevice.value = device
  newDeviceName.value = device.displayName || ''
  renameDialogVisible.value = true
}

async function handleRenameDevice() {
  if (!editingDevice.value || !newDeviceName.value.trim()) {
    showFeedback(t('setting.sessions.enter_device_name'), 'warning')
    return
  }

  renaming.value = true
  try {
    await matrixAccountService.setDeviceName(editingDevice.value.deviceId, newDeviceName.value.trim())
    showFeedback(t('setting.sessions.device_name_updated'), 'success')
    renameDialogVisible.value = false
    await loadDevices()
  } catch (error) {
    showFeedback(t('setting.sessions.rename_failed'), 'error')
  } finally {
    renaming.value = false
  }
}

function handleDeleteDevice(device: DeviceInfo) {
  dialog.warning({
    title: t('setting.sessions.logout_device_title'),
    content: t('setting.sessions.logout_device_confirm', { name: device.displayName || device.deviceId }),
    positiveText: t('setting.sessions.logout_confirm'),
    negativeText: t('setting.common.cancel'),
    onPositiveClick: async () => {
      await requestDeleteDevices([device.deviceId])
    }
  })
}

function handleLogoutAllDevices() {
  const deviceIds = otherDevices.value.map((d) => d.deviceId)
  if (deviceIds.length === 0) return

  dialog.warning({
    title: t('setting.sessions.logout_all_other_devices'),
    content: t('setting.sessions.logout_all_confirm_with_count', { count: String(deviceIds.length) }),
    positiveText: t('setting.sessions.logout_confirm'),
    negativeText: t('setting.common.cancel'),
    onPositiveClick: async () => {
      await requestDeleteDevices(deviceIds)
    }
  })
}

async function requestDeleteDevices(deviceIds: string[]) {
  try {
    await executeDelete(deviceIds)
    reportDeleteSuccess(deviceIds)
  } catch (error) {
    const uia = extractUiaData(error)
    if (uia) {
      // 需要交互式认证：保留待删除设备与 UIA session，等用户输入密码后重试
      pendingDeleteIds.value = deviceIds
      pendingUiaSession.value = uia.session
      uiaPassword.value = ''
      passwordDialogVisible.value = true
      return
    }
    showDeleteFailure(deviceIds)
  }
}

async function executeDelete(deviceIds: string[], auth?: PasswordAuthData) {
  if (deviceIds.length === 1) {
    await deleteDevice(deviceIds[0], auth)
  } else {
    await deleteDevices(deviceIds, auth)
  }
}

function reportDeleteSuccess(deviceIds: string[]) {
  showFeedback(
    deviceIds.length === 1
      ? t('setting.sessions.device_logged_out')
      : t('setting.sessions.all_other_devices_logged_out'),
    'success'
  )
  void loadDevices()
}

function showDeleteFailure(deviceIds: string[]) {
  showFeedback(
    deviceIds.length === 1 ? t('setting.sessions.logout_failed') : t('setting.sessions.logout_all_failed'),
    'error'
  )
}

async function submitUiaPassword() {
  if (!uiaPassword.value) {
    showFeedback(t('setting.sessions.password_empty'), 'warning')
    return
  }

  const deviceIds = pendingDeleteIds.value
  uiaSubmitting.value = true
  try {
    const userId = matrixStore.userId
    await executeDelete(deviceIds, {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', ...(userId ? { user: userId } : {}) },
      password: uiaPassword.value,
      ...(pendingUiaSession.value ? { session: pendingUiaSession.value } : {})
    })
    passwordDialogVisible.value = false
    pendingDeleteIds.value = []
    pendingUiaSession.value = undefined
    uiaPassword.value = ''
    reportDeleteSuccess(deviceIds)
  } catch (error) {
    const uia = extractUiaData(error)
    if (uia) {
      // 密码错误会再次返回 401/UIA，保留最新 session 让用户可以重试
      pendingUiaSession.value = uia.session ?? pendingUiaSession.value
      showFeedback(t('setting.sessions.password_incorrect'), 'error')
      return
    }
    passwordDialogVisible.value = false
    showDeleteFailure(deviceIds)
  } finally {
    uiaSubmitting.value = false
  }
}

function cancelUia() {
  passwordDialogVisible.value = false
  uiaPassword.value = ''
  pendingDeleteIds.value = []
  pendingUiaSession.value = undefined
}
</script>

<style scoped>
.session-settings {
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

.current-device {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-4);
  background-color: var(--tjg-color-info-100);
  border-radius: var(--tjg-radius-sm);
}

.device-list {
  display: flex;
  flex-direction: column;
  gap: var(--tjg-space-2);
}

.device-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--tjg-space-3) var(--tjg-space-4);
  background-color: var(--tjg-settings-card-bg);
  border-radius: var(--tjg-radius-sm);
}

.device-info {
  display: flex;
  align-items: center;
  gap: var(--tjg-space-3);
}

.device-details {
  display: flex;
  flex-direction: column;
}

.device-name {
  font-size: var(--tjg-font-size-base);
  font-weight: var(--tjg-font-weight-medium);
  color: var(--tjg-text-primary);
}

.device-id,
.device-meta {
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-quaternary);
}

.device-meta {
  display: flex;
  gap: var(--tjg-space-3);
}

.device-actions {
  display: flex;
  gap: var(--tjg-space-2);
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

.uia-password-desc {
  margin-bottom: var(--tjg-space-3);
  font-size: var(--tjg-font-size-sm);
  color: var(--tjg-text-secondary);
}
</style>
