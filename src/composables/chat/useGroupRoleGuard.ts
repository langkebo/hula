import { computed } from 'vue'
import { PowerEnum, RoleEnum, RoomTypeEnum } from '@/enums'
import type { MessageType } from '@/stores/domains/chat/chat'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useUserStore } from '@/stores/domains/user/user'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { isDiffNow } from '@/utils/ComputedTime'

/** 群管理右键菜单项的公共形状（消息项或成员项） */
export type GroupRoleMenuItem = { uid?: string; fromUser: { uid: string }; roleId?: number } & Record<string, unknown>

/** groupStore 角色编码：0 群主 / 1 管理员 / 2 普通成员（与 RoleEnum 的 1/2/3 不同） */
const GROUP_ROLE_OWNER = 0
const GROUP_ROLE_ADMIN = 1
const GROUP_ROLE_MEMBER = 2

type RoleSource = {
  roleId?: number | undefined
  powerLevel?: number | undefined
  isCreator?: boolean | undefined
  isModerator?: boolean | undefined
}

/** 将 groupStore 角色统一映射为 RoleEnum，避免两套编码混用造成权限误判 */
const toRoleEnum = (source?: RoleSource): RoleEnum | undefined => {
  if (!source) return undefined
  if (source.isCreator || (source.powerLevel ?? 0) >= 100) return RoleEnum.LORD
  if (source.isModerator || (source.powerLevel ?? 0) >= 50) return RoleEnum.ADMIN
  if (source.roleId === GROUP_ROLE_OWNER) return RoleEnum.LORD
  if (source.roleId === GROUP_ROLE_ADMIN) return RoleEnum.ADMIN
  if (source.roleId === GROUP_ROLE_MEMBER) return RoleEnum.NORMAL
  return undefined
}

/**
 * 群角色权限守卫
 *
 * 从 useChatMain 抽离：设/撤管理员、移出群、撤回消息四处共用同一套
 * 「群上下文 + 目标角色解析 + 当前用户角色」判断，此前各自重复实现。
 */
export const useGroupRoleGuard = () => {
  const groupStore = useGroupStore()
  const userStore = useUserStore()
  const globalStore = useGlobalStore()
  const settingStore = useSettingStore()
  const userUid = computed(() => userStore.userInfo?.uid ?? '')

  /** 群管理操作（设/撤管理员、移出群）的共同前置：当前是群聊且非频道房间(roomId === '1') */
  const isGroupManagementContext = (): boolean => {
    const isGroup = globalStore.currentSession?.type === RoomTypeEnum.GROUP
    if (!isGroup) return false
    const roomId = globalStore.currentSessionRoomId
    return !!roomId && roomId !== '1'
  }

  /** 解析目标用户角色：优先取 item.roleId，缺失时从群成员列表按 uid 查找 */
  const resolveTargetRoleId = (item: GroupRoleMenuItem): number | undefined => {
    const targetUid = item.uid || item.fromUser?.uid
    const member = targetUid ? groupStore.userList.find((user) => user.uid === targetUid) : undefined
    if (member) {
      const role = toRoleEnum(member)
      if (role !== undefined) return role
    }
    return toRoleEnum({ roleId: item.roleId })
  }

  /** 当前用户在当前群的角色（未找到返回 undefined） */
  const currentUserRoleId = (): number | undefined => {
    const member = groupStore.userList.find((user) => user.uid === userUid.value)
    const role = toRoleEnum(member)
    if (role !== undefined) return role
    if (groupStore.currentLordId === userUid.value) return RoleEnum.LORD
    if (groupStore.adminUidList?.includes(userUid.value)) return RoleEnum.ADMIN
    return undefined
  }

  /** 当前用户是否群主 */
  const isCurrentUserLord = (): boolean => currentUserRoleId() === RoleEnum.LORD

  /** 系统管理员：可撤回任意消息且不受时限约束 */
  const isSystemAdmin = (): boolean => userStore.userInfo?.power === PowerEnum.ADMIN

  /** 当前群会话中是否群主/群管理员（仅豁免本人消息的撤回时限，不可撤回他人消息） */
  const isGroupManager = (): boolean => {
    if (globalStore.currentSession?.type !== RoomTypeEnum.GROUP) {
      return false
    }
    const role = currentUserRoleId()
    if (role === RoleEnum.LORD || role === RoleEnum.ADMIN) return true
    return groupStore.currentLordId === userUid.value || (groupStore.adminUidList?.includes(userUid.value) ?? false)
  }

  /**
   * 撤回入口可见性：系统管理员可撤回任意消息；其余用户（含群主/群管理员）只对自己的消息显示入口，
   * 避免在他人消息菜单出现「撤回」项。超出 settingStore.recallTime 时限时入口置灰（见 isRecallExpired）
   */
  const canRecallMessage = (item: MessageType): boolean => {
    if (isSystemAdmin()) {
      return true
    }
    return item.fromUser.uid === userUid.value
  }

  /**
   * 本人消息是否已超出「消息撤回时间」设置的时间窗（秒）
   * 系统管理员不受时限约束；群主/群管理员仅对自己在群内的消息不受时限约束
   */
  const isRecallExpired = (item: MessageType): boolean => {
    if (isSystemAdmin()) return false
    if (item.fromUser.uid === userUid.value && isGroupManager()) return false
    return isDiffNow({ time: item.message.sendTime, unit: 'second', diff: settingStore.recallTime })
  }

  return {
    userUid,
    isGroupManagementContext,
    resolveTargetRoleId,
    currentUserRoleId,
    isCurrentUserLord,
    canRecallMessage,
    isRecallExpired
  }
}
