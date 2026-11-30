<template>
  <div class="session-settings">
    <SessionSettingsDevices
      :current-device="currentDevice"
      :other-devices="otherDevices"
      :current-device-id="currentDeviceId"
      :loading="loading"
      :load-failed="loadFailed"
      :device-icon="getDeviceIcon"
      :format-time="formatRelativeTime"
      :logout-all-disabled="otherDevices.length === 0"
      @retry="loadDevices"
      @rename="showRenameDialog"
      @delete="handleDeleteDevice"
      @logout-all="handleLogoutAllDevices" />
  </div>

  <SessionSettingsRenameDrawer
    v-model:show="renameDialogVisible"
    v-model:name="newDeviceName"
    :renaming="renaming"
    @confirm="handleRenameDevice" />

  <SessionSettingsUiaDialog
    v-model:show="passwordDialogVisible"
    v-model:password="uiaPassword"
    :submitting="uiaSubmitting"
    @submit="submitUiaPassword"
    @cancel="cancelUia" />
</template>

<script setup lang="ts">
import { useDialog } from 'naive-ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useWindowSessionReady } from '@/composables/common/useWindowSessionReady'
import { useAccount } from '@/composables/user/useAccount'
import { type DeviceInfo, matrixAccountService } from '@/services/matrix/user/MatrixAccountService'
import { useMatrixStore } from '@/stores/domains/chat/matrix'
import { createLogger } from '@/utils/Logger'
import SessionSettingsDevices from './SessionSettingsDevices.vue'
import SessionSettingsRenameDrawer from './SessionSettingsRenameDrawer.vue'
import SessionSettingsUiaDialog from './SessionSettingsUiaDialog.vue'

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
</style>
