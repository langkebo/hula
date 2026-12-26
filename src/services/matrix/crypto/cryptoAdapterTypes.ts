/**
 * cryptoAdapterTypes — shared types and accessors interface for CryptoSDKAdapter sub-adapters.
 *
 * Sub-adapters (CryptoDeviceAdapter / CryptoKeyBackupAdapter / CryptoSecurityAdapter)
 * receive a CryptoAdapterAccessors instance to access the underlying SDK managers,
 * keeping CryptoSDKAdapter as the single owner of client/cache state.
 */

import type { DeviceKeysManager, MatrixClient, SDKKeyBackupManager } from '@/services/matrix/sdk'
import type { CryptoApi, KeyBackupManager, MatrixClientExtended, SecureBackupManager } from '@/types/matrix-extensions'

export interface DeviceInfo {
  deviceId: string
  userId: string
  displayName?: string | undefined
  lastSeenTs?: number
  lastSeenIp?: string
  /**
   * `DeviceVerificationStatus.isVerified()` = 交叉签名已验证 **或** 本机显式标记。
   * 仅可用于展示；**安全决策**（是否共享房间密钥）请用 {@link crossSigningVerified}。
   */
  isVerified?: boolean
  /** 交叉签名已验证：有 master→self_signing→device 的信任链背书，可跨设备验证。 */
  crossSigningVerified?: boolean
}

/**
 * 单台设备的验证状态（批量查询结果）。
 *
 * 两者必须分开：`isVerified()` 把「本机手动标记」也算作已验证，而本机标记没有任何
 * 密码学凭据 —— 用它做「要不要把房间密钥发给这台设备」的决策，等于把 TOFU 当成验证。
 */
export interface DeviceVerificationFlags {
  /** 展示用：交叉签名已验证 或 本机显式标记 */
  verified: boolean
  /** 安全决策用：仅交叉签名已验证 */
  crossSigningVerified: boolean
}

export interface DeviceVerificationResult {
  /** 展示用：`isVerified()`（交叉签名 或 本机标记） */
  verified: boolean
  /** 安全决策用：仅交叉签名已验证 */
  crossSigningVerified: boolean
  /** Trust On First Use：设备已被客户端见过（已知）但尚未显式验证 */
  tofu: boolean
}

/**
 * SDK `class UserVerificationStatus` 的契约镜像（vendored matrix-js-sdk `crypto-api`）。
 *
 * - `isVerified()` / `isCrossSigningVerified()`：当前身份已通过交叉签名验证
 * - `wasCrossSigningVerified()`：过去曾验证过该用户（当前身份可能已变更）
 * - `needsUserApproval`：旧身份曾被验证，但对方安全身份已变更，需用户重新确认
 */
export interface UserVerificationStatus {
  isVerified(): boolean
  isCrossSigningVerified(): boolean
  wasCrossSigningVerified(): boolean
  readonly needsUserApproval: boolean
}

/**
 * 用户级验证盾状态（来自 `CryptoApi.getUserVerificationStatus`）。
 *
 * `needsUserApproval` 与 `wasCrossSigningVerified` 必须保留：用户曾经验证过对方，
 * 但对方安全身份发生变化时，不能简单降级成「未验证」，而要提示用户重新确认。
 */
export interface UserVerificationResult {
  /** 当前身份已通过交叉签名验证 */
  verified: boolean
  /** 过去曾验证过该用户（当前身份可能已变更） */
  wasCrossSigningVerified: boolean
  /** 曾验证过的身份发生变更，需要用户重新确认新身份 */
  needsUserApproval: boolean
}

/** 自动交叉签名前的原始状态快照（K-22）：读取失败必须抛错，避免误判为「无密钥」而覆盖账号密钥。 */
export interface CrossSigningAutoSetupStatus {
  publicKeysOnDevice: boolean
  privateKeysInSecretStorage: boolean
  /** 任一交叉签名私钥在本机 crypto store 可用 */
  privateKeysCachedLocally: boolean
}

export interface CrossSigningStatusResult {
  /**
   * ⚠️ 名字有误导：它承载的是 SDK 的 `privateKeysInSecretStorage`（**私钥已入 4S**），
   * 不是「私钥在本机缓存」。保留该字段只为兼容既有消费方；新代码请用下面显式命名的字段。
   */
  privateKeysCached: boolean
  crossSigningVerified: boolean
  isSetup: boolean
  /**
   * 公开交叉签名密钥在本机可用（SDK `CrossSigningStatus.publicKeysOnDevice`）。
   *
   * 注意：它**不能单独**作为「交叉签名已建立」的判据——服务端公钥仍在但本机与 4S
   * 都没有私钥时它同样为真（O-6 私钥丢失）。请通过 `classifyCrossSigningState`
   * 与 `privateKeysCachedLocally` / `privateKeysInSecretStorage` 一起判定。
   */
  publicKeysOnDevice: boolean
  /** 交叉签名**私钥**已存入服务端密钥存储（4S/SSSS） */
  privateKeysInSecretStorage: boolean
  /**
   * 交叉签名**私钥**在本机 crypto store 可用。
   *
   * SDK 逐密钥返回布尔（`{ masterKey, selfSigningKey, userSigningKey }`），此处按
   * 「**任一**为真」聚合：只要有一把私钥在本机可用，就说明交叉签名在本设备上已建立过，
   * 此时「未入 4S」是一个真实的可恢复性缺口，而不是「从未设置」。
   */
  privateKeysCachedLocally: boolean
  /** 交叉签名密钥 ID；null 表示尚未初始化 */
  masterPublicKey?: string | null
  selfSigningPublicKey?: string | null
  userSigningPublicKey?: string | null
}

/**
 * 「把交叉签名私钥补存进 4S」的可判定结果。
 *
 * `needs-setup` 必须与 `failed` 分开：前者表示 4S 本身还不存在（此时**不能**调用
 * `bootstrapSecretStorage`，否则 SDK 会顺手新建一个 4S 密钥而用户从未见过它），
 * 应引导用户走应用内的密钥存储设置流程；后者是真实错误。
 */
export type StoreCrossSigningKeysResult = 'stored' | 'already-stored' | 'needs-setup' | 'failed'

export interface KeyBackupSetupResult {
  success: boolean
  recoveryKey?: string
  /** 失败原因（仅在 `success === false` 时有值），供 UI 展示可操作提示 */
  error?: string
}

export interface KeyBackupRestoreResult {
  imported: number
  total: number
}

export interface KeyExportResult {
  data: string
  count: number
}

export interface KeyImportResult {
  imported: number
  total: number
}

/** Accessor interface that sub-adapters depend on. */
export interface CryptoAdapterAccessors {
  getCrypto(): CryptoApi | null
  getExtendedClient(): MatrixClientExtended
  getClient(): MatrixClient
  getSecureBackupManager(): SecureBackupManager | null
  getKeyBackupManager(): KeyBackupManager | null
  getSDKDeviceKeysManager(): DeviceKeysManager | null
  getSDKKeyBackupManager(): SDKKeyBackupManager | null
}

/**
 * 房间加密状态三态。
 *
 * `unknown` 必须与 `plaintext` 区分：前者表示"无法判定"（房间未加载/状态读取失败），
 * 上传等安全敏感路径必须拒绝发送而不是降级为明文。
 */
export type RoomEncryptionState = 'encrypted' | 'plaintext' | 'unknown'
