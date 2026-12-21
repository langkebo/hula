import { type Ref, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useWindowSessionReady } from '@/composables/common/useWindowSessionReady'
import { MsgEnum } from '@/enums'
import { TauriCommand } from '@/enums/tauri'
import { matrixSessionService } from '@/services/matrix/auth/MatrixSessionService'
import { cryptoSDKAdapter } from '@/services/matrix/crypto/CryptoSDKAdapter'
import { matrixClientService } from '@/services/matrix/MatrixClientService'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import { matrixMessageService } from '@/services/matrix/messaging/MatrixMessageService'
import { useUserStore } from '@/stores/domains/user/user'
import type { MessageBody } from '@/types/message'
import { createLogger } from '@/utils/Logger'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

const logger = createLogger('FileManagerUpload')

export interface UploadTargetOption {
  label: string
  value: string
}

interface FileManagerUploadOptions {
  selectedRoom: Ref<string>
  retryLoad: () => Promise<void>
  uploadInputRef?: { readonly value: HTMLInputElement | null }
}

/**
 * 文件管理器上传入口：复用既有媒体上传与消息发送服务，把文件发送到选定会话，
 * 并补写本地消息库，保证独立文件管理器窗口刷新后列表立即可见。
 */
export function useFileManagerUpload(options: FileManagerUploadOptions) {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()
  const { ensureSessionReady } = useWindowSessionReady()
  const userStore = useUserStore()

  const uploading = ref(false)
  const targetsLoading = ref(false)
  const targetRoomId = ref('')
  const targetOptions = ref<UploadTargetOption[]>([])
  const uploadInputRef = options.uploadInputRef ?? ref<HTMLInputElement | null>(null)

  const selectTargetIfValid = (roomId: string) => {
    if (!roomId) {
      return
    }
    if (targetOptions.value.some((option) => option.value === roomId)) {
      targetRoomId.value = roomId
    }
  }

  const loadUploadTargets = async () => {
    targetsLoading.value = true
    try {
      const state = await ensureSessionReady()
      if (state !== 'ready') {
        targetOptions.value = []
        return
      }

      await matrixClientService.waitForSlidingSyncReady(10000)
      const sessions = await matrixSessionService.getSessionList()
      targetOptions.value = sessions
        .filter((session) => session.roomId && session.membership !== 'invite')
        .map((session) => ({
          label: session.remark || session.name || session.roomId,
          value: session.roomId
        }))

      if (!targetRoomId.value) {
        selectTargetIfValid(options.selectedRoom.value)
      }
      if (!targetRoomId.value && targetOptions.value.length === 1) {
        targetRoomId.value = targetOptions.value[0]!.value
      }
    } catch (error) {
      logger.warn('加载上传目标会话失败:', error)
      targetOptions.value = []
    } finally {
      targetsLoading.value = false
    }
  }

  watch(
    () => options.selectedRoom.value,
    (roomId) => {
      selectTargetIfValid(roomId)
    }
  )

  const triggerUpload = () => {
    if (uploading.value || !targetRoomId.value) {
      return
    }
    uploadInputRef.value?.click()
  }

  const handleUploadChange = async (event: Event) => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) {
      return
    }

    const roomId = targetRoomId.value
    if (!roomId) {
      showFeedback(t('fileManager.upload.noTarget'), 'warning')
      return
    }

    const selectedOption = targetOptions.value.find((option) => option.value === roomId)
    uploading.value = true
    try {
      const state = await ensureSessionReady()
      if (state !== 'ready') {
        showFeedback(t('fileManager.upload.noSession'), 'error')
        return
      }

      const isEncrypted = await cryptoSDKAdapter.requireRoomEncryptionState(roomId)
      let body: MessageBody
      if (isEncrypted) {
        const uploaded = await matrixMediaService.uploadEncryptedFile(file)
        body = {
          fileName: file.name,
          size: file.size,
          mimetype: uploaded.mimetype,
          encryptedFile: uploaded.encryptedFile
        }
      } else {
        const uploaded = await matrixMediaService.uploadFile(file)
        body = {
          url: uploaded.contentUri,
          fileName: file.name,
          size: file.size,
          mimetype: uploaded.mimetype
        }
      }

      const localId = `upload-${Date.now()}`
      const sendTime = Date.now()
      const response = await matrixMessageService.sendStructuredMessage({
        id: localId,
        roomId,
        msgType: MsgEnum.FILE,
        body
      })

      const uid = matrixClientService.getUserId() || userStore.userInfo?.uid || ''
      const displayName = userStore.currentUserDisplayName || uid
      await invokeSilently(TauriCommand.SAVE_MSG, {
        data: {
          message: {
            id: response?.event_id || localId,
            roomId,
            sendTime,
            type: MsgEnum.FILE,
            body
          },
          fromUser: { uid, username: displayName, nickname: displayName },
          createTime: sendTime,
          updateTime: sendTime
        }
      })

      showFeedback(t('fileManager.upload.success', { room: selectedOption?.label || roomId }), 'success')
      await options.retryLoad()
    } catch (error) {
      logger.error('上传文件失败:', error)
      showFeedback(t('fileManager.upload.failed'), 'error')
    } finally {
      uploading.value = false
    }
  }

  return {
    uploading,
    targetsLoading,
    targetRoomId,
    targetOptions,
    uploadInputRef,
    loadUploadTargets,
    triggerUpload,
    handleUploadChange
  }
}
