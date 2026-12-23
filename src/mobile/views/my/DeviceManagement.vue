<template>
  <AutoFixHeightPage :show-footer="false">
    <template #header>
      <HeaderBar border :isOfficial="false" :hidden-right="true" :room-name="t('mobile_devices.title')" />
    </template>

    <template #container>
      <div class="flex flex-col overflow-auto h-full">
        <div v-if="loading" class="flex justify-center items-center py-40px">
          <van-loading size="24px">{{ t('mobile_devices.loading') }}</van-loading>
        </div>

        <div v-else class="flex flex-col p-16px gap-12px">
          <div class="text-14px text-[--tjg-text-secondary] mb-8px">{{ t('mobile_devices.subtitle') }}</div>

          <MobileAsyncState
            v-if="isDeviceListEmpty"
            :state="loadFailed ? 'error' : 'empty'"
            :empty-text="t('mobile_devices.empty')"
            :error-text="t('mobile_devices.load_failed')"
            min-height="240px"
            data-testid="device-empty"
            @retry="loadDevices" />

          <van-cell-group v-else inset>
            <van-cell
              v-for="device in devices"
              :key="device.deviceId"
              :title="device.displayName || t('mobile_devices.unnamed_device')"
              :label="formatDeviceLabel(device)"
              is-link
              @click="openDeviceActions(device)">
              <template #icon>
                <div
                  class="w-40px h-40px rounded-full bg-[--tjg-surface-subtle] mr-12px flex items-center justify-center">
                  <svg class="w-20px h-20px color-[--tjg-text-secondary]" aria-hidden="true">
                    <use :href="`#${getDeviceIcon()}`" />
                  </svg>
                </div>
              </template>
              <template #right-icon>
                <div class="flex items-center gap-4px">
                  <van-tag v-if="device.deviceId === currentDeviceId" type="primary" size="medium">
                    {{ t('mobile_devices.current') }}
                  </van-tag>
                  <!-- 「已验证」只认交叉签名验证；本机手动标记单独显示，避免把未做身份验证的设备说成已验证 -->
                  <van-tag
                    v-if="device.crossSigningVerified && !isCurrentDevice(device.deviceId)"
                    type="success"
                    size="medium">
                    {{ t('mobile_devices.verified') }}
                  </van-tag>
                  <van-tag
                    v-else-if="device.isVerified && !isCurrentDevice(device.deviceId)"
                    type="default"
                    size="medium">
                    {{ t('encryption.device_trust.local_only') }}
                  </van-tag>
                </div>
              </template>
            </van-cell>
          </van-cell-group>

          <!-- 安全操作区（危险操作独立分区，远离高频区域；方案 3.1.3） -->
          <div v-if="otherDevices.length > 0" class="mt-16px px-16px flex flex-col gap-8px">
            <div class="text-14px text-[--tjg-text-secondary]">{{ t('mobile_devices.danger_section') }}</div>
            <div class="text-12px text-[--tjg-text-tertiary]">{{ t('mobile_devices.logout_other_desc') }}</div>
            <van-button type="danger" block plain @click="handleLogoutOtherDevices">
              {{ t('mobile_devices.logout_other') }}
            </van-button>
          </div>

          <!-- 设备操作面板 -->
          <van-action-sheet
            v-model:show="showDeviceActionSheet"
            :title="t('mobile_devices.actions')"
            :actions="deviceActions" />

          <!-- 重命名弹窗（方案 3.1.1） -->
          <van-dialog
            v-model:show="showRenameDialog"
            :title="t('mobile_devices.rename_device')"
            show-cancel-button
            :confirm-button-text="t('common.confirm')"
            :cancel-button-text="t('common.cancel')"
            @confirm="handleRenameConfirm">
            <div class="p-16px">
              <van-field
                v-model="renameInput"
                :aria-label="t('mobile_devices.rename_device')"
                :placeholder="t('mobile_devices.rename_placeholder')"
                maxlength="64" />
            </div>
          </van-dialog>

          <!-- K-76：删除设备触发服务端 UIA（m.login.password）时的二次验证弹窗 -->
          <van-dialog
            v-model:show="uiaDialogVisible"
            :title="t('mobile_devices.uia_password_title')"
            show-cancel-button
            :confirm-button-text="t('mobile_devices.uia_password_confirm')"
            :cancel-button-text="t('common.cancel')"
            :before-close="handleUiaDialogBeforeClose">
            <div class="p-16px">
              <van-field
                v-model="uiaPassword"
                type="password"
                :aria-label="t('mobile_devices.uia_password_title')"
                :placeholder="t('mobile_devices.uia_password_placeholder')"
                maxlength="128" />
            </div>
          </van-dialog>
        </div>
      </div>
    </template>
  </AutoFixHeightPage>
</template>

<script setup lang="ts">
import { showConfirmDialog, showToast } from 'vant'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { type DeviceSessionInfo, useDeviceSessions } from '@/composables/encryption/useDeviceSessions'
import { useDeviceTrust } from '@/composables/encryption/useDeviceTrust'
import AutoFixHeightPage from '@/mobile/components/chat-room/AutoFixHeightPage.vue'
import HeaderBar from '@/mobile/components/chat-room/HeaderBar.vue'
import MobileAsyncState from '@/mobile/components/common/MobileAsyncState.vue'
import { useRefreshOnReactivate } from '@/mobile/composables/useRefreshOnReactivate'
import { buildSessionUiaAuthData } from '@/services/matrix/crypto/crossSigningLoginCredential'
import type { AuthDict } from '@/types/matrix-extensions'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('DeviceManagement')

const { t } = useI18n()

// 设备列表与写操作统一由 useDeviceSessions 提供（与加密设置页共用）
const {
  loading,
  devices,
  currentDeviceId,
  userId: currentUserId,
  otherDevices,
  isCurrentDevice,
  loadDevices: loadDeviceSessions,
  deleteDevice,
  deleteDevices,
  renameDevice
} = useDeviceSessions()
// 信任/取消信任仍走设备信任 composable
const { trustDevice, untrustDevice } = useDeviceTrust()

const showDeviceActionSheet = ref(false)
/** 加载失败与「真的没有设备」必须区分，否则空态会谎报「暂无登录设备」 */
const loadFailed = ref(false)
const selectedDevice = ref<DeviceSessionInfo | null>(null)
const showRenameDialog = ref(false)
const renameInput = ref('')

type DeviceDeleteKind = 'single' | 'other'

/** K-76：删除设备需服务端 UIA（m.login.password）；保留待删除设备与 UIA session 供密码重试。 */
const uiaDialogVisible = ref(false)
const uiaPassword = ref('')
const pendingDeleteIds = ref<string[]>([])
const pendingDeleteKind = ref<DeviceDeleteKind>('other')
const pendingUiaSession = ref<string | undefined>(undefined)

interface UiaErrorLike {
  name?: string
  data?: { session?: string }
}

function extractUiaData(error: unknown): { session?: string } | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as UiaErrorLike
  if (candidate.name !== 'UIAError') return null
  return candidate.data ?? {}
}

function buildPasswordAuth(password: string, session?: string): AuthDict {
  const userId = currentUserId.value
  return {
    type: 'm.login.password',
    password,
    ...(session ? { session } : {}),
    ...(userId ? { user: userId, identifier: { type: 'm.id.user', user: userId } } : {})
  }
}

function deleteSuccessKey(kind: DeviceDeleteKind): string {
  return kind === 'single' ? 'mobile_devices.logout_success' : 'mobile_devices.logout_other_success'
}

function deleteFailedKey(kind: DeviceDeleteKind): string {
  return kind === 'single' ? 'mobile_devices.logout_failed' : 'mobile_devices.logout_other_failed'
}

function resetUiaState(): void {
  uiaDialogVisible.value = false
  uiaPassword.value = ''
  pendingDeleteIds.value = []
  pendingUiaSession.value = undefined
  pendingDeleteKind.value = 'other'
}

async function executeDelete(deviceIds: string[], auth?: AuthDict): Promise<void> {
  if (deviceIds.length === 1) {
    if (auth) {
      await deleteDevice(deviceIds[0], auth)
    } else {
      await deleteDevice(deviceIds[0])
    }
    return
  }
  if (auth) {
    await deleteDevices(deviceIds, auth)
  } else {
    await deleteDevices(deviceIds)
  }
}

async function requestDeleteDevices(deviceIds: string[], kind: DeviceDeleteKind): Promise<void> {
  if (!deviceIds.length) return
  try {
    await executeDelete(deviceIds)
    showToast(t(deleteSuccessKey(kind)))
    return
  } catch (error) {
    const uia = extractUiaData(error)
    if (!uia) {
      logger.error('Failed to delete devices', error)
      showToast(t(deleteFailedKey(kind)))
      return
    }

    // 登录会话内保留了登录密码时，先自动完成 UIA 重试；不可用或失败再弹窗让用户输入密码。
    const sessionAuth = buildSessionUiaAuthData(currentUserId.value)
    if (sessionAuth && uia.session) {
      try {
        await executeDelete(deviceIds, { ...sessionAuth, session: uia.session })
        showToast(t(deleteSuccessKey(kind)))
        return
      } catch (retryError) {
        const retryUia = extractUiaData(retryError)
        if (!retryUia) {
          logger.error('Failed to delete devices after UIA retry', retryError)
          showToast(t(deleteFailedKey(kind)))
          return
        }
        pendingUiaSession.value = retryUia.session ?? uia.session
      }
    } else {
      pendingUiaSession.value = uia.session
    }

    pendingDeleteIds.value = deviceIds
    pendingDeleteKind.value = kind
    uiaPassword.value = ''
    uiaDialogVisible.value = true
  }
}

async function submitUiaPassword(): Promise<boolean> {
  const deviceIds = pendingDeleteIds.value
  if (!deviceIds.length) {
    resetUiaState()
    return true
  }
  if (!uiaPassword.value) {
    showToast(t('mobile_devices.uia_password_empty'))
    return false
  }

  const kind = pendingDeleteKind.value
  try {
    await executeDelete(deviceIds, buildPasswordAuth(uiaPassword.value, pendingUiaSession.value))
    showToast(t(deleteSuccessKey(kind)))
    resetUiaState()
    return true
  } catch (error) {
    const uia = extractUiaData(error)
    if (uia) {
      pendingUiaSession.value = uia.session ?? pendingUiaSession.value
      showToast(t('mobile_devices.uia_password_incorrect'))
      return false
    }
    logger.error('Failed to delete devices with UIA password', error)
    showToast(t(deleteFailedKey(kind)))
    resetUiaState()
    return true
  }
}

async function handleUiaDialogBeforeClose(action: string): Promise<boolean> {
  if (action !== 'confirm') {
    resetUiaState()
    return true
  }
  return await submitUiaPassword()
}

/** 设备列表为空：交给 MobileAsyncState 区分空态与加载失败 */
const isDeviceListEmpty = computed(() => devices.value.length === 0)

/**
 * 操作面板项。
 *
 * ⚠️ Vant 4 的 `ActionSheetAction` **只有 `name`**（就是显示文案），没有 `text`
 * 字段。原实现写的是 `{ name: 'rename', text: t(...) }`，于是弹层里直接把
 * 英文标识符渲染出来（用户看到「rename / logout」而不是「重命名设备 / 登出」）。
 *
 * 现在：`name` 放**本地化文案**（Vant 拿它显示），动作靠 `key` + `callback` 区分。
 */
interface DeviceAction {
  key: 'rename' | 'trust' | 'untrust' | 'logout'
  name: string
  callback: () => void
}

const deviceActions = computed<DeviceAction[]>(() => {
  const actions: DeviceAction[] = []
  const device = selectedDevice.value
  if (!device) {
    return actions
  }
  const push = (key: DeviceAction['key'], labelKey: string) =>
    actions.push({ key, name: t(labelKey), callback: () => void handleActionSelect({ name: key }) })

  // 方案 3.1 的原意是「当前设备不可**删除**」（在列表里点删除等于把自己踢下线），
  // 但此前写成了「当前设备不可操作」，顺手把**改名**也封了 ⇒ 单设备用户永远改不了自己这台的名字。
  // 桌面端一直允许改本机名（`SessionSettings` 的 `showRenameDialog(currentDevice)`），这里对齐。
  if (isCurrentDevice(device.deviceId)) {
    push('rename', 'mobile_devices.rename_device')
    return actions
  }

  push('rename', 'mobile_devices.rename_device')

  if (!device.isVerified) {
    push('trust', 'mobile_devices.trust_device')
  } else {
    push('untrust', 'mobile_devices.untrust_device')
  }

  // 屏蔽/解除屏蔽：SDK 未提供设备屏蔽写入 API，不再提供必然失败的操作项
  // （此前点击只会得到 "blockDevice is not a function" 类错误）

  push('logout', 'mobile_devices.logout_device')

  return actions
})

// 首次挂载加载；切 Tab 回来（keep-alive activate）时静默刷新，不闪骨架、不清列表
useRefreshOnReactivate(loadDevices, () => loadDevices({ silent: true }))

/**
 * @param options.silent 静默刷新：后台重读不为「加载失败」弹提示（列表保持原样）。
 *   用户主动操作（如注销设备）后的重读仍走默认的非静默路径。
 */
async function loadDevices(options: { silent?: boolean } = {}) {
  const loaded = await loadDeviceSessions({ silent: options.silent === true })
  loadFailed.value = !loaded
  if (!loaded && options.silent !== true) {
    showToast({ type: 'fail', message: t('mobile_devices.load_failed') })
  }
}

/**
 * 设备图标。
 *
 * 历史缺陷：原实现把 `lastSeenIp`（一个 IP 地址）当作 User-Agent 字符串去匹配
 * `mobile`/`ipad`，恒不命中而永远返回笔记本图标。设备会话没有 UA 字段，
 * 因此这里返回中性图标而不是臆测设备类型。
 */
function getDeviceIcon(): string {
  return 'devices'
}

/** 最后活跃时间：服务端回传 lastSeenTs 才展示，时间戳非法时不伪造 */
function formatLastSeen(ts: number): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString()
}

function formatDeviceLabel(device: DeviceSessionInfo): string {
  const parts: string[] = []
  if (device.lastSeenIp) {
    parts.push(device.lastSeenIp)
  }
  if (device.lastSeenTs) {
    const lastSeen = formatLastSeen(device.lastSeenTs)
    if (lastSeen) {
      parts.push(t('mobile_devices.last_active', { time: lastSeen }))
    }
  }
  return parts.join(' · ') || t('mobile_devices.no_info')
}

/** 打开某台设备的操作面板（替代原先非法的多语句内联表达式） */
function openDeviceActions(device: DeviceSessionInfo): void {
  selectedDevice.value = device
  showDeviceActionSheet.value = true
}

// 设备操作选择（信任/取消信任/屏蔽/解除屏蔽）
async function handleActionSelect(action: { name: string }) {
  if (!selectedDevice.value) return
  const device = selectedDevice.value
  const userId = currentUserId.value
  const deviceId = device.deviceId

  try {
    switch (action.name) {
      case 'trust':
        await showConfirmDialog({
          title: t('mobile_devices.trust_device'),
          message: t('mobile_devices.trust_confirm', { name: device.displayName || t('mobile_devices.unnamed_device') })
        })
        await trustDevice(userId, deviceId)
        showToast(t('mobile_devices.trust_success'))
        await loadDevices()
        break
      case 'untrust':
        await showConfirmDialog({
          title: t('mobile_devices.untrust_device'),
          message: t('mobile_devices.untrust_confirm')
        })
        await untrustDevice(userId, deviceId)
        showToast(t('mobile_devices.untrust_success'))
        await loadDevices()
        break
      case 'rename':
        renameInput.value = device.displayName || ''
        showRenameDialog.value = true
        break
      case 'logout':
        // 二次确认前先兜住「当前设备」：登出本机会把用户直接踢下线，界面上不提供该操作项，
        // 这里再做一层防御，避免旧调用路径或竞态触发自踢。
        if (isCurrentDevice(deviceId)) {
          showToast(t('mobile_devices.current_device_protected'))
          break
        }
        await showConfirmDialog({
          title: t('mobile_devices.logout_device'),
          message: t('mobile_devices.logout_confirm', {
            name: device.displayName || t('mobile_devices.unnamed_device')
          }),
          confirmButtonText: t('mobile_devices.delete_confirm.confirm'),
          cancelButtonText: t('mobile_devices.delete_confirm.cancel')
        })
        // deleteDevice 内部会重新拉取列表（不依赖本地删除），成功后 toast
        await requestDeleteDevices([deviceId], 'single')
        break
      case 'block':
      case 'unblock':
        // 不再提供这两个操作项；若被旧调用触达则明确告知能力缺失
        showToast(t('mobile_devices.block_unsupported'))
        break
    }
  } catch (error) {
    if (error !== 'cancel') {
      logger.error(`Device ${action.name} failed`, error)
      showToast(t(`mobile_devices.${action.name}_failed`))
    }
  }
  showDeviceActionSheet.value = false
}

/** 重命名确认（方案 3.1.1） */
async function handleRenameConfirm(): Promise<void> {
  const device = selectedDevice.value
  const name = renameInput.value.trim()
  if (!device) return
  if (!name) {
    showToast(t('mobile_devices.rename_empty'))
    return
  }
  try {
    await renameDevice(device.deviceId, name)
    showToast(t('mobile_devices.rename_success'))
    showRenameDialog.value = false
  } catch (error) {
    logger.error('Failed to rename device', error)
    showToast({ type: 'fail', message: t('mobile_devices.rename_failed') })
  }
}

/** 一键登出所有其他设备（方案 3.1.3） */
async function handleLogoutOtherDevices(): Promise<void> {
  const others = otherDevices.value
  if (others.length === 0) {
    showToast(t('mobile_devices.no_other_devices'))
    return
  }
  try {
    await showConfirmDialog({
      title: t('mobile_devices.logout_other_confirm.title'),
      message: t('mobile_devices.logout_other_confirm.message', { count: others.length }),
      confirmButtonText: t('mobile_devices.logout_other_confirm.confirm'),
      cancelButtonText: t('mobile_devices.logout_other_confirm.cancel')
    })
    await requestDeleteDevices(
      others.map((d) => d.deviceId),
      'other'
    )
  } catch (error) {
    if (error !== 'cancel') {
      logger.error('Failed to log out other devices', error)
      showToast({ type: 'fail', message: t('mobile_devices.logout_other_failed') })
    }
  }
}
</script>

<style scoped></style>
