import { computed, type MaybeRef } from 'vue'
import { useRoomPrivacy } from '@/composables/secretChat/useRoomPrivacy'

/** 阅后即焚可用性判定结果；`ok` 之外均带一条面向用户的提示文案键。 */
export type BurnEligibilityReason =
  | 'ok'
  | 'checking'
  | 'not-1v1'
  | 'member-count'
  | 'not-friend'
  | 'not-private'
  | 'needs-upgrade'
  | 'not-encrypted'

const HINT_KEYS: Record<Exclude<BurnEligibilityReason, 'ok'>, string> = {
  checking: 'chat.burn.eligibility.checking',
  'not-1v1': 'chat.burn.eligibility.not_1v1',
  'member-count': 'chat.burn.eligibility.not_1v1',
  'not-friend': 'chat.burn.eligibility.not_friend',
  'not-private': 'chat.burn.eligibility.not_private',
  'needs-upgrade': 'chat.burn.eligibility.needs_upgrade',
  'not-encrypted': 'chat.burn.eligibility.not_encrypted'
}

/**
 * 阅后即焚能力门禁（F0-2）：好友 1:1 + 双人 + 服务端私密 + 已加密。
 *
 * 只消费 `useRoomPrivacy`（房间隐私状态唯一入口），不各自组合判定。
 * 服务端另有同等校验（Task 6），客户端门禁仅用于入口隐藏与提前提示。
 *
 * @param roomIdSource 当前会话房间 ID（可为 ref）
 */
export function useBurnEligibility(roomIdSource: MaybeRef<string | null | undefined>) {
  const privacy = useRoomPrivacy(roomIdSource)
  const { loading, peer, memberCount, isFriendDm, isPrivate, needsUpgrade, encrypted } = privacy

  const reason = computed<BurnEligibilityReason>(() => {
    // 加载中先不判定：默认值会让入口在拉取完成前闪一下错误提示。
    if (loading.value) return 'checking'
    if (!peer.value) return 'not-1v1'
    if (memberCount.value !== 2) return 'member-count'
    if (!isFriendDm.value) return 'not-friend'
    if (!isPrivate.value) return 'not-private'
    if (needsUpgrade.value) return 'needs-upgrade'
    if (!encrypted.value) return 'not-encrypted'
    return 'ok'
  })

  const eligible = computed(() => reason.value === 'ok')

  const hintKey = computed(() => {
    const value = reason.value
    return value === 'ok' ? null : HINT_KEYS[value]
  })

  return {
    eligible,
    reason,
    hintKey,
    loading,
    refresh: privacy.refresh
  }
}
