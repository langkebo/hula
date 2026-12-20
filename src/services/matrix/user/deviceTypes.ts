/**
 * 设备域 DTO：设备列表变更。
 *
 * 从 `MatrixDeviceService.ts` 拆出，保持服务文件聚焦于调用逻辑。
 */

/**
 * 设备信息接口
 */
export interface Device {
  device_id: string
  display_name?: string | undefined
  last_seen_ts?: number | undefined
  last_seen_ip?: string | undefined
  last_seen_user_agent?: string | undefined
  /** `isVerified()`：交叉签名已验证 **或** 本机手动标记（仅用于展示） */
  verified?: boolean
  /** 交叉签名已验证（安全决策唯一依据，如消息锁是否算已验证） */
  crossSigningVerified?: boolean
}

/**
 * 设备更新响应
 */
export interface DeviceUpdateResponse {
  device_id: string
  display_name: string
  updated_ts: number
}

/**
 * `/keys/query` 返回的设备密钥条目。
 *
 * SDK 的 `getUserDevices` 只把内容声明为字典，这里按 keys/query 契约补齐本服务读取的字段。
 */
export interface DeviceKeysContent {
  device_id?: string
  display_name?: string
  last_seen_ts?: number
  last_seen_ip?: string
  last_seen_user_agent?: string
  unsigned?: {
    device_display_name?: string
  }
}

/** 设备列表变更响应 */
export interface DeviceListUpdatesResponse {
  changed: Array<{ user_id: string; device_id: string; device_data: unknown }>
  left: string[]
  deleted?: string[]
  stream_id?: number
}

/** 设备列表变更请求 */
export interface DeviceListUpdatesRequest {
  users: string[]
  since?: string | number
  from?: string | number
  to?: string | number
}
