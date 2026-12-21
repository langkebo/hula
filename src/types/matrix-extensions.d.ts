/**
 * Matrix SDK 扩展类型定义
 *
 * 为 matrix-js-sdk 提供额外的类型定义，避免使用 any 类型
 */

import type { UserVerificationStatus } from '../services/matrix/crypto/cryptoAdapterTypes'
import type { BackupTrustInfo, EventEncryptionInfo } from '../services/matrix/crypto/keyBackupTypes'
import type {
  ICreatePushRuleRequest,
  IPusher,
  IPusherRequest,
  KeyBackupBatchRecoverResult,
  KeyBackupExportResult,
  KeyBackupImportResult,
  KeyBackupPutRoomKeysBody,
  KeyBackupPutRoomSessionsBody,
  KeyBackupRecoveryProgress,
  KeyBackupRoomKeyBackup,
  KeyBackupVerifyResult,
  KeyBackupVersionInfo,
  MatrixClient,
  MatrixEvent,
  PushRuleAction,
  RecoverKeysResult,
  RecoverRoomKeysResult,
  RecoverSessionKeyResult,
  RoomSessions,
  SessionData,
  SetAccountDataOptions
} from '../services/matrix/sdk'

// ============================================
// Crypto API 扩展
// ============================================

/**
 * SDK `CryptoApi.createRecoveryKeyFromPassphrase` 的返回类型。
 *
 * 必须与 vendored matrix-js-sdk 的 `GeneratedSecretStorageKey`
 * （`lib/crypto-api/index.d.ts`）逐字段一致：
 * `keyInfo` 是**可选**的，且**只含** `passphrase?` 与 `name?`。
 *
 * 历史缺陷：本地曾把 `algorithm`/`iv`/`mac` 声明为 `keyInfo` 的必填字段，
 * 调用方据此读取（`ssssKeyDescription` 的守卫），于是必然抛错且被 catch 吞掉，
 * 导致 SSSS 密钥从未上传到服务端。这三个值必须由本地按规范从私钥计算。
 */
export interface GeneratedSecretStorageKey {
  keyInfo?: {
    passphrase?: {
      algorithm: string
      iterations: number
      salt: string
      bits?: number
    }
    name?: string
  }
  encodedPrivateKey?: string
  privateKey: Uint8Array
}

export interface MatrixAuthData {
  type: string
  session?: string
  user?: string
  password?: string
  [key: string]: unknown
}

export interface VerificationRequest {
  transactionId: string
  userId: string
  deviceId: string
  methods: string[]
  accept(): Promise<void>
  cancel(reason: { reason: string }): Promise<void>
  verifier?: SasVerifier
}

export interface SasVerifier {
  verify(): Promise<void>
  cancel(): void
  getShowSasCallbacks(): {
    decimal?: number[]
    emoji?: Array<{ emoji: string; name: string }>
  }
}

export interface DeviceVerificationStatus {
  isVerified(): boolean
  readonly crossSigningVerified: boolean
  readonly localVerified: boolean
  readonly signedByOwner: boolean
  readonly tofu: boolean
}

export interface CryptoApi {
  /**
   * 全局严格模式：不向未验证设备发送加密房间的密钥（R-1）。
   *
   * 真身是 vendored SDK 的 `CryptoApi.globalBlacklistUnverifiedDevices`
   * （`lib/crypto-api/index.d.ts`，`RustCrypto` 中初始化为 `false`、
   * 每次 `encryptEvent` / `prepareForEncryption` 时读取），是一个
   * **可写属性**，本 fork **没有** `setGlobalBlacklistUnverifiedDevices()` 方法。
   *
   * ⚠️ 本接口是**手写**的 SDK 契约镜像，缺成员会被 `as unknown as` 掩盖成
   * 运行时 `undefined`。新增用法时务必同时补齐这里（见仓库审计报告
   * 「手写契约镜像」一类缺陷）。
   */
  globalBlacklistUnverifiedDevices: boolean
  requestDeviceVerification(userId: string, deviceId: string): Promise<VerificationRequest>
  getDeviceVerificationStatus(userId: string, deviceId: string): Promise<DeviceVerificationStatus | null>
  /** 获取用户级验证状态（SDK 真身成员：CryptoApi.getUserVerificationStatus） */
  getUserVerificationStatus(userId: string): Promise<UserVerificationStatus>
  getOwnDeviceKeys(): Promise<{ ed25519: string; curve25519: string }>
  isSecretStorageReady(): Promise<boolean>
  bootstrapSecretStorage(opts?: {
    createSecretStorageKey?: () => Promise<GeneratedSecretStorageKey>
    setupNewSecretStorage?: boolean
    setupNewKeyBackup?: boolean
    setupNewKeyBackupAuth?: MatrixAuthData
    /** 设为 false 时不等待 account data 的 `/sync` 回显（避免 sync 停止时挂起） */
    waitForAccountDataEcho?: boolean
    /** 等待回显的超时时间（毫秒），超时抛 AccountDataEchoTimeoutError */
    accountDataEchoTimeoutMs?: number
  }): Promise<void>
  bootstrapCrossSigning(opts: {
    authUploadDeviceSigningKeys: (makeRequest: (authData: unknown) => Promise<unknown>) => Promise<unknown>
    setupNewCrossSigning?: boolean
  }): Promise<void>
  /**
   * 重置端到端加密（SDK 真身成员：CryptoApi.resetEncryption）。
   *
   * SDK 流程：删除脱水设备 → 删除全部密钥备份版本（auth）→ 清空 4S →
   * 重建并上传交叉签名身份（UIA 回调）→ 新建密钥备份（auth）。
   * 必须同时提供 UIA 回调与 auth，禁止裸调。
   */
  resetEncryption(
    authUploadDeviceSigningKeys: (makeRequest: (authData: unknown) => Promise<unknown>) => Promise<unknown>,
    auth?: MatrixAuthData
  ): Promise<void>
  getCrossSigningStatus(): Promise<{
    publicKeysOnDevice: boolean
    privateKeysInSecretStorage: boolean
    privateKeysCachedLocally: {
      masterKey: boolean
      selfSigningKey: boolean
      userSigningKey: boolean
    }
  }>
  /** 全局就绪：身份已信任，且私钥本地缓存或存于 SSSS（仅用于状态展示） */
  isCrossSigningReady(): Promise<boolean>
  /** 本地就绪：身份已验证且三把私钥均已缓存本地（签名/验证前置检查） */
  isCrossSigningReadyLocally(): Promise<boolean>
  /** 读取交叉签名密钥 ID；null 表示该密钥尚未初始化（SDK 真身成员） */
  getCrossSigningKeyId(type?: 'master' | 'self_signing' | 'user_signing'): Promise<string | null>
  /** SSSS 状态详情（SDK 真身成员：CryptoApi.getSecretStorageStatus）。
   * 手写 SDK 契约须与 vendored matrix-js-sdk 保持一致，缺失成员会被 `as unknown as` 掩盖为运行时 undefined。 */
  getSecretStorageStatus?(): Promise<{ ready: boolean; defaultKeyId: string | null }>
  /** 从 SSSS 取出备份解密密钥并存入 crypto store（SDK 真身成员） */
  loadSessionBackupPrivateKeyFromSecretStorage?(): Promise<void>
  restoreKeyBackup(opts?: KeyBackupRestoreOpts): Promise<KeyBackupRestoreResult>
  restoreKeyBackupWithPassphrase(passphrase: string, opts?: KeyBackupRestoreOpts): Promise<KeyBackupRestoreResult>
  resetKeyBackup(auth?: MatrixAuthData, accountDataOptions?: SetAccountDataOptions): Promise<void>
  getKeyBackupInfo(): Promise<KeyBackupInfo | null>
  /** 恢复进行中的收件箱验证请求（SDK 真身成员：CryptoApi.getVerificationRequestsToDeviceInProgress） */
  getVerificationRequestsToDeviceInProgress(userId: string): VerificationRequest[]
  /** 请求验证当前用户自己的另一台设备，返回用于发起 SAS 的 VerificationRequest */
  requestOwnUserVerification(): Promise<VerificationRequest>
  /** 等待当前用户其他设备接受验证，并对指定设备发起 SAS */
  startSasVerificationWithCurrentUser(deviceId?: string): Promise<VerificationRequest>
  deleteKeyBackupVersion(version: string, auth?: AuthDict | MatrixAuthData): Promise<void>
  exportRoomKeys(opts?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>
  importRoomKeys(keys: Array<Record<string, unknown>>, opts?: Record<string, unknown>): Promise<void>
  /** SDK 真身签名：接收 userId 数组，返回 DeviceMap（不是单个 userId + timeout） */
  getUserDeviceInfo(userIds: string[], downloadUncached?: boolean): Promise<Map<string, Map<string, Device>>>
  setDeviceVerified(userId: string, deviceId: string, verified?: boolean): Promise<void>
  createRecoveryKeyFromPassphrase(password?: string): Promise<GeneratedSecretStorageKey>
  /** 标记所有已跟踪用户设备密钥为脏并促使重新拉取（SDK 真身：CryptoApi.markAllTrackedUsersAsDirty） */
  markAllTrackedUsersAsDirty?(): Promise<void>
  /** 当前会话实际生效的密钥备份版本；未接入/未信任备份时为 null（SDK 真身成员，K-52） */
  getActiveSessionBackupVersion(): Promise<string | null>
  /** 服务端备份是否受当前交叉签名身份信任（SDK 真身成员：CryptoApi.isKeyBackupTrusted） */
  isKeyBackupTrusted(info: KeyBackupInfo): Promise<BackupTrustInfo>
  /** 当前加密模块版本字符串（SDK 真身成员：CryptoApi.getVersion） */
  getVersion(): string
  /** 读取事件加密信息；未加密或尚未成功解密时返回 null（SDK 真身成员：CryptoApi.getEncryptionInfoForEvent） */
  getEncryptionInfoForEvent(event: MatrixEvent): Promise<EventEncryptionInfo | null>
  // SDK 真身成员：交叉签名信任策略与脱水设备生命周期
  setTrustCrossSignedDevices(val: boolean): void
  getTrustCrossSignedDevices(): boolean
  isDehydrationSupported(): Promise<boolean>
  startDehydration(opts?: { createNewKey?: boolean; onlyIfKeyCached?: boolean; rehydrate?: boolean }): Promise<void>
}

export interface KeyBackupRestoreOpts {
  progressCallback?: (progress: { stage: string; successes?: number; failures?: number; total?: number }) => void
}

export interface KeyBackupRestoreResult {
  total: number
  imported: number
}

/** 备份版本概要（派生自 SDK `BackupVersionInfo`；auth_data 随算法变化，见该契约） */
export type KeyBackupInfo = KeyBackupVersionInfo

// ============================================
// Device Manager 扩展
// ============================================

export interface Device {
  device_id: string
  display_name?: string
  last_seen_ts?: number
  last_seen_ip?: string
  verified?: boolean
}

export interface DeviceManager {
  getDevices(): Promise<Device[]>
  getDevice(deviceId: string): Promise<Device>
  updateDevice(deviceId: string, updates: IDeviceUpdateRequest): Promise<void> // SDK-9: IDeviceUpdateRequest 对象签名
  deleteDevice(deviceId: string, auth?: AuthDict): Promise<void>
  /**
   * 批量删除设备（SDK 真身签名）。
   *
   * 注意：SDK 只接受一个参数；只有对象形式 `{ devices, auth }` 才会读取 auth，
   * 传第二个位置参数会被静默丢弃，导致 UIA 重试永远失败。
   */
  deleteDevices(request: string[] | { devices: string[]; auth?: AuthDict }): Promise<void>
  getDeviceListUpdates(users: string[], since?: string): Promise<DeviceListUpdatesResponse>
}

// SDK-9: 设备更新请求类型
export interface IDeviceUpdateRequest {
  display_name?: string
}

// SDK-7: Push 管理器类型
// ICreatePushRuleRequest 唯一归属 matrix-js-sdk-augmentations.d.ts（SDK 顶层导出补声明），
// 此处直接复用；禁止本地再声明第二份，否则 conditions 形状会与 SDK 漂移。
export interface PushManager {
  setPusher(pusher: IPusherRequest): Promise<void>
  removePusher(pushkey: string, appId: string, deviceId?: string): Promise<void>
  getPushers(forceRefresh?: boolean): Promise<IPusher[]>
  // FT-112: Push rule operations routed through SDK PushManager
  setPushRuleEnabled(scope: string, kind: string, ruleId: string, enabled: boolean): Promise<void>
  setPushRuleActions(scope: string, kind: string, ruleId: string, actions: PushRuleAction[]): Promise<void>
  createPushRule(scope: string, kind: string, ruleId: string, rule: ICreatePushRuleRequest): Promise<void>
  deletePushRule(scope: string, kind: string, ruleId: string): Promise<void>
  muteRoom(roomId: string): Promise<void>
  unmuteRoom(roomId: string): Promise<void>
}

export interface AuthDict {
  type: string
  session?: string
  password?: string
  user?: string
  identifier?: {
    type: string
    user: string
  }
}

// ============================================
// Key Backup 扩展
// ============================================
//
// 以下数据类型全部派生自 vendored matrix-js-sdk 的 `key-backup` 契约，
// 不再手写镜像结构：手写副本一旦与 SDK 漂移，就会在运行时静默丢字段或错判类型。

/** 备份版本详情（含 count/etag） */
export type BackupInfo = KeyBackupVersionInfo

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

export interface KeyBackupManager {
  checkKeyBackup(): Promise<BackupInfo | null>
  /**
   * 确保存在可用的备份版本，返回版本号（SDK 真身成员：KeyBackupManager.ensureBackupVersion）。
   *
   * 注意：本接口为**手写的 SDK 契约**，必须与 vendored matrix-js-sdk 逐项对齐——
   * 既不能声明不存在的方法（幻影契约），也不能缺少真实存在的方法。
   */
  ensureBackupVersion(algorithm?: string): Promise<string>
  getLatestBackupVersion(forceRefresh?: boolean): Promise<BackupInfo>
  getBackupVersion(version: string, forceRefresh?: boolean): Promise<BackupInfo>
  /** SDK 真身签名：只有两个参数，auth_data 为 AuthData | Aes256AuthData 联合 */
  createBackupVersion(algorithm?: string, authData?: BackupInfo['auth_data']): Promise<{ version: string }>
  updateBackupVersion(version: string, authData: BackupInfo['auth_data']): Promise<{ version: string }>
  deleteBackupVersion(version: string, auth?: AuthDict | MatrixAuthData): Promise<{ deleted: boolean; version: string }>
  getAllRoomKeys(version: string): Promise<RoomKeyBackup>
  putAllRoomKeys(version: string, body: KeyBackupPutRoomKeysBody): Promise<{ count: number; etag: string }>
  getRoomKeys(version: string, roomId: string): Promise<RoomSessions>
  putRoomKeys(
    version: string,
    roomId: string,
    body: KeyBackupPutRoomSessionsBody
  ): Promise<{ count: number; etag: string }>
  deleteAllRoomKeys(version: string): Promise<{ count: number; etag: string }>
  deleteRoomKeys(version: string, roomId: string): Promise<{ count: number; etag: string }>
  getSessionKey(version: string, roomId: string, sessionId: string): Promise<SessionData['session_data']>
  putSessionKey(
    version: string,
    roomId: string,
    sessionId: string,
    sessionData: SessionData['session_data']
  ): Promise<{ count: number; etag: string }>
  deleteSessionKey(version: string, roomId: string, sessionId: string): Promise<{ count: number; etag: string }>
  recoverKeys(version: string, rooms?: string[]): Promise<RecoverKeysResult>
  getRecoveryProgress(version: string): Promise<RecoveryProgress>
  verifyBackup(version: string): Promise<VerifyResult>
  batchRecover(version: string, roomIds: string[], sessionLimit?: number): Promise<BatchRecoverResult>
  recoverRoomKeys(version: string, roomId: string): Promise<RecoverRoomKeysResult>
  recoverSessionKey(version: string, roomId: string, sessionId: string): Promise<RecoverSessionKeyResult>
  exportKeys(version?: string): Promise<ExportResult>
  importKeys(roomKeys: Array<Record<string, unknown>>, version?: string): Promise<ImportResult>
}

// ============================================
// Device Trust Manager 扩展 (SDK Manager Layer)
// ============================================

// 取值与后端 `synapse-e2ee/src/device_trust/models.rs::DeviceTrustLevel` 的 Display 一致：
// 只有 verified / unverified / blocked 三个值。旧声明的 'cross_signed' / 'blacklisted'
// 后端永远不会返回（'blacklisted' 拼写错误，真实值是 'blocked'）。
export type TrustLevel = 'verified' | 'unverified' | 'blocked'

// ============================================
// Secure Backup Manager 扩展 (SDK Manager Layer)
// ============================================

export interface SecureBackupKeysResponse {
  count: number
  message?: string
}

export interface SecureBackupRestoreResponse {
  recovered_keys: number
  total_keys: number
}

export interface SecureBackupManager {
  createSecureBackup(passphrase: string): Promise<SecureBackupInfo>
  getSecureBackup(backupId: string, forceRefresh?: boolean): Promise<SecureBackupInfo>
  deleteSecureBackup(backupId: string): Promise<void>
  addKeysToSecureBackup(
    backupId: string,
    passphrase: string,
    /** SDK 真身字段为 { room_id, session_id, session_key }（不是 session_data） */
    sessionKeys: Array<{ room_id: string; session_id: string; session_key: string }>
  ): Promise<SecureBackupKeysResponse>
  restoreFromSecureBackup(backupId: string, passphrase: string): Promise<SecureBackupRestoreResponse>
  clearCache(): void
}

// ============================================
// MatrixClient 扩展
// ============================================

export interface MatrixClientExtended extends MatrixClient {
  getDeviceManager?(): DeviceManager | null
  getPushManager?(): PushManager | null // SDK-7: Push 管理器扩展
  getCrypto(): CryptoApi | null
  getKeyBackupManager?(): KeyBackupManager | null
  getDeviceKeysManager?(): import('../services/matrix/sdk').DeviceKeysManager | null
  getCryptoKeysManager?(): import('../services/matrix/sdk').CryptoKeysManager | null
  getSDKKeyBackupManager?(): import('../services/matrix/sdk').SDKKeyBackupManager | null
  getSecureBackupManager?(): SecureBackupManager | null
  // 以下为真实 SDK 成员（保留）：
  setDeviceVerified?(userId: string, deviceId: string, verified?: boolean): Promise<void>
}

// ============================================
// Event 扩展
// ============================================

// ============================================
// HTTP 扩展
// ============================================
