import { readFile } from '@tauri-apps/plugin-fs'
import { cryptoSDKAdapter } from '@/services/matrix/crypto/CryptoSDKAdapter'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import { matrixVoiceService } from '@/services/matrix/media/MatrixVoiceService'
import { getAudioDuration } from '@/services/matrix/media/mediaMetadata'
import { isAbsoluteFsPath } from '@/services/media/uploadTransports'
import { getCacheBaseDir } from '@/utils/PathUtil'

type VoiceUploadResult = Awaited<ReturnType<typeof matrixVoiceService.uploadVoice>>

interface VoiceInputHook {
  /**
   * 读取本地语音文件后交给 `matrixVoiceService.uploadVoice` 或加密上传。
   *
   * Phase 2.3: 加密房间语音现在走两步：
   * 1. 使用 `matrixMediaService.uploadEncryptedFile` 上传加密文件到标准 media 端点
   * 2. 调用 `matrixVoiceService.registerEncryptedVoice` 登记到 voice_usage_stats 表
   */
  uploadVoiceToMatrix: (
    roomId: string,
    localPath: string,
    filename: string,
    mimeType: string
  ) => Promise<VoiceUploadResult>
}

/**
 * 从 mxc:// URL 中提取 media_id
 * 格式: mxc://server_name/media_id -> 返回 media_id
 */
function extractMediaIdFromMxc(mxcUrl: string): string {
  const match = mxcUrl.match(/^mxc:\/\/[^/]+\/(.+)$/)
  return match ? match[1] : mxcUrl
}

export function useVoiceInput(): VoiceInputHook {
  const uploadVoiceToMatrix = async (
    roomId: string,
    localPath: string,
    filename: string,
    mimeType: string
  ): Promise<VoiceUploadResult> => {
    // 录音缓存路径是相对 cache 根目录的（useVoiceRecordRust 用 baseDir 写入），必须带 baseDir 读取；
    // 绝对路径（临时文件回退等）直接读取。
    const fileBytes = isAbsoluteFsPath(localPath)
      ? await readFile(localPath)
      : await readFile(localPath, { baseDir: getCacheBaseDir() })
    const file = new File([fileBytes], filename, { type: mimeType })

    // 检查房间是否加密
    const isEncrypted = await cryptoSDKAdapter.requireRoomEncryptionState(roomId)

    if (isEncrypted) {
      // 加密房间：使用加密上传 + 登记到 voice_usage_stats 表
      const result = await matrixMediaService.uploadEncryptedFile(file)

      // Phase 2.3: 注册到 voice_usage_stats 表，使其出现在列表中
      const mediaId = extractMediaIdFromMxc(result.contentUri)
      const durationMs = await getAudioDuration(file)

      await matrixVoiceService.registerEncryptedVoice(roomId, mediaId, durationMs, result.size, result.mimetype)

      // 返回兼容 VoiceUploadResult 的格式
      const httpUrl = matrixMediaService.getMediaUrl(result.contentUri)
      return {
        mxcUrl: result.contentUri,
        ...(httpUrl ? { httpUrl } : {}),
        filename,
        encryptedFile: result.encryptedFile
      }
    }

    // 普通房间：后端 /voice/upload 要求 duration_ms 为正数，缺失会返回
    // 400 "Duration must be positive"，因此与加密通道一致先解析真实时长。
    const durationMs = await getAudioDuration(file)
    return await matrixVoiceService.uploadVoice(roomId, file, filename, durationMs, mimeType)
  }

  return { uploadVoiceToMatrix }
}
