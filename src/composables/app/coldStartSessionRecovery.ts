import { createLogger } from '@/utils/Logger'

const logger = createLogger('App')

/** 冷启动会话恢复的最大尝试次数（有界，避免无会话时无限重试）。 */
const COLD_START_SESSION_RECOVERY_ATTEMPTS = 5

/**
 * 冷启动恢复会话（D12）：有界退避重试，**平台无关**。
 *
 * 整页 reload / WebView 重建 / dev HMR 全量重载时没有任何登录流程会跑，也没有窗口级
 * 入口负责恢复 ⇒ 页面停在「已登录但无 client」（路由放行、界面正常，`getClient()` 恒 null，
 * sync/crypto 都不启动）。原先只对移动端生效，桌面 home 的整页 reload 无人恢复
 * （桌面只有打开设置窗口才触发 `useWindowSessionReady`）。已改为两平台都跑。
 *
 * 重试：必要修复是「平台无关」（变异自证：改回仅移动端 ⇒ 用例红）。
 * 「no-session 也重试」只是兜底（当前用例无法证明其必要性），最多 5 次 / 退避 1-4s。
 */
export async function recoverColdStartSession(): Promise<void> {
  const { useWindowSessionReady } = await import('@/composables/common/useWindowSessionReady')
  const session = useWindowSessionReady()
  for (let attempt = 1; attempt <= COLD_START_SESSION_RECOVERY_ATTEMPTS; attempt += 1) {
    const state = await session.ensureSessionReady().catch((err) => {
      logger.warn(`Cold-start session recovery attempt ${attempt} failed:`, err)
      return 'error' as const
    })
    if (state === 'ready') {
      if (attempt > 1) logger.info(`Cold-start session recovered on attempt ${attempt}`)
      return
    }
    logger.info(`Cold-start session recovery attempt ${attempt}: ${state}`)
    if (attempt < COLD_START_SESSION_RECOVERY_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    }
  }
}
