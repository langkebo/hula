import { type BaseDirectory, exists, mkdir, writeFile } from '@tauri-apps/plugin-fs'
import { createEventHook } from '@vueuse/core'
import { HttpClient } from '@/utils/HttpClient'
import { createLogger } from '@/utils/Logger'
import { getCacheBaseDir } from '@/utils/PathUtil'

const logger = createLogger('Download')

// 系统保存对话框返回的绝对路径（macOS/Linux 以 / 开头，Windows 盘符路径）不能叠加 baseDir
const isAbsolutePath = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)

export const useDownload = () => {
  const process = ref(0)
  const isDownloading = ref(false)
  const { on: onLoaded, trigger } = createEventHook()

  const downloadFile = async (url: string, savePath: string, baseDir: BaseDirectory = getCacheBaseDir()) => {
    try {
      isDownloading.value = true
      process.value = 0

      const absolutePath = isAbsolutePath(savePath)

      // 确保目录存在（仅相对路径：绝对路径来自保存对话框，目录已存在且不在 baseDir 作用域内）
      if (!absolutePath) {
        const dirPath = savePath.substring(0, savePath.lastIndexOf('/'))
        if (dirPath) {
          const dirExists = await exists(dirPath, { baseDir })
          if (!dirExists) {
            await mkdir(dirPath, { baseDir, recursive: true })
          }
        }
      }

      // 用户/数据驱动的下载 URL（动态 host）
      const buffer = await HttpClient.downloadBytes(url, { allowDynamicHost: true })
      await writeFile(savePath, new Uint8Array(buffer), absolutePath ? {} : { baseDir })
      process.value = 100
      trigger('success')
    } catch (error) {
      logger.error('下载失败:', error)
      trigger('fail')
      throw error
    } finally {
      isDownloading.value = false
      process.value = 0
    }
  }

  return {
    onLoaded,
    downloadFile,
    process,
    isDownloading
  }
}
