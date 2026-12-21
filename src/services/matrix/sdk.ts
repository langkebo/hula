/**
 * Matrix SDK re-exports（SDK 唯一咽喉点）
 *
 * 本文件是 matrix-js-sdk 的唯一转发入口，调用方不得直接 import 子路径；
 * 边界由 `scripts/check-sdk-boundary.mjs` 守护（本文件为其白名单）。
 * 分节顺序：核心 → 扩展管理器与子模块（含契约路由表）。
 */

// ---- 核心 ----
import type { MatrixClient } from 'matrix-js-sdk'

// ClientEventHandlerMap：事件名 → 精确监听器签名，用于替代 `handler as never` 的
// 类型逃逸写法（`client.on(ClientEvent.Sync, handler)` 可被完整校验）。
export type {
  AuthDict,
  Capabilities,
  ClientEventHandlerMap,
  IClientWellKnown,
  IContent,
  ICreatePushRuleRequest,
  ICreateRoomOpts,
  IDeviceUpdateRequest,
  IPowerLevelsContent,
  IProtocol,
  IPublicRoomsChunkRoom,
  IPusher,
  IPusherRequest,
  IPushRule,
  IPushRules,
  ISendEventResponse,
  LoginResponse,
  MatrixClient,
  MatrixEvent,
  MBeaconEventContent,
  MSC3575Filter,
  PushRuleAction,
  ReadReceiptsManager,
  Room,
  RoomMember,
  RoomState,
  SetAccountDataOptions,
  TypingManager,
  User
} from 'matrix-js-sdk'
export {
  AccountDataEchoTimeoutError,
  CallEvent,
  ConditionKind,
  ContentHelpers,
  createClient,
  DEFAULT_ACCOUNT_DATA_ECHO_TIMEOUT_MS,
  Direction,
  EventType,
  IndexedDBStore,
  initializeManagerExtensions,
  LocationAssetType,
  M_BEACON,
  MemoryStore,
  NotificationCountType,
  PendingEventOrdering,
  Preset,
  PushRuleActionName,
  PushRuleKind,
  RoomMemberEvent,
  RoomVersionStability,
  SecretStorage,
  SlidingSync,
  SlidingSyncEvent,
  SlidingSyncState,
  SyncState,
  TweakName,
  Visibility
} from 'matrix-js-sdk'
// ---- 扩展管理器与子模块 ----
export type {
  AccountStatus,
  AdminAccountDetails,
  AdminCleanupManager,
  AdminConfigManager,
  AdminEventContext,
  AdminEventContextEvent,
  AdminFederationCache,
  AdminInfoResponse,
  AdminManager,
  AdminModuleInfo,
  AdminModulePage,
  AdminPushManager,
  AdminRoomForwardExtremities,
  AdminRoomListings,
  AdminRoomSearchItem,
  AdminServerConfig,
  AdminServerManager,
  BatchCreateUsersRequest,
  BatchDeactivateUsersRequest,
  DeviceInfo,
  DynamicConfig,
  FeatureFlag,
  FederationDestination as SdkFederationDestination,
  GlobalMediaQuarantineChange,
  GlobalMediaQuarantineChangesResponse,
  MediaInfo,
  MediaPage,
  MediaProtectionResponse,
  MediaQuarantineChange,
  MediaQuarantineChangesResponse,
  MediaUnprotectionResponse,
  PendingFederationList,
  PolicyCheckRequest,
  PolicyCheckResponse,
  PolicyServerStatus,
  PurgeHistoryPayload,
  RetentionPolicy,
  RoomInfo,
  RoomMediaItem,
  RoomMediaPage,
  RoomMediaQuarantineResponse,
  RoomMediaUnquarantineResponse,
  RoomRetentionPolicy,
  RoomStats,
  RoomStatsOverview,
  SamlMapping,
  SamlMappingPage,
  SpaceInfo,
  SpaceStats,
  UserMediaList,
  UserMediaQuarantineResponse,
  UserPusher,
  UserSession,
  UserStatsListResponse,
  UserStatsResponse,
  WhoisResponse
} from 'matrix-js-sdk/admin'
// AD-03：注入管理员 MFA 取码器（覆盖 AdminManager 的 adminMfaCodeProvider，需在首次 getAdminManager 前调用）
export { extendMatrixClient } from 'matrix-js-sdk/admin'
export { ClientEvent } from 'matrix-js-sdk/client'
export type {} from 'matrix-js-sdk/contract'
// 契约路由表：SDK 的聚合出口（`matrix-js-sdk/contract` 汇总全部 __generated__/route-table）。
// 这里转发而非让 paths/sdk-paths.ts 直接 import，是为了保持「SDK 只有一个咽喉点」的边界约定
// —— scripts/check-sdk-boundary.mjs 只放行本文件这类白名单模块。
export { SDK_CONTRACT_ROUTE_TABLES } from 'matrix-js-sdk/contract'
// UserEvent / MatrixEventEvent 只在 `matrix-js-sdk/core` 出口提供（根出口未转发）。
export { MatrixEventEvent, UserEvent } from 'matrix-js-sdk/core'
// 仅用于 sdkRuntimeConstants 的 `import type`（漂移校验真值来源）；运行时消费走本地镜像。
// 附件加解密（P1-4）：核心算法由 SDK 提供，前端仅保留 Blob/File 适配与批量编排。
export type {
  AttachmentData,
  AttachmentDecryptionErrorReason,
  CryptoApi,
  CryptoCallbacks,
  EncryptAttachmentOptions,
  EncryptedAttachment,
  EncryptedFileV2,
  ShowSasCallbacks,
  VerificationRequest,
  Verifier
} from 'matrix-js-sdk/crypto'
export {
  AttachmentDecryptionError,
  CrossSigningKey,
  CryptoEvent,
  decodeRecoveryKey,
  decryptAttachment,
  encodeRecoveryKey,
  encryptAttachment,
  VerificationPhase,
  VerificationRequestEvent
} from 'matrix-js-sdk/crypto'
export type { CryptoKeysManager } from 'matrix-js-sdk/crypto-keys'
export type { DehydratedDeviceData } from 'matrix-js-sdk/dehydrated-device'
export type { DeviceKeysManager } from 'matrix-js-sdk/device-keys'
export type {
  CreateDmOptions,
  DirectMessageManager,
  DmPartnerResponse,
  DmRoomInfo,
  IDirectRoomsMap
} from 'matrix-js-sdk/dm'
export type {
  CreateReportBody,
  DismissReportBody,
  EscalateReportBody,
  EventReportCountResponse,
  EventReportManager,
  QueryParams,
  ReportResponse,
  ResolveReportBody,
  StatsResponse,
  StatusCountResponse,
  UpdateReportBody
} from 'matrix-js-sdk/event-report'
export type {
  Friend,
  FriendDmRoomInfo,
  FriendManager,
  FriendRequest
} from 'matrix-js-sdk/friend'
export { FriendEvent } from 'matrix-js-sdk/friend'
export { VendorPrefix } from 'matrix-js-sdk/http-api'
export type {
  BackupVersionInfo as KeyBackupVersionInfo,
  BatchRecoverResult as KeyBackupBatchRecoverResult,
  ExportResult as KeyBackupExportResult,
  ImportResult as KeyBackupImportResult,
  KeyBackupManager as SDKKeyBackupManager,
  PutRoomKeysBody as KeyBackupPutRoomKeysBody,
  PutRoomSessionsBody as KeyBackupPutRoomSessionsBody,
  RecoverKeysResult,
  RecoverRoomKeysResult,
  RecoverSessionKeyResult,
  RecoveryProgress as KeyBackupRecoveryProgress,
  RoomKeyBackup as KeyBackupRoomKeyBackup,
  RoomSessions,
  SessionData,
  VerifyResult as KeyBackupVerifyResult
} from 'matrix-js-sdk/key-backup'
// 扩展清单：SDK 的权威扩展注册表（AUTO-GENERATED），用于派生关键扩展 ID。
// 与 route-table 类似，这里转发而非让调用方直接 import 子路径，以维持
// 「SDK 只有一个咽喉点」的边界约定（scripts/check-sdk-boundary.mjs 只放行本文件）。
export type { ManagerExtensionsOptions } from 'matrix-js-sdk/manager-extensions'
export { DEFAULT_CORE_EXTENSIONS } from 'matrix-js-sdk/manager-extensions'
export type { MediaManager, MediaQuotaAlert, UrlPreview } from 'matrix-js-sdk/media'
export { RoomEvent } from 'matrix-js-sdk/models/room'
export { RoomStateEvent } from 'matrix-js-sdk/models/room-state'
export type {
  IPushAckResponse,
  IPushDevice,
  IRegisterPushDeviceRequest,
  ISendPushNotificationRequest
} from 'matrix-js-sdk/notifications'
export type { IPresenceEvent } from 'matrix-js-sdk/presence'
export type {} from 'matrix-js-sdk/rendezvous'
// 房间域响应类型：`./room` / `./room-summary` 均为 SDK 公开子路径，这里统一转发，
// 让房间服务层不必直接 import 子路径（scripts/check-sdk-boundary.mjs 只放行本文件）。
export type { IRoomCapabilitiesResponse, IRoomMetadataResponse } from 'matrix-js-sdk/room'
export type {
  RoomMessageQueueResult,
  RoomSignResult,
  RoomSyncResult,
  RoomVaultDataResult,
  StickyEventPin,
  StickyEventsRequestBody
} from 'matrix-js-sdk/room-summary'
// 服务端能力真值（S-01/CAP-08）：SDK 的 `./server-capabilities` **确实**在 package exports 里，
// 之前「未暴露」的注释是错的。测试用它做漂移校验，避免能力映射表与 SDK 常量各写一份。
export {
  SYNAPSE_RUST_CAPABILITY_ALIASES,
  SYNAPSE_RUST_FEATURE_FALLBACK,
  SynapseRustFeature
} from 'matrix-js-sdk/server-capabilities'
export type { IStore } from 'matrix-js-sdk/store'
export type { TelemetryManager } from 'matrix-js-sdk/telemetry'
// 以下类型由 MatrixClient 访问器派生：SDK 的 package exports 未提供
// `./cas` 与 `./invite-blocklist` 子路径，只能经客户端访问器取回管理器类型。
export type CasManager = ReturnType<MatrixClient['getCasManager']>
export type InviteBlocklistManager = ReturnType<MatrixClient['getInviteBlocklistManager']>

// 一次性邀请链接（B-9）：SDK 的 `./invite-link` 子路径未在 package exports 暴露，
// 同样经客户端访问器派生类型。
export type InviteLinkManager = ReturnType<MatrixClient['getInviteLinkManager']>
export type OneTimeInviteCreated = Awaited<ReturnType<InviteLinkManager['createOneTimeInvite']>>
export type OneTimeInviteClaimed = Awaited<ReturnType<InviteLinkManager['claimOneTimeInvite']>>

// MSC3720 账号状态：SDK 未在 package exports 暴露 `./account-status` 子路径，
// 同样从客户端访问器派生类型，避免调用方绕开咽喉点直接 import 子路径。
export type AccountStatusManager = ReturnType<MatrixClient['getAccountStatusManager']>
export type AccountStatusBatchResponse = Awaited<ReturnType<AccountStatusManager['getAccountStatuses']>>
export type AccountStatusEntry = NonNullable<AccountStatusBatchResponse['account_statuses']>[string]

// SAML IdP 元数据：SDK 的 `./saml` 子路径未转发到根入口，从客户端访问器派生。
export type SamlMetadata = Awaited<ReturnType<ReturnType<MatrixClient['getSamlAuthManager']>['getIdpMetadata']>>

// 验证码管理器：SDK 的 `./captcha` 子路径未在 package exports 暴露，从客户端访问器派生类型。
export type CaptchaManager = ReturnType<MatrixClient['getCaptchaManager']>
export type CaptchaSendResponse = Awaited<ReturnType<CaptchaManager['sendCaptcha']>>
export type CaptchaVerifyResponse = Awaited<ReturnType<CaptchaManager['verifyCaptcha']>>
export type CaptchaStatusResponse = Awaited<ReturnType<CaptchaManager['getCaptchaStatus']>>
