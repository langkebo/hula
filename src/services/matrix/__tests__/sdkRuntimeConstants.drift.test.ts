import { describe, expect, it } from 'vitest'
import * as Sdk from '@/services/matrix/sdk'
import { DEFAULT_CORE_EXTENSIONS as LOCAL_CORE_EXTENSIONS } from '../extensions/coreExtensionManifest'
import * as Local from '../sdkRuntimeConstants'

/**
 * 轻量常量镜像的**真值漂移校验**（K-07 残余）。
 *
 * 首屏静态闭包不再直接 import `matrix-js-sdk` 运行时枚举，改用 `sdkRuntimeConstants` 的本地副本；
 * 本文件把副本的每个成员与 SDK 真值逐项比对，SDK 改值时这里立刻红。
 */

const MIRRORED_NAMES = [
  'CallEvent',
  'ClientEvent',
  'ConditionKind',
  'CrossSigningKey',
  'Direction',
  'EventType',
  'FriendEvent',
  'MatrixEventEvent',
  'NotificationCountType',
  'PendingEventOrdering',
  'Preset',
  'PushRuleActionName',
  'PushRuleKind',
  'RoomEvent',
  'RoomMemberEvent',
  'RoomStateEvent',
  'SlidingSyncEvent',
  'SlidingSyncState',
  'TweakName',
  'UserEvent',
  'Visibility'
] as const

describe('sdkRuntimeConstants 与 SDK 真值一致', () => {
  for (const name of MIRRORED_NAMES) {
    it(`${name} 的每个镜像成员都与 SDK 枚举一致`, () => {
      // biome-ignore lint/performance/noDynamicNamespaceImportAccess: 测试需按 MIRRORED_NAMES 通用比对全部镜像枚举，无法静态展开
      const sdkEnum = Sdk[name] as Record<string, string>
      // biome-ignore lint/performance/noDynamicNamespaceImportAccess: 同上，按名称比对本地镜像常量
      const localEnum = Local[name] as Record<string, string>

      expect(sdkEnum).toBeDefined()
      expect(Object.keys(localEnum).length).toBeGreaterThan(0)
      for (const [key, value] of Object.entries(localEnum)) {
        expect(sdkEnum[key], `${name}.${key}`).toBe(value)
      }
    })
  }

  it('DEFAULT_CORE_EXTENSIONS 镜像与 SDK 清单逐项一致（含键集合）', () => {
    expect(LOCAL_CORE_EXTENSIONS).toEqual(Sdk.DEFAULT_CORE_EXTENSIONS)
  })
})
