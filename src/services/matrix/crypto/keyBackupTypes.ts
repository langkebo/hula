import type {
  KeyBackupBatchRecoverResult,
  KeyBackupExportResult,
  KeyBackupImportResult,
  KeyBackupRecoveryProgress,
  KeyBackupRoomKeyBackup,
  KeyBackupVerifyResult,
  KeyBackupVersionInfo
} from '@/services/matrix/sdk'

/**
 * 备份版本概要。
 *
 * auth_data 随备份算法变化（curve25519-aes-sha2 用 `public_key`，aes-sha2 用 `iv`/`mac`），
 * 直接派生自 SDK `BackupVersionInfo` 契约，不再手写匿名 Record。
 */
export type BackupVersionInfo = Pick<KeyBackupVersionInfo, 'version' | 'algorithm' | 'auth_data'>

/** 备份版本详情（含 count / etag） */
export type BackupVersion = KeyBackupVersionInfo

/** 全量房间会话备份载荷（rooms → sessions → session_data 三层均为 SDK 契约） */
export type RoomKeyBackup = KeyBackupRoomKeyBackup

/** 备份恢复进度 */
export type RecoveryProgress = KeyBackupRecoveryProgress

/** 批量恢复结果 */
export type BatchRecoverResult = KeyBackupBatchRecoverResult

/** 导出结果（room_keys 条目含 room_id / session_id / session_data） */
export type ExportResult = KeyBackupExportResult

/** 导入结果 */
export type ImportResult = KeyBackupImportResult

/** 校验结果（auth_data 为算法联合，signatures 为设备签名映射） */
export type VerifyResult = KeyBackupVerifyResult

/** 恢复结果汇总：备份条目总数与实际导入条数 */
export interface RestoreBackupResult {
  total: number
  imported: number
}

/** 创建备份版本的请求体（算法 + 算法相关 auth_data） */
export interface CreateKeyBackupVersionRequest {
  algorithm: string
  auth_data: BackupVersionInfo['auth_data']
}

/** 从 catch 中读取 HTTP 状态的宽松错误结构 */
export type MatrixHttpErrorLike = {
  httpStatus?: number
  errcode?: string
}

/**
 * 判断错误是否表示服务端尚无密钥备份版本（404 / M_NOT_FOUND）。
 *
 * @param err 捕获到的错误对象
 * @returns 命中 404 语义时返回 true
 */
export function isKeyBackupNotFoundError(err: unknown): boolean {
  const matrixError = err as MatrixHttpErrorLike
  return (
    matrixError?.httpStatus === 404 ||
    matrixError?.errcode === 'M_NOT_FOUND' ||
    (err instanceof Error && err.message.includes('404'))
  )
}
