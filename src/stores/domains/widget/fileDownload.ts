import { join } from '@tauri-apps/api/path'
import { exists, writeFile } from '@tauri-apps/plugin-fs'
import { defineStore } from 'pinia'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { StoresEnum } from '@/enums'
import type { MatrixEncryptedAttachmentLike } from '@/services/matrix/crypto/MatrixAttachmentDecryptionService'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import { parseSignedMediaUrl } from '@/services/matrix/media/mediaDownloadHelpers'
import type { FilesMeta } from '@/services/types'
import { useMatrixStore } from '@/stores/domains/chat/matrix'
import { useUserStore } from '@/stores/domains/user/user'
import { HttpClient } from '@/utils/HttpClient'
import { createLogger } from '@/utils/Logger'
import { md5FromString } from '@/utils/Md5Util'
import { getDownloadBaseDir, getDownloadBaseDirPath, getFilesMeta, getUserEncryptedMediaDir } from '@/utils/PathUtil'
import { hasOwn } from '@/utils/webCompat'

const logger = createLogger('FileDownloadStore')

interface FileDownloadStatus {
  /** 文件是否已下载 */
  isDownloaded: boolean
  /** 本地文件相对路径 (相对于下载根目录 AppData) */
  localPath?: string
  /** 本地文件绝对路径 */
  absolutePath?: string
  /** 原生路径格式 (用于文件操作) */
  nativePath?: string
  /** 显示路径格式 (规范化后) */
  displayPath?: string
  /** 下载状态 */
  status: 'pending' | 'downloading' | 'completed' | 'failed'
  /** 下载进度 */
  progress?: number
  /** 错误信息 */
  error?: string
}

/** 加密附件下载选项 */
interface EncryptedDownloadOptions {
  /**
   * 写入按账号隔离的解密媒体缓存目录（AppData/userData/{uid}/encrypted-media）。
   * 加密图片/音视频明文统一落在这里，登出或换账号时可整目录回收；
   * 未开启时沿用房间目录（userData/{uid}/{roomId}）。
   */
  cache?: boolean
}

export const useFileDownloadStore = defineStore(StoresEnum.FILE_DOWNLOAD, () => {
  const { showFeedback } = useActionFeedback()
  const userStore = useUserStore()
  const matrixStore = useMatrixStore()

  // 存储文件下载状态的Map，key为文件URL，value为下载状态
  const downloadStatusMap = shallowRef<Record<string, FileDownloadStatus>>({})

  /**
   * 获取文件下载状态
   * @param fileUrl 文件URL
   */
  const getFileStatus = (fileUrl: string): FileDownloadStatus => {
    return (
      downloadStatusMap.value[fileUrl] || {
        isDownloaded: false,
        status: 'pending'
      }
    )
  }

  /**
   * 更新文件下载状态
   * @param fileUrl 文件URL
   * @param status 状态更新
   */
  const updateFileStatus = (fileUrl: string, status: Partial<FileDownloadStatus>) => {
    const currentStatus = getFileStatus(fileUrl)
    const newStatus = { ...currentStatus, ...status }
    downloadStatusMap.value[fileUrl] = newStatus
    triggerRef(downloadStatusMap)
  }

  /**
   * 刷新文件消息的下载状态
   */
  const refreshFileDownloadStatus = async (options: {
    fileUrl: string
    userId: string
    roomId: string
    fileName: string
    exists?: boolean
  }) => {
    logger.debug('触发状态刷新：', options)
    const fileStatus = downloadStatusMap.value[options.fileUrl]

    const resetStatus = () => {
      if (fileStatus) {
        downloadStatusMap.value[options.fileUrl] = {
          ...fileStatus,
          isDownloaded: false,
          absolutePath: '',
          displayPath: '',
          localPath: '',
          nativePath: '',
          progress: 0,
          status: 'pending'
        }
        triggerRef(downloadStatusMap)
      }
    }

    const updateSuccess = (absolutePath: string) => {
      if (fileStatus) {
        const normalizedPath = absolutePath.replace(/\\/g, '/')
        downloadStatusMap.value[options.fileUrl] = {
          ...fileStatus,
          isDownloaded: true,
          nativePath: absolutePath,
          absolutePath: absolutePath,
          displayPath: normalizedPath
        }
        triggerRef(downloadStatusMap)
      }
    }

    const resourceDirPath = await userStore.getUserRoomAbsoluteDir()
    const absolutePath = await join(resourceDirPath, options.fileName)

    // 如果直接知道文件不存在，那就直接刷新，如果不知道则再做处理
    if (hasOwn(options, 'exists')) {
      if (options.exists && fileStatus?.isDownloaded) {
        logger.debug('匹配1')
        return
      }

      if (options.exists) {
        logger.debug('匹配2')
        updateSuccess(absolutePath)
        return
      }

      if (options.exists && !fileStatus?.isDownloaded) {
        logger.debug('匹配3')
        updateSuccess(absolutePath)
        return
      }

      if (!options.exists && fileStatus?.isDownloaded) {
        logger.debug('匹配4')
        resetStatus()
        return
      }

      if (!options.exists && fileStatus?.isDownloaded) {
        logger.debug('匹配5')
        resetStatus()
        return
      }
      logger.debug('匹配6')

      resetStatus()
      return
    }

    // 这是匹配未查找到exists字段的逻辑
    const result = await getFilesMeta<FilesMeta>([absolutePath || options.fileUrl])
    const fileMeta = result[0]

    if (fileMeta.exists) {
      // 把状态更新为完成
      updateSuccess(absolutePath)
      logger.debug('匹配7')
    } else {
      // 把状态更新为未完成
      resetStatus()
      logger.debug('匹配8')
    }
  }

  /**
   * 检查文件是否已下载
   * @param fileUrl 文件URL
   * @param fileName 文件名
   */
  const checkFileExists = async (fileUrl: string, fileName: string): Promise<boolean> => {
    try {
      const downloadsDir = await userStore.getUserRoomDir()
      const filePath = await join(downloadsDir, fileName)

      const baseDir = getDownloadBaseDir()
      const fileExists = await exists(filePath, { baseDir })

      if (fileExists) {
        // 文件存在，构建绝对路径并更新状态
        const baseDirPath = await getDownloadBaseDirPath()
        const absolutePath = await join(baseDirPath, filePath)

        // 保持原生路径格式用于文件操作，规范化路径用于显示
        const normalizedPath = absolutePath.replace(/\\/g, '/')

        updateFileStatus(fileUrl, {
          isDownloaded: true,
          localPath: filePath,
          absolutePath: absolutePath, // 使用原生路径格式
          nativePath: absolutePath, // 保存原生路径
          displayPath: normalizedPath, // 保存显示路径
          status: 'completed'
        })
      }

      return fileExists
    } catch (error) {
      logger.error('检查文件是否存在失败:', error)
      return false
    }
  }

  const finalizeSuccessfulWrite = (fileUrl: string, absolutePath: string, localPath: string) => {
    const normalizedPath = absolutePath.replace(/\\/g, '/')
    updateFileStatus(fileUrl, {
      isDownloaded: true,
      localPath,
      absolutePath,
      nativePath: absolutePath,
      displayPath: normalizedPath,
      status: 'completed',
      progress: 100
    })
  }

  // 进行中的下载：同一文件并发请求只发起一次网络请求；key 带上文件名，因为同一 URL 可能被保存为不同文件名
  const pendingDownloads = new Map<string, Promise<string | null>>()

  const dedupeDownload = (fileUrl: string, fileName: string, task: () => Promise<string | null>) => {
    const key = `${fileUrl}::${fileName}`
    const pending = pendingDownloads.get(key)
    if (pending) return pending
    const promise = task().finally(() => pendingDownloads.delete(key))
    pendingDownloads.set(key, promise)
    return promise
  }

  /**
   * 下载文件
   * @param fileUrl 文件URL
   * @param fileName 文件名
   */
  const downloadFile = (fileUrl: string, fileName: string): Promise<string | null> =>
    dedupeDownload(fileUrl, fileName, async () => {
      try {
        // 检查文件是否已存在
        const isExists = await checkFileExists(fileUrl, fileName)
        if (isExists) {
          const existingStatus = getFileStatus(fileUrl)
          return existingStatus.absolutePath || existingStatus.localPath || null
        }

        // 更新状态为下载中
        updateFileStatus(fileUrl, {
          status: 'downloading',
          progress: 0
        })

        // 获取下载目录
        const downloadsDir = await userStore.getUserRoomDir()
        const filePath = await join(downloadsDir, fileName)

        // 下载文件
        // 用户消息中的文件 URL（动态 host）
        // 带 signature + expires 的媒体链接走后端 download_signed（签名即鉴权，无需 Bearer）
        const signedParams = parseSignedMediaUrl(fileUrl)
        const fileData = signedParams
          ? await matrixMediaService.downloadSignedFileBytes(signedParams)
          : fileUrl.startsWith('mxc://')
            ? // mxc 媒体必须经服务层解析为 HTTP 地址后再下载（WebView/fetch 不识别 mxc）
              await matrixMediaService.downloadFileBytes(fileUrl)
            : new Uint8Array(await HttpClient.downloadBytes(fileUrl, { allowDynamicHost: true }))

        // 写入文件
        const baseDir = getDownloadBaseDir()
        await writeFile(filePath, fileData, { baseDir })

        // 构建绝对路径
        const baseDirPath = await getDownloadBaseDirPath()
        const absolutePath = await join(baseDirPath, filePath)

        finalizeSuccessfulWrite(fileUrl, absolutePath, filePath)
        return absolutePath
      } catch (error) {
        logger.error('文件下载失败:', error)

        updateFileStatus(fileUrl, {
          status: 'failed',
          error: error instanceof Error ? error.message : '下载失败'
        })

        showFeedback(`文件下载失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error')
        return null
      }
    })

  /**
   * 构建解密媒体缓存文件路径：userData/{uid}/encrypted-media/{md5(url)}{ext}。
   * 文件名用 URL 摘要，避免不同房间同名文件互相覆盖。
   */
  const buildEncryptedCachePath = async (fileUrl: string, fileName: string): Promise<string | null> => {
    const uid = userStore.userInfo?.uid || matrixStore.userId
    if (!uid) {
      return null
    }
    const cacheDir = await getUserEncryptedMediaDir(uid)
    const extensionIndex = fileName.lastIndexOf('.')
    const extension = extensionIndex > 0 ? fileName.slice(extensionIndex) : ''
    const hashedFileName = `${await md5FromString(fileUrl)}${extension}`
    return await join(cacheDir, hashedFileName)
  }

  const downloadEncryptedFile = (
    fileUrl: string,
    fileName: string,
    encryptedFile: MatrixEncryptedAttachmentLike,
    options: EncryptedDownloadOptions = {}
  ): Promise<string | null> =>
    dedupeDownload(fileUrl, options.cache ? `${fileName}::encrypted-media-cache` : fileName, async () => {
      try {
        const cachePath = options.cache ? await buildEncryptedCachePath(fileUrl, fileName) : null
        if (cachePath) {
          const baseDir = getDownloadBaseDir()
          if (await exists(cachePath, { baseDir })) {
            const cachedAbsolutePath = await join(await getDownloadBaseDirPath(), cachePath)
            finalizeSuccessfulWrite(fileUrl, cachedAbsolutePath, cachePath)
            return cachedAbsolutePath
          }

          updateFileStatus(fileUrl, {
            status: 'downloading',
            progress: 0
          })

          const fileData = await matrixMediaService.downloadEncryptedFileBytes(encryptedFile)
          await writeFile(cachePath, fileData, { baseDir })
          const absolutePath = await join(await getDownloadBaseDirPath(), cachePath)
          finalizeSuccessfulWrite(fileUrl, absolutePath, cachePath)
          return absolutePath
        }

        const isExists = await checkFileExists(fileUrl, fileName)
        if (isExists) {
          const existingStatus = getFileStatus(fileUrl)
          return existingStatus.absolutePath || existingStatus.localPath || null
        }

        updateFileStatus(fileUrl, {
          status: 'downloading',
          progress: 0
        })

        const fileData = await matrixMediaService.downloadEncryptedFileBytes(encryptedFile)
        return await saveFileFromBytes(fileUrl, fileName, fileData)
      } catch (error) {
        logger.error('加密文件下载失败:', error)

        updateFileStatus(fileUrl, {
          status: 'failed',
          error: error instanceof Error ? error.message : '下载失败'
        })

        showFeedback(`文件下载失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error')
        return null
      }
    })

  /**
   * 将 worker 下载的字节数据写入到本地文件
   * @param fileUrl 文件URL（作为状态映射 key）
   * @param fileName 文件名
   * @param data 文件数据
   */
  const saveFileFromBytes = async (fileUrl: string, fileName: string, data: Uint8Array): Promise<string | null> => {
    try {
      const downloadsDir = await userStore.getUserRoomDir()
      const filePath = await join(downloadsDir, fileName)
      const baseDir = getDownloadBaseDir()

      await writeFile(filePath, data, { baseDir })

      const baseDirPath = await getDownloadBaseDirPath()
      const absolutePath = await join(baseDirPath, filePath)

      finalizeSuccessfulWrite(fileUrl, absolutePath, filePath)
      return absolutePath
    } catch (error) {
      logger.error('保存文件失败:', error)
      updateFileStatus(fileUrl, {
        status: 'failed',
        error: error instanceof Error ? error.message : '保存失败'
      })
      return null
    }
  }

  /**
   * 获取本地文件路径
   * @param fileUrl 文件URL
   * @param absolute 是否返回绝对路径，默认为 true
   */
  const getLocalPath = (fileUrl: string, absolute: boolean = true): string | null => {
    const status = getFileStatus(fileUrl)
    if (!status.isDownloaded) return null

    return absolute ? status.absolutePath || null : status.localPath || null
  }

  /**
   * 清理下载状态
   */
  const clearDownloadStatus = () => {
    downloadStatusMap.value = {}
  }

  /**
   * 移除特定文件的下载状态
   * @param fileUrl 文件URL
   */
  const removeFileStatus = (fileUrl: string) => {
    delete downloadStatusMap.value[fileUrl]
    triggerRef(downloadStatusMap)
  }

  /**
   * 批量检查文件状态
   * @param fileInfos 文件信息数组
   */
  const batchCheckFileStatus = async (fileInfos: Array<{ url: string; fileName: string }>) => {
    const promises = fileInfos.map(({ url, fileName }) => checkFileExists(url, fileName))

    await Promise.all(promises)
  }

  return {
    getFileStatus,
    updateFileStatus,
    checkFileExists,
    downloadFile,
    downloadEncryptedFile,
    saveFileFromBytes,
    getLocalPath,
    clearDownloadStatus,
    removeFileStatus,
    batchCheckFileStatus,
    refreshFileDownloadStatus
  }
})
