import { join } from '@tauri-apps/api/path'
import { exists, mkdir, readDir, remove, stat, writeFile } from '@tauri-apps/plugin-fs'
import { defineStore } from 'pinia'
import { MessageStatusEnum, StoresEnum, TauriCommand } from '@/enums'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useUserStore } from '@/stores/domains/user/user'
import type { CacheMetadata } from '@/stores/domains/widget/thumbnailCacheJanitor'
import { ThumbnailCacheJanitor } from '@/stores/domains/widget/thumbnailCacheJanitor'
import { md5FromString } from '@/utils/Md5Util'
import { detectRemoteFileType, getDownloadBaseDir, getDownloadBaseDirPath } from '@/utils/PathUtil'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

type TaskKind = 'image' | 'video' | 'emoji'

type Task = {
  url: string
  /** 实际下载地址（mxc 消息解析后的 HTTP 地址）；缺省时回退 url */
  sourceUrl?: string
  msgId: string
  roomId: string
  kind: TaskKind
  status: 'pending' | 'downloading' | 'completed' | 'failed'
  retries: number
  path?: string
  error?: string
}

/** localStorage 元数据持久化键 */
const METADATA_STORAGE_KEY = 'tjg:thumbnail-cache-metadata'
/** 自动缓存开关持久化键 */
const AUTO_CACHE_STORAGE_KEY = 'tjg:media-auto-cache'
/** 媒体缓存类别，与磁盘子目录同名；用于按类统计与清理 */
type MediaCacheKind = 'thumbnails' | 'emojis'
/** 媒体缓存目录（相对用户数据根目录） */
const MEDIA_CACHE_SUBDIRS = ['thumbnails', 'emojis'] as const satisfies readonly MediaCacheKind[]
/** 每个缓存类别对应的下载任务类型（清理时同步废弃状态） */
const MEDIA_CACHE_TASK_KINDS: Record<MediaCacheKind, TaskKind[]> = {
  thumbnails: ['image', 'video'],
  emojis: ['emoji']
}
/** 每多少次入队触发一次 TTL 清理 */
const CLEANUP_INTERVAL = 100
/** 单次缩略图下载的超时时间（ms）：Worker 卡死时避免任务永挂。 */
const DOWNLOAD_TIMEOUT_MS = 30_000

const loadMetadataFromStorage = (): Map<string, CacheMetadata> => {
  try {
    const raw = localStorage.getItem(METADATA_STORAGE_KEY)
    if (!raw) return new Map()
    const obj = JSON.parse(raw) as Record<string, CacheMetadata>
    return new Map(Object.entries(obj))
  } catch {
    return new Map()
  }
}

const saveMetadataToStorage = (metadata: Map<string, CacheMetadata>) => {
  try {
    const obj = Object.fromEntries(metadata.entries())
    localStorage.setItem(METADATA_STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // 忽略配额或序列化错误
  }
}

const loadAutoCacheEnabled = (): boolean => {
  try {
    return localStorage.getItem(AUTO_CACHE_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

const deleteThumbnailFile = async (relPath: string): Promise<boolean> => {
  try {
    const baseDir = getDownloadBaseDir()
    await remove(relPath, { baseDir })
    return true
  } catch {
    return false
  }
}

export const useThumbnailCacheStore = defineStore(StoresEnum.THUMBNAIL_CACHE, () => {
  const userStore = useUserStore()
  const chatStore = useChatStore()

  const maxConcurrency = 4
  const queue: Task[] = []
  let active = 0
  const statusMap = shallowRef<Record<string, Task>>({})
  let worker: Worker | null = null
  const waiterMap = new Map<string, Array<(path: string | null) => void>>()

  /** 懒创建下载 Worker；崩溃后由 resetWorker 置空，下次任务自动重建。 */
  const getWorker = () => {
    if (!worker) {
      worker = new Worker(new URL('@/workers/imageDownloader.ts', import.meta.url), { type: 'module' })
    }
    return worker
  }

  /** 丢弃已崩溃的 Worker，避免后续任务复用一个失效实例。 */
  const resetWorker = () => {
    worker?.terminate()
    worker = null
  }

  /**
   * 通过 Worker 下载单个资源。
   * 监听 message/error 并带超时，保证 Worker 崩溃或无响应时 Promise 一定落地。
   */
  const downloadWithWorker = (url: string): Promise<ArrayBuffer> => {
    return new Promise((resolve, reject) => {
      const activeWorker = getWorker()
      const cleanup = () => {
        clearTimeout(timer)
        activeWorker.removeEventListener('message', handleMessage as EventListener)
        activeWorker.removeEventListener('error', handleError as EventListener)
      }
      const handleMessage = (e: MessageEvent<unknown>) => {
        const data = e.data as Record<string, unknown>
        if (data?.url !== url) return
        cleanup()
        if (data.success) resolve(data.buffer as ArrayBuffer)
        else reject(new Error((data.error as string) || 'download failed'))
      }
      const handleError = (event: Event) => {
        cleanup()
        resetWorker()
        reject(new Error((event as ErrorEvent)?.message || '缩略图下载 Worker 异常'))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`缩略图下载超时（${DOWNLOAD_TIMEOUT_MS}ms）`))
      }, DOWNLOAD_TIMEOUT_MS)
      ;(timer as { unref?: () => void }).unref?.()

      activeWorker.addEventListener('message', handleMessage as EventListener)
      activeWorker.addEventListener('error', handleError as EventListener)
      try {
        activeWorker.postMessage({ url })
      } catch (err) {
        cleanup()
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  // 缓存清理器：7 天 TTL + 500MB LRU 淘汰
  const janitor = new ThumbnailCacheJanitor({
    deleteFile: deleteThumbnailFile,
    loadMetadata: loadMetadataFromStorage,
    saveMetadata: saveMetadataToStorage
  })
  // 启动时清理过期项（异步，不阻塞渲染）
  void janitor.cleanupExpired()
  let enqueueSinceLastCleanup = 0

  /** 是否自动把媒体缩略图缓存到本地磁盘（关闭后仅使用远端地址） */
  const autoCacheEnabled = ref(loadAutoCacheEnabled())

  const setAutoCacheEnabled = (enabled: boolean) => {
    autoCacheEnabled.value = enabled
    try {
      localStorage.setItem(AUTO_CACHE_STORAGE_KEY, enabled ? '1' : '0')
    } catch {
      // 忽略存储失败：本次会话内仍然生效
    }
  }

  const getMediaCacheDir = async (sub: string) => {
    const dir = await userStore.getUserRoomDir()
    return await join(dir, sub)
  }

  /**
   * 统计媒体缓存占用与文件数。
   * 传 `kind` 时只统计该类目录，不传则聚合全部（缩略图 + 表情）。
   */
  const getMediaCacheStats = async (kind?: MediaCacheKind): Promise<{ bytes: number; files: number }> => {
    const baseDir = getDownloadBaseDir()
    let bytes = 0
    let files = 0
    const targets = kind ? [kind] : MEDIA_CACHE_SUBDIRS
    for (const sub of targets) {
      const root = await getMediaCacheDir(sub)
      try {
        if (!(await exists(root, { baseDir }))) continue
        const entries = await readDir(root, { baseDir })
        for (const entry of entries) {
          if (!entry.isFile || !entry.name) continue
          try {
            const info = await stat(await join(root, entry.name), { baseDir })
            bytes += info.size
            files += 1
          } catch {
            // 单个文件读取失败不影响整体统计
          }
        }
      } catch {
        // 目录不可读时跳过，由清理动作暴露真实错误
      }
    }
    return { bytes, files }
  }

  /**
   * 清空媒体缓存文件与元数据；失败时抛错，由调用方提示用户。
   * 传 `kind` 时只清该类目录（缩略图 / 表情），不传则全清。
   */
  const clearMediaCache = async (kind?: MediaCacheKind): Promise<void> => {
    const baseDir = getDownloadBaseDir()
    const targets = kind ? [kind] : MEDIA_CACHE_SUBDIRS
    for (const sub of targets) {
      const root = await getMediaCacheDir(sub)
      if (await exists(root, { baseDir })) {
        await remove(root, { baseDir, recursive: true })
      }
    }
    if (kind) {
      // 只丢该类的元数据与下载状态，另一类缓存保持可用
      janitor.clearUnder(kind)
      const kinds = MEDIA_CACHE_TASK_KINDS[kind]
      for (const [url, task] of Object.entries(statusMap.value)) {
        if (kinds.includes(task.kind)) invalidate(url)
      }
      return
    }
    janitor.clearAll()
    statusMap.value = {}
    triggerRef(statusMap)
  }

  const notifyWaiters = (url: string, path: string | null) => {
    const waiters = waiterMap.get(url)
    if (waiters?.length) {
      waiters.forEach((resolve) => resolve(path))
      waiterMap.delete(url)
    }
  }

  const buildUpdatedBody = (task: Task, currentBody: Record<string, unknown>, abs: string) => {
    if (task.kind === 'emoji') {
      return { ...currentBody, localPath: abs }
    }
    return { ...currentBody, thumbnailPath: abs }
  }

  const persistMessage = async (task: Task, abs: string) => {
    const msg = chatStore.getMessage(task.msgId)
    if (!msg) return
    const nextBody = buildUpdatedBody(task, msg.message.body || {}, abs)
    chatStore.updateMsg({
      msgId: task.msgId,
      status: msg.message.status ?? MessageStatusEnum.SUCCESS,
      body: nextBody
    })
    const updated = { ...msg, message: { ...msg.message, body: nextBody } }
    await invokeSilently(TauriCommand.SAVE_MSG, { data: updated as Record<string, unknown> })
  }

  const ensureCacheDir = async (kind: TaskKind) => {
    const dir = await userStore.getUserRoomDir()
    const folder = kind === 'emoji' ? 'emojis' : 'thumbnails'
    const target = await join(dir, folder)
    const baseDir = getDownloadBaseDir()
    const ok = await exists(target, { baseDir })
    if (!ok) {
      await mkdir(target, { baseDir, recursive: true })
    }
    return { relativeDir: target, baseDir }
  }

  const decideExt = async (url: string) => {
    const match = url.match(/\\.([a-zA-Z0-9]+)(?:\\?|$)/)
    if (match?.[1]) {
      return match[1].toLowerCase()
    }
    const info = await detectRemoteFileType({ url, fileSize: null })
    return info?.ext ? info.ext : 'jpg'
  }

  const getAbsolute = async (relativePath: string) => {
    const baseDirPath = await getDownloadBaseDirPath()
    return await join(baseDirPath, relativePath)
  }

  const dispatchNext = async () => {
    if (active >= maxConcurrency) return
    const next = queue.shift()
    if (!next) return
    active++
    await processTask(next)
    active--
    void dispatchNext()
  }

  const processTask = async (task: Task) => {
    try {
      task.status = 'downloading'
      statusMap.value[task.url] = task
      triggerRef(statusMap)
      const { relativeDir, baseDir } = await ensureCacheDir(task.kind)
      const hash = await md5FromString(task.url)
      const remoteUrl = task.sourceUrl || task.url
      const ext = await decideExt(remoteUrl)
      const fileName = `${hash}.${ext}`
      const relPath = await join(relativeDir, fileName)
      const existsFlag = await exists(relPath, { baseDir })
      if (existsFlag && janitor.isFresh(relPath)) {
        // 缓存命中且未过期：更新最近访问时间并复用本地文件
        janitor.touch(relPath)
        const abs = await getAbsolute(relPath)
        task.status = 'completed'
        task.path = abs
        statusMap.value[task.url] = task
        triggerRef(statusMap)
        notifyWaiters(task.url, abs)
        await persistMessage(task, abs)
        return
      }
      // 文件不存在或已过期：若过期则尝试删除陈旧文件并清理元数据，随后重新下载
      if (existsFlag) {
        janitor.forget(relPath)
        await deleteThumbnailFile(relPath)
      }

      const buffer: ArrayBuffer = await downloadWithWorker(remoteUrl)

      const bytes = new Uint8Array(buffer)
      await writeFile(relPath, bytes, { baseDir })
      // 记录缓存元数据并按需执行 LRU 淘汰
      await janitor.add(relPath, bytes.byteLength)
      const abs = await getAbsolute(relPath)
      task.status = 'completed'
      task.path = abs
      statusMap.value[task.url] = task
      triggerRef(statusMap)
      notifyWaiters(task.url, abs)
      await persistMessage(task, abs)
    } catch (err: unknown) {
      task.retries += 1
      task.error = String((err as Error)?.message || err)
      statusMap.value[task.url] = task
      triggerRef(statusMap)
      if (task.retries < 3) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** (task.retries - 1)))
        queue.unshift(task)
      } else {
        task.status = 'failed'
        notifyWaiters(task.url, null)
      }
    }
  }

  const enqueueThumbnail = async (options: {
    url: string
    sourceUrl?: string
    msgId: string
    roomId: string
    kind: TaskKind
  }) => {
    // 用户关闭自动缓存：不做磁盘缓存，调用方回退到远端地址
    if (!autoCacheEnabled.value) return null

    // 周期性触发 TTL 清理，避免长期堆积过期文件
    enqueueSinceLastCleanup += 1
    if (enqueueSinceLastCleanup >= CLEANUP_INTERVAL) {
      enqueueSinceLastCleanup = 0
      void janitor.cleanupExpired()
    }

    const existsTask = statusMap.value[options.url]
    if (existsTask?.status === 'completed') {
      return Promise.resolve(existsTask.path ?? null)
    }

    const promise = new Promise<string | null>((resolve) => {
      const waiters = waiterMap.get(options.url)
      if (waiters) {
        waiters.push(resolve)
      } else {
        waiterMap.set(options.url, [resolve])
      }
    })

    if (!existsTask || existsTask.status === 'failed') {
      const t: Task = { ...options, status: 'pending', retries: 0 }
      statusMap.value[options.url] = t
      triggerRef(statusMap)
      queue.push(t)
      void dispatchNext()
    }

    return promise
  }

  const invalidate = (url: string) => {
    if (!url) return
    if (statusMap.value[url]) {
      delete statusMap.value[url]
      triggerRef(statusMap)
    }
    // 先 settle 等待方再移除，否则等待该缩略图的 Promise 永不落地（调用方一直挂起）。
    const waiters = waiterMap.get(url)
    if (waiters?.length) {
      waiters.forEach((resolve) => resolve(null))
      waiterMap.delete(url)
    }
  }

  const getStatus = (url: string) => statusMap.value[url]

  /**
   * 按 URL 删除缩略图缓存与元数据。
   *
   * 焚毁消息后必须把已落盘的缩略图一并删掉，否则本地磁盘仍有可读副本。
   * 只处理缓存目录内的文件：绝对路径不在缓存根下时直接删除，不做递归。
   */
  const purgeMediaUrls = async (urls: string[]) => {
    if (urls.length === 0) return
    const baseAbs = await getDownloadBaseDirPath()
    for (const url of new Set(urls)) {
      const task = statusMap.value[url]
      if (!task?.path) {
        delete statusMap.value[url]
        continue
      }
      const relPath = task.path.startsWith(baseAbs) ? task.path.slice(baseAbs.length).replace(/^[\\/]/, '') : null
      if (relPath) {
        janitor.forget(relPath)
        await deleteThumbnailFile(relPath)
      } else {
        await remove(task.path).catch(() => undefined)
      }
      delete statusMap.value[url]
    }
    triggerRef(statusMap)
  }

  return {
    autoCacheEnabled,
    setAutoCacheEnabled,
    getMediaCacheStats,
    clearMediaCache,
    enqueueThumbnail,
    getStatus,
    invalidate,
    purgeMediaUrls
  }
})
