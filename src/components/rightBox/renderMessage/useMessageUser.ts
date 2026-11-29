import { computed, type MaybeRefOrGetter, type Ref, toValue, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'
import { matrixContactService } from '@/services/matrix/user/MatrixContactService'
import type { MessageType } from '@/stores/domains/chat/chat'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useUserStore } from '@/stores/domains/user/user'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { createLogger } from '@/utils/Logger'
import { toFriendInfoPage } from '@/utils/RouterUtils'

const logger = createLogger('useMessageUser')

export interface MessageUserInput {
  message: MessageType
  fromUser?: { uid?: string }
  isGroup: boolean
}

/**
 * 消息行的「发送者归属 / 头像 / 展示名」计算。
 *
 * 入参必须支持 getter：虚拟列表（DynamicScroller）会复用组件实例，
 * 若在 setup 阶段捕获 props 快照，复用后 isMe 会停留在首次绑定的消息上，
 * 导致他人消息被判成本人（右对齐、显示编辑/撤回）。
 */
export function useMessageUser(
  source: MaybeRefOrGetter<MessageUserInput>,
  options: {
    selectKey: Ref<string>
    /** 移动端行为：点击头像进入个人资料页；默认 false 即选中该消息（由 ChatMain 宿主声明） */
    avatarClickOpensProfile?: boolean
  }
) {
  const { t } = useI18n()
  const { selectKey, avatarClickOpensProfile = false } = options
  const userStore = useUserStore()
  const groupStore = useGroupStore()
  const resolvingUserSet = new Set<string>()
  const current = computed(() => toValue(source))
  const senderUid = computed(() => current.value.fromUser?.uid || current.value.message?.fromUser?.uid || '')

  // 统一走 store 的判定：userInfo 可能因持久化/多窗口同步滞后，matrixStore.userId 才是权威会话身份。
  const isMe = computed(() => Boolean(senderUid.value) && userStore.isMe(senderUid.value))

  const getAvatarSrc = computed(() => (uid: string) => {
    const isCurrentUser = Boolean(uid) && userStore.isMe(uid)
    const storeUser = groupStore.getUserInfo(uid)
    if (isMe.value && isCurrentUser) {
      return AvatarUtils.getAvatarUrl(userStore.userInfo?.avatar as string)
    }
    const resolvedAvatar = storeUser?.avatar || (uid === senderUid.value ? current.value.message?.fromUser?.avatar : '')
    return AvatarUtils.getAvatarUrl(resolvedAvatar as string)
  })

  const senderDisplayName = computed(() => {
    const uid = senderUid.value
    const displayName = uid ? groupStore.getUserDisplayName(uid) : ''
    if (displayName) {
      return displayName
    }

    const storeUser = uid ? groupStore.getUserInfo(uid) : null
    if (storeUser?.myName || storeUser?.name) {
      return storeUser.myName || storeUser.name || ''
    }

    return current.value.message?.fromUser?.username || t('message_container.unknown_user')
  })

  const ensureSenderInfo = async (uid: string) => {
    if (!uid || resolvingUserSet.has(uid)) return
    const cachedUser = groupStore.getUserInfo(uid)
    if (cachedUser?.name || cachedUser?.myName || cachedUser?.avatar) return
    const roomId = current.value.message?.message?.roomId
    if (!roomId) return
    resolvingUserSet.add(uid)
    try {
      const users = await matrixContactService.getUserByIds([uid])
      const user = Array.isArray(users) ? users[0] : null
      if (user?.uid) {
        groupStore.updateUserItem(user.uid, user, roomId)
      }
    } catch (error) {
      logger.error('拉取缺失用户信息失败:', error)
    } finally {
      resolvingUserSet.delete(uid)
    }
  }

  watchEffect(() => {
    const uid = senderUid.value
    if (!uid) return
    if (!senderDisplayName.value || senderDisplayName.value === t('message_container.unknown_user')) {
      ensureSenderInfo(uid)
    }
  })

  const handleMentionUser = () => {
    if (!current.value.isGroup || isMe.value) return
    const targetUid = senderUid.value
    if (!targetUid) return
    useMitt.emit(MittEnum.AT, targetUid)
  }

  const handleAvatarClick = (uid: string, msgId: string) => {
    if (!uid) return
    if (avatarClickOpensProfile) {
      toFriendInfoPage(uid)
    } else {
      selectKey.value = msgId
    }
  }

  return {
    isMe,
    getAvatarSrc,
    senderDisplayName,
    handleMentionUser,
    handleAvatarClick
  }
}
