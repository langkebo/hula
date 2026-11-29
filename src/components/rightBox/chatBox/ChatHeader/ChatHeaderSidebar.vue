<template>
  <n-drawer
    :show="visible"
    :width="320"
    placement="right"
    :mask-closable="true"
    @update:show="(v: boolean) => emit('update:visible', v)">
    <n-drawer-content :title="drawerTitle" closable>
      <div class="sidebar-content">
        <div v-if="isGroup" class="group-info-section">
          <div class="info-item">
            <span class="label">{{ t('home.chat_header.group_name') }}</span>
            <div class="value-row">
              <span v-clickable v-if="!isEditingName" class="value" @click="startEditName">
                {{ groupName }}
              </span>
              <n-input
                v-else
                v-model:value="editingName"
                size="small"
                :placeholder="t('home.chat_header.input_group_name')"
                @blur="handleUpdateName"
                @keyup.enter="handleUpdateName" />
              <n-button
                v-if="!isEditingName && isGroupOwner"
                quaternary
                circle
                size="tiny"
                :aria-label="t('common.edit')"
                @click="startEditName">
                <template #icon>
                  <n-icon size="14">
                    <svg aria-hidden="true"><use href="#edit"></use></svg>
                  </n-icon>
                </template>
              </n-button>
            </div>
          </div>

          <div class="info-item">
            <span class="label">{{ t('home.chat_header.my_name_in_group') }}</span>
            <div class="value-row">
              <n-input
                :value="localMyNameDraft"
                size="small"
                :placeholder="t('home.chat_header.input_my_name')"
                @update:value="handleLocalMyNameInput"
                @blur="handleUpdateMyName"
                @keyup.enter="handleUpdateMyName" />
            </div>
          </div>

          <div class="info-item">
            <span class="label">{{ t('home.chat_header.group_members') }}</span>
            <div class="member-list">
              <!-- 头像需经 AvatarUtils 解析 mxc:// 与默认头像，直接绑 mxc 地址会渲染成灰圆点 -->
              <n-avatar
                v-for="user in memberList"
                :key="user.uid"
                :src="resolveAvatarUrl(user.uid)"
                :size="32"
                round
                :title="user.name || user.uid" />
            </div>
          </div>
        </div>

        <div v-else class="user-info-section">
          <div class="info-item">
            <span class="label">{{ t('home.chat_header.remark') }}</span>
            <div class="value-row">
              <n-input
                :value="localRemarkDraft"
                size="small"
                :placeholder="t('home.chat_header.input_remark')"
                @update:value="handleLocalRemarkInput" />
            </div>
          </div>
        </div>

        <n-divider />

        <div class="settings-section">
          <div v-clickable class="setting-item" @click="handlePinRoom">
            <span class="setting-label">{{ t('home.chat_header.pin_room') }}</span>
            <!-- 开关自身可点：stop 阻止冒泡到整行，避免一次点击触发两次切换 -->
            <span @click.stop>
              <n-switch :value="isPinned" size="small" @update:value="handlePinRoom" />
            </span>
          </div>

          <AntiScreenshotSetting :room-id="roomId ?? null" />

          <div class="setting-item">
            <span class="setting-label">{{ t('home.chat_header.sidebar.group.message_settings.title') }}</span>
            <n-select
              v-model:value="messageSettingValue"
              :options="messageOptions"
              size="small"
              class="w-[120px]"
              @update:value="handleMuteChange" />
          </div>

          <div v-clickable class="setting-item danger" @click="handleClearMessages">
            <span class="setting-label">{{ t('home.chat_header.clear_messages') }}</span>
            <n-icon size="18">
              <svg aria-hidden="true"><use href="#delete"></use></svg>
            </n-icon>
          </div>
        </div>

        <n-divider />

        <div class="actions-section">
          <n-button v-if="!isGroup && showDeleteFriend" type="error" block @click="handleDeleteFriend">
            {{ t('home.chat_header.delete_friend') }}
          </n-button>
          <n-button type="error" block @click="handleDeleteRoom">
            {{ t('home.chat_header.delete_room') }}
          </n-button>
        </div>
      </div>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useUserAvatar } from '@/composables/user/useUserAvatar'
import type { UserItem } from '@/services/types'
import AntiScreenshotSetting from './AntiScreenshotSetting.vue'

const props = defineProps<{
  visible: boolean
  isGroup: boolean
  isGroupOwner: boolean
  groupName: string
  localMyName: string
  localRemark: string
  memberList: UserItem[]
  isPinned: boolean
  /** 房间当前是否已静音（来自 push rule），用于回显「群消息设置」下拉 */
  isMuted: boolean
  showDeleteFriend: boolean
  messageOptions: Array<{ label: string; value: string }>
  /** 当前房间；为空时房间级设置（如防截屏）不渲染 */
  roomId?: string | null
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'update:localMyName', value: string): void
  (e: 'update:localRemark', value: string): void
  (e: 'update-name', name: string): void
  (e: 'update-my-name', name: string): void
  (e: 'pin-room'): void
  (e: 'mute-change', type: string): void
  (e: 'clear-messages'): void
  (e: 'delete-friend'): void
  (e: 'delete-room'): void
}>()

const { t } = useI18n()
const { resolveAvatarUrl } = useUserAvatar()

const isEditingName = ref(false)
const editingName = ref('')
const messageSettingValue = ref('notification')
const localMyNameDraft = ref('')
const localRemarkDraft = ref('')

const drawerTitle = computed(() => (props.isGroup ? t('home.chat_header.group_info') : t('home.chat_header.chat_info')))

watch(
  () => props.visible,
  (val) => {
    if (val) {
      editingName.value = props.groupName
      localMyNameDraft.value = props.localMyName
      localRemarkDraft.value = props.localRemark
      messageSettingValue.value = props.isMuted ? 'shield' : 'notification'
    }
  }
)

watch(
  () => props.isMuted,
  (val) => {
    if (props.visible) {
      messageSettingValue.value = val ? 'shield' : 'notification'
    }
  }
)

watch(
  () => props.localMyName,
  (val) => {
    localMyNameDraft.value = val
  }
)

watch(
  () => props.localRemark,
  (val) => {
    localRemarkDraft.value = val
  }
)

const startEditName = () => {
  isEditingName.value = true
  editingName.value = props.groupName
}

const handleUpdateName = () => {
  if (editingName.value.trim() && editingName.value !== props.groupName) {
    emit('update-name', editingName.value.trim())
  }
  isEditingName.value = false
}

const handleUpdateMyName = () => {
  emit('update-my-name', localMyNameDraft.value.trim())
}

const handleLocalMyNameInput = (value: string) => {
  localMyNameDraft.value = value
  emit('update:localMyName', value)
}

const handleLocalRemarkInput = (value: string) => {
  localRemarkDraft.value = value
  emit('update:localRemark', value)
}

const handlePinRoom = () => emit('pin-room')
const handleMuteChange = (type: string) => emit('mute-change', type)
const handleClearMessages = () => emit('clear-messages')
const handleDeleteFriend = () => emit('delete-friend')
const handleDeleteRoom = () => emit('delete-room')
</script>

<style scoped lang="scss">
.sidebar-content {
  padding: 0 4px;
}

.info-item {
  margin-bottom: 16px;

  .label {
    display: block;
    font-size: 12px;
    color: var(--tjg-text-tertiary);
    margin-bottom: 8px;
  }

  .value-row {
    display: flex;
    align-items: center;
    gap: 8px;

    .value {
      flex: 1;
      font-size: 14px;
      cursor: pointer;

      &:hover {
        color: var(--tjg-color-primary-500);
      }
    }
  }
}

.member-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.settings-section {
  .setting-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 0;
    cursor: pointer;

    &:not(:last-child) {
      border-bottom: 1px solid var(--tjg-border-default);
    }

    &.danger {
      color: var(--tjg-color-danger-500);
    }

    .setting-label {
      font-size: 14px;
    }
  }
}

.actions-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
