/**
 * 本地 SDK 路由表镜像漂移校验。
 *
 * `paths/sdkRouteTables.ts` 是 matrix-js-sdk 契约路由表（burn-after-read/friend/room/widget）
 * 的本地镜像，用于把 SDK 移出首屏静态闭包。本测试确保镜像与 SDK 真值完全一致。
 */
import { describe, expect, it } from 'vitest'
import { SDK_CONTRACT_ROUTE_TABLES } from '@/services/matrix/sdk'
import { SDK_ROUTE_TABLES } from '../sdkRouteTables'

describe('sdkRouteTables 本地镜像', () => {
  it('与 matrix-js-sdk 契约路由表真值一致', () => {
    expect(SDK_ROUTE_TABLES['burn-after-read']).toEqual(SDK_CONTRACT_ROUTE_TABLES['burn-after-read'])
    expect(SDK_ROUTE_TABLES.friend).toEqual(SDK_CONTRACT_ROUTE_TABLES.friend)
    expect(SDK_ROUTE_TABLES.room).toEqual(SDK_CONTRACT_ROUTE_TABLES.room)
    expect(SDK_ROUTE_TABLES.widget).toEqual(SDK_CONTRACT_ROUTE_TABLES.widget)
  })
})
