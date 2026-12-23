/**
 * useMsgInputSend — main message send composable.
 *
 * Orchestrates message sending by type (text/image/video/voice/file).
 * File upload and direct-send logic are delegated to:
 *  - useMsgInputFileUpload: processGenericFile, processGenericPathFile, sendFilesDirect
 *  - useMsgInputDirectSend: sendVoiceDirect, sendStructuredDirect, sendBeaconDirect, ...
 */

import { readFile } from '@tauri-apps/plugin-fs'
import { type Ref, ref } from 'vue'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { LimitEnum, MessageStatusEnum, MittEnum, MsgEnum, UploadSceneEnum } from '@/enums'
import { useI18nGlobal } from '@/services/i18n'
import { cryptoSDKAdapter } from '@/services/matrix/crypto/CryptoSDKAdapter'
import type { EncryptedAttachmentFile } from '@/services/matrix/crypto/MatrixAttachmentEncryptionService'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import type { VoiceBody } from '@/services/types.ts'
import type { MessageStrategy } from '@/strategy/MessageStrategy'
import { getStrategy } from '@/strategy/MessageStrategy.ts'
import { createLogger } from '@/utils/Logger'
import { getCacheBaseDir } from '@/utils/PathUtil'
import { UploadProviderEnum, useUpload } from '../common/useUpload'
import { extractAtUserIds } from './mentionParser'
import {
  buildBodyWithMentions,
  buildDelayedPayload,
  buildDraftSnapshot,
  buildSendPayload,
  cleanupBlobUrls
} from './msgInputSendHelpers'
import type { SendDraftSnapshot, StrategyReplyArg, UseMsgInputSendOptions } from './msgInputTypes'
import { bindUploadProgress } from './msgInputTypes'
import { useMsgInputDirectSend } from './useMsgInputDirectSend'
import { useMsgInputFileUpload } from './useMsgInputFileUpload'

const logger = createLogger('MsgInputSend')

export function useMsgInputSend(options: UseMsgInputSendOptions) {
  const {
    messageInputDom,
    msgInput,
    reply,
    userUid,
    globalStore,
    groupStore,
    chatStore,
    getMessageContentType,
    resetInput,
    sendWithTracking,
    onScheduleDelayedMessage,
    uploadVoiceToMatrix,
    isBurnAfterRead,
    burnDuration
  } = options
  const { t } = useI18nGlobal()
  const { showFeedback } = useActionFeedback()

  /**
   * @param snapshot 排队发送时传入的草稿快照（由 useMsgInput 在提交瞬间抓取并清空输入框）。
   * 传入快照时从隔离的探针 DOM 读取内容，不再读写当前输入框，避免连发时多条草稿互相覆盖。
   */
  const send = async (snapshot?: SendDraftSnapshot) => {
    const targetRoomId = globalStore.currentSessionRoomId
    const probeDom = snapshot ? document.createElement('div') : undefined
    if (probeDom && snapshot) probeDom.innerHTML = snapshot.html
    const domRef: Ref<HTMLElement> = probeDom ? ref(probeDom) : messageInputDom
    const inputValue = snapshot ? snapshot.msgInput : msgInput.value
    const replyValue = snapshot ? snapshot.reply : reply.value

    if (domRef.value.querySelectorAll('img').length > LimitEnum.COM_COUNT) {
      showFeedback(t('hooks.msg_input.upload_limit', { count: LimitEnum.COM_COUNT }), 'warning')
      return
    }
    const inputHtmlAtStart = domRef.value.innerHTML

    const contentType = getMessageContentType(domRef) as MsgEnum
    const messageStrategy = await getStrategy(contentType)
    if (!messageStrategy) {
      showFeedback(t('hooks.msg_input.type_not_supported'), 'warning')
      return
    }
    // 空输入直接跳过，避免发出空消息。
    if (!inputValue.trim() && !domRef.value.querySelector('img')) return

    const msg = await messageStrategy.getMsg(inputValue, replyValue as StrategyReplyArg)
    const atUidList = extractAtUserIds(inputValue, groupStore.userList)
    const tempMsgId = 'T' + Date.now().toString()

    const messageBody = buildBodyWithMentions(messageStrategy, msg, replyValue, atUidList)

    const tempMsg = await Promise.resolve(
      messageStrategy.buildMessageType(tempMsgId, messageBody, globalStore, userUid)
    )
    // 乐观清空输入框；发送失败时用快照回填，避免断网/超时导致草稿丢失。
    // 媒体消息的本地 blob URL 会在失败路径被回收，回填会产生裂图，故只保留文本类草稿。
    const draftSnapshot = buildDraftSnapshot(msg, inputValue, replyValue)
    if (!snapshot) {
      // 等待策略/构建期间用户可能已开始输入下一条：仅清空本次发送的快照内容，不吞新草稿。
      const inputHtmlNow = messageInputDom.value.innerHTML
      resetInput()
      if (inputHtmlNow !== inputHtmlAtStart) {
        msgInput.value = inputHtmlNow
        messageInputDom.value.innerHTML = inputHtmlNow
      }
    }

    tempMsg.message.status = MessageStatusEnum.SENDING
    // 本地回显补齐阅后即焚元数据：否则自己发出的焚毁消息在服务端事件回填前
    // 没有焚毁标识与倒计时，气泡看起来像普通消息。
    if (isBurnAfterRead.value) {
      tempMsg.message.burnAfterRead = true
      tempMsg.message.burnRemainingSeconds = burnDuration.value
    }
    chatStore.pushMsg(tempMsg)
    chatStore.updateMsg({ msgId: tempMsgId, status: MessageStatusEnum.SENDING })

    try {
      let voiceHandledByMatrixService = false

      if (msg.type === MsgEnum.IMAGE || msg.type === MsgEnum.EMOJI) {
        await handleImageMessage(msg, messageBody, targetRoomId, tempMsgId, messageStrategy)
      } else if (msg.type === MsgEnum.VIDEO) {
        await handleVideoMessage(msg, messageBody, targetRoomId, tempMsgId, messageStrategy)
      } else if (msg.type === MsgEnum.VOICE) {
        voiceHandledByMatrixService = await handleVoiceMessage(msg, messageBody, targetRoomId, tempMsgId)
      }

      if (!voiceHandledByMatrixService) {
        const payload = buildSendPayload(
          tempMsgId,
          targetRoomId,
          msg.type as MsgEnum,
          messageBody,
          isBurnAfterRead.value,
          burnDuration.value
        )
        await sendWithTracking({ tempMsgId, payload })
      }

      cleanupBlobUrls(msg, messageBody)
    } catch (error) {
      logger.error('消息发送失败:', error)
      chatStore.updateMsg({ msgId: tempMsgId, status: MessageStatusEnum.FAILED })
      if (draftSnapshot && !snapshot) {
        // 用户可能在等待期间重新输入了内容，此时不覆盖新内容
        if (!msgInput.value.trim()) {
          msgInput.value = draftSnapshot.html
          if (messageInputDom.value) {
            messageInputDom.value.innerHTML = draftSnapshot.html
          }
          reply.value = draftSnapshot.reply
        }
        showFeedback(t('hooks.msg_input.send_failed_kept'), 'error')
      }
      cleanupBlobUrls(msg, messageBody)
    }
  }

  /**
   * 定时发送当前草稿：仅支持文本/通知消息（媒体消息需要先完成上传，
   * 不能仅凭本地路径排期）。成功后才清空输入框。
   */
  const scheduleDelayedMessage = async (delayMs: number): Promise<boolean> => {
    const targetRoomId = globalStore.currentSessionRoomId
    if (!targetRoomId) return false

    const contentType = getMessageContentType(messageInputDom) as MsgEnum
    if (contentType !== MsgEnum.TEXT && contentType !== MsgEnum.NOTICE) {
      showFeedback(t('delayed_events.feedback.text_only'), 'warning')
      return false
    }

    const messageStrategy = await getStrategy(contentType)
    if (!messageStrategy) {
      showFeedback(t('hooks.msg_input.type_not_supported'), 'warning')
      return false
    }

    const msg = await messageStrategy.getMsg(msgInput.value, reply.value as StrategyReplyArg)
    const atUidList = extractAtUserIds(msgInput.value, groupStore.userList)
    const messageBody = buildBodyWithMentions(messageStrategy, msg, reply.value, atUidList)
    const payload = buildDelayedPayload(
      targetRoomId,
      contentType,
      messageBody,
      isBurnAfterRead.value,
      burnDuration.value
    )

    const scheduled = await onScheduleDelayedMessage(payload, delayMs)
    if (scheduled) resetInput()
    return scheduled
  }

  async function handleImageMessage(
    msg: Record<string, unknown>,
    messageBody: Record<string, unknown>,
    targetRoomId: string,
    tempMsgId: string,
    messageStrategy: MessageStrategy
  ): Promise<void> {
    const { update, stop } = bindUploadProgress(chatStore, messageStrategy, tempMsgId)
    try {
      const isEncrypted = await cryptoSDKAdapter.requireRoomEncryptionState(targetRoomId)

      if (isEncrypted) {
        const fileData = await readFile(msg.path as string, {
          baseDir: getCacheBaseDir()
        })
        const fileBlob = new File([fileData], (msg.fileName as string) || 'image.png', {
          type: (msg.mimeType as string) || 'image/png'
        })
        const result = await matrixMediaService.uploadEncryptedFile(fileBlob, update)
        messageBody.encryptedFile = result.encryptedFile
        delete messageBody.url
      } else {
        const { uploadUrl, downloadUrl, config } = await messageStrategy.uploadFile(msg.path as string, {
          provider: UploadProviderEnum.DEFAULT
        })
        const uploadedUrl = await messageStrategy.doUpload(
          msg.path as string,
          uploadUrl,
          config as Record<string, unknown>
        )
        messageBody.url = uploadedUrl || downloadUrl
      }
    } finally {
      stop()
    }

    delete messageBody.path
    chatStore.updateMsg({ msgId: tempMsgId, body: { ...messageBody }, status: MessageStatusEnum.SENDING })
  }

  async function handleVideoMessage(
    msg: Record<string, unknown>,
    messageBody: Record<string, unknown>,
    targetRoomId: string,
    tempMsgId: string,
    messageStrategy: MessageStrategy
  ): Promise<void> {
    const { update, stop } = bindUploadProgress(chatStore, messageStrategy, tempMsgId)
    const thumbnail = msg.thumbnail instanceof File ? msg.thumbnail : undefined
    try {
      const isEncrypted = await cryptoSDKAdapter.requireRoomEncryptionState(targetRoomId)

      if (isEncrypted) {
        let thumbnailEncryptedFile: EncryptedAttachmentFile | undefined
        if (thumbnail) {
          const thumbnailResult = await matrixMediaService.uploadEncryptedFile(thumbnail)
          thumbnailEncryptedFile = thumbnailResult.encryptedFile
        }

        const fileData = await readFile(msg.path as string, {
          baseDir: getCacheBaseDir()
        })
        const fileBlob = new File([fileData], (msg.fileName as string) || 'video.mp4', {
          type: (msg.mimeType as string) || 'video/mp4'
        })
        const videoResult = await matrixMediaService.uploadEncryptedFile(fileBlob, update)

        messageBody.encryptedFile = videoResult.encryptedFile
        if (thumbnailEncryptedFile) {
          messageBody.thumbnailEncryptedFile = thumbnailEncryptedFile
        }
        delete messageBody.url
        delete messageBody.thumbUrl
      } else {
        let uploadResult = ''
        if (thumbnail) {
          if (messageStrategy.uploadThumbnail && messageStrategy.doUploadThumbnail) {
            const thumbnailUploadInfo = await messageStrategy.uploadThumbnail(thumbnail, {
              provider: UploadProviderEnum.DEFAULT
            })
            const thumbnailUploadResult = await messageStrategy.doUploadThumbnail(
              thumbnail,
              thumbnailUploadInfo.uploadUrl,
              thumbnailUploadInfo.config as Record<string, unknown>
            )
            uploadResult = thumbnailUploadResult || thumbnailUploadInfo.downloadUrl
          } else {
            uploadResult = await useUpload()
              .uploadFile(thumbnail, { provider: UploadProviderEnum.DEFAULT, scene: UploadSceneEnum.CHAT })
              .then((result) => result?.downloadUrl || '')
          }
        }

        const { uploadUrl, downloadUrl, config } = await messageStrategy.uploadFile(msg.path as string, {
          provider: UploadProviderEnum.DEFAULT
        })
        const uploadedUrl = await messageStrategy.doUpload(
          msg.path as string,
          uploadUrl,
          config as Record<string, unknown>
        )
        messageBody.url = uploadedUrl || downloadUrl
        if (thumbnail) {
          messageBody.thumbUrl = uploadResult
        }
      }
    } finally {
      stop()
    }

    delete messageBody.path
    if (thumbnail) {
      messageBody.thumbSize = thumbnail.size
      messageBody.thumbWidth = 300
      messageBody.thumbHeight = 150
    }
    chatStore.updateMsg({ msgId: tempMsgId, body: { ...messageBody }, status: MessageStatusEnum.SENDING })
  }

  async function handleVoiceMessage(
    msg: Record<string, unknown>,
    messageBody: Record<string, unknown>,
    targetRoomId: string,
    tempMsgId: string
  ): Promise<boolean> {
    const voiceBody = messageBody as VoiceBody
    const uploadResult = await uploadVoiceToMatrix(
      targetRoomId,
      msg.localPath as string,
      (voiceBody.fileName || msg.filename || 'voice.webm') as string,
      (voiceBody.mimeType || msg.mimeType || 'audio/mpeg') as string
    )

    if (uploadResult.encryptedFile) {
      voiceBody.encryptedFile = uploadResult.encryptedFile
      voiceBody.url = ''
      delete voiceBody.mxcUrl
    } else {
      voiceBody.url = uploadResult.httpUrl || uploadResult.mxcUrl || voiceBody.url
      if (uploadResult.mxcUrl) {
        voiceBody.mxcUrl = uploadResult.mxcUrl
      } else {
        delete voiceBody.mxcUrl
      }
    }
    const voiceFileName = voiceBody.fileName || uploadResult.filename
    if (voiceFileName === undefined) {
      delete voiceBody.fileName
    } else {
      voiceBody.fileName = voiceFileName
    }

    const newMsgId = uploadResult.eventId
    chatStore.updateMsg({
      msgId: tempMsgId,
      body: { ...voiceBody },
      status: newMsgId ? MessageStatusEnum.SUCCESS : MessageStatusEnum.SENDING,
      ...(newMsgId === undefined ? {} : { newMsgId }),
      timeBlock: Date.now()
    })

    if (uploadResult.eventId) {
      useMitt.emit(MittEnum.CHAT_SCROLL_BOTTOM)
      chatStore.updateSessionLastActiveTime(targetRoomId)
      return true
    }
    return false
  }

  // ===== 子 composable 组合 =====

  const { sendFilesDirect } = useMsgInputFileUpload(
    messageInputDom,
    {
      reply,
      userUid,
      globalStore,
      chatStore,
      sendWithTracking,
      getMessageContentType
    },
    send
  )

  const { sendVoiceDirect, sendBeaconDirect, sendLinkPreviewDirect, sendEmojiDirect } = useMsgInputDirectSend({
    reply,
    userUid,
    globalStore,
    groupStore,
    chatStore,
    sendWithTracking,
    uploadVoiceToMatrix,
    isBurnAfterRead,
    burnDuration
  })

  return {
    send,
    scheduleDelayedMessage,
    sendFilesDirect,
    sendVoiceDirect,
    sendBeaconDirect,
    sendLinkPreviewDirect,
    sendEmojiDirect
  }
}
