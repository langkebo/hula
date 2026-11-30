import { TauriCommand } from '@/enums'
import { switchUserDatabase } from '@/services/backend/tauriCommand'
import { patchMatrixSessionSnapshot } from '@/services/matrix/matrixSessionState'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { invokeWithErrorHandler } from '@/utils/TauriInvokeHandler'

/** 登录成功后的会话落盘参数 */
export interface PersistLoginSessionParams {
  uid: string
  accessToken: string
  /** refresh token 只在登录响应里出现一次，由登录结果带回（store 不再存副本） */
  refreshToken: string
  homeserverUrl: string
  deviceId: string | null
  persistTokens: boolean
  persistUserInfo: boolean
  switchDatabase: boolean
}

/**
 * 登录成功后依次写入会话快照、本地库归属与 Tauri 持久化。
 *
 * 调用顺序不可调整：先落快照（后续步骤失败也能恢复到正确 uid），再切库，
 * 最后才把 token / 用户信息交给 Rust 侧持久化。
 */
export async function persistLoginSession(params: PersistLoginSessionParams): Promise<void> {
  const { uid, accessToken, refreshToken, homeserverUrl, deviceId, persistTokens, persistUserInfo, switchDatabase } =
    params

  patchMatrixSessionSnapshot({ userId: uid, deviceId, homeserverUrl })

  if (switchDatabase) {
    await switchUserDatabase(uid)
  }

  if (persistTokens && hasTauriRuntime()) {
    await invokeWithErrorHandler(TauriCommand.UPDATE_TOKEN, {
      req: {
        uid,
        token: accessToken,
        refreshToken
      }
    })
  }

  if (persistUserInfo && hasTauriRuntime()) {
    await invokeWithErrorHandler(TauriCommand.SAVE_USER_INFO, {
      userInfo: {
        uid
      }
    })
  }
}
