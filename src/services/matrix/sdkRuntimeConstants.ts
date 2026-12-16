/**
 * Matrix SDK 运行时枚举/常量的**轻量镜像**（K-07 残余）。
 *
 * 首屏静态闭包中的服务与 store 只用到少量枚举值；若直接从 `./sdk` 导入运行时值，
 * Rolldown 会把整个 `matrix-sdk` chunk 拉进初始闭包（首屏 gzip 超标、matrix-sdk 违规进入首屏）。
 *
 * 这里的对象成员用 `as <SDK 枚举成员类型>` 断言，值仍与 SDK 名义类型兼容，
 * 因此调用点无需改动类型；`import type` 在构建期被擦除，不产生运行时依赖。
 * 真值漂移由 `__tests__/sdkRuntimeConstants.drift.test.ts` 逐项比对 SDK 导出守护。
 */

import type {
  CallEvent as SdkCallEvent,
  ClientEvent as SdkClientEvent,
  ConditionKind as SdkConditionKind,
  CrossSigningKey as SdkCrossSigningKey,
  Direction as SdkDirection,
  EventType as SdkEventType,
  FriendEvent as SdkFriendEvent,
  MatrixEventEvent as SdkMatrixEventEvent,
  NotificationCountType as SdkNotificationCountType,
  PendingEventOrdering as SdkPendingEventOrdering,
  Preset as SdkPreset,
  PushRuleActionName as SdkPushRuleActionName,
  PushRuleKind as SdkPushRuleKind,
  RoomEvent as SdkRoomEvent,
  RoomMemberEvent as SdkRoomMemberEvent,
  RoomStateEvent as SdkRoomStateEvent,
  SlidingSyncEvent as SdkSlidingSyncEvent,
  SlidingSyncState as SdkSlidingSyncState,
  TweakName as SdkTweakName,
  UserEvent as SdkUserEvent,
  Visibility as SdkVisibility
} from './sdk'

export const CallEvent = {
  Hangup: 'hangup' as SdkCallEvent.Hangup,
  Replaced: 'replaced' as SdkCallEvent.Replaced
} as const

export const ClientEvent = {
  AccountData: 'accountData' as SdkClientEvent.AccountData,
  Room: 'Room' as SdkClientEvent.Room,
  Sync: 'sync' as SdkClientEvent.Sync,
  ToDeviceEvent: 'toDeviceEvent' as SdkClientEvent.ToDeviceEvent
} as const

export const ConditionKind = {
  EventMatch: 'event_match' as SdkConditionKind.EventMatch,
  EventPropertyContains: 'event_property_contains' as SdkConditionKind.EventPropertyContains,
  ContainsDisplayName: 'contains_display_name' as SdkConditionKind.ContainsDisplayName
} as const

export const CrossSigningKey = {
  Master: 'master' as SdkCrossSigningKey.Master,
  SelfSigning: 'self_signing' as SdkCrossSigningKey.SelfSigning,
  UserSigning: 'user_signing' as SdkCrossSigningKey.UserSigning
} as const

export const Direction = {
  Backward: 'b' as SdkDirection.Backward,
  Forward: 'f' as SdkDirection.Forward
} as const
export type Direction = SdkDirection

export const EventType = {
  RoomCreate: 'm.room.create' as SdkEventType.RoomCreate,
  RoomJoinRules: 'm.room.join_rules' as SdkEventType.RoomJoinRules,
  RoomMember: 'm.room.member' as SdkEventType.RoomMember,
  RoomTopic: 'm.room.topic' as SdkEventType.RoomTopic
} as const

export const FriendEvent = {
  Invited: 'Invited' as SdkFriendEvent.Invited,
  Accepted: 'Accepted' as SdkFriendEvent.Accepted,
  Rejected: 'Rejected' as SdkFriendEvent.Rejected,
  Cancelled: 'Cancelled' as SdkFriendEvent.Cancelled,
  Removed: 'Removed' as SdkFriendEvent.Removed,
  RequestReceived: 'RequestReceived' as SdkFriendEvent.RequestReceived,
  ListUpdated: 'ListUpdated' as SdkFriendEvent.ListUpdated
} as const

export const MatrixEventEvent = {
  Decrypted: 'Event.decrypted' as SdkMatrixEventEvent.Decrypted
} as const

export const NotificationCountType = {
  Highlight: 'highlight' as SdkNotificationCountType.Highlight,
  Total: 'total' as SdkNotificationCountType.Total
} as const

export const PendingEventOrdering = {
  Detached: 'detached' as SdkPendingEventOrdering.Detached
} as const

export const Preset = {
  PrivateChat: 'private_chat' as SdkPreset.PrivateChat,
  TrustedPrivateChat: 'trusted_private_chat' as SdkPreset.TrustedPrivateChat,
  PublicChat: 'public_chat' as SdkPreset.PublicChat
} as const

export const PushRuleActionName = {
  Notify: 'notify' as SdkPushRuleActionName.Notify
} as const

export const PushRuleKind = {
  Override: 'override' as SdkPushRuleKind.Override,
  ContentSpecific: 'content' as SdkPushRuleKind.ContentSpecific,
  RoomSpecific: 'room' as SdkPushRuleKind.RoomSpecific,
  SenderSpecific: 'sender' as SdkPushRuleKind.SenderSpecific,
  Underride: 'underride' as SdkPushRuleKind.Underride
} as const
export type PushRuleKind = SdkPushRuleKind

export const RoomEvent = {
  Name: 'Room.name' as SdkRoomEvent.Name,
  Receipt: 'Room.receipt' as SdkRoomEvent.Receipt,
  Redaction: 'Room.redaction' as SdkRoomEvent.Redaction,
  Timeline: 'Room.timeline' as SdkRoomEvent.Timeline
} as const

export const RoomMemberEvent = {
  Typing: 'RoomMember.typing' as SdkRoomMemberEvent.Typing
} as const

export const RoomStateEvent = {
  Events: 'RoomState.events' as SdkRoomStateEvent.Events,
  Members: 'RoomState.members' as SdkRoomStateEvent.Members
} as const

export const SlidingSyncEvent = {
  RoomData: 'SlidingSync.RoomData' as SdkSlidingSyncEvent.RoomData,
  Lifecycle: 'SlidingSync.Lifecycle' as SdkSlidingSyncEvent.Lifecycle
} as const

export const SlidingSyncState = {
  Complete: 'COMPLETE' as SdkSlidingSyncState.Complete,
  RequestFinished: 'FINISHED' as SdkSlidingSyncState.RequestFinished
} as const
export type SlidingSyncState = SdkSlidingSyncState

export const TweakName = {
  Highlight: 'highlight' as SdkTweakName.Highlight,
  Sound: 'sound' as SdkTweakName.Sound
} as const

export const UserEvent = {
  Presence: 'User.presence' as SdkUserEvent.Presence
} as const

export const Visibility = {
  Public: 'public' as SdkVisibility.Public,
  Private: 'private' as SdkVisibility.Private
} as const
