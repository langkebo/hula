import { onMounted, onUnmounted } from 'vue'
import { useMitt } from '@/composables/common/useMitt'
import { CallTypeEnum, MittEnum } from '@/enums'
import type { CallInfo } from '@/services/matrix/media/MatrixVoIPService'
import { createLogger } from '@/utils/Logger'
import { isDesktop } from '@/utils/PlatformConstants'
import { isNonMatrixWindow } from '@/utils/windowLabels'

const logger = createLogger('VoIPIncomingCall')

/**
 * 监听来电事件并创建来电通知窗口（桌面端）或路由跳转（移动端）。
 * 在 App 层级调用一次即可。
 */
export function useVoIPIncomingCall(deps?: {
  createRtcCallWindow?:
    | ((isIncoming: boolean, remoteUserId: string, roomId: string, callType: CallTypeEnum) => Promise<void>)
    | undefined
}) {
  const handleIncomingCall = async (callInfo: CallInfo) => {
    const callerUserId = callInfo.participants?.[0]?.userId ?? ''
    if (!callerUserId || !callInfo.roomId) {
      logger.warn('来电信息不完整，跳过窗口创建', callInfo)
      return
    }

    const callType = callInfo.isVideo ? CallTypeEnum.VIDEO : CallTypeEnum.AUDIO

    if (isDesktop()) {
      if (!deps?.createRtcCallWindow) return
      try {
        await deps.createRtcCallWindow(true, callerUserId, callInfo.roomId, callType)
        logger.info(`来电窗口已创建: ${callerUserId} in ${callInfo.roomId}`)
      } catch (err) {
        logger.error('创建来电窗口失败:', err)
      }
      return
    }

    // 移动端：把完整 CallInfo（含 callId）交给 RtcCallFloatCell，拒绝/接听才能落到 SDK
    useMitt.emit(MittEnum.MOBILE_VOIP_INCOMING_CALL, callInfo)
  }

  let activeService: { setIncomingCallCallback(cb: (callInfo: CallInfo) => void): void } | null = null
  let unmounted = false

  onMounted(async () => {
    // 非 Matrix 窗口（截图/托盘/通知/更新）不需要监听来电，跳过注册避免无谓回调
    if (isNonMatrixWindow()) {
      logger.info('来电监听已跳过（非 Matrix 窗口）')
      return
    }
    // K-07 残余：VoIP 服务按需加载，避免把通话/媒体 SDK 子树拖入首屏静态闭包
    const { matrixVoIPService } = await import('@/services/matrix/media/MatrixVoIPService')
    if (unmounted) return
    activeService = matrixVoIPService
    matrixVoIPService.setIncomingCallCallback(handleIncomingCall)
    logger.info('来电监听已注册')
  })

  onUnmounted(() => {
    unmounted = true
    activeService?.setIncomingCallCallback(() => {})
  })
}
