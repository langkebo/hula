import type { MatrixClient, TypingManager } from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { matrixClientService } from '../MatrixClientService'
import { isSendTypingNotificationsEnabled } from '../privacyPreferences'

const logger = createLogger('MatrixTypingService')

export interface TypingUser {
  userId: string
  displayName?: string
  avatarUrl?: string | undefined
  lastTyped: number
}

export interface BatchTypingResult {
  [roomId: string]: TypingUser[]
}

class MatrixTypingService extends BaseMatrixService {
  private cachedClient: MatrixClient | null = null
  private cachedManager: TypingManager | null = null
  private activeTypingRooms = new Set<string>()
  private readonly DEFAULT_TIMEOUT = 30_000

  private getTypingManager(): TypingManager {
    const client = matrixClientService.getClient()
    if (!client) {
      throw new Error(this.t('matrix_error.common.client_not_initialized'))
    }

    if (this.cachedClient !== client || !this.cachedManager) {
      this.cachedClient = client
      this.cachedManager = client.getTypingManager()
    }

    return this.cachedManager!
  }

  /** 向房间发送或停止输入中状态通知 */
  async sendTypingNotification(roomId: string, isTyping: boolean, timeout?: number): Promise<void> {
    // 关闭「发送输入中提示」后不再发 typing=true；但停止信号必须照发，
    // 否则对方界面会一直停在"正在输入"
    if (isTyping && !isSendTypingNotificationsEnabled()) {
      return
    }

    try {
      const manager = this.getTypingManager()
      if (isTyping) {
        await manager.startTyping(roomId, { timeout: timeout || this.DEFAULT_TIMEOUT })
        this.activeTypingRooms.add(roomId)
      } else {
        await manager.stopTyping(roomId)
        this.activeTypingRooms.delete(roomId)
      }

      logger.info(`[MatrixTyping] 发送输入状态: ${roomId} -> ${isTyping ? 'typing' : 'stopped'}`)
    } catch (err) {
      logger.error(`[MatrixTyping] 发送输入状态失败: ${err}`)
      throw err
    }
  }

  /** 异步发送开始输入通知，失败仅记录警告 */
  startTyping(roomId: string, timeout: number = this.DEFAULT_TIMEOUT): void {
    this.sendTypingNotification(roomId, true, timeout).catch((err) => {
      logger.warn('[MatrixTyping] Start typing notification failed:', err)
    })
  }

  /** 异步发送停止输入通知，失败仅记录警告 */
  stopTyping(roomId: string): void {
    this.sendTypingNotification(roomId, false).catch((err) => {
      logger.warn('Stop typing notification failed:', err)
    })
  }

  /** 读取房间当前正在输入的其他用户列表 */
  getTypingUsers(roomId: string): TypingUser[] {
    const client = matrixClientService.getClient()
    if (!client) return []

    const myUserId = client.getUserId()
    const typingUsers: TypingUser[] = []

    try {
      const room = client.getRoom(roomId)
      if (!room) return []

      // SDK 将 m.typing 瞬时事件落到 RoomMember.typing（不进 state events），
      // 直接读成员标记；仅作为兼容兜底再读一次 m.typing state event。
      const typingUserIds = new Set<string>()
      const members = typeof room.getMembers === 'function' ? room.getMembers() : []
      for (const member of members) {
        if (member.typing) typingUserIds.add(member.userId)
      }
      if (typingUserIds.size === 0) {
        const typingEvent = room.currentState.getStateEvents('m.typing', '')
        const content = typingEvent?.getContent() as { user_ids?: string[] } | undefined
        for (const userId of content?.user_ids ?? []) {
          typingUserIds.add(userId)
        }
      }

      for (const userId of typingUserIds) {
        if (userId === myUserId) continue
        const member = room.getMember(userId)
        typingUsers.push({
          userId,
          displayName: member?.name || userId,
          avatarUrl: member?.getMxcAvatarUrl() || undefined,
          lastTyped: Date.now()
        })
      }
    } catch (e) {
      logger.error(`[MatrixTyping] 获取输入用户失败: ${e}`)
    }

    return typingUsers
  }

  /** 批量读取多房间的输入中用户 */
  getBatchTyping(roomIds: string[]): BatchTypingResult {
    const result: BatchTypingResult = {}
    for (const roomId of roomIds) {
      const users = this.getTypingUsers(roomId)
      if (users.length > 0) {
        result[roomId] = users
      }
    }
    return result
  }

  /** 生成房间输入状态的展示文案 */
  getTypingUsersText(roomId: string, maxDisplay: number = 3): string {
    const typingUsers = this.getTypingUsers(roomId)
    if (typingUsers.length === 0) return ''

    const displayNames = typingUsers.slice(0, maxDisplay).map((u) => u.displayName || u.userId)

    if (typingUsers.length === 1) {
      return `${displayNames[0]} 正在输入...`
    } else if (typingUsers.length === 2) {
      return `${displayNames[0]} 和 ${displayNames[1]} 正在输入...`
    } else if (typingUsers.length <= maxDisplay) {
      const last = displayNames.pop()!
      return `${displayNames.join('、')} 和 ${last} 正在输入...`
    } else {
      return `${displayNames.join('、')} 和其他 ${typingUsers.length - maxDisplay} 人正在输入...`
    }
  }

  /** 判断指定用户是否正在该房间输入 */
  isUserTyping(roomId: string, userId: string): boolean {
    const typingUsers = this.getTypingUsers(roomId)
    return typingUsers.some((u) => u.userId === userId)
  }

  /** 判断房间内是否有用户正在输入 */
  isRoomTyping(roomId: string): boolean {
    return this.getTypingUsers(roomId).length > 0
  }

  /** 清理定时器并停止所有活跃房间的输入通知 */
  cleanup(): void {
    const manager = this.cachedManager
    const roomIds = [...this.activeTypingRooms]
    this.activeTypingRooms.clear()

    manager?.clearAllTimers()

    for (const roomId of roomIds) {
      void Promise.resolve(manager?.stopTyping(roomId)).catch((err) => {
        logger.warn('Stop typing via manager failed:', err)
      })
    }
  }
}

export const matrixTypingService = new MatrixTypingService()
