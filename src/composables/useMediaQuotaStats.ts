import { ref } from 'vue'
import { useWindowSessionReady } from '@/composables/common/useWindowSessionReady'
import { matrixMediaService } from '@/services/matrix/media/MatrixMediaService'
import type { MediaQuotaStats } from '@/services/matrix/media/mediaConfigOps'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MediaQuota')

/**
 * 配额提示四态。
 *
 * - `loading`：请求进行中，展示占位，不得把「未取到」渲染成「无配额」。
 * - `ready`：已取到用量，调用方按 `limitBytes > 0` 决定是否展示。
 * - `unsupported`：服务端没有配额能力，属于能力不存在，应静默隐藏。
 * - `unavailable`：能力存在但本次取不到，应提示「暂不可用」并提供重试。
 */
type MediaQuotaState = 'loading' | 'ready' | 'unsupported' | 'unavailable'

/**
 * 媒体配额统一数据源，供桌面侧栏与移动端文件页共用，避免两处状态机各自漂移。
 *
 * 不内置生命周期钩子，由调用方决定何时 `load()`（挂载、上传成功后重取等）。
 */
export function useMediaQuotaStats() {
  const state = ref<MediaQuotaState>('loading')
  const stats = ref<MediaQuotaStats | null>(null)

  async function load() {
    state.value = 'loading'
    // D-15：文件管理器独立 WebView 挂载时矩阵 client 可能尚未恢复完成，
    // 直接请求配额会失败并停在「暂不可用」。先等窗口级会话恢复（复用 App.vue 的
    // 同一次 in-flight 恢复），就绪后再请求；未就绪时保留重试入口。
    const sessionState = await useWindowSessionReady().ensureSessionReady()
    if (sessionState !== 'ready') {
      stats.value = null
      state.value = 'unavailable'
      logger.warn(`Media quota skipped: session not ready (${sessionState})`)
      return
    }
    const result = await matrixMediaService.getQuotaStats()
    if (result.ok) {
      stats.value = result.stats
      state.value = 'ready'
      return
    }
    stats.value = null
    state.value = result.reason
    logger.warn(`Failed to load media quota stats (${result.reason})`)
  }

  return { state, stats, load }
}
