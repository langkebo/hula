import dayjs from 'dayjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PowerEnum, RoleEnum, RoomTypeEnum } from '@/enums'
import type { MessageType } from '@/stores/domains/chat/chat'

const { groupState, userState, globalState, settingState } = vi.hoisted(() => ({
  groupState: {
    userList: [] as Array<{ uid: string; roleId?: number }>,
    currentLordId: '',
    adminUidList: [] as string[]
  },
  userState: {
    userInfo: { uid: 'me', power: undefined as number | undefined }
  },
  globalState: {
    currentSession: { type: 1 } as { type: number } | null,
    currentSessionRoomId: 'room-1'
  },
  settingState: {
    recallTime: 120
  }
}))

vi.mock('@/stores/domains/chat/group', () => ({ useGroupStore: () => groupState }))
vi.mock('@/stores/domains/user/user', () => ({ useUserStore: () => userState }))
vi.mock('@/stores/domains/widget/global', () => ({ useGlobalStore: () => globalState }))
vi.mock('@/stores/domains/settings/setting', () => ({ useSettingStore: () => settingState }))

const { useGroupRoleGuard } = await import('../useGroupRoleGuard')

/** 构造最小消息项：仅撤回判定需要的 fromUser / sendTime */
const buildMessage = (uid: string, minutesAgo: number): MessageType =>
  ({
    fromUser: { uid },
    message: { sendTime: dayjs().subtract(minutesAgo, 'minute').format('YYYY-MM-DD HH:mm:ss') }
  }) as unknown as MessageType

describe('useGroupRoleGuard - 撤回时限', () => {
  beforeEach(() => {
    // groupStore 的 roleId 编码为 0 群主 / 1 管理员 / 2 普通成员，与 RoleEnum(1/2/3) 不同
    groupState.userList = [{ uid: 'me', roleId: 2 }]
    groupState.currentLordId = 'lord'
    groupState.adminUidList = []
    userState.userInfo = { uid: 'me', power: undefined }
    globalState.currentSession = { type: RoomTypeEnum.GROUP }
    settingState.recallTime = 120
  })

  it('普通成员只对自己的消息显示撤回入口', () => {
    const { canRecallMessage } = useGroupRoleGuard()

    expect(canRecallMessage(buildMessage('me', 1))).toBe(true)
    expect(canRecallMessage(buildMessage('other', 1))).toBe(false)
  })

  it('按 settingStore.recallTime 判定时限（默认 2 分钟）', () => {
    const { isRecallExpired } = useGroupRoleGuard()

    expect(isRecallExpired(buildMessage('me', 1))).toBe(false)
    expect(isRecallExpired(buildMessage('me', 3))).toBe(true)

    settingState.recallTime = 600
    expect(isRecallExpired(buildMessage('me', 5))).toBe(false)
    expect(isRecallExpired(buildMessage('me', 11))).toBe(true)
  })

  it('系统管理员可撤回任意消息且不受时限约束', () => {
    userState.userInfo = { uid: 'me', power: PowerEnum.ADMIN }
    const { canRecallMessage, isRecallExpired } = useGroupRoleGuard()
    const message = buildMessage('other', 60)

    expect(canRecallMessage(message)).toBe(true)
    expect(isRecallExpired(message)).toBe(false)
  })

  it('普通成员 roleId=2 不享有群管理员撤回时限豁免', () => {
    groupState.userList = [{ uid: 'me', roleId: 2 }]
    groupState.currentLordId = 'lord'
    groupState.adminUidList = ['lord']
    const { isRecallExpired } = useGroupRoleGuard()

    expect(isRecallExpired(buildMessage('me', 3))).toBe(true)
  })

  it('群主 / 群管理撤回自己的历史消息不受时限约束', () => {
    groupState.userList = [{ uid: 'me', roleId: 1 }]
    groupState.currentLordId = 'lord'
    groupState.adminUidList = ['me']
    const { isRecallExpired } = useGroupRoleGuard()

    expect(isRecallExpired(buildMessage('me', 60))).toBe(false)
  })

  it('群主 / 群管理对他人消息不显示撤回入口（不得撤回他人消息）', () => {
    groupState.userList = [{ uid: 'me', roleId: 1 }]
    groupState.currentLordId = 'other'
    groupState.adminUidList = ['me']
    const { canRecallMessage, isRecallExpired } = useGroupRoleGuard()
    const othersMessage = buildMessage('other', 1)

    expect(canRecallMessage(othersMessage)).toBe(false)
    // 时限判定只按 recallTime，不因群角色对他人消息放行
    expect(isRecallExpired(othersMessage)).toBe(false)
    expect(isRecallExpired(buildMessage('other', 3))).toBe(true)
  })

  it('单聊不因群角色放行，仍按本人 + 时限判定', () => {
    globalState.currentSession = { type: RoomTypeEnum.SINGLE }
    groupState.userList = [{ uid: 'me', roleId: 0 }]
    const { canRecallMessage, isRecallExpired } = useGroupRoleGuard()

    expect(canRecallMessage(buildMessage('other', 1))).toBe(false)
    expect(isRecallExpired(buildMessage('me', 3))).toBe(true)
  })

  it('角色解析按 groupStore 的 0/1/2 编码映射为 RoleEnum', () => {
    groupState.userList = [
      { uid: 'me', roleId: 0 },
      { uid: 'target', roleId: 2 }
    ]
    const { currentUserRoleId, isCurrentUserLord, resolveTargetRoleId } = useGroupRoleGuard()

    expect(currentUserRoleId()).toBe(RoleEnum.LORD)
    expect(isCurrentUserLord()).toBe(true)
    expect(resolveTargetRoleId({ uid: 'target', fromUser: { uid: 'target' } })).toBe(RoleEnum.NORMAL)
  })

  it('实际管理员 roleId=1 不会被误判为群主', () => {
    groupState.userList = [{ uid: 'me', roleId: 1 }]
    groupState.currentLordId = 'lord'
    groupState.adminUidList = ['me']
    const { currentUserRoleId, isCurrentUserLord } = useGroupRoleGuard()

    expect(currentUserRoleId()).toBe(RoleEnum.ADMIN)
    expect(isCurrentUserLord()).toBe(false)
  })
})
