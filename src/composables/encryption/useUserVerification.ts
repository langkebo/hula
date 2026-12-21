import { type MaybeRef, ref, unref, watch } from 'vue'
import type { UserVerificationResult } from '@/services/matrix/crypto/cryptoAdapterTypes'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'

/**
 * 用户级验证盾展示状态。
 *
 * - `verified`：当前身份已通过交叉签名验证
 * - `needs-approval`：曾验证过该用户，但对方身份已变更，需要重新确认
 * - `unverified`：尚未验证
 * - `unavailable`：加密未启用或查询失败（绝不冒充「未验证」）
 */
export type UserVerificationShieldState = 'verified' | 'unverified' | 'needs-approval' | 'unavailable'

/** 把 SDK 归一化结果映射为盾牌展示状态。 */
export function resolveUserVerificationState(result: UserVerificationResult | null): UserVerificationShieldState {
  if (!result) return 'unavailable'
  if (result.verified) return 'verified'
  if (result.needsUserApproval || result.wasCrossSigningVerified) return 'needs-approval'
  return 'unverified'
}

/**
 * 查询并跟踪指定用户的验证盾状态。
 *
 * 切换 userId 时先回到 `unavailable`，并用递增 token 丢弃过期响应，
 * 避免快速切换会话时把上一个用户的验证结果错位展示。
 */
export function useUserVerification(userId: MaybeRef<string | null | undefined>) {
  const state = ref<UserVerificationShieldState>('unavailable')
  const loading = ref(false)
  let requestToken = 0

  async function refresh(): Promise<void> {
    const token = ++requestToken
    const targetUserId = unref(userId)
    if (!targetUserId) {
      state.value = 'unavailable'
      loading.value = false
      return
    }

    loading.value = true
    try {
      const result = await matrixCryptoService.getUserVerificationStatus(targetUserId)
      if (token !== requestToken) return
      state.value = resolveUserVerificationState(result)
    } catch {
      if (token !== requestToken) return
      state.value = 'unavailable'
    } finally {
      if (token === requestToken) {
        loading.value = false
      }
    }
  }

  watch(
    () => unref(userId),
    () => {
      state.value = 'unavailable'
      void refresh()
    },
    { immediate: true }
  )

  return {
    state,
    loading,
    refresh
  }
}
