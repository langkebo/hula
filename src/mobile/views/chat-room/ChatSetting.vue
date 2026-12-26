<template>
  <AutoFixHeightPage :show-footer="false">
    <template #header>
      <HeaderBar
        :isOfficial="false"
        border
        :hidden-right="true"
        :room-name="t('mobile_chat_setting.title', { t: title })" />
    </template>

    <template #container>
      <div class="flex flex-col overflow-auto h-full">
        <div class="flex flex-col gap-15px py-15px px-20px flex-1 min-h-0 z-1">
          <div class="bg-[--tjg-surface-panel] rounded-10px p-0">
            <div
              v-clickable
              class="flex py-10px rounded-10px w-full items-center gap-10px"
              data-testid="chat-setting-group-avatar"
              @click="clickInfo">
              <!-- 群头像 -->
              <div class="flex justify-center">
                <div class="rounded-full relative bg-[--tjg-surface-panel] w-38px h-38px overflow-hidden ml-10px">
                  <img
                    class="absolute size-38px rounded-full object-cover centered-overlay"
                    :src="AvatarUtils.getAvatarUrl(activeItem?.avatar || '')"
                    :alt="t('mobile_contact.avatar.group')"
                    @error="($event.target as HTMLImageElement).src = '/logo.png'" />
                </div>
                <input
                  v-if="isGroup"
                  ref="fileInput"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  class="hidden"
                  @change="handleFileChange" />
                <AvatarCropper
                  ref="cropperRef"
                  v-model:show="showCropper"
                  :image-url="localImageUrl"
                  @crop="handleCrop" />
              </div>

              <div class="text-14px flex items-center h-full gap-5px">
                <span>
                  {{ activeItem?.name || '' }}
                </span>
                <span v-if="activeItem?.hotFlag === 1">
                  <svg class="w-18px h-18px iconpark-icon text-[--tjg-color-primary-500]" aria-hidden="true">
                    <use href="#auth"></use>
                  </svg>
                </span>
              </div>
            </div>
          </div>

          <!-- 群成员与管理入口：权限判定仍由父组件完成 -->
          <ChatSettingMemberSection
            :show="isGroup"
            :show-manage-entry="isGroup && groupStore.isAdminOrLord() && globalStore.currentSessionRoomId !== '1'"
            @manage-members="toManageGroupMember" />

          <div
            v-clickable
            class="bg-[--tjg-surface-panel] rounded-10px p-15px cursor-pointer"
            @click="handleSearchChatContent">
            {{ t('mobile_chat_setting.search_history') }}
          </div>

          <!-- 群公告 & 信息 -->
          <ChatSettingRoomInfo
            :avatar-mxc="avatarValue"
            :can-edit="isGroup && groupStore.isAdminOrLord()"
            :group-info="groupInfo"
            :announcements="announList"
            :initial-remark="initialRoomRemark"
            :announcements-error="announError"
            :group-info-error="groupInfoLoadFailed"
            @retry-announcements="handleLoadGroupAnnoun"
            @retry-group-info="loadGroupDetails" />

          <!-- 设置 -->
          <ChatSettingToggles
            :can-upgrade="isGroup && roomUpgradeFlow.canUpgrade.value"
            :current-version="roomUpgradeFlow.currentVersion.value"
            :can-manage="isGroup && listMgmt.canManage.value"
            :allowlist-count="listMgmt.allowlistCount.value"
            :denylist-count="listMgmt.denylistCount.value"
            @upgrade="showRoomUpgrade = true"
            @manage="openListManagement" />

          <van-button
            plain
            class="cursor-pointer text-red text-14px rounded-10px w-full mb-20px"
            @click="handleClearHistory">
            {{ t('mobile_chat_setting.delete_chat_history') }}
          </van-button>

          <div class="mt-auto flex justify-center mb-20px">
            <van-button
              class="w-full"
              v-if="isGroup && globalStore.currentSessionRoomId !== '1'"
              plain
              round
              type="danger"
              size="large"
              @click="handleExit">
              {{
                isGroup
                  ? isLord
                    ? t('mobile_chat_setting.disband_group')
                    : t('mobile_chat_setting.leave_group')
                  : t('mobile_chat_setting.delete_friend')
              }}
            </van-button>
            <div class="h-1px"></div>
          </div>
        </div>
      </div>
    </template>
  </AutoFixHeightPage>
  <MobileRoomUpgradeDialog
    v-model:visible="showRoomUpgrade"
    :room-id="currentSessionRoomId"
    :can-upgrade="!!isAdmin"
    @upgraded="handleRoomUpgraded" />
  <MobileListManagementDialog
    v-model:visible="showListManagement"
    :room-id="currentSessionRoomId"
    :can-manage="!!isAdmin"
    :initial-tab="listManagementTab" />
</template>

<script setup lang="ts">
import { showConfirmDialog } from 'vant'
import { useI18n } from 'vue-i18n'
import MobileListManagementDialog from '#/views/chat-room/MobileListManagementDialog.vue'
import MobileRoomUpgradeDialog from '#/views/chat-room/MobileRoomUpgradeDialog.vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { useRoomListManagement } from '@/composables/room/useRoomListManagement'
import { useRoomUpgradeFlow } from '@/composables/room/useRoomUpgradeFlow'
import { useAvatarUpload } from '@/composables/user/useAvatarUpload'
import { MittEnum, RoomTypeEnum, TauriCommand } from '@/enums'
import ChatSettingRoomInfo from '@/mobile/views/chat-room/components/ChatSettingRoomInfo.vue'
import ChatSettingToggles from '@/mobile/views/chat-room/components/ChatSettingToggles.vue'
import ChatSettingMemberSection from '@/mobile/views/chat-room/setting/ChatSettingMemberSection.vue'
import router from '@/router'
import type { UserItem } from '@/services/types'
import { useAnnouncementStore } from '@/stores/domains/chat/announcement'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useContactStore } from '@/stores/domains/chat/contacts'
import type { MatrixGroupInfo } from '@/stores/domains/chat/group'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useUserStore } from '@/stores/domains/user/user'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { createLogger } from '@/utils/Logger'
import { invokeWithErrorHandler } from '@/utils/TauriInvokeHandler'

const logger = createLogger('ChatSetting')

defineOptions({
  name: 'mobileChatSetting'
})

const { t } = useI18n()
const { showFeedback } = useActionFeedback()

const chatStore = useChatStore()
const globalStore = useGlobalStore()
const groupStore = useGroupStore()
const announcementStore = useAnnouncementStore()
const contactStore = useContactStore()
const userStore = useUserStore()
const { currentSessionRoomId } = storeToRefs(globalStore)

type GroupAnnouncementListResponse = Awaited<ReturnType<typeof announcementStore.getGroupAnnouncementList>>
type GroupAnnouncementListItem = GroupAnnouncementListResponse['records'][number]

const title = computed(() =>
  isGroup.value ? t('mobile_chat_setting.type.group') : t('mobile_chat_setting.type.single_chat')
)
const isGroup = computed(() => globalStore.currentSession?.type === RoomTypeEnum.GROUP)

const isLord = computed(() => {
  // 角色口径统一走群 store：本地 roleId 映射是 0=群主/1=管理员/2=普通，
  // 与 RoleEnum(1/2/3) 不同，直接比较数字会把管理员判成群主、普通成员判成管理员
  return groupStore.isCurrentLord(userStore.userInfo?.uid ?? '')
})
const isAdmin = computed(() => {
  return groupStore.isAdmin(userStore.userInfo?.uid ?? '')
})

const showRoomUpgrade = ref(false)
const roomUpgradeFlow = useRoomUpgradeFlow({
  roomId: currentSessionRoomId.value,
  canUpgrade: isAdmin.value
})

const showListManagement = ref(false)
const listManagementTab = ref<'allowlist' | 'denylist'>('allowlist')
const listMgmt = useRoomListManagement({
  roomId: currentSessionRoomId.value,
  canManage: isAdmin.value
})

const openListManagement = (tab: 'allowlist' | 'denylist') => {
  listManagementTab.value = tab
  showListManagement.value = true
}

const announError = ref(false)
const announNum = ref(0)
const isAddAnnoun = ref(false)
const announList = ref<GroupAnnouncementListItem[]>([])

const groupInfo = ref<MatrixGroupInfo | null>(null)
/** 群资料读取失败标记：失败时不能把 null 当成「无群名」渲染 */
const groupInfoLoadFailed = ref(false)
const avatarValue = ref('')
const initialRoomRemark = ref('')
const options = ref<Array<{ name: string; src: string }>>([])
const { currentSession: activeItem } = storeToRefs(globalStore)
const friend = computed(() => contactStore.contactsList.find((item) => item.userId === activeItem.value?.detailId))

const {
  localImageUrl,
  showCropper,
  openAvatarCropper,
  handleFileChange,
  handleCrop: onCrop
} = useAvatarUpload({
  onSuccess: async (mxcUrl) => {
    const roomId = currentSessionRoomId.value
    if (!roomId) return
    const ok = await groupStore.setRoomAvatar(roomId, mxcUrl)
    if (!ok) {
      showFeedback(t('mobile_chat_setting.setting_failed'), 'error')
      return
    }
    avatarValue.value = mxcUrl
    if (activeItem.value) {
      activeItem.value.avatar = mxcUrl
    }
    chatStore.updateSession(roomId, { avatar: mxcUrl })
    showFeedback(t('mobile_chat_setting.group_avatar_updated'), 'success')
  }
})

const handleCrop = async (cropBlob: Blob) => {
  await onCrop(cropBlob)
}

const toManageGroupMember = () => {
  router.push({ name: 'manageGroupMember' })
}

async function handleClearHistory() {
  const roomId = currentSessionRoomId.value
  if (!roomId) {
    showFeedback(t('mobile_chat_setting.session_not_ready'), 'warning')
    return
  }

  try {
    await showConfirmDialog({
      title: t('components.common.confirm'),
      message: t('mobile_chat_setting.confirm_clear_history'),
      confirmButtonText: t('components.common.confirm'),
      cancelButtonText: t('components.common.cancel')
    })
  } catch {
    return
  }

  try {
    await invokeWithErrorHandler<number>(TauriCommand.DELETE_ROOM_MESSAGES, { roomId })
    chatStore.clearRoomHistory(roomId)
    showFeedback(t('mobile_chat_setting.clear_history_success'), 'success')
  } catch (error) {
    logger.error('Failed to clear chat history:', error)
    showFeedback(t('mobile_chat_setting.clear_history_failed'), 'error')
  }
}

async function handleExit() {
  try {
    await showConfirmDialog({
      title: t('components.common.confirm'),
      message: isGroup.value
        ? isLord.value
          ? t('mobile_chat_setting.confirm_disband_group')
          : t('mobile_chat_setting.confirm_leave_group')
        : t('mobile_chat_setting.confirm_delete_friend')
    })

    const session = activeItem.value
    if (!session) {
      showFeedback(t('mobile_chat_setting.session_not_exist'), 'warning')
      return
    }
    try {
      if (isGroup.value) {
        if (isLord.value) {
          if (currentSessionRoomId.value === '1') {
            showFeedback(t('mobile_chat_setting.disband_channel_failed'), 'warning')
            return
          }
          groupStore.dissolveGroup(currentSessionRoomId.value).then(() => {
            showFeedback(t('mobile_chat_setting.group_disbanded'), 'success')
            chatStore.removeSession(currentSessionRoomId.value)
            useMitt.emit(MittEnum.DELETE_SESSION, currentSessionRoomId.value)
          })
        } else {
          if (currentSessionRoomId.value === '1') {
            showFeedback(t('mobile_chat_setting.leave_channel_failed'), 'warning')
            return
          }
          groupStore.exitGroup(currentSessionRoomId.value).then(() => {
            showFeedback(t('mobile_chat_setting.group_left'), 'success')
            chatStore.removeSession(currentSessionRoomId.value)
            useMitt.emit(MittEnum.DELETE_SESSION, currentSessionRoomId.value)
          })
        }
      } else {
        const detailId = session.detailId
        if (!detailId) {
          showFeedback(t('mobile_chat_setting.get_friend_info_failed'), 'warning')
          return
        }
        await contactStore.onDeleteFriend(detailId)
        showFeedback(t('mobile_chat_setting.delete_friend_success'), 'success')
      }
      router.push('/mobile/message')
    } catch (error) {
      logger.error('Operation failed:', error)
    }
  } catch {
    // user cancelled
  }
}

/**
 * 房间升级完成后旧 roomId 已失效，必须跳到替代房间，否则停留在已废弃的房间设置页。
 * 用 replace 而不是 push：返回键不应回到旧房间。
 */
const handleRoomUpgraded = (replacementRoomId: string) => {
  showRoomUpgrade.value = false
  logger.info('Room upgraded, switching to replacement room:', replacementRoomId)
  router.replace({ name: 'mobileChatMain', params: { roomId: replacementRoomId } })
}

const clickInfo = () => {
  if (isGroup.value) {
    if (!groupStore.isAdminOrLord()) {
      showFeedback(t('mobile_chat_setting.group_manage_no_permission'), 'warning')
      return
    }
    openAvatarCropper()
  } else {
    const detailId = activeItem.value?.detailId
    if (!detailId) {
      showFeedback(t('mobile_chat_setting.session_not_ready'), 'warning')
      return
    }
    router.push(`/mobile/mobileFriends/friendInfo/${detailId}`)
  }
}

const handleLoadGroupAnnoun = async () => {
  const roomId = globalStore.currentSessionRoomId
  if (!roomId) {
    logger.error('No roomId for current session')
    return
  }
  announError.value = false
  isAddAnnoun.value = isLord.value || isAdmin.value
  try {
    const data = await announcementStore.getGroupAnnouncementList(roomId, 1, 10)
    // store 内部吞掉异常、只置失败标志，返回值永远是真值对象，必须读回标志判断
    announError.value = announcementStore.announError
    if (announError.value) {
      // 保留已加载的列表，避免失败时把公告清空伪装成「暂无公告」
      return
    }
    if (data) {
      announList.value = data.records
      if (announList.value && announList.value.length > 0) {
        const topAnnouncement = announList.value.find((item) => item.top)
        if (topAnnouncement) {
          announList.value = [topAnnouncement, ...announList.value.filter((item) => !item.top)]
        }
      }
      announNum.value = data.total
    }
  } catch (error) {
    logger.error('Failed to load group announcements:', error)
    announError.value = true
  }
}

/** 读取群资料与成员；失败或返回空时置错误态，由子组件提供重试入口 */
const loadGroupDetails = async () => {
  const roomId = globalStore.currentSessionRoomId
  groupInfoLoadFailed.value = false
  try {
    const response = await groupStore.loadGroupInfo(roomId)
    await groupStore.loadRoomMembers(roomId, true)

    if (!response) {
      groupInfoLoadFailed.value = true
      return
    }

    groupInfo.value = response
    avatarValue.value = response.avatar || response.avatarUrl || ''
    await fetchGroupMembers(roomId)
  } catch (error) {
    logger.error('Failed to fetch group details:', error)
    groupInfoLoadFailed.value = true
  }
}

const fetchGroupMembers = async (roomId: string) => {
  try {
    const userList = groupStore.getUserListByRoomId(roomId)
    const memberDetails = userList.map((member: UserItem) => {
      const userInfo = groupStore.getUserInfo(member.uid)!
      return {
        name: userInfo.name || member.name || member.uid,
        src: userInfo.avatar || member.avatar
      }
    })

    options.value = memberDetails
  } catch (error) {
    logger.error('Failed to fetch group members:', error)
  }
}

const handleSearchChatContent = () => {
  router.push({
    name: 'mobileSearchChatContent'
  })
}

onMounted(async () => {
  await handleLoadGroupAnnoun()
  if (isGroup.value) {
    await loadGroupDetails()
  } else {
    initialRoomRemark.value = friend.value?.remark || ''
  }
})
</script>

<style scoped lang="scss">
.centered-overlay {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
}
</style>
