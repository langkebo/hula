import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { readFile } from '@tauri-apps/plugin-fs'
import { useWindow } from '@/composables/common/useWindow'
import { MsgEnum } from '@/enums'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import type { FilesMeta } from '@/services/types'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useFileDownloadStore } from '@/stores/domains/widget/fileDownload'
import { useImageViewer as useImageViewerStore } from '@/stores/domains/widget/imageViewer'
import { extractFileName } from '@/utils/Formatting'
import { createLogger } from '@/utils/Logger'
import { getFilesMeta } from '@/utils/PathUtil'

const logger = createLogger('ImageViewer')

const IMAGE_VIEWER_WINDOW_LABEL = 'imageViewer'

/**
 * 图片查看器独立窗口的载荷。
 * 独立窗口拥有独立的 JS 上下文，无法读取主窗口的 Pinia 状态，
 * 因此列表、原始地址与本地文件信息统一通过窗口载荷传递。
 */
export interface ImageViewerPayload {
  /** 展示用地址（与 originalList、localPaths 等按索引对齐） */
  list: string[]
  /** 当前图片索引 */
  index: number
  /** 原始地址（mxc/http），用于另存为 */
  originalList: string[]
  /** 本地绝对路径，空字符串表示无本地副本 */
  localPaths: string[]
  /** MIME 类型 */
  mimeTypes: string[]
  /** 加密附件描述（未加密为 null） */
  encryptedFiles: (Record<string, unknown> | null)[]
  /** 下载/另存为使用的文件名 */
  fileNames: string[]
}

interface ResolvedImageItem {
  url: string
  displayUrl: string
  localPath: string
  mimeType: string
  encryptedFile: Record<string, unknown> | null
  fileName: string
}

const deduplicateList = (list: string[]) => {
  const uniqueList: string[] = []
  const seen = new Set<string>()
  list.forEach((url) => {
    if (url && !seen.has(url)) {
      seen.add(url)
      uniqueList.push(url)
    }
  })
  return uniqueList
}

/**
 * 图片查看器Hook，用于处理图片和表情包的查看功能
 */
export const useImageViewer = () => {
  const chatStore = useChatStore()
  const { createWebviewWindow, sendWindowPayload } = useWindow()
  const imageViewerStore = useImageViewerStore()
  const fileDownloadStore = useFileDownloadStore()

  const validatePath = async (absolutePath: string | undefined | null) => {
    if (!absolutePath) {
      return null
    }
    try {
      const [meta] = await getFilesMeta<FilesMeta>([absolutePath])
      if (meta?.exists) {
        return absolutePath
      }
      return null
    } catch (error) {
      logger.error('检查本地媒体失败:', error)
      return null
    }
  }

  const getMediaMessageFromChat = (url: string, includeTypes: MsgEnum[]) => {
    const messages = Object.values(chatStore.currentMessageMap || {})
    return (
      messages.find((msg) => includeTypes.includes(msg.message?.type) && msg.message.body?.url === url)?.message ?? null
    )
  }

  const getEncryptedMediaBodyFromChat = (url: string, includeTypes: MsgEnum[]) => {
    const message = getMediaMessageFromChat(url, includeTypes)
    const body = message?.body as Record<string, unknown> | undefined
    const encryptedFile = body?.encryptedFile

    if (!encryptedFile || typeof encryptedFile !== 'object') {
      return null
    }

    const encryptedRecord = encryptedFile as Record<string, unknown>
    if (typeof encryptedRecord.url !== 'string' || typeof encryptedRecord.v !== 'string') {
      return null
    }

    return body
  }

  const ensureEncryptedMediaLocalPath = async (
    url: string,
    includeTypes: MsgEnum[],
    forceDownload: boolean = false
  ) => {
    const body = getEncryptedMediaBodyFromChat(url, includeTypes)
    if (!body) {
      return null
    }

    const localPath = await validatePath(typeof body.localPath === 'string' ? body.localPath : null)
    if (localPath) {
      return localPath
    }

    const explicitFileName =
      (typeof body.fileName === 'string' && body.fileName) || (typeof body.filename === 'string' && body.filename) || ''
    const fileName = explicitFileName || extractFileName(url)
    if (!fileName) {
      return null
    }

    const fileExists = await fileDownloadStore.checkFileExists(url, fileName)
    if (fileExists) {
      const status = fileDownloadStore.getFileStatus(url)
      const existingLocalPath = await validatePath(status.absolutePath)
      if (existingLocalPath) {
        return existingLocalPath
      }
    }

    if (!forceDownload) {
      return null
    }

    try {
      return await fileDownloadStore.downloadEncryptedFile(url, fileName, body.encryptedFile as Record<string, unknown>)
    } catch (error) {
      logger.error('下载加密图片失败:', error)
      return null
    }
  }

  const ensureLocalFileExists = async (url: string) => {
    if (!url) return null
    const status = fileDownloadStore.getFileStatus(url)

    if (status?.isDownloaded) {
      const validPath = await validatePath(status.absolutePath)
      if (validPath) {
        return validPath
      }

      fileDownloadStore.updateFileStatus(url, {
        isDownloaded: false,
        absolutePath: '',
        localPath: '',
        nativePath: '',
        displayPath: '',
        status: 'pending',
        progress: 0
      })
    }

    const fileName = extractFileName(url)
    if (!fileName) {
      return null
    }

    try {
      const exists = await fileDownloadStore.checkFileExists(url, fileName)
      if (!exists) {
        return null
      }

      const refreshedStatus = fileDownloadStore.getFileStatus(url)
      return await validatePath(refreshedStatus.absolutePath)
    } catch (error) {
      logger.error('重新检查本地图片失败:', error)
      return null
    }
  }

  const getLocalMediaPathFromChat = (url: string, includeTypes: MsgEnum[]) => {
    const body = getMediaMessageFromChat(url, includeTypes)?.body as Record<string, unknown> | undefined
    return typeof body?.localPath === 'string' ? body.localPath : null
  }

  const getBodyFromChat = (url: string, includeTypes: MsgEnum[]) => {
    const body = getMediaMessageFromChat(url, includeTypes)?.body
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  }

  const getEncryptedFileRecord = (body: Record<string, unknown> | null) => {
    const encryptedFile = body?.encryptedFile
    if (!encryptedFile || typeof encryptedFile !== 'object') {
      return null
    }
    const record = encryptedFile as Record<string, unknown>
    if (typeof record.url !== 'string' || typeof record.v !== 'string') {
      return null
    }
    return record
  }

  /**
   * 解析图片可用的本地绝对路径：优先消息体记录的路径，其次加密媒体缓存，最后下载缓存。
   */
  const resolveLocalPath = async (url: string, includeTypes: MsgEnum[], forceEncryptedDownload: boolean) => {
    // 消息体的 localPath 可能已被清理，必须校验存在性后再交给独立窗口读取
    const chatLocalPath = await validatePath(getLocalMediaPathFromChat(url, includeTypes))
    if (chatLocalPath) {
      return chatLocalPath
    }
    const encryptedLocalPath = await ensureEncryptedMediaLocalPath(url, includeTypes, forceEncryptedDownload)
    if (encryptedLocalPath) {
      return encryptedLocalPath
    }
    return await ensureLocalFileExists(url)
  }

  /**
   * 把 mxc 媒体地址解析为可直接加载的 HTTP 地址。
   * 非 mxc 输入原样返回；SDK 未就绪时回退原始地址。
   */
  const resolveHttpUrl = (url: string) => {
    if (!url?.startsWith('mxc://')) {
      return url
    }
    try {
      return matrixMediaService.getMediaUrl(url) || url
    } catch (error) {
      logger.warn('解析图片展示地址失败:', error)
      return url
    }
  }

  /**
   * 解析单张图片的展示信息。
   * 独立窗口不能使用 blob（跨窗口失效）也无法读取 Pinia，因此仅传本地绝对路径，
   * 由查看器窗口自行 readFile 成 blob 渲染。
   */
  const resolveImageItem = async (
    url: string,
    includeTypes: MsgEnum[],
    forceEncryptedDownload: boolean
  ): Promise<ResolvedImageItem> => {
    const body = getBodyFromChat(url, includeTypes)
    const rawFileName = body?.fileName ?? body?.filename
    const explicitFileName = typeof rawFileName === 'string' ? rawFileName : ''
    const localPath = await resolveLocalPath(url, includeTypes, forceEncryptedDownload)
    const encryptedFile = getEncryptedFileRecord(body)
    return {
      url,
      // 加密图的远端地址指向密文，绝不允许作为展示地址；未加密的 mxc 需解析为可加载的 HTTP 地址
      displayUrl: encryptedFile ? '' : resolveHttpUrl(url),
      localPath: localPath || '',
      mimeType: typeof body?.mimetype === 'string' ? body.mimetype : '',
      encryptedFile,
      fileName: explicitFileName || extractFileName(url) || 'image.png'
    }
  }

  /**
   * 用 blob 探测图片尺寸（asset 协议在部分 WebView 下会被拦截，不能直接用于预加载）。
   * 探测失败返回 null，由调用方使用默认窗口尺寸，绝不阻断查看器打开。
   */
  const measureImage = async (item: ResolvedImageItem | undefined) => {
    if (!item) {
      return null
    }
    let objectUrl = ''
    try {
      let src = item.displayUrl
      if (item.localPath) {
        const bytes = await readFile(item.localPath)
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: item.mimeType || 'image/png' }))
        src = objectUrl
      }
      if (!src) {
        return null
      }
      return await new Promise<{ width: number; height: number } | null>((resolve) => {
        const img = new Image()
        img.onload = () => resolve({ width: img.naturalWidth || img.width, height: img.naturalHeight || img.height })
        img.onerror = () => resolve(null)
        img.src = src
      })
    } catch (error) {
      logger.warn('图片尺寸探测失败，使用默认窗口尺寸:', error)
      return null
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }

  const buildImageViewerPayload = (items: ResolvedImageItem[], index: number): ImageViewerPayload => ({
    list: items.map((item) => item.displayUrl),
    index,
    originalList: items.map((item) => item.url),
    localPaths: items.map((item) => item.localPath),
    mimeTypes: items.map((item) => item.mimeType),
    encryptedFiles: items.map((item) => item.encryptedFile),
    fileNames: items.map((item) => item.fileName)
  })

  /**
   * 获取当前聊天中的所有图片和表情包URL
   * @param currentUrl 当前查看的URL
   * @param includeTypes 要包含的消息类型数组
   */
  const getAllMediaFromChat = (currentUrl: string, includeTypes: MsgEnum[] = [MsgEnum.IMAGE, MsgEnum.EMOJI]) => {
    const messages = [...Object.values(chatStore.currentMessageMap || {})]
    const mediaUrls: string[] = []
    let currentIndex = 0

    messages.forEach((msg) => {
      // 收集指定类型的媒体URL
      if (includeTypes.includes(msg.message?.type) && msg.message.body?.url) {
        mediaUrls.push(msg.message.body.url)
        // 找到当前媒体的索引
        if (msg.message.body.url === currentUrl) {
          currentIndex = mediaUrls.length - 1
        }
      }
    })

    return {
      list: mediaUrls,
      index: currentIndex
    }
  }

  /**
   * 打开图片查看器
   * @param url 要查看的URL
   * @param includeTypes 要包含在查看器中的消息类型
   * @param customImageList 自定义图片列表，用于聊天历史等场景
   */
  const openImageViewer = async (
    url: string,
    includeTypes: MsgEnum[] = [MsgEnum.IMAGE, MsgEnum.EMOJI],
    customImageList?: string[]
  ) => {
    if (!url) return

    try {
      let list: string[]
      let index: number

      if (customImageList && customImageList.length > 0) {
        // 使用自定义图片列表
        list = customImageList
        index = customImageList.indexOf(url)
        if (index === -1) {
          // 如果当前图片不在列表中，将其添加到列表开头
          list = [url, ...customImageList]
          index = 0
        }
      } else {
        // 使用默认逻辑从聊天中获取
        const result = getAllMediaFromChat(url, includeTypes)
        list = result.list
        index = result.index
      }

      const dedupedList = deduplicateList(list)
      if (!dedupedList.includes(url)) {
        dedupedList.unshift(url)
      }
      const resolvedIndex = dedupedList.indexOf(url)
      const items = await Promise.all(dedupedList.map((item) => resolveImageItem(item, includeTypes, item === url)))
      const payload = buildImageViewerPayload(items, resolvedIndex)

      imageViewerStore.resetImageList(payload.list, resolvedIndex, payload.originalList)

      // 检查图片查看器窗口是否已存在
      const existingWindow = await WebviewWindow.getByLabel(IMAGE_VIEWER_WINDOW_LABEL)

      if (existingWindow) {
        // 独立窗口与主窗口不共享 Pinia，先刷新载荷缓存再通知更新
        await sendWindowPayload(IMAGE_VIEWER_WINDOW_LABEL, payload)
        await existingWindow.emit('update-image', payload)
        await existingWindow.show()
        await existingWindow.setFocus()
        return
      }

      // 新窗口在 onMounted 时读取载荷，必须先写入缓存再创建窗口
      await sendWindowPayload(IMAGE_VIEWER_WINDOW_LABEL, payload)

      // 尺寸探测失败不阻断窗口打开，使用最小尺寸兜底
      const measured = await measureImage(items[resolvedIndex])

      // 默认窗口尺寸（最小尺寸）
      const MIN_WINDOW_WIDTH = 630
      const MIN_WINDOW_HEIGHT = 660
      // 计算实际窗口尺寸（保留一定边距）
      const MARGIN = 100 // 窗口边距
      let windowWidth = MIN_WINDOW_WIDTH
      let windowHeight = MIN_WINDOW_HEIGHT

      if (measured && measured.width > 0 && measured.height > 0) {
        // 获取屏幕尺寸
        const { width: screenWidth, height: screenHeight } = window.screen

        // 计算最大可用尺寸（考虑边距）
        const maxWidth = screenWidth - MARGIN * 2
        const maxHeight = screenHeight - MARGIN * 2

        // 保持图片比例计算窗口尺寸
        const imageRatio = measured.width / measured.height

        // 计算实际窗口尺寸
        if (measured.width > MIN_WINDOW_WIDTH || measured.height > MIN_WINDOW_HEIGHT) {
          if (imageRatio > maxWidth / maxHeight) {
            // 以宽度为基准
            windowWidth = Math.min(measured.width + MARGIN, maxWidth)
            windowHeight = Math.max(windowWidth / imageRatio + MARGIN, MIN_WINDOW_HEIGHT)
          } else {
            // 以高度为基准
            windowHeight = Math.min(measured.height + MARGIN, maxHeight)
            windowWidth = Math.max(windowHeight * imageRatio + MARGIN, MIN_WINDOW_WIDTH)
          }
        }
      }

      // 创建窗口，使用计算后的尺寸
      await createWebviewWindow(
        '图片查看',
        IMAGE_VIEWER_WINDOW_LABEL,
        Math.round(windowWidth),
        Math.round(windowHeight),
        '',
        true,
        Math.round(windowWidth),
        Math.round(windowHeight)
      )
    } catch (error) {
      logger.error('打开图片查看器失败:', error)
    }
  }

  return {
    getAllMediaFromChat,
    openImageViewer
  }
}
