import { readFile, writeFile } from '@tauri-apps/plugin-fs'
import type { Ref } from 'vue'
import { AppException } from '@/common/exception.ts'
import { parseInnerText } from '@/composables/common/useCommon'
import { type UploadOptions, UploadProviderEnum, useUpload } from '@/composables/common/useUpload'
import { MsgEnum, UploadSceneEnum } from '@/enums'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { getMimeTypeFromExtension } from '@/utils/Formatting'
import { getCacheBaseDir } from '@/utils/PathUtil'
import {
  AbstractMessageStrategy,
  strategyLogger as logger,
  type ReplyInput,
  type ReplyRef,
  resolveReplyTarget
} from './base'

/**
 * 处理文件消息
 */
export class FileMessageStrategyImpl extends AbstractMessageStrategy {
  // 最大上传文件大小 500MB
  private readonly MAX_UPLOAD_SIZE = 500 * 1024 * 1024
  private _uploadHook: ReturnType<typeof useUpload> | null = null

  constructor() {
    super(MsgEnum.FILE)
  }

  private get uploadHook() {
    if (!this._uploadHook) {
      this._uploadHook = useUpload()
    }
    return this._uploadHook
  }

  /**
   * 验证文件是否符合上传条件
   * @param file 文件对象
   * @returns 验证后的文件
   */
  private async validateFile(file: File): Promise<File> {
    // 检查文件大小
    if (file.size > this.MAX_UPLOAD_SIZE) {
      throw new AppException('文件大小不能超过500MB')
    }
    return file
  }

  /**
   * 从文件路径读取文件信息
   * @param path 文件路径
   * @returns 文件信息
   */
  private async getFileFromPath(path: string): Promise<File> {
    try {
      const normalizedPath = path.replace(/\\/g, '/')
      const baseDir = getCacheBaseDir()
      const fileData = await readFile(normalizedPath, { baseDir })

      const fileName = normalizedPath.split('/').pop() || 'unknown'
      const fileType = getMimeTypeFromExtension(fileName) || 'application/octet-stream'

      return new File([new Uint8Array(fileData)], fileName, { type: fileType })
    } catch (error) {
      logger.error('读取文件失败:', error)
      throw new AppException('无法读取文件，请检查文件是否存在')
    }
  }

  async getMsg(
    msgInputValue: string,
    replyValue: ReplyInput | null,
    fileList?: File[]
  ): Promise<Record<string, unknown>> {
    const replyTarget = resolveReplyTarget(replyValue)
    logger.debug('开始处理文件消息:', msgInputValue, replyValue, fileList?.length ? '有附件文件' : '无附件文件')

    let file: File | null = null

    // 优先使用fileList中的文件
    if (fileList && fileList.length > 0) {
      file = fileList[0]
    } else {
      // 尝试从msgInputValue解析文件路径
      const path = parseInnerText(msgInputValue, 'temp-file')
      if (!path) {
        throw new AppException('请选择要发送的文件')
      }
      file = await this.getFileFromPath(path)
    }

    // 验证文件
    const validatedFile = await this.validateFile(file)

    // 创建临时路径用于上传
    const tempPath = `temp-file-${Date.now()}-${validatedFile.name}`

    // 落临时文件是「path 版上传」的前提（Tauri 环境）。浏览器 / Web 没有 Tauri 运行时：
    // writeFile 写不出真实文件，`path` 也不指向任何东西，后续上传会抛
    // `Cannot read properties of undefined (reading 'isFile')`，用户只看到
    // 「文件上传失败，请重试」。这里显式返回空 path，让上传侧改走 blob 直传
    // （见 useMsgInputFileUpload.processGenericFile 的 `!localPath` 分支）。
    // 带 ReadableStream 的 writeFile 走 plugin-fs 的 open 通道，Android 能力文件未授予
    // fs:allow-open 且临时路径不在 $APPDATA/tjg/** 作用域内会抛 forbidden path；
    // 落盘失败同样退回空 path 走 blob 直传，不能让选完文件直接发送失败。
    let path = tempPath
    if (hasTauriRuntime()) {
      const baseDir = getCacheBaseDir()
      try {
        await writeFile(tempPath, validatedFile.stream(), { baseDir })
      } catch (error) {
        logger.warn('临时文件落盘失败，退回 blob 直传:', error)
        path = ''
      }
    } else {
      path = ''
    }

    return {
      type: this.msgType,
      path,
      fileName: validatedFile.name,
      size: validatedFile.size,
      mimeType: validatedFile.type || getMimeTypeFromExtension(validatedFile.name) || 'application/octet-stream',
      reply: replyTarget ? { content: replyTarget.content, key: replyTarget.key } : undefined
    }
  }

  buildMessageBody(msg: Record<string, unknown>, reply: ReplyInput | null): Record<string, unknown> {
    const replyTarget = resolveReplyTarget(reply)
    return {
      url: '', // 上传后会被设置
      path: msg.path as string,
      fileName: msg.fileName as string,
      size: msg.size as number,
      mimeType: msg.mimeType as string,
      // 协议字段是 info.mimetype（小写 t）：不补齐会被 messageContentBuilder
      // 回退成 application/octet-stream，接收端拿不到真实类型。
      mimetype: msg.mimeType as string,
      replyMsgId: (msg.reply as ReplyRef | undefined)?.key || undefined,
      reply: replyTarget
        ? {
            body: replyTarget.content,
            id: replyTarget.key,
            username: replyTarget.username,
            type: msg.type as string
          }
        : undefined
    }
  }

  /**
   * 上传文件
   * @param path 文件路径
   * @param options 上传选项
   * @returns 上传结果
   */
  async uploadFile(
    path: string,
    options?: { provider?: UploadProviderEnum }
  ): Promise<{ uploadUrl: string; downloadUrl: string; config?: Record<string, unknown> }> {
    try {
      const uploadOptions: UploadOptions = {
        provider: options?.provider || UploadProviderEnum.DEFAULT,
        scene: UploadSceneEnum.CHAT
      }

      const result = await this.uploadHook.getUploadAndDownloadUrl(path, uploadOptions)
      if (!result) {
        throw new AppException('获取文件上传链接失败，上传服务不可用')
      }
      return result
    } catch (error) {
      logger.error('获取文件上传链接失败:', error)
      throw new AppException('获取文件上传链接失败，请重试')
    }
  }

  /**
   * 执行实际的文件上传
   * @param path 文件路径
   * @param uploadUrl 上传URL
   * @param options 上传选项
   * @returns 上传结果
   */
  async doUpload(path: string, uploadUrl: string, options?: UploadOptions): Promise<string | void> {
    try {
      return await this.uploadHook.doUpload(path, uploadUrl, { ...options, enableDeduplication: true })
    } catch (error) {
      logger.error('文件上传失败:', error)
      if (error instanceof AppException) {
        throw error
      }
      throw new AppException('文件上传失败，请重试')
    }
  }

  getUploadProgress(): {
    progress: Ref<number>
    onChange: (callback: (progress: number) => void) => () => void
  } {
    return {
      progress: this.uploadHook.progress,
      onChange: (callback: (progress: number) => void) => {
        const { off } = this.uploadHook.onChange((p: number) => callback(Number(p)))
        return off
      }
    }
  }
}
