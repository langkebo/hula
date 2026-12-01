<template>
  <div>
    <div
      v-if="body?.url"
      ref="imageContainerRef"
      class="select-none cursor-pointer"
      :style="{ ...imageStyle, borderRadius: '8px', overflow: 'hidden' }">
      <n-image
        v-if="isInViewport"
        class="msg-image"
        :img-props="{
          style: {
            ...imageStyle
          }
        }"
        object-fit="cover"
        show-toolbar-tooltip
        preview-disabled
        :src="displayImageSrc"
        @dblclick="handleOpenImageViewer"
        @click="handleOpenImage"
        @error="handleImageError">
        <template #placeholder>
          <n-flex
            v-if="!isError"
            align="center"
            justify="center"
            :style="{
              width: `${imageStyle.width}`,
              height: `${imageStyle.height}`,
              backgroundColor: 'var(--tjg-surface-sidebar-selected)'
            }"
            class="rounded-10px">
            <img class="size-24px select-none" src="@/assets/img/loading.svg" alt="loading" />
          </n-flex>
        </template>
        <template #error>
          <n-flex
            v-if="isError"
            align="center"
            justify="center"
            class="w-200px h-150px rounded-10px bg-[--tjg-surface-sidebar-selected]">
            <svg class="size-34px color-[--tjg-text-tertiary]" aria-hidden="true">
              <use href="#error-picture"></use>
            </svg>
          </n-flex>
        </template>
      </n-image>
      <n-flex
        v-else
        align="center"
        justify="center"
        :style="{
          width: '100%',
          height: '100%',
          backgroundColor: 'var(--tjg-surface-sidebar-selected)'
        }">
        <img class="size-24px select-none" src="@/assets/img/loading.svg" alt="loading" />
      </n-flex>
    </div>

    <!-- 图片预览组件 -->
    <component
      :is="ImagePreview"
      v-if="ImagePreview"
      v-model:visible="showImagePreviewRef"
      :image-url="displayImageSrc || body?.url || ''"
      :message="message" />
  </div>
</template>

<script setup lang="ts">
import { convertFileSrc } from '@tauri-apps/api/core'
import { readFile } from '@tauri-apps/plugin-fs'
import { useImageViewer } from '@/composables/common/useImageViewer'
import { mobileOnlyAsyncComponent, useIsMobile } from '@/composables/usePlatform'
import { MessageStatusEnum, MsgEnum, TauriCommand } from '@/enums'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import type { ImageBody, MsgType } from '@/services/types'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useFileDownloadStore } from '@/stores/domains/widget/fileDownload'
import { useThumbnailCacheStore } from '@/stores/domains/widget/thumbnailCache'
import { extractFileName } from '@/utils/Formatting'
import { createLogger } from '@/utils/Logger'
import { safeExistsPath } from '@/utils/PathUtil'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

const logger = createLogger('Image')

const ImagePreview = mobileOnlyAsyncComponent(() => import('@/mobile/components/ImagePreview.vue'))

const props = defineProps<{
  body: ImageBody
  onImageClick?: (url: string) => void
  message: MsgType
}>()
// 平台在运行期恒定：探测一次后复用
const isMobilePlatform = useIsMobile()
// 图片显示相关常量
const MOBILE_MAX_WIDTH_RATIO = 0.7
const MAX_WIDTH = isMobilePlatform.value
  ? Math.round((typeof window !== 'undefined' ? window.innerWidth : 0) * MOBILE_MAX_WIDTH_RATIO) || 240
  : 320
const MAX_HEIGHT = 240
const MIN_WIDTH = 60
const MIN_HEIGHT = 60
// 错误状态控制
const isError = ref(false)
// 使用图片查看器hook
const { openImageViewer } = useImageViewer()
const showImagePreviewRef = ref(false)
const imagesRef = ref<string[]>([])
const chatStore = useChatStore()
const fileDownloadStore = useFileDownloadStore()
const thumbnailStore = useThumbnailCacheStore()
const localThumbnailSrc = ref<string | null>(null)

// 视口检测 (懒加载/卸载)
const imageContainerRef = ref<HTMLElement | null>(null)
const isInViewport = ref(true) // 默认 true 保证初次渲染，稍后由 observer 接管

let observer: IntersectionObserver | null = null

onMounted(() => {
  if (!imageContainerRef.value) return

  observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        // 当元素进入视口或在视口附近时加载，离开较远时卸载
        isInViewport.value = entry.isIntersecting
      })
    },
    {
      // 扩大检测范围，上下各多预留 500px，避免滚动过快出现白屏
      rootMargin: '500px 0px 500px 0px',
      threshold: 0
    }
  )

  observer.observe(imageContainerRef.value)
})

onUnmounted(() => {
  if (observer) {
    observer.disconnect()
    observer = null
  }
  releaseLocalObjectUrl()
})

// 本地图片统一走 blob: 渲染：asset 协议在部分 WebView 环境下会被拦截，
// 而 fs 读取本地文件已在各平台验证可用（见 useAudioFileManager 的音频实现）。
let localObjectUrl: string | null = null
let localSrcSeq = 0

const releaseLocalObjectUrl = () => {
  if (localObjectUrl) {
    URL.revokeObjectURL(localObjectUrl)
    localObjectUrl = null
  }
}

const clearLocalThumbnail = () => {
  releaseLocalObjectUrl()
  localThumbnailSrc.value = null
}

const setLocalImageSrc = async (absolutePath: string) => {
  const seq = ++localSrcSeq
  try {
    const bytes = await readFile(absolutePath)
    if (seq !== localSrcSeq) return
    const objectUrl = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: props.body?.mimetype || 'image/png' })
    )
    releaseLocalObjectUrl()
    localObjectUrl = objectUrl
    localThumbnailSrc.value = objectUrl
  } catch (error) {
    if (seq !== localSrcSeq) return
    logger.warn('Failed to read local image, falling back to asset protocol:', error)
    localThumbnailSrc.value = convertFileSrc(absolutePath)
  }
  isError.value = false
}

// 处理图片加载错误
const handleImageError = () => {
  // 本地缓存文件加载失败时回退远端地址：缓存文件损坏或协议受限时，
  // 不应让错误占位遮蔽仍可用的原图。
  if (localThumbnailSrc.value && remoteThumbnailSrc.value) {
    clearLocalThumbnail()
    return
  }
  isError.value = true
}

const hasEncryptedFile = computed(() => {
  const encryptedFile = props.body?.encryptedFile
  if (!encryptedFile || typeof encryptedFile !== 'object') {
    return false
  }

  return typeof encryptedFile.url === 'string' && typeof encryptedFile.v === 'string'
})

const resolvedImageFileName = computed(() => {
  if (props.body?.fileName) {
    return props.body.fileName
  }

  const extractedFileName = extractFileName(props.body?.url || '')
  if (extractedFileName && extractedFileName !== 'file' && extractedFileName.includes('.')) {
    return extractedFileName
  }

  const messageId = props.message?.id || 'image'
  const extension = props.body?.mimetype?.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  return `${messageId}.${extension}`
})

const persistImageLocalPath = async (absolutePath: string) => {
  if (!props.message?.id || !absolutePath) return
  const target = chatStore.getMessage(props.message.id)
  if (!target) return

  const body = target.message.body
  const currentBody = typeof body === 'object' && body !== null ? body : { content: String(body) }
  if (currentBody.localPath === absolutePath) return

  const nextBody = { ...currentBody, localPath: absolutePath }
  chatStore.updateMsg({
    msgId: target.message.id,
    status: target.message.status ?? MessageStatusEnum.SUCCESS,
    body: nextBody
  })
  const updated = { ...target, message: { ...target.message, body: nextBody } }
  await invokeSilently(TauriCommand.SAVE_MSG, { data: updated })
}

const applyLocalImagePath = async (absolutePath: string) => {
  await setLocalImageSrc(absolutePath)
  await persistImageLocalPath(absolutePath)
}

const ensureEncryptedImageAvailable = async () => {
  if (!hasEncryptedFile.value || !props.body?.url) {
    return
  }

  if (props.body.localPath) {
    try {
      const localExists = await safeExistsPath(props.body.localPath)
      if (localExists) {
        await applyLocalImagePath(props.body.localPath)
        return
      }
    } catch (error) {
      logger.warn('Failed to check encrypted image local file:', error)
    }
  }

  const fileName = resolvedImageFileName.value
  const encryptedFile = props.body.encryptedFile
  if (!encryptedFile) {
    return
  }

  try {
    const localExists = await fileDownloadStore.checkFileExists(props.body.url, fileName)
    if (localExists) {
      const fileStatus = fileDownloadStore.getFileStatus(props.body.url)
      if (fileStatus.absolutePath) {
        await applyLocalImagePath(fileStatus.absolutePath)
        return
      }
    }

    // 解密明文写入按账号隔离的 encrypted-media 缓存目录，复用命中且登出可整目录回收
    const absolutePath = await fileDownloadStore.downloadEncryptedFile(props.body.url, fileName, encryptedFile, {
      cache: true
    })
    if (absolutePath) {
      await applyLocalImagePath(absolutePath)
    }
  } catch (error) {
    logger.error('Failed to download encrypted image:', error)
  }
}

const handleOpenImage = async () => {
  if (!isMobilePlatform.value) return // 非移动端直接返回

  if (hasEncryptedFile.value) {
    await ensureEncryptedImageAvailable()
  }

  const imageUrl = displayImageSrc.value || props.body?.url
  if (hasEncryptedFile.value && !displayImageSrc.value) {
    return
  }

  if (imageUrl) {
    imagesRef.value = [imageUrl]
    showImagePreviewRef.value = true
  }
}

// 处理打开图片查看器
const handleOpenImageViewer = async () => {
  if (isMobilePlatform.value) {
    return
  }

  if (hasEncryptedFile.value) {
    await ensureEncryptedImageAvailable()
    if (!localThumbnailSrc.value) {
      return
    }
  }

  if (props.body?.url) {
    // 查看器用原始地址（mxc）做列表定位与加密文件匹配，展示地址由查看器入口统一解析
    const viewerUrl = props.body.url
    // 如果有自定义点击处理函数，使用它；否则使用默认逻辑
    if (props.onImageClick) {
      props.onImageClick(viewerUrl)
    } else {
      openImageViewer(viewerUrl, [MsgEnum.IMAGE, MsgEnum.EMOJI])
    }
  }
}

/**
 * 把消息里的 `mxc://` 媒体地址解析为可直接加载的 HTTP 地址。
 * 非 mxc 输入原样返回；SDK 未就绪或解析失败时回退原始地址。
 */
const resolveMediaUrl = (url?: string): string => {
  if (!url) return ''
  if (!url.startsWith('mxc://')) return url
  try {
    return matrixMediaService.getMediaUrl(url) || url
  } catch (error) {
    logger.warn('Failed to resolve mxc media url:', error)
    return url
  }
}

/** 计算图片样式 */
const remoteThumbnailSrc = computed(() => {
  if (hasEncryptedFile.value) return ''
  return resolveMediaUrl(props.body?.url)
})

/** 缓存/状态键保持原始地址（mxc 稳定），下载与展示使用解析后的 HTTP 地址 */
const downloadKey = computed(() => props.body?.url || remoteThumbnailSrc.value)

const displayImageSrc = computed(() => localThumbnailSrc.value || remoteThumbnailSrc.value)

// 错误态归属「某一个 src」：地址切换（远端 -> 本地缓存、缓存失效回退远端）后必须复位，
// 否则迟到的错误占位会永久遮挡后续成功加载的图片。
watch(displayImageSrc, () => {
  isError.value = false
})

const requestThumbnailDownload = () => {
  if (hasEncryptedFile.value) return
  if (!downloadKey.value || !props.message) return
  void thumbnailStore
    .enqueueThumbnail({
      url: downloadKey.value,
      sourceUrl: remoteThumbnailSrc.value,
      msgId: props.message.id,
      roomId: props.message.roomId,
      kind: 'image'
    })
    .then((path) => {
      if (!path) return
      void setLocalImageSrc(path)
    })
}

const ensureLocalThumbnail = async () => {
  if (hasEncryptedFile.value) {
    await ensureEncryptedImageAvailable()
    return
  }

  const localPath = props.body?.thumbnailPath
  if (!localPath) {
    clearLocalThumbnail()
    return
  }
  try {
    const existsFlag = await safeExistsPath(localPath)
    if (existsFlag) {
      await setLocalImageSrc(localPath)
      return
    }
  } catch (error) {
    logger.warn('Failed to check thumbnail file:', error)
  }
  clearLocalThumbnail()
  thumbnailStore.invalidate(downloadKey.value)
  requestThumbnailDownload()
}

watch(
  () => [props.body?.thumbnailPath, props.body?.localPath, props.body?.url, hasEncryptedFile.value],
  () => {
    void ensureLocalThumbnail()
  },
  { immediate: true }
)

watch(
  () => downloadKey.value,
  () => {
    if (!hasEncryptedFile.value && !props.body?.thumbnailPath) {
      requestThumbnailDownload()
    }
  }
)

const imageStyle = computed(() => {
  // 如果有原始尺寸，使用原始尺寸计算
  let width = props.body?.width
  let height = props.body?.height

  // 如果没有原始尺寸，使用默认尺寸
  if (!width || !height) {
    width = MAX_WIDTH
    height = MAX_HEIGHT
  }

  const aspectRatio = width / height
  let finalWidth = width
  let finalHeight = height

  // 如果图片太大,需要等比缩放
  if (width > MAX_WIDTH || height > MAX_HEIGHT) {
    if (width / height > MAX_WIDTH / MAX_HEIGHT) {
      // 宽度超出更多,以最大宽度为基准缩放
      finalWidth = MAX_WIDTH
      finalHeight = MAX_WIDTH / aspectRatio
    } else {
      // 高度超出更多,以最大高度为基准缩放
      finalHeight = MAX_HEIGHT
      finalWidth = MAX_HEIGHT * aspectRatio
    }
  }

  // 确保不小于最小尺寸
  finalWidth = Math.max(finalWidth, MIN_WIDTH)
  finalHeight = Math.max(finalHeight, MIN_HEIGHT)

  // 向上取整避免小数导致的抖动
  return {
    width: `${Math.ceil(finalWidth)}px`,
    height: `${Math.ceil(finalHeight)}px`
  }
})

onMounted(() => {
  if (hasEncryptedFile.value) {
    void ensureEncryptedImageAvailable()
    return
  }

  if (props.body?.url && !props.body?.thumbnailPath) {
    requestThumbnailDownload()
  }
})
</script>

<style scoped lang="scss">
/* 图片消息：圆角 + 可点击查看原图（原为模板内联 style）。
   内联的 `cursor: pointer !important` 属冗余——全仓不存在 !important 的 cursor 竞争规则。 */
.msg-image {
  border-radius: var(--tjg-radius-sm);
  cursor: pointer;
  width: 100%;
  height: 100%;
}
</style>
