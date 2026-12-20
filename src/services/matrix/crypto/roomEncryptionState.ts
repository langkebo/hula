import type { MatrixClient } from '@/services/matrix/sdk'
import type { RoomEncryptionState } from './cryptoAdapterTypes'

/**
 * 查询房间加密状态（三态）。
 *
 * 为什么需要三态：上传路径形如 `if (isEncrypted) 加密上传 else 明文上传`。
 * 若"房间尚未加载/状态读取失败"与"房间确实未加密"共用 `false`，
 * 任何查询失败都会**静默降级为明文上传**，包括本应加密房间的附件。
 * 因此调用方必须显式处理 `unknown`（拒绝发送，而不是明文发送）。
 *
 * @param client Matrix 客户端
 * @param roomId 房间 ID
 * @returns `encrypted` 已加密；`plaintext` 确认未加密；`unknown` 无法判定
 */
export function resolveRoomEncryptionState(client: MatrixClient, roomId: string): RoomEncryptionState {
  const room = client.getRoom(roomId)
  if (!room) {
    // 房间不在本地 store：无法判定，绝不能当作"未加密"
    return 'unknown'
  }

  // SDK 的权威判据：房间状态里是否存在 m.room.encryption
  try {
    const hasEncryptionStateEvent = (room as { hasEncryptionStateEvent?: () => boolean }).hasEncryptionStateEvent
    if (typeof hasEncryptionStateEvent === 'function' && hasEncryptionStateEvent.call(room)) {
      return 'encrypted'
    }
  } catch {
    return 'unknown'
  }

  try {
    const encryptionEvent = room.currentState.getStateEvents('m.room.encryption', '')
    if (encryptionEvent) {
      const content = encryptionEvent.getContent() as { algorithm?: string }
      if (content?.algorithm) return 'encrypted'
    }
    return 'plaintext'
  } catch {
    return 'unknown'
  }
}
