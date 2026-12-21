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

/** SDK `BackupTrustInfo` 的本地契约镜像 */
export interface BackupTrustInfo {
  /** 备份是否被当前交叉签名身份信任 */
  trusted: boolean
  /** 当前备份解密密钥是否与备份匹配 */
  matchesDecryptionKey: boolean
}

/** SDK `EventEncryptionInfo` 的本地契约镜像（仅保留面板需要的盾牌字段） */
export interface EventEncryptionInfo {
  /** 盾牌颜色（0=NONE, 1=GREY, 2=RED） */
  shieldColour: number
  /** 盾牌原因码；NONE 时为 null */
  shieldReason: number | null
}

/**
 * 密钥备份信任分级。
 *
 * - trusted: 备份被当前身份信任且与解密密钥匹配
 * - degraded: 存在备份，但未受信任或解密密钥不匹配，需要用户修复
 * - not_configured: 服务端尚无备份版本
 * - unavailable: 加密模块不可用或读取失败
 */
export type KeyBackupTrustLevel = 'trusted' | 'degraded' | 'not_configured' | 'unavailable'

/** 密钥备份信任状态（由 SDK CryptoApi.isKeyBackupTrusted 派生） */
export interface KeyBackupTrustStatus {
  /** 信任分级 */
  level: KeyBackupTrustLevel
  /** 服务端备份是否被当前交叉签名身份信任 */
  trusted: boolean
  /** 当前会话的备份解密密钥是否与备份匹配 */
  matchesDecryptionKey: boolean
  /** 涉及的备份版本号；未配置时为 null */
  version: string | null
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
