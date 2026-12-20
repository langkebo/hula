/**
 * synapse-rust 服务端能力常量的轻量副本。
 *
 * 取值必须与 `matrix-js-sdk/src/server-capabilities/index.ts` 的 `SynapseRustFeature` /
 * `SYNAPSE_RUST_FEATURE_FALLBACK` / `SYNAPSE_RUST_CAPABILITY_ALIASES` 保持一致，
 * 由 `MatrixCapabilityService.drift.test.ts` 做真值漂移校验。
 *
 * 不在运行时从 SDK 导入的原因：`matrix-js-sdk` 会被 Vite 打入单个 `matrix-sdk` chunk，
 * 仅引用其中的常量也会把整个 SDK 拉入首屏静态闭包（K-07 残余）。
 */

export const SynapseRustFeature = {
  ExtendedProfile: 'uk.tcpip.msc4133',
  SlidingSync: 'org.matrix.msc3886.sliding_sync',
  DehydratedDevice: 'org.matrix.msc3814',
  BurnAfterRead: 'io.hula.burn_after_read',
  Friends: 'io.hula.friends',
  Voice: 'org.matrix.msc3245.voice',
  AccountStatus: 'org.matrix.msc3720.account_status',
  MutualRooms: 'uk.half-shot.msc2666.query_mutual_rooms',
  StickyEvents: 'org.matrix.msc4354',
  ScheduledSend: 'org.matrix.msc4140',
  RtcTransports: 'org.matrix.msc4143',
  QrRendezvous: 'org.matrix.msc4108'
} as const

export type SynapseRustFeatureName = (typeof SynapseRustFeature)[keyof typeof SynapseRustFeature]

export const SYNAPSE_RUST_FEATURE_FALLBACK: Readonly<Record<SynapseRustFeatureName, boolean>> = {
  [SynapseRustFeature.ExtendedProfile]: false,
  [SynapseRustFeature.SlidingSync]: true,
  [SynapseRustFeature.DehydratedDevice]: false,
  [SynapseRustFeature.BurnAfterRead]: false,
  [SynapseRustFeature.Friends]: true,
  [SynapseRustFeature.Voice]: false,
  [SynapseRustFeature.AccountStatus]: false,
  [SynapseRustFeature.MutualRooms]: false,
  [SynapseRustFeature.StickyEvents]: false,
  [SynapseRustFeature.ScheduledSend]: false,
  [SynapseRustFeature.RtcTransports]: false,
  [SynapseRustFeature.QrRendezvous]: false
}

export const SYNAPSE_RUST_CAPABILITY_ALIASES: Readonly<Partial<Record<SynapseRustFeatureName, string[]>>> = {
  [SynapseRustFeature.SlidingSync]: ['io.hula.sliding_sync'],
  [SynapseRustFeature.BurnAfterRead]: ['io.hula.burn_after_read'],
  [SynapseRustFeature.Friends]: ['io.hula.friends'],
  [SynapseRustFeature.Voice]: ['org.matrix.msc3245', 'm.voice', 'io.hula.voice_extended']
}

/** 线程能力判定使用的 unstable feature 列表。 */
export const THREAD_UNSTABLE_FEATURES = ['org.matrix.msc3983', 'org.matrix.msc3983.thread', 'org.matrix.msc3026']
