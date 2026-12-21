/**
 * 密钥备份删除的 UIA（用户交互式认证）流程。
 *
 * 部分服务端删除备份版本要求 UIA（m.login.password）。桌面与移动删除入口共用本 composable：
 * 1. 先用会话级 UIA 密码（若可用）或无 auth 直接删除；
 * 2. 服务端返回 UIA 挑战时打开密码输入弹窗，收集密码并带上 session 重试；
 * 3. 密码错误仍按 UIA 挑战处理，保持弹窗可重试。
 */
import { ref } from 'vue'
import { buildSessionUiaAuthData, getSessionUiaPassword } from '@/services/matrix/crypto/crossSigningLoginCredential'
import { matrixKeyBackupService } from '@/services/matrix/crypto/MatrixKeyBackupService'
import { getMatrixClient } from '@/services/matrix/matrixClientAccessor'
import type { MatrixAuthData } from '@/types/matrix-extensions'

interface UiaChallenge {
  session?: string
}

/** 判断是否为 UIA 挑战错误（SDK UIAError），返回其中的 session */
function extractUiaChallenge(error: unknown): UiaChallenge | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as { name?: string; data?: { session?: string } }
  if (candidate.name !== 'UIAError') return null
  const session = candidate.data?.session
  return session ? { session } : {}
}

/** 用用户输入的密码构造 UIA authData（附带当前用户与 session） */
function buildPasswordAuthData(password: string, session?: string): MatrixAuthData {
  const userId = getMatrixClient()?.getUserId?.() ?? null
  const auth: MatrixAuthData = { type: 'm.login.password', password }
  if (session) auth.session = session
  if (userId) {
    auth.user = userId
    auth.identifier = { type: 'm.id.user', user: userId }
  }
  return auth
}

export interface BackupDeleteWithUiaResult {
  /** 删除成功 */
  deleted: boolean
  /** 需要用户输入密码完成 UIA */
  needsUia: boolean
  /** 非 UIA 的失败原因（供调用方提示） */
  error?: unknown
}

/** 密钥备份删除 UIA 流程 composable */
export function useBackupDeleteWithUia(options: { onDeleted?: () => void | Promise<void> } = {}) {
  const uiaDialogVisible = ref(false)
  const uiaPassword = ref('')
  const uiaSubmitting = ref(false)
  const pendingVersion = ref<string | null>(null)
  const uiaSession = ref<string | undefined>(undefined)

  const invokeDelete = async (version: string, auth?: MatrixAuthData): Promise<void> => {
    if (auth) {
      await matrixKeyBackupService.deleteKeyBackupVersion(version, auth)
    } else {
      await matrixKeyBackupService.deleteKeyBackupVersion(version)
    }
  }

  /** 发起删除：自动带会话 UIA 凭据，遇到 UIA 挑战时打开密码弹窗 */
  const requestDelete = async (version: string): Promise<BackupDeleteWithUiaResult> => {
    pendingVersion.value = version
    // 仅在存在会话密码时才触达 client accessor，避免无凭据场景的额外依赖
    const sessionAuth = getSessionUiaPassword()
      ? buildSessionUiaAuthData(getMatrixClient()?.getUserId?.() ?? null)
      : undefined
    try {
      await invokeDelete(version, sessionAuth)
      await options.onDeleted?.()
      return { deleted: true, needsUia: false }
    } catch (error) {
      const challenge = extractUiaChallenge(error)
      if (!challenge) {
        return { deleted: false, needsUia: false, error }
      }
      uiaSession.value = challenge.session
      uiaPassword.value = ''
      uiaDialogVisible.value = true
      return { deleted: false, needsUia: true }
    }
  }

  /** 提交密码重试删除；成功返回 true 并关闭弹窗 */
  const confirmUia = async (): Promise<boolean> => {
    const version = pendingVersion.value
    if (!version || !uiaPassword.value) return false
    uiaSubmitting.value = true
    try {
      await invokeDelete(version, buildPasswordAuthData(uiaPassword.value, uiaSession.value))
      uiaDialogVisible.value = false
      uiaPassword.value = ''
      uiaSession.value = undefined
      pendingVersion.value = null
      await options.onDeleted?.()
      return true
    } catch (error) {
      const challenge = extractUiaChallenge(error)
      if (challenge?.session) {
        uiaSession.value = challenge.session
      }
      return false
    } finally {
      uiaSubmitting.value = false
    }
  }

  /** 取消 UIA 弹窗并清理状态 */
  const cancelUia = (): void => {
    uiaDialogVisible.value = false
    uiaPassword.value = ''
    uiaSession.value = undefined
    pendingVersion.value = null
  }

  return {
    uiaDialogVisible,
    uiaPassword,
    uiaSubmitting,
    requestDelete,
    confirmUia,
    cancelUia
  }
}
