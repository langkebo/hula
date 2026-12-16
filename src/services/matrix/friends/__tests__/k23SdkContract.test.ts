import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FRIENDS } from '../../paths/friends'
import { INVITES } from '../../paths/invites'
import { PREFIX_VENDOR_V1 } from '../../paths/prefixes'

/**
 * K-23 残余守卫：SDK 升级时同步核对「SDK 优先 + REST 受控降级」双路径。
 *
 * 这里直接读取 vendored `matrix-js-sdk` 的生成路由表与管理器源码做契约断言：
 * - SDK 客户端仍暴露 `FriendManager` / `InviteLinkManager` 访问器；
 * - K-23 依赖的 SDK 方法签名与选项字段未漂移；
 * - 服务层 REST 降级端点与 SDK 契约路由表逐条同源（方法 + 路径）。
 * 任一条失败都说明 SDK 升级破坏了双路径契约，需要同步调整服务层再合并。
 */
const SDK_SRC = resolve(__dirname, '../../../../../node_modules/matrix-js-sdk/src')

const readSdk = (relativePath: string): string => readFileSync(resolve(SDK_SRC, relativePath), 'utf8')

const parseRouteTable = (source: string): Map<string, string[]> => {
  const routes = new Map<string, string[]>()
  for (const match of source.matchAll(/\{\s*method:\s*"([A-Z]+)",\s*path:\s*"([^"]+)"/g)) {
    const methods = routes.get(match[2]) ?? []
    methods.push(match[1])
    routes.set(match[2], methods)
  }
  return routes
}

const methodAt = (routes: Map<string, string[]>, path: string): string[] => routes.get(path) ?? []

describe('K-23 SDK 契约守卫：SDK 优先与 REST 降级端点同源', () => {
  const friendRoutes = parseRouteTable(readSdk('friend/__generated__/route-table.ts'))
  const inviteRoutes = parseRouteTable(readSdk('invite-link/__generated__/route-table.ts'))
  const clientExtensions = readSdk('matrix-client-extensions.ts')
  const friendFacade = readSdk('friend/index.ts')
  const friendListManager = readSdk('friend/sub-managers/friend-list-manager.ts')
  const inviteLinkManager = readSdk('invite-link/index.ts')

  it('SDK 客户端仍暴露好友与邀请链接管理器访问器', () => {
    expect(clientExtensions).toContain('getFriendManager(): import("./friend/index").FriendManager')
    expect(clientExtensions).toContain('getInviteLinkManager(): import("./invite-link/index").InviteLinkManager')
  })

  it('好友 SDK 方法签名与选项字段保持兼容', () => {
    expect(friendFacade).toMatch(/async getFriendsPage\(options: FriendListOptions = \{\}\)/)
    expect(friendFacade).toMatch(/async searchFriendsAdvanced\(query: FriendSearchQuery\)/)
    expect(friendFacade).toMatch(/async getFriendDm\(userId: string\): Promise<\{ room_id: string \| null \}>/)
    expect(friendFacade).toMatch(/async createFriendDm\(userId: string, options\?: CreateFriendDmOptions\)/)
    expect(friendListManager).toContain('limit?: number;')
    expect(friendListManager).toContain('from?: string;')
    expect(friendListManager).toContain('isPrivate?: boolean;')
    expect(friendFacade).toMatch(
      /interface FriendSearchQuery \{[\s\S]*q\?: string;[\s\S]*mode\?: "exact" \| "fuzzy";[\s\S]*limit\?: number;/
    )
  })

  it('邀请链接 SDK 方法签名与字段保持兼容', () => {
    expect(inviteLinkManager).toMatch(/public async createOneTimeInvite\(options: CreateOneTimeInviteOptions = \{\}\)/)
    expect(inviteLinkManager).toMatch(/public async claimOneTimeInvite\(token: string\)/)
    expect(inviteLinkManager).toMatch(/interface CreateOneTimeInviteOptions \{[\s\S]*ttlMs\?: number;/)
  })

  it('好友 REST 降级端点与 SDK 契约路由表一致（方法 + 路径）', () => {
    expect(FRIENDS.LIST).toBe(`${PREFIX_VENDOR_V1}/friends`)
    expect(FRIENDS.SEARCH).toBe(`${PREFIX_VENDOR_V1}/friends/search`)
    expect(FRIENDS.DM('alice')).toBe(`${PREFIX_VENDOR_V1}/friends/dm/alice`)
    expect(new Set(methodAt(friendRoutes, FRIENDS.LIST))).toEqual(new Set(['GET', 'POST']))
    expect(new Set(methodAt(friendRoutes, FRIENDS.SEARCH))).toEqual(new Set(['GET', 'POST']))
    expect(new Set(methodAt(friendRoutes, `${PREFIX_VENDOR_V1}/friends/dm/{user_id}`))).toEqual(
      new Set(['GET', 'POST'])
    )
  })

  it('邀请 REST 降级端点与 SDK 契约路由表一致（方法 + 路径）', () => {
    expect(INVITES.ONE_TIME).toBe(`${PREFIX_VENDOR_V1}/invites/one-time`)
    expect(INVITES.CLAIM).toBe(`${PREFIX_VENDOR_V1}/invites/claim`)
    expect(methodAt(inviteRoutes, INVITES.ONE_TIME)).toEqual(['POST'])
    expect(methodAt(inviteRoutes, INVITES.CLAIM)).toEqual(['POST'])
  })
})
