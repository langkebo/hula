<template>
  <!-- 外层 ChatRoomLayout 已提供完整高度，此处不可再嵌套任何布局容器，否则键盘 inset 会叠加两次 -->
  <div class="flex w-full flex-col h-full">
    <HeaderBar
      :isOfficial="false"
      :hidden-right="true"
      :enable-default-background="false"
      :enable-shadow="false"
      :room-name="t('home.manage_group_member.title')" />

    <!-- 顶部搜索框 -->
    <div class="px-16px mt-10px">
      <van-search
        v-model="keyword"
        shape="round"
        background="transparent"
        :placeholder="t('home.manage_group_member.search_placeholder_mobile')" />
    </div>

    <!-- 成员列表：唯一滚动容器 -->
    <div class="flex-1 min-h-0 overflow-y-auto px-16px mt-10px pb-10px flex flex-col">
      <MobileAsyncState
        v-if="loadState !== 'ready'"
        :state="loadState"
        test-id="manage-group-member"
        min-height="240px"
        @retry="loadMembers" />
      <van-empty
        v-else-if="filteredMembers.length === 0"
        :description="
          keyword.trim() ? t('home.manage_group_member.empty_search') : t('home.manage_group_member.empty')
        " />
      <van-checkbox-group v-else v-model="selectedList" class="flex flex-col gap-2">
        <div
          v-for="item in filteredMembers"
          :key="item.uid"
          class="rounded-10px border overflow-hidden transition-colors duration-150"
          :class="
            selectedList.includes(item.uid)
              ? 'border-[--tjg-color-primary-300] bg-[--tjg-color-primary-100]'
              : 'border-[--tjg-border-default]'
          ">
          <div class="flex items-center gap-6px">
            <van-checkbox
              :name="item.uid"
              :disabled="!canModerate(item)"
              shape="square"
              class="flex-1 min-w-0 px-5px"
              icon-size="20px">
              <div class="flex items-center gap-10px px-8px py-10px w-full">
                <img
                  :src="AvatarUtils.getAvatarUrl(groupStore.getUserInfo(item.uid)?.avatar!, 128)"
                  :alt="groupStore.getUserInfo(item.uid)?.name || ''"
                  class="size-44px rounded-full object-cover border-(1px solid var(--avatar-border-color))"
                  @error="handleAvatarError" />
                <div class="flex flex-col leading-tight truncate">
                  <div class="flex items-center gap-6px">
                    <span class="text-14px font-medium truncate text-[--tjg-text-primary]">
                      {{ groupStore.getUserInfo(item.uid)?.name }}
                    </span>
                    <van-tag v-if="memberRoleKey(item)" type="primary" plain :data-testid="`member-role-${item.uid}`">
                      {{ t(memberRoleKey(item)!) }}
                    </van-tag>
                  </div>
                  <div class="text-12px text-[--tjg-text-secondary] flex items-center gap-4px truncate">
                    <span
                      class="size-6px rounded-full flex-shrink-0"
                      :class="
                        item.activeStatus === OnlineEnum.ONLINE
                          ? 'bg-[--tjg-status-online]'
                          : 'bg-[--tjg-status-offline]'
                      "></span>
                    {{
                      item.activeStatus === OnlineEnum.ONLINE
                        ? t('home.friends_list.status.online')
                        : t('home.friends_list.status.offline')
                    }}
                  </div>
                </div>
              </div>
            </van-checkbox>
            <van-button
              v-if="memberActions(item).length > 0"
              size="mini"
              plain
              type="primary"
              :data-testid="`manage-member-actions-${item.uid}`"
              @click="handleMemberActions(item)">
              {{ t('home.manage_group_member.actions') }}
            </van-button>
          </div>
        </div>
      </van-checkbox-group>
    </div>

    <van-action-sheet
      v-model:show="actionSheetVisible"
      :actions="actionSheetActions"
      :cancel-text="t('home.manage_group_member.dialog_negative')"
      @select="onMemberActionSelect" />

    <div
      class="px-16px py-10px bg-[--tjg-surface-panel] border-t border-[--tjg-border-default] flex justify-between items-center">
      <span class="text-14px text-[--tjg-text-primary]">
        {{ t('home.manage_group_member.selected_count', { count: selectedList.length }) }}
      </span>
      <van-button
        type="danger"
        size="small"
        :disabled="selectedList.length === 0"
        :loading="isLoading"
        @click="handleMobileRemove">
        {{ t('home.manage_group_member.remove_button') }}
      </van-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { showConfirmDialog } from 'vant'
import 'vant/es/action-sheet/style'
import 'vant/es/dialog/style'
import { useI18n } from 'vue-i18n'
import HeaderBar from '#/components/chat-room/HeaderBar.vue'
import MobileAsyncState from '#/components/common/MobileAsyncState.vue'
import { useSafeBack } from '#/composables/useSafeBack'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { OnlineEnum } from '@/enums'
import { useGroupStore } from '@/stores/domains/chat/group'
import type { MatrixRoomMember } from '@/stores/domains/chat/group/types'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('ManageGroupMember')

defineOptions({
  name: 'ManageGroupMember'
})

const groupStore = useGroupStore()
const globalStore = useGlobalStore()
const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const { goBack } = useSafeBack()

const keyword = ref('')
const selectedList = ref<string[]>([])
const isLoading = ref(false)
const loadState = ref<'loading' | 'error' | 'ready'>('loading')

// 请求期间用户可能已手动返回，成功后不能再触发一次返回
let isUnmounted = false

onUnmounted(() => {
  isUnmounted = true
})

// group store 的 roleId 使用 0 群主 / 1 管理员 / 2 普通成员，与 RoleEnum 取值不同
const ROLE_ID_OWNER = 0
const ROLE_ID_ADMIN = 1
const ROLE_ID_NORMAL_MEMBER = 2

type MemberAction = 'set-admin' | 'revoke-admin' | 'transfer-owner' | 'remove'

const isOwnerMember = (member: MatrixRoomMember) => {
  return member.roleId === ROLE_ID_OWNER || member.isCreator || member.powerLevel >= 100
}

const isAdminMember = (member: MatrixRoomMember) => {
  return !isOwnerMember(member) && (member.roleId === ROLE_ID_ADMIN || member.isModerator || member.powerLevel >= 50)
}

const memberPower = (member: MatrixRoomMember) => {
  if (isOwnerMember(member)) return 100
  if (isAdminMember(member)) return Math.max(50, member.powerLevel || 0)
  return member.powerLevel || 0
}

const currentMember = computed<MatrixRoomMember | null>(() => {
  const getter = groupStore.getCurrentUser
  return typeof getter === 'function' ? getter() : null
})

const isOwner = computed(() => {
  const member = currentMember.value
  return !!member && isOwnerMember(member)
})

const isAdmin = computed(() => {
  const member = currentMember.value
  return !!member && (isOwner.value || isAdminMember(member))
})

const canManageRole = (target: MatrixRoomMember) => {
  const member = currentMember.value
  if (!member || !isOwner.value) return false
  return target.uid !== member.uid && !isOwnerMember(target)
}

const canModerate = (target: MatrixRoomMember) => {
  const member = currentMember.value
  if (!member || !isAdmin.value) return false
  if (target.uid === member.uid || isOwnerMember(target)) return false
  return memberPower(target) < memberPower(member)
}

const members = computed(() => {
  return [...groupStore.memberList].sort((a, b) => {
    const order = (member: MatrixRoomMember) => {
      if (isOwnerMember(member)) return 0
      if (isAdminMember(member)) return 1
      return ROLE_ID_NORMAL_MEMBER
    }
    return order(a) - order(b)
  })
})

const filteredMembers = computed(() => {
  if (!keyword.value.trim()) {
    return members.value
  }

  const searchKeyword = keyword.value.toLowerCase()
  return members.value.filter((item) => {
    const userInfo = groupStore.getUserInfo(item.uid)
    if (!userInfo) return false
    return userInfo.name.toLowerCase().includes(searchKeyword) || userInfo.account.toLowerCase().includes(searchKeyword)
  })
})

const memberRoleKey = (member: MatrixRoomMember) => {
  if (isOwnerMember(member)) return 'home.manage_group_member.role_owner'
  if (isAdminMember(member)) return 'home.manage_group_member.role_admin'
  return ''
}

const memberActions = (item: MatrixRoomMember) => {
  const actions: Array<{ name: string; value: MemberAction }> = []
  if (canManageRole(item)) {
    if (isAdminMember(item)) {
      actions.push({ name: t('home.manage_group_member.action_revoke_admin'), value: 'revoke-admin' })
    } else {
      actions.push({ name: t('home.manage_group_member.action_set_admin'), value: 'set-admin' })
    }
    actions.push({ name: t('home.manage_group_member.action_transfer_owner'), value: 'transfer-owner' })
  }
  if (canModerate(item)) {
    actions.push({ name: t('home.manage_group_member.action_remove'), value: 'remove' })
  }
  return actions
}

const confirmAction = async (action: MemberAction, item: MatrixRoomMember) => {
  const targetName = groupStore.getUserInfo(item.uid)?.name || item.uid
  const config: Record<MemberAction, { title: string; message: string }> = {
    'set-admin': {
      title: t('home.manage_group_member.confirm_set_admin_title'),
      message: t('home.manage_group_member.confirm_set_admin', { name: targetName })
    },
    'revoke-admin': {
      title: t('home.manage_group_member.confirm_revoke_admin_title'),
      message: t('home.manage_group_member.confirm_revoke_admin', { name: targetName })
    },
    'transfer-owner': {
      title: t('home.manage_group_member.confirm_transfer_owner_title'),
      message: t('home.manage_group_member.confirm_transfer_owner', { name: targetName })
    },
    remove: {
      title: t('home.manage_group_member.confirm_remove_title'),
      message: t('home.manage_group_member.remove_confirm', { count: 1 })
    }
  }
  try {
    await showConfirmDialog({
      title: config[action].title,
      message: config[action].message,
      confirmButtonText: t('home.manage_group_member.dialog_positive'),
      cancelButtonText: t('home.manage_group_member.dialog_negative')
    })
    return true
  } catch {
    return false
  }
}

const actionSheetVisible = ref(false)
const actionSheetActions = ref<Array<{ name: string; value: MemberAction }>>([])
const actionTarget = ref<MatrixRoomMember | null>(null)

const handleMemberActions = (item: MatrixRoomMember) => {
  if (isLoading.value) return
  const actions = memberActions(item)
  if (actions.length === 0) return
  actionTarget.value = item
  actionSheetActions.value = actions
  actionSheetVisible.value = true
}

const executeMemberAction = async (selected: MemberAction, item: MatrixRoomMember) => {
  const roomId = globalStore.currentSessionRoomId
  isLoading.value = true
  try {
    if (selected === 'set-admin') {
      await groupStore.addAdmin([item.uid])
      showFeedback(t('home.manage_group_member.set_admin_success'), 'success')
    } else if (selected === 'revoke-admin') {
      await groupStore.revokeAdmin([item.uid])
      showFeedback(t('home.manage_group_member.revoke_admin_success'), 'success')
    } else if (selected === 'transfer-owner') {
      await groupStore.transferOwnership(item.uid)
      showFeedback(t('home.manage_group_member.transfer_owner_success'), 'success')
    } else {
      await groupStore.removeGroupMembers([item.uid], roomId)
      selectedList.value = selectedList.value.filter((uid) => uid !== item.uid)
      showFeedback(t('home.manage_group_member.remove_one_success'), 'success')
    }
    await loadMembers()
  } catch (error) {
    logger.error('Failed to manage group member:', error)
    const failureKey: Record<MemberAction, string> = {
      'set-admin': 'home.manage_group_member.set_admin_failed',
      'revoke-admin': 'home.manage_group_member.revoke_admin_failed',
      'transfer-owner': 'home.manage_group_member.transfer_owner_failed',
      remove: 'home.manage_group_member.remove_failed'
    }
    showFeedback(t(failureKey[selected]), 'error')
  } finally {
    isLoading.value = false
  }
}

const onMemberActionSelect = async (action: { value?: MemberAction }) => {
  actionSheetVisible.value = false
  const target = actionTarget.value
  const selected = action?.value
  if (!target || !selected) return
  if (!(await confirmAction(selected, target))) return
  await executeMemberAction(selected, target)
}

const handleAvatarError = (event: Event) => {
  const target = event.target as HTMLImageElement
  if (target.src.endsWith('/logo.png')) return
  target.src = '/logo.png'
}

const handleClose = () => {
  goBack()
}

const validateRemoval = () => {
  if (globalStore.currentSessionRoomId === '1') {
    showFeedback(t('home.manage_group_member.channel_not_allowed'), 'warning')
    return false
  }

  if (selectedList.value.length === 0) {
    showFeedback(t('home.manage_group_member.select_member_warning'), 'warning')
    return false
  }

  return true
}

const handleRemove = async () => {
  if (isLoading.value) return false

  if (!validateRemoval()) {
    return false
  }

  const members = [...selectedList.value]
  const count = members.length

  isLoading.value = true
  try {
    await groupStore.removeGroupMembers(members, globalStore.currentSessionRoomId)

    showFeedback(t('home.manage_group_member.remove_success', { count }), 'success')
    selectedList.value = []
    if (!isUnmounted) handleClose()
    return true
  } catch (error) {
    logger.error('Failed to remove member:', error)
    showFeedback(t('home.manage_group_member.remove_failed'), 'error')
    return false
  } finally {
    isLoading.value = false
  }
}

const handleMobileRemove = async () => {
  if (isLoading.value) return

  if (!validateRemoval()) return

  try {
    await showConfirmDialog({
      title: t('home.manage_group_member.confirm_remove_title'),
      message: t('home.manage_group_member.remove_confirm', { count: selectedList.value.length }),
      confirmButtonText: t('home.manage_group_member.dialog_positive'),
      cancelButtonText: t('home.manage_group_member.dialog_negative')
    })
  } catch {
    return
  }

  await handleRemove()
}

const loadMembers = async () => {
  loadState.value = 'loading'
  try {
    if (globalStore.currentSessionRoomId) {
      await groupStore.getGroupUserList(globalStore.currentSessionRoomId)
    }
    loadState.value = 'ready'
  } catch (error) {
    logger.error('Failed to load member list:', error)
    loadState.value = 'error'
  }
}

onMounted(async () => {
  if (globalStore.currentSessionRoomId === '1') {
    showFeedback(t('home.manage_group_member.channel_manage_unsupported'), 'warning')
    handleClose()
    return
  }

  await loadMembers()
})
</script>

<style scoped lang="scss">
:deep(.van-checkbox__label) {
  flex: 1;
  min-width: 0;
}

:deep(.van-search__content) {
  background: var(--tjg-surface-search);
}
</style>
