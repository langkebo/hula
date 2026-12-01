<template>
  <div
    class="size-full bg-[--tjg-surface-media-preview] relative flex flex-col select-none"
    @mousemove="handleMouseMove"
    @mouseleave="handleMouseLeave">
    <!-- 顶部操作栏 -->
    <ActionBar class="bg-[--tjg-surface-media-preview] z-9999" :shrink="false" :current-label="currentLabel" />

    <!-- 主体内容区域 -->
    <div ref="contentRef" class="flex-1 overflow-auto">
      <!-- 图片展示区域 -->
      <div
        ref="imgContainerRef"
        class="min-h-[calc(var(--tjg-viewport-height, 100vh)/var(--page-scale,1)-124px)] flex-center">
        <img
          v-if="currentImage"
          ref="imageRef"
          :src="currentImage"
          :style="{
            willChange: isDragging ? 'transform' : 'auto',
            cursor: isDragging ? 'grabbing' : 'grab'
          }"
          class="max-w-90% max-h-90% select-none"
          :class="[{ 'transition-transform duration-200': !isDragging }]"
          @mousedown="startDrag"
          @load="checkScrollbar"
          alt="preview" />

        <!-- 加密图需等待本地解密读取，期间不渲染任何密文远端地址 -->
        <div
          v-else-if="imageLoading"
          class="size-32px rounded-full border-2 border-white/30 border-t-white animate-spin motion-reduce:animate-none"
          aria-hidden="true"></div>
        <div v-else-if="imageLoadFailed" class="text-14px color-white/70">
          {{ t('message.image_viewer.load_failed') }}
        </div>

        <!-- 提示文本 -->
        <transition name="viewer-tip">
          <div
            v-if="showTip"
            class="fixed z-10 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-black/60 px-24px py-12px rounded-8px text-(white 14px) transition-[width,transform,opacity,color,background-color,border-color,box-shadow] duration-300 backdrop-blur-sm select-none flex items-center gap-8px">
            <svg class="size-16px" aria-hidden="true"><use href="#info"></use></svg>
            {{ tipText }}
          </div>
        </transition>
      </div>
    </div>

    <!-- 左右箭头 -->
    <button
      v-show="imageList.length > 1 && showArrows.left"
      type="button"
      :aria-label="t('message.image_viewer.previous_image')"
      @click="prevImage"
      @mouseenter="handleArrowEnter('left')"
      @mouseleave="handleArrowLeave('left')"
      class="fixed left-20px top-1/2 -translate-y-1/2 size-40px rounded-full border-0 p-0 bg-black/30 flex-center cursor-pointer hover:bg-black/50 transition-[width,transform,opacity,color,background-color,border-color,box-shadow] duration-200 opacity-0 z-10">
      <svg class="size-24px color-white rotate-180" aria-hidden="true"><use href="#arrow-right"></use></svg>
    </button>
    <button
      v-show="imageList.length > 1 && showArrows.right"
      type="button"
      :aria-label="t('message.image_viewer.next_image')"
      @click="nextImage"
      @mouseenter="handleArrowEnter('right')"
      @mouseleave="handleArrowLeave('right')"
      class="fixed right-20px top-1/2 -translate-y-1/2 size-40px rounded-full border-0 p-0 bg-black/30 flex-center cursor-pointer hover:bg-black/50 transition-[width,transform,opacity,color,background-color,border-color,box-shadow] duration-200 opacity-0 z-10">
      <svg class="size-24px color-white" aria-hidden="true"><use href="#arrow-right"></use></svg>
    </button>

    <!-- 底部工具栏 -->
    <div
      data-tauri-drag-region
      class="z-9999 h-50px bg-[--tjg-surface-media-preview] flex justify-center items-center gap-30px">
      <n-tooltip placement="top">
        <template #trigger>
          <button
            type="button"
            autofocus
            :aria-label="t('message.image_viewer.zoom_out')"
            @click="zoomOut"
            class="size-24px border-0 p-0 bg-transparent rounded-4px flex-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
            <svg class="size-24px color-white" aria-hidden="true"><use href="#zoom-out"></use></svg>
          </button>
        </template>
        {{ t('message.image_viewer.zoom_out') }}
      </n-tooltip>

      <span class="color-white text-14px min-w-50px text-center select-none">{{ scaleText }}</span>

      <n-tooltip placement="top">
        <template #trigger>
          <button
            type="button"
            :aria-label="t('message.image_viewer.zoom_in')"
            @click="zoomIn"
            class="size-24px border-0 p-0 bg-transparent rounded-4px flex-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
            <svg class="size-24px color-white" aria-hidden="true"><use href="#zoom-in"></use></svg>
          </button>
        </template>
        {{ t('message.image_viewer.zoom_in') }}
      </n-tooltip>

      <n-tooltip placement="top">
        <template #trigger>
          <button
            type="button"
            :aria-label="t('message.image_viewer.rotate_left')"
            @click="rotateLeft"
            class="size-24px border-0 p-0 bg-transparent rounded-4px flex-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
            <svg class="size-24px color-white scale-x--100" aria-hidden="true"><use href="#RotateRight"></use></svg>
          </button>
        </template>
        {{ t('message.image_viewer.rotate_left') }}
      </n-tooltip>

      <n-tooltip placement="top">
        <template #trigger>
          <button
            type="button"
            :aria-label="t('message.image_viewer.rotate_right')"
            @click="rotateRight"
            class="size-24px border-0 p-0 bg-transparent rounded-4px flex-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
            <svg class="size-24px color-white" aria-hidden="true"><use href="#RotateRight"></use></svg>
          </button>
        </template>
        {{ t('message.image_viewer.rotate_right') }}
      </n-tooltip>

      <n-tooltip placement="top">
        <template #trigger>
          <button
            type="button"
            :aria-label="t('message.image_viewer.reset')"
            @click="resetImage()"
            class="size-24px border-0 p-0 bg-transparent rounded-4px flex-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
            <svg class="size-24px color-white" aria-hidden="true"><use href="#refresh"></use></svg>
          </button>
        </template>
        {{ t('message.image_viewer.reset') }}
      </n-tooltip>

      <n-tooltip placement="top">
        <template #trigger>
          <button
            type="button"
            :aria-label="t('message.image_viewer.save_as')"
            @click="saveImage"
            class="size-24px border-0 p-0 bg-transparent rounded-4px flex-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
            <svg class="size-24px color-white" aria-hidden="true"><use href="#Importing"></use></svg>
          </button>
        </template>
        {{ t('message.image_viewer.save_as') }}
      </n-tooltip>
    </div>
  </div>
</template>

<script setup lang="ts">
import { getCurrentWebviewWindow, WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { readFile } from '@tauri-apps/plugin-fs'
import { NTooltip } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import ActionBar from '@/components/windows/ActionBar.vue'
import { useDownload } from '@/composables/common/useDownload'
import type { ImageViewerPayload } from '@/composables/common/useImageViewer'
import { usePlatformClose } from '@/composables/common/usePlatformClose'
import { useTauriListener } from '@/composables/common/useTauriListener'
import { useWindow } from '@/composables/common/useWindow'
import { useFileDownloadStore } from '@/stores/domains/widget/fileDownload'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { saveFileAttachmentAs } from '@/utils/AttachmentSaver'
import { extractFileName } from '@/utils/Formatting'
import { createLogger } from '@/utils/Logger'

const IMAGE_VIEWER_WINDOW_LABEL = 'imageViewer'

const { t } = useI18n()
const { addListener } = useTauriListener()
const { downloadFile } = useDownload()
const { getWindowPayload } = useWindow()
const fileDownloadStore = useFileDownloadStore()
const { closeCurrentWindow } = usePlatformClose()
const appWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
const logger = createLogger('ImageViewerWindow')

// 初始化数据：独立窗口与主窗口不共享 Pinia，数据由窗口载荷注入
const imageList = ref<string[]>([])
const originalList = ref<string[]>([])
const localPaths = ref<string[]>([])
const mimeTypes = ref<string[]>([])
const encryptedFiles = ref<(Record<string, unknown> | null)[]>([])
const fileNames = ref<string[]>([])
const currentBlobSrc = ref('')
let currentObjectUrl: string | null = null
let loadSeq = 0

const currentLabel = hasTauriRuntime() ? WebviewWindow.getCurrent().label : ''
const currentIndex = ref(0)
const scale = ref(1)
const rotation = ref(0)
const isDragging = ref(false)
const dragStart = reactive({ x: 0, y: 0 })
const imagePosition = reactive({ x: 0, y: 0 })
const imageRef = ref<HTMLImageElement>()
// 添加响应式变量来跟踪是否有滚动条
const contentScrollbar = useTemplateRef<HTMLElement>('contentRef')
// 图片容器
const imgContainer = useTemplateRef<HTMLElement>('imgContainerRef')
//提示相关的响应式变量
const showTip = ref(false)
const tipText = ref('')
// 左右箭头显示
const showArrows = reactive({
  left: false,
  right: false,
  leftHover: false,
  rightHover: false
})

// 添加缩放倍数显示的计算属性
const scaleText = computed(() => {
  return `${Math.round(scale.value * 100)}%`
})
const imageLoading = ref(false)
const imageLoadFailed = ref(false)
const currentEncrypted = computed(() => Boolean(encryptedFiles.value[currentIndex.value]))

// 当前显示的图片URL：优先本地 blob（加密图/本地缓存），否则回退远端地址。
// 加密图的远端地址是密文，任何情况下都不能作为 img 的 src 渲染。
const currentImage = computed(
  () => currentBlobSrc.value || (currentEncrypted.value ? '' : imageList.value[currentIndex.value] || '')
)

// 添加鼠标移动处理函数
const handleMouseMove = (e: MouseEvent) => {
  const { clientX } = e
  const { innerWidth } = window

  // 左侧箭头显示逻辑
  if (!showArrows.leftHover) {
    showArrows.left = clientX <= 78
  }

  // 右侧箭头显示逻辑
  if (!showArrows.rightHover) {
    showArrows.right = innerWidth - clientX <= 78
  }
}

// 添加鼠标离开整个容器的处理
const handleMouseLeave = () => {
  if (!showArrows.leftHover) {
    showArrows.left = false
  }
  if (!showArrows.rightHover) {
    showArrows.right = false
  }
}

// 添加箭头hover状态处理
const handleArrowEnter = (direction: 'left' | 'right') => {
  showArrows[`${direction}Hover`] = true
  showArrows[direction] = true
}

const handleArrowLeave = (direction: 'left' | 'right') => {
  showArrows[`${direction}Hover`] = false
  showArrows[direction] = false
}

// 图片拖动相关
const startDrag = (e: MouseEvent) => {
  isDragging.value = true
  dragStart.x = e.clientX - imagePosition.x
  dragStart.y = e.clientY - imagePosition.y

  // 使用 addEventListener 的第三个参数 { passive: true } 来优化性能
  document.addEventListener('mousemove', handleDrag, { passive: true })
  document.addEventListener('mouseup', stopDrag)
}

const stopDrag = () => {
  isDragging.value = false
  document.removeEventListener('mousemove', handleDrag)
  document.removeEventListener('mouseup', stopDrag)
}

const updateTransform = () => {
  if (!imageRef.value) return
  const transform = `translate3d(${imagePosition.x}px, ${imagePosition.y}px, 0) scale3d(${scale.value}, ${scale.value}, 1) rotate(${rotation.value}deg)`

  requestAnimationFrame(() => {
    if (imageRef.value) {
      imageRef.value.style.transform = transform
    }
  })
}

const handleDrag = (e: MouseEvent) => {
  if (!isDragging.value) return
  imagePosition.x = e.clientX - dragStart.x
  imagePosition.y = e.clientY - dragStart.y
  updateTransform()
}

// 工具栏操作
const zoomIn = () => {
  scale.value = Math.min(5, scale.value + 0.1)
  updateTransform()
}

const zoomOut = () => {
  scale.value = Math.max(0.1, scale.value - 0.1)
  updateTransform()
}

const rotateLeft = () => {
  rotation.value -= 90
  updateTransform()
}

const rotateRight = () => {
  rotation.value += 90
  updateTransform()
}

// 重置图片
const resetImage = (immediate = false) => {
  scale.value = 1
  rotation.value = 0
  imagePosition.x = 0
  imagePosition.y = 0
  if (imageRef.value) {
    if (immediate) {
      // 立即重置，不使用过渡动画
      imageRef.value.style.transition = 'none'
      imageRef.value.style.transform = ''
      // 强制重绘
      imageRef.value.offsetHeight
      // 恢复过渡动画
      imageRef.value.style.transition = ''
    } else {
      imageRef.value.style.transform = ''
    }
  }
}

const releaseCurrentObjectUrl = () => {
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl)
    currentObjectUrl = null
  }
  currentBlobSrc.value = ''
}

// 加密图若无本地副本，按需下载解密（缓存命中时不重复下载）
const downloadEncryptedImage = async (index: number) => {
  const encryptedFile = encryptedFiles.value[index]
  const originalUrl = originalList.value[index] || imageList.value[index]
  if (!encryptedFile || !originalUrl) {
    return ''
  }
  try {
    const fileName = fileNames.value[index] || extractFileName(originalUrl) || 'image.png'
    const absolutePath = await fileDownloadStore.downloadEncryptedFile(originalUrl, fileName, encryptedFile, {
      cache: true
    })
    return absolutePath || ''
  } catch (error) {
    logger.error('Failed to download encrypted image:', error)
    return ''
  }
}

// 本地图片统一走 blob 渲染：asset 协议在部分 WebView 下会被拦截，且 blob 无法跨窗口传递
const loadCurrentImage = async () => {
  const seq = ++loadSeq
  releaseCurrentObjectUrl()
  const index = currentIndex.value
  const encrypted = Boolean(encryptedFiles.value[index])

  imageLoadFailed.value = false
  // 加密图必须等本地解密读取完成；未加密图可直接使用远端 HTTP 地址
  imageLoading.value = encrypted

  let localPath = localPaths.value[index]
  if (!localPath) {
    localPath = await downloadEncryptedImage(index)
    if (seq !== loadSeq) return
    if (!localPath) {
      imageLoading.value = false
      // 加密图没有本地明文且下载失败时展示失败态，绝不回退密文地址
      imageLoadFailed.value = encrypted
      return
    }
    localPaths.value[index] = localPath
  }

  try {
    const bytes = await readFile(localPath)
    if (seq !== loadSeq) return
    const objectUrl = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: mimeTypes.value[index] || 'image/png' })
    )
    if (seq !== loadSeq) {
      URL.revokeObjectURL(objectUrl)
      return
    }
    currentObjectUrl = objectUrl
    currentBlobSrc.value = objectUrl
    imageLoading.value = false
  } catch (error) {
    if (seq !== loadSeq) return
    imageLoading.value = false
    imageLoadFailed.value = encrypted
    logger.warn('Failed to read local image:', error)
  }
}

const applyPayload = (payload: ImageViewerPayload | null | undefined) => {
  if (!payload || !Array.isArray(payload.list) || payload.list.length === 0) {
    return
  }
  imageList.value = payload.list.slice()
  originalList.value = Array.isArray(payload.originalList) ? payload.originalList.slice() : payload.list.slice()
  localPaths.value = Array.isArray(payload.localPaths) ? payload.localPaths.slice() : []
  mimeTypes.value = Array.isArray(payload.mimeTypes) ? payload.mimeTypes.slice() : []
  encryptedFiles.value = Array.isArray(payload.encryptedFiles) ? payload.encryptedFiles.slice() : []
  fileNames.value = Array.isArray(payload.fileNames) ? payload.fileNames.slice() : []
  syncCurrentIndex(Number.isInteger(payload.index) ? payload.index : 0)
}

const saveImage = async () => {
  const index = currentIndex.value
  const originalUrl = originalList.value[index] || imageList.value[index]
  if (!originalUrl) return

  const encryptedFile = encryptedFiles.value[index] || null

  await saveFileAttachmentAs({
    url: originalUrl,
    downloadFile,
    ...(encryptedFile ? { encryptedFile } : {}),
    defaultFileName: fileNames.value[index] || extractFileName(originalUrl) || 'image.png',
    filters: [
      {
        name: t('message.image_viewer.filter_name'),
        extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp']
      }
    ]
  })
}

// 显示提示的函数
const showTipMessage = (message: string) => {
  tipText.value = message
  showTip.value = true
  setTimeout(() => {
    showTip.value = false
  }, 1500)
}

// 修改切换图片的函数
const syncCurrentIndex = (index: number) => {
  currentIndex.value = index
  void loadCurrentImage()
}

const prevImage = () => {
  if (currentIndex.value > 0) {
    resetImage(true) // 立即重置
    syncCurrentIndex(currentIndex.value - 1)
  } else {
    showTipMessage(t('message.image_viewer.first_image'))
  }
}

const nextImage = () => {
  if (currentIndex.value < imageList.value.length - 1) {
    resetImage(true) // 立即重置
    syncCurrentIndex(currentIndex.value + 1)
  } else {
    showTipMessage(t('message.image_viewer.last_image'))
  }
}

// 添加键盘事件处理
const handleKeydown = async (e: KeyboardEvent) => {
  switch (e.key) {
    case 'ArrowLeft':
      prevImage()
      break
    case 'ArrowRight':
      nextImage()
      break
    case '=':
    case '+':
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomIn()
      }
      break
    case '-':
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomOut()
      }
      break
    case '0':
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        resetImage()
      }
      break
    case 'Escape':
      await closeCurrentWindow()
      break
  }
}

// 检查是否有滚动条的函数
const checkScrollbar = () => {
  if (!imgContainer.value || !contentScrollbar.value || !imageRef.value) return

  imgContainer.value.style.height = 'auto' // 先重置为auto以便正确计算
  // 检查是否有滚动条
  imgContainer.value.style.height =
    contentScrollbar.value.scrollHeight > contentScrollbar.value.clientHeight ? 'auto' : '100%'
}

onMounted(async () => {
  // 显示窗口
  await getCurrentWebviewWindow().show()

  if (appWindow) {
    await addListener(
      appWindow.listen<ImageViewerPayload>('update-image', (event) => {
        applyPayload(event.payload)
        // 重置图片状态
        resetImage(true)
      }),
      'update-image'
    )
  }

  // 独立窗口不共享 Pinia，从窗口载荷恢复列表与索引
  const payload = await getWindowPayload<ImageViewerPayload | null>(IMAGE_VIEWER_WINDOW_LABEL, false)
  applyPayload(payload)

  // 监听键盘事件
  document.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  loadSeq += 1
  releaseCurrentObjectUrl()
  document.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('mousemove', handleDrag)
  document.removeEventListener('mouseup', stopDrag)
})
</script>

<style scoped>
.viewer-tip-enter-active,
.viewer-tip-leave-active {
  transition: opacity var(--tjg-motion-duration-slow) ease;
}

.viewer-tip-enter-from,
.viewer-tip-leave-to {
  opacity: 0;
}

/* 自定义滚动条样式 */
::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

::-webkit-scrollbar-thumb {
  background: var(--tjg-scrollbar-thumb-inverse);
  border-radius: 3px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

/* 添加以下样式来修改 ActionBar 中的 svg 颜色 */
:deep(.action-close),
:deep(.hover-box) {
  svg {
    color: var(--tjg-text-inverse) !important;
  }
}
</style>
