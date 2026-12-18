import { onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePrivateMode } from '@/composables/chat/usePrivateMode'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { useBurnAfterRead } from '@/composables/useBurnAfterRead'
import { MittEnum } from '@/enums'
import { useServerCapability } from '@/services/matrix/MatrixCapabilityService'
import { useUserStore } from '@/stores/domains/user/user'
import { useGlobalStore } from '@/stores/domains/widget/global'

// 同一房间仅在本次会话首次开启时提示跨服删除归属，避免反复打扰。
const crossServerNoticeShown = new Set<string>()

/** 好友私聊的对方与当前用户不在同一 homeserver 时为跨服房间 */
function isCrossServerPeer(peerUserId: string | undefined, selfUserId: string | undefined): boolean {
  if (!peerUserId || !selfUserId) return false
  const peerDomain = peerUserId.split(':')[1]
  const selfDomain = selfUserId.split(':')[1]
  return !!peerDomain && !!selfDomain && peerDomain !== selfDomain
}

/**
 * 私密模式与阅后即焚的会话级控制。
 *
 * - 私密模式属于单个房间：跟随当前会话切换，切房间即退出，避免状态泄漏
 * - 阅后即焚开关以服务端写入结果为准，失败时回滚本地状态
 * - 响应移动端/其它窗口发来的 PRIVATE_MODE_TOGGLE_REQUEST
 *
 * @param options.canEnableBurn 阅后即焚能力门禁（由宿主组件基于 useBurnEligibility 单点计算）。
 *   仅拦截「开启/进入」，退出始终放行，避免隐私降级后无法关闭。
 */
export function useChatPrivateModeControls(options?: { canEnableBurn?: () => boolean }) {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()
  const globalStore = useGlobalStore()
  const userStore = useUserStore()

  const {
    privateModeActive,
    showPrivateConfirm,
    burnEnabled,
    burnDuration,
    privateModeFeatures,
    setRoomId,
    togglePrivateMode,
    confirmPrivateMode: confirmPrivateModeRaw,
    cancelPrivateMode
  } = usePrivateMode()

  watch(
    () => globalStore.currentSessionRoomId,
    (roomId) => void setRoomId(roomId || ''),
    { immediate: true }
  )

  const burnAfterRead = useBurnAfterRead()
  const capability = useServerCapability()

  const canEnableBurn = () => options?.canEnableBurn?.() ?? true

  /** 进入私密模式前复核门禁：对话框可能停留期间房间已不再满足条件 */
  const confirmPrivateMode = () => {
    if (!canEnableBurn()) {
      showPrivateConfirm.value = false
      showFeedback(t('chat.burn.eligibility.blocked'), 'warning')
      return
    }
    confirmPrivateModeRaw()
  }

  const handleBurnToggle = async (val: boolean) => {
    const roomId = globalStore.currentSessionRoomId
    if (!roomId) return
    // 开启受门禁限制；关闭始终放行
    if (val && !canEnableBurn()) {
      showFeedback(t('chat.burn.eligibility.blocked'), 'warning')
      return
    }
    const ok = val
      ? await burnAfterRead.enableBurn(roomId, burnDuration.value * 1000)
      : await burnAfterRead.disableBurn(roomId)
    // 服务失败时不更新本地状态，避免开关与实际配置不一致
    if (!ok) {
      showFeedback(t('room.burn.update_failed'), 'error')
      return
    }
    burnEnabled.value = val
    if (val && isCrossServerPeer(globalStore.currentSession?.detailId, userStore.userInfo?.uid)) {
      if (!crossServerNoticeShown.has(roomId)) {
        crossServerNoticeShown.add(roomId)
        showFeedback(t('editor.burn_cross_server_notice'), 'info')
      }
    }
  }

  const handleBurnDurationChange = async (seconds: number) => {
    const roomId = globalStore.currentSessionRoomId
    if (!roomId || !burnEnabled.value) {
      burnDuration.value = seconds
      return
    }
    const previousSeconds = burnDuration.value
    const ok = await burnAfterRead.enableBurn(roomId, seconds * 1000)
    if (!ok) {
      burnDuration.value = previousSeconds
      showFeedback(t('room.burn.update_failed'), 'error')
      return
    }
    burnDuration.value = seconds
  }

  const onPrivateModeToggleRequest = (payload?: { confirmed: boolean }) => {
    // 服务端不支持阅后即焚时忽略切换请求，避免进入无法工作的私密模式
    if (!capability.canUseBurnAfterRead.value) return
    if (payload?.confirmed) {
      // 移动端已确认，直接进入私密模式（不弹 PC 对话框）
      if (!canEnableBurn()) {
        showFeedback(t('chat.burn.eligibility.blocked'), 'warning')
        return
      }
      confirmPrivateMode()
    } else {
      // 退出私密模式或 PC 端切换
      togglePrivateMode()
    }
  }

  onMounted(() => {
    useMitt.on(MittEnum.PRIVATE_MODE_TOGGLE_REQUEST, onPrivateModeToggleRequest)
  })
  onUnmounted(() => {
    useMitt.off(MittEnum.PRIVATE_MODE_TOGGLE_REQUEST, onPrivateModeToggleRequest)
  })

  return {
    privateModeActive,
    showPrivateConfirm,
    burnEnabled,
    burnDuration,
    privateModeFeatures,
    togglePrivateMode,
    confirmPrivateMode,
    cancelPrivateMode,
    handleBurnToggle,
    handleBurnDurationChange
  }
}
