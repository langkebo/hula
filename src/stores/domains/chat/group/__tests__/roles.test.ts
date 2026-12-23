import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'
import type { MatrixGroupInfo, MatrixRoomMember } from '../types'

const state = vi.hoisted(() => ({
  userId: '@me:e',
  roomId: '!r:e'
}))

const facade = vi.hoisted(() => ({
  setMemberPowerLevel: vi.fn(),
  transferOwnership: vi.fn()
}))

vi.mock('@/services/matrix/room/RoomFacade', () => ({
  matrixRoomMemberFacade: facade
}))

vi.mock('@/stores/domains/chat/matrix', () => ({
  useMatrixStore: () => ({
    get userId() {
      return state.userId
    }
  })
}))

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => ({
    get currentSessionRoomId() {
      return state.roomId
    }
  })
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

const { createGroupRoles } = await import('../roles')

const member = (userId: string, extra: Partial<MatrixRoomMember> = {}): MatrixRoomMember =>
  ({
    userId,
    uid: userId,
    displayName: userId,
    name: userId,
    membership: 'join',
    powerLevel: 0,
    isModerator: false,
    isCreator: false,
    roleId: 2,
    ...extra
  }) as MatrixRoomMember

const createRoles = (initialMembers: MatrixRoomMember[], creator: string | null = '@old:e') => {
  const membersMap: Record<string, MatrixRoomMember[]> = { '!r:e': initialMembers }
  const currentRoomMembers = computed(() => membersMap['!r:e'] ?? [])
  const currentGroupInfo = computed<MatrixGroupInfo | null>(() => ({
    roomId: '!r:e',
    name: '群',
    avatarUrl: null,
    topic: null,
    memberCount: initialMembers.length,
    isEncrypted: false,
    isPublic: false,
    creator,
    avatar: '',
    groupName: '群',
    roleId: 2,
    account: '',
    myName: ''
  }))
  return { membersMap, roles: createGroupRoles({ membersMap, currentRoomMembers, currentGroupInfo }) }
}

describe('createGroupRoles 群主与管理员权限', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.userId = '@me:e'
    state.roomId = '!r:e'
    facade.setMemberPowerLevel.mockResolvedValue(undefined)
    facade.transferOwnership.mockResolvedValue(undefined)
  })

  it('群主优先识别权限 100 的成员，而不是陈旧的 m.room.create creator', () => {
    const { roles } = createRoles(
      [member('@old:e', { displayName: 'old' }), member('@new:e', { powerLevel: 100, isCreator: true, roleId: 0 })],
      '@old:e'
    )
    expect(roles.currentLordId.value).toBe('@new:e')
  })

  it('添加管理员设置权限 50，撤销管理员归零', async () => {
    const { roles } = createRoles([member('@u:e', { displayName: 'u' })])
    await roles.addAdmin(['@u:e'])
    expect(facade.setMemberPowerLevel).toHaveBeenCalledWith('!r:e', '@u:e', 50)

    await roles.revokeAdmin(['@u:e'])
    expect(facade.setMemberPowerLevel).toHaveBeenLastCalledWith('!r:e', '@u:e', 0)
  })

  it('updateAdminStatus 同步权限等级与角色标记', () => {
    const { membersMap, roles } = createRoles([member('@u:e', { displayName: 'u' })])
    roles.updateAdminStatus('!r:e', ['@u:e'], true)
    expect(membersMap['!r:e'][0]).toMatchObject({
      powerLevel: 50,
      isModerator: true,
      isCreator: false,
      roleId: 1
    })
    roles.updateAdminStatus('!r:e', ['@u:e'], false)
    expect(membersMap['!r:e'][0]).toMatchObject({
      powerLevel: 0,
      isModerator: false,
      isCreator: false,
      roleId: 2
    })
  })

  it('transferOwnership 调用服务并在本地交换群主角色', async () => {
    const { membersMap, roles } = createRoles([
      member('@me:e', { displayName: 'me', powerLevel: 100, isCreator: true, isModerator: true, roleId: 0 }),
      member('@target:e', { displayName: 'target' })
    ])
    await roles.transferOwnership('@target:e')
    expect(facade.transferOwnership).toHaveBeenCalledWith('!r:e', '@target:e')
    expect(membersMap['!r:e'].find((m) => m.userId === '@target:e')).toMatchObject({
      powerLevel: 100,
      isCreator: true,
      isModerator: true,
      roleId: 0
    })
    expect(membersMap['!r:e'].find((m) => m.userId === '@me:e')).toMatchObject({
      powerLevel: 0,
      isCreator: false,
      isModerator: false,
      roleId: 2
    })
  })
})
