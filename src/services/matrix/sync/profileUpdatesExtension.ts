import type { SlidingSync } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import type { ProfileUpdatesPayload } from '../user/MatrixProfileService'

const logger = createLogger('ProfileUpdatesExtension')

type SlidingSyncExtension = Parameters<SlidingSync['registerExtension']>[0]
type ExtensionWhen = ReturnType<SlidingSyncExtension['when']>
type ProfileUpdatesRequest = { enabled: boolean }

/**
 * 后端 sliding sync 只识别 `PostProcess`（需要房间状态先就绪），但 SDK 根出口
 * 未导出 ExtensionState 枚举；这里使用与 SDK 源码一致的字符串值并约束为返回类型。
 */
const EXTENSION_POST_PROCESS = 'ExtState.PostProcess' as ExtensionWhen

/**
 * MSC4204 `profile_updates` 滑动同步扩展。
 *
 * 服务端在共享房间用户的昵称/头像变化后通过该扩展增量推送；
 * 客户端消费后写回本地 m.room.member 状态事件，替代/兜底 4s 轮询同步。
 */
export function createProfileUpdatesExtension(): SlidingSyncExtension {
  return {
    name: () => 'profile_updates',
    when: () => EXTENSION_POST_PROCESS,
    onRequest: async (_isInitial: boolean): Promise<ProfileUpdatesRequest> => {
      return { enabled: true }
    },
    onResponse: async (data: object): Promise<void> => {
      if (!data || typeof data !== 'object') return
      const payload = data as ProfileUpdatesPayload
      if (!payload.users || typeof payload.users !== 'object') return

      // 动态引入避免 MatrixSyncManager → profileUpdatesExtension → MatrixProfileService
      // → BaseMatrixService → MatrixClientService → MatrixSyncManager 的循环依赖。
      const { profileService } = await import('../user/MatrixProfileService')
      const changedRoomIds = profileService.applyProfileUpdates(payload.users)
      if (changedRoomIds.length > 0) {
        logger.info(`profile_updates 已刷新 ${changedRoomIds.length} 个房间的成员资料`)
      }
    }
  }
}
