import { unknownToObject } from '@/utils/typeGuard'
import { toOptionalString } from './timelineOutcomes'

/** 事件密钥状态（由 SDK 盾牌颜色归并，供加密信息面板展示）。 */
export type EventKeyStatus = 'verified' | 'unverified' | 'warning' | 'missing' | 'unknown'

/** 事件加密信息（只读，来自本地事件 wire content 与 SDK 盾牌状态）。 */
export interface RoomEventEncryptionInfo {
  /** 加密算法（如 `m.megolm.v1.aes-sha2`）；wire content 未带时为 null */
  algorithm: string | null
  /** 事件发送者 Matrix ID */
  sender: string | null
  /** 发送设备 ID（wire content `device_id`） */
  senderDeviceId: string | null
  /** 发送设备曲线密钥（wire content `sender_key`） */
  senderKey: string | null
  /** Megolm 会话 ID（wire content `session_id`） */
  sessionId: string | null
  /** 密钥状态：无法解密为 `missing`，已解密按盾牌归并 */
  keyStatus: EventKeyStatus
  /** SDK 盾牌颜色数值；无法读取时为 null */
  shieldColour: number | null
  /** SDK 盾牌原因数值；无原因或无法读取时为 null */
  shieldReason: number | null
}

/** 事件加密信息查询结果（按读取状态区分）。 */
export type RoomEventEncryptionOutcome =
  /** 已加密且解密成功 */
  | { status: 'ok'; info: RoomEventEncryptionInfo }
  /** 已加密但本地无法解密（缺少密钥等） */
  | { status: 'undecryptable'; info: RoomEventEncryptionInfo }
  /** 明文事件 */
  | { status: 'unencrypted' }
  /** 本地找不到该事件 */
  | { status: 'empty' }
  /** 读取失败 */
  | { status: 'error' }

function deriveEventKeyStatus(shieldColour: number | null): EventKeyStatus {
  if (shieldColour === 0) return 'verified'
  if (shieldColour === 1) return 'unverified'
  if (shieldColour === 2) return 'warning'
  return 'unknown'
}

/**
 * 由 wire content、发送者、解密状态与盾牌数值归并事件加密信息（纯函数）。
 *
 * 无法解密时密钥状态固定为 `missing`，不再展示盾牌数值；已解密但缺少盾牌信息归 `unknown`。
 */
export function buildEventEncryptionInfo(params: {
  wireContent: unknown
  sender: string | null
  decrypted: boolean
  shieldColour: number | null
  shieldReason: number | null
}): RoomEventEncryptionInfo {
  const wire = unknownToObject(params.wireContent) ?? {}
  return {
    algorithm: toOptionalString(wire.algorithm),
    sender: params.sender,
    senderDeviceId: toOptionalString(wire.device_id),
    senderKey: toOptionalString(wire.sender_key),
    sessionId: toOptionalString(wire.session_id),
    keyStatus: params.decrypted ? deriveEventKeyStatus(params.shieldColour) : 'missing',
    shieldColour: params.decrypted ? params.shieldColour : null,
    shieldReason: params.decrypted ? params.shieldReason : null
  }
}
