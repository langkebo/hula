import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

const globalStoreMock = reactive<{ currentSessionRoomId: string }>({
  currentSessionRoomId: ''
})

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => globalStoreMock
}))

const settingStoreMock = reactive<{
  burnRooms: { roomId: string; duration: number }[]
  setBurnRoomEnabled: (roomId: string, duration: number) => void
  removeBurnRoom: (roomId: string) => void
}>({
  burnRooms: [],
  setBurnRoomEnabled: () => {},
  removeBurnRoom: () => {}
})

vi.mock('@/stores/domains/settings/setting', () => ({
  useSettingStore: () => settingStoreMock
}))

// markMessageRead 成功后会用当前用户写本地焚毁账本；测试环境没有 Pinia，
// 这里提供最小实现，避免 useUserStore() 抛错被 catch 成 false。
const userStoreMock: { userInfo: { uid: string } | undefined } = { userInfo: undefined }
vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => userStoreMock
}))

const { chatMessages } = vi.hoisted(() => ({
  chatMessages: {} as Record<
    string,
    { message?: { burnAfterRead?: boolean; burnRemainingSeconds?: number; body?: string } }
  >
}))

const deleteMsgMock = vi.fn()
vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => ({ getMessage: (id: string) => chatMessages[id], deleteMsg: deleteMsgMock })
}))

const getBurnSettingsMock = vi.fn()
const enableBurnMock = vi.fn()
const disableBurnMock = vi.fn()
const markBurnReadMock = vi.fn()
const getBurnStatsMock = vi.fn()
const cancelBurnMock = vi.fn()
const getPendingBurnsMock = vi.fn()
const setBurnConfigMock = vi.fn()
const notifyBurnReadToSenderMock = vi.fn()
const burnMessageMock = vi.fn()
const purgeLocalDeadlineMock = vi.fn()
const sendReadReceiptByEventIdMock = vi.fn()
const sendBurnReadReceiptMock = vi.fn()
const isSendReadReceiptsEnabledMock = vi.fn(() => true)

vi.mock('@/services/matrix/messaging/MatrixBurnAfterReadService', () => ({
  matrixBurnAfterReadService: {
    getBurnSettings: (...args: unknown[]) => getBurnSettingsMock(...args),
    enableBurn: (...args: unknown[]) => enableBurnMock(...args),
    disableBurn: (...args: unknown[]) => disableBurnMock(...args),
    markBurnRead: (...args: unknown[]) => markBurnReadMock(...args),
    getBurnStats: (...args: unknown[]) => getBurnStatsMock(...args),
    cancelBurn: (...args: unknown[]) => cancelBurnMock(...args),
    getPendingBurns: (...args: unknown[]) => getPendingBurnsMock(...args),
    setBurnConfig: (...args: unknown[]) => setBurnConfigMock(...args),
    notifyBurnReadToSender: (...args: unknown[]) => notifyBurnReadToSenderMock(...args),
    burnMessage: (...args: unknown[]) => burnMessageMock(...args)
  }
}))

vi.mock('@/services/matrix/messaging/burnPurge', () => ({
  BURNED_NOTICE_MS: 2500,
  purgeLocalDeadline: (...args: unknown[]) => purgeLocalDeadlineMock(...args)
}))

// 回执开关：开启时走 m.read（房间广播），关闭时走 to-device 定向信号。
vi.mock('@/services/matrix/privacyPreferences', () => ({
  isSendReadReceiptsEnabled: () => isSendReadReceiptsEnabledMock()
}))

// 阅读焚毁消息后必须补发 m.read 回执，服务端没有阅读推送通道，
// 这是发送端得知「对方已读」并启动倒计时的唯一来源。
vi.mock('@/services/matrix/messaging/MatrixReceiptService', () => ({
  matrixReceiptService: {
    sendReadReceiptByEventId: (...args: unknown[]) => sendReadReceiptByEventIdMock(...args),
    sendBurnReadReceipt: (...args: unknown[]) => sendBurnReadReceiptMock(...args)
  }
}))

const { useBurnAfterRead, _resetBurnCacheForTesting } = await import('@/composables/useBurnAfterRead')

describe('useBurnAfterRead', () => {
  beforeEach(() => {
    globalStoreMock.currentSessionRoomId = ''
    settingStoreMock.burnRooms = []
    // Fix 1: 缓存已提升为模块级单例，每个测试需重置避免交叉污染
    _resetBurnCacheForTesting()
    getBurnSettingsMock.mockReset()
    enableBurnMock.mockReset()
    disableBurnMock.mockReset()
    markBurnReadMock.mockReset()
    getBurnStatsMock.mockReset()
    cancelBurnMock.mockReset()
    getPendingBurnsMock.mockReset()
    setBurnConfigMock.mockReset()
    notifyBurnReadToSenderMock.mockReset()
    notifyBurnReadToSenderMock.mockResolvedValue(true)
    burnMessageMock.mockReset()
    deleteMsgMock.mockReset()
    purgeLocalDeadlineMock.mockReset()
    purgeLocalDeadlineMock.mockResolvedValue(undefined)
    sendReadReceiptByEventIdMock.mockReset()
    sendReadReceiptByEventIdMock.mockResolvedValue(undefined)
    sendBurnReadReceiptMock.mockReset()
    sendBurnReadReceiptMock.mockResolvedValue(undefined)
    for (const key of Object.keys(chatMessages)) delete chatMessages[key]
    isSendReadReceiptsEnabledMock.mockReset()
    isSendReadReceiptsEnabledMock.mockReturnValue(true)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('burnNow', () => {
    it('调用服务层立即焚毁并走 manual 清理管线', async () => {
      burnMessageMock.mockResolvedValue(true)
      const { burnNow } = useBurnAfterRead()
      const result = await burnNow('!room:test', '$event1')
      expect(result).toBe(true)
      expect(burnMessageMock).toHaveBeenCalledWith('$event1', false)
      // 无用户上下文时直接本地删除内存消息，不抛错
      expect(purgeLocalDeadlineMock).not.toHaveBeenCalled()
    })

    it('服务层返回成功时带用户上下文走 manual 清理', async () => {
      userStoreMock.userInfo = { uid: '@me:test' }
      burnMessageMock.mockResolvedValue(true)
      const { burnNow } = useBurnAfterRead()
      const result = await burnNow('!room:test', '$event2')
      expect(result).toBe(true)
      expect(burnMessageMock).toHaveBeenCalledWith('$event2', false)
      expect(purgeLocalDeadlineMock).toHaveBeenCalledWith('@me:test', '$event2', '!room:test', [], undefined, 'manual')
      userStoreMock.userInfo = undefined
    })

    it('服务层失败返回 false 且不触发清理', async () => {
      burnMessageMock.mockResolvedValue(false)
      const { burnNow } = useBurnAfterRead()
      const result = await burnNow('!room:test', '$event3')
      expect(result).toBe(false)
      expect(purgeLocalDeadlineMock).not.toHaveBeenCalled()
    })

    it('缺少房间或事件 ID 直接返回 false，不调用服务层', async () => {
      const { burnNow } = useBurnAfterRead()
      expect(await burnNow('', '$event4')).toBe(false)
      expect(await burnNow('!room:test', '')).toBe(false)
      expect(burnMessageMock).not.toHaveBeenCalled()
    })
  })

  describe('isRoomBurnEnabled', () => {
    it('roomId 为空且无 currentSessionRoomId 时返回 false', () => {
      const { isRoomBurnEnabled } = useBurnAfterRead()
      expect(isRoomBurnEnabled()).toBe(false)
    })

    it('缓存未命中时默认返回 false', () => {
      const { isRoomBurnEnabled } = useBurnAfterRead()
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('使用 currentSessionRoomId 作为默认 roomId', () => {
      globalStoreMock.currentSessionRoomId = 'session-room'
      const { isRoomBurnEnabled } = useBurnAfterRead()
      expect(isRoomBurnEnabled()).toBe(false)
    })

    it('显式传入 roomId 优先于 currentSessionRoomId', () => {
      globalStoreMock.currentSessionRoomId = 'session-room'
      const { isRoomBurnEnabled, refreshBurnSettings } = useBurnAfterRead()
      // 先为 room-explicit 启用，不应影响 session-room
      return refreshBurnSettings('room-explicit').then(() => {
        // room-explicit 缓存中是 false（取决于 mock），先测试默认 false
        expect(isRoomBurnEnabled('room-explicit')).toBe(false)
      })
    })
  })

  describe('getRoomBurnDuration', () => {
    it('roomId 为空时返回 0', () => {
      const { getRoomBurnDuration } = useBurnAfterRead()
      expect(getRoomBurnDuration()).toBe(0)
    })

    it('缓存未命中时默认返回 0', () => {
      const { getRoomBurnDuration } = useBurnAfterRead()
      expect(getRoomBurnDuration('room-1')).toBe(0)
    })

    it('使用 currentSessionRoomId 作为默认 roomId', () => {
      globalStoreMock.currentSessionRoomId = 'session-room'
      const { getRoomBurnDuration } = useBurnAfterRead()
      expect(getRoomBurnDuration()).toBe(0)
    })
  })

  describe('singleton cache (Fix 1)', () => {
    it('多个 useBurnAfterRead() 实例共享同一份缓存', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      // 实例 A：开启 burn
      const instanceA = useBurnAfterRead()
      await instanceA.enableBurn('room-shared', 60000)

      // 实例 B：应能读到 A 写入的状态
      const instanceB = useBurnAfterRead()
      expect(instanceB.isRoomBurnEnabled('room-shared')).toBe(true)
      expect(instanceB.getRoomBurnDuration('room-shared')).toBe(60)
    })

    it('refreshBurnSettings 写入的缓存对其他实例可见', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 30000 })
      const instanceA = useBurnAfterRead()
      await instanceA.refreshBurnSettings('room-refresh')

      const instanceB = useBurnAfterRead()
      expect(instanceB.isRoomBurnEnabled('room-refresh')).toBe(true)
      expect(instanceB.getRoomBurnDuration('room-refresh')).toBe(30)
    })
  })

  describe('refreshBurnSettings', () => {
    it('roomId 为空时直接返回，不调用服务', async () => {
      const { refreshBurnSettings } = useBurnAfterRead()
      await refreshBurnSettings()
      expect(getBurnSettingsMock).not.toHaveBeenCalled()
    })

    it('服务返回设置时更新 enabled 缓存和 duration 缓存', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { refreshBurnSettings, isRoomBurnEnabled, getRoomBurnDuration } = useBurnAfterRead()
      await refreshBurnSettings('room-1')
      expect(getBurnSettingsMock).toHaveBeenCalledWith('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(true)
      // Fix 2: burnAfterMs 60000ms 转为 60 秒存储
      expect(getRoomBurnDuration('room-1')).toBe(60)
    })

    it('服务返回 null 时不更新缓存', async () => {
      getBurnSettingsMock.mockResolvedValue(null)
      const { refreshBurnSettings, isRoomBurnEnabled, getRoomBurnDuration } = useBurnAfterRead()
      await refreshBurnSettings('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(false)
      expect(getRoomBurnDuration('room-1')).toBe(0)
    })

    it('服务抛错时不更新缓存也不抛出', async () => {
      getBurnSettingsMock.mockRejectedValue(new Error('network error'))
      const { refreshBurnSettings, isRoomBurnEnabled } = useBurnAfterRead()
      await expect(refreshBurnSettings('room-1')).resolves.toBeUndefined()
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('使用 currentSessionRoomId 作为默认 roomId', async () => {
      globalStoreMock.currentSessionRoomId = 'session-room'
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 30000 })
      const { refreshBurnSettings } = useBurnAfterRead()
      await refreshBurnSettings()
      expect(getBurnSettingsMock).toHaveBeenCalledWith('session-room')
    })
  })

  describe('enableBurn', () => {
    it('roomId 为空时直接返回', async () => {
      const { enableBurn } = useBurnAfterRead()
      await enableBurn()
      expect(enableBurnMock).not.toHaveBeenCalled()
    })

    it('服务返回非空结果时更新缓存为 true', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { enableBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await enableBurn('room-1', 60000)
      expect(enableBurnMock).toHaveBeenCalledWith('room-1', 60000)
      expect(isRoomBurnEnabled('room-1')).toBe(true)
    })

    it('Fix 3: 同时更新时长缓存（毫秒转秒）', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { enableBurn, getRoomBurnDuration } = useBurnAfterRead()
      await enableBurn('room-1', 60000)
      expect(getRoomBurnDuration('room-1')).toBe(60)
    })

    it('Fix 3: 未传 burnAfterMs 时用服务返回值更新时长缓存', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 30000 })
      const { enableBurn, getRoomBurnDuration } = useBurnAfterRead()
      await enableBurn('room-1')
      expect(getRoomBurnDuration('room-1')).toBe(30)
    })

    it('K-38: 传入 30000ms 时缓存真实 30 秒，不再被归一成 60 秒', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 30000 })
      const { enableBurn, getRoomBurnDuration } = useBurnAfterRead()
      await enableBurn('room-1', 30000)
      expect(getRoomBurnDuration('room-1')).toBe(30)
    })

    it('K-38: 服务端返回的生效时长优先于传入值', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 30000 })
      const { enableBurn, getRoomBurnDuration } = useBurnAfterRead()
      await enableBurn('room-1', 60000)
      expect(getRoomBurnDuration('room-1')).toBe(30)
    })

    it('K-38: 服务端未回传有效时长时回落到传入值', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 0 })
      const { enableBurn, getRoomBurnDuration } = useBurnAfterRead()
      await enableBurn('room-1', 30000)
      expect(getRoomBurnDuration('room-1')).toBe(30)
    })

    it('服务返回 null 时不更新缓存', async () => {
      enableBurnMock.mockResolvedValue(null)
      const { enableBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await enableBurn('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('服务抛错时不更新缓存也不抛出', async () => {
      enableBurnMock.mockRejectedValue(new Error('server error'))
      const { enableBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await expect(enableBurn('room-1')).resolves.toBe(false)
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('throwOnError 为 true 时把原始错误透出给调用方', async () => {
      const failure = Object.assign(new Error('burn_after_read_requires_mutual_friend'), {
        errcode: 'burn_after_read_requires_mutual_friend'
      })
      enableBurnMock.mockRejectedValueOnce(failure)
      const { enableBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await expect(enableBurn('room-1', 60000, true)).rejects.toBe(failure)
      expect(enableBurnMock).toHaveBeenCalledWith('room-1', 60000, true)
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })
  })

  describe('disableBurn', () => {
    it('roomId 为空时直接返回', async () => {
      const { disableBurn } = useBurnAfterRead()
      await disableBurn()
      expect(disableBurnMock).not.toHaveBeenCalled()
    })

    it('服务返回非空结果时更新缓存为 false', async () => {
      disableBurnMock.mockResolvedValue({ enabled: false, burnAfterMs: 0 })
      // 先启用，再禁用，验证缓存切换
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { enableBurn, disableBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await enableBurn('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(true)

      await disableBurn('room-1')
      expect(disableBurnMock).toHaveBeenCalledWith('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('服务返回 null 时不更新缓存', async () => {
      // 先启用
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { enableBurn, disableBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await enableBurn('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(true)

      // disable 返回 null，缓存应保持 true
      disableBurnMock.mockResolvedValue(null)
      await disableBurn('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(true)
    })

    it('服务抛错时不更新缓存也不抛出', async () => {
      disableBurnMock.mockRejectedValue(new Error('server error'))
      const { disableBurn } = useBurnAfterRead()
      await expect(disableBurn('room-1')).resolves.toBe(false)
    })

    it('throwOnError 为 true 时把原始错误透出给调用方', async () => {
      const failure = new Error('forbidden')
      disableBurnMock.mockRejectedValueOnce(failure)
      const { disableBurn } = useBurnAfterRead()
      await expect(disableBurn('room-1', true)).rejects.toBe(failure)
      expect(disableBurnMock).toHaveBeenCalledWith('room-1', true)
    })
  })

  describe('toggleRoomBurn', () => {
    it('roomId 为空时直接返回', async () => {
      const { toggleRoomBurn } = useBurnAfterRead()
      await toggleRoomBurn()
      expect(enableBurnMock).not.toHaveBeenCalled()
      expect(disableBurnMock).not.toHaveBeenCalled()
    })

    it('当前未启用时调用 enableBurn 并更新缓存', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { toggleRoomBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await toggleRoomBurn('room-1')
      expect(enableBurnMock).toHaveBeenCalledWith('room-1')
      expect(disableBurnMock).not.toHaveBeenCalled()
      expect(isRoomBurnEnabled('room-1')).toBe(true)
    })

    it('当前已启用时调用 disableBurn 并更新缓存', async () => {
      // 先启用
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { enableBurn, toggleRoomBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await enableBurn('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(true)

      disableBurnMock.mockResolvedValue({ enabled: false, burnAfterMs: 0 })
      await toggleRoomBurn('room-1')
      expect(disableBurnMock).toHaveBeenCalledWith('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('enableBurn 返回 null 时不更新缓存（避免乐观更新导致状态不一致）', async () => {
      enableBurnMock.mockResolvedValue(null)
      const { toggleRoomBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await toggleRoomBurn('room-1')
      expect(enableBurnMock).toHaveBeenCalledWith('room-1')
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('服务抛错时保持原有状态不抛出', async () => {
      enableBurnMock.mockRejectedValue(new Error('server error'))
      const { toggleRoomBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await expect(toggleRoomBurn('room-1')).resolves.toBe(false)
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })

    it('throwOnError 为 true 时把原始错误透出给调用方', async () => {
      const failure = Object.assign(new Error('burn_after_read_requires_private_room'), {
        errcode: 'burn_after_read_requires_private_room'
      })
      enableBurnMock.mockRejectedValueOnce(failure)
      const { toggleRoomBurn, isRoomBurnEnabled } = useBurnAfterRead()
      await expect(toggleRoomBurn('room-1', true)).rejects.toBe(failure)
      expect(enableBurnMock).toHaveBeenCalledWith('room-1', undefined, true)
      expect(isRoomBurnEnabled('room-1')).toBe(false)
    })
  })

  describe('markMessageRead', () => {
    it('roomId 为空时返回 false', async () => {
      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-1')
      expect(result).toBe(false)
      expect(markBurnReadMock).not.toHaveBeenCalled()
    })

    it('房间未启用阅后即焚时跳过 markBurnRead（避免服务端 400）', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: false, burnAfterMs: 0 })
      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-1', 'room-1')
      expect(getBurnSettingsMock).toHaveBeenCalledWith('room-1')
      expect(markBurnReadMock).not.toHaveBeenCalled()
      expect(result).toBe(false)
    })

    it('房间开关查询失败时跳过 markBurnRead', async () => {
      getBurnSettingsMock.mockRejectedValue(new Error('not found'))
      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-1', 'room-1')
      expect(markBurnReadMock).not.toHaveBeenCalled()
      expect(result).toBe(false)
    })

    it('房间已启用时调用 markBurnRead 服务并返回 true', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-1', 'room-1')
      expect(markBurnReadMock).toHaveBeenCalledWith('room-1', 'msg-1')
      expect(result).toBe(true)
    })

    it('开关缓存命中后不再重复查询房间设置', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      const { markMessageRead } = useBurnAfterRead()
      await markMessageRead('msg-1', 'room-1')
      await markMessageRead('msg-2', 'room-1')
      expect(getBurnSettingsMock).toHaveBeenCalledTimes(1)
    })

    it('服务返回 false 时返回 false', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: false, deleteAt: 0 })
      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-1', 'room-1')
      expect(result).toBe(false)
    })

    it('使用 currentSessionRoomId 作为默认 roomId', async () => {
      globalStoreMock.currentSessionRoomId = 'session-room'
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      const { markMessageRead } = useBurnAfterRead()
      await markMessageRead('msg-1')
      expect(markBurnReadMock).toHaveBeenCalledWith('session-room', 'msg-1')
    })

    it('服务抛错时返回 false 不抛出', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockRejectedValue(new Error('server error'))
      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-1', 'room-1')
      expect(result).toBe(false)
    })

    it('markBurnRead 成功后补发 m.read 回执，把阅读信号带给发送端', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      const { markMessageRead } = useBurnAfterRead()

      const result = await markMessageRead('msg-1', 'room-1')

      expect(result).toBe(true)
      expect(sendReadReceiptByEventIdMock).toHaveBeenCalledWith('room-1', 'msg-1')
    })

    it('markBurnRead 返回 false 时不补发已读回执', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: false, deleteAt: 0 })
      const { markMessageRead } = useBurnAfterRead()

      await markMessageRead('msg-1', 'room-1')

      expect(sendReadReceiptByEventIdMock).not.toHaveBeenCalled()
    })

    it('补发回执失败不影响 markMessageRead 的返回值', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      sendReadReceiptByEventIdMock.mockRejectedValue(new Error('receipt failed'))
      const { markMessageRead } = useBurnAfterRead()

      await expect(markMessageRead('msg-1', 'room-1')).resolves.toBe(true)
    })

    it('已读回执开启时不发 to-device 定向信号（避免双通道重复）', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      isSendReadReceiptsEnabledMock.mockReturnValue(true)
      const { markMessageRead } = useBurnAfterRead()

      await markMessageRead('msg-1', 'room-1')

      expect(sendReadReceiptByEventIdMock).toHaveBeenCalledWith('room-1', 'msg-1')
      expect(notifyBurnReadToSenderMock).not.toHaveBeenCalled()
    })

    it('已读回执关闭时改发 to-device 定向信号，不泄露房间级 m.read', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      isSendReadReceiptsEnabledMock.mockReturnValue(false)
      const { markMessageRead } = useBurnAfterRead()

      const result = await markMessageRead('msg-1', 'room-1')

      expect(result).toBe(true)
      expect(notifyBurnReadToSenderMock).toHaveBeenCalledWith('room-1', 'msg-1')
      expect(sendReadReceiptByEventIdMock).not.toHaveBeenCalled()
    })

    it('已读回执关闭且 to-device 信号发送失败不影响返回值', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      isSendReadReceiptsEnabledMock.mockReturnValue(false)
      notifyBurnReadToSenderMock.mockRejectedValue(new Error('to-device failed'))
      const { markMessageRead } = useBurnAfterRead()

      await expect(markMessageRead('msg-1', 'room-1')).resolves.toBe(true)
    })

    it('markBurnRead 返回 false 时不发 to-device 定向信号', async () => {
      getBurnSettingsMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      markBurnReadMock.mockResolvedValue({ success: false, deleteAt: 0 })
      isSendReadReceiptsEnabledMock.mockReturnValue(false)
      const { markMessageRead } = useBurnAfterRead()

      await markMessageRead('msg-1', 'room-1')

      expect(notifyBurnReadToSenderMock).not.toHaveBeenCalled()
    })

    it('焚毁消息在房间开关缓存为空且登记失败时仍强制发回执并返回 true（F13-1）', async () => {
      chatMessages['msg-burn'] = { message: { burnAfterRead: true, burnRemainingSeconds: 60, body: 'secret' } }
      // 房间开关缓存为空：普通路径会先查询设置再决定，焚毁路径不得被此门禁拦下。
      getBurnSettingsMock.mockResolvedValue({ enabled: false, burnAfterMs: 0 })
      markBurnReadMock.mockRejectedValue(new Error('Burn not enabled for this room'))

      const { markMessageRead } = useBurnAfterRead()
      const result = await markMessageRead('msg-burn', 'room-fed')

      expect(result).toBe(true)
      expect(sendBurnReadReceiptMock).toHaveBeenCalledTimes(1)
      expect(sendBurnReadReceiptMock).toHaveBeenCalledWith('room-fed', 'msg-burn')
      // 焚毁路径不再依赖房间开关缓存决定是否发回执
      expect(getBurnSettingsMock).not.toHaveBeenCalled()
    })

    it('焚毁消息登记时忽略本地隐私开关（回执是发送端删除的唯一信号）', async () => {
      chatMessages['msg-burn-2'] = { message: { burnAfterRead: true, burnRemainingSeconds: 30, body: 'secret' } }
      markBurnReadMock.mockResolvedValue({ success: false, deleteAt: 0 })
      isSendReadReceiptsEnabledMock.mockReturnValue(false)

      const { markMessageRead } = useBurnAfterRead()
      await markMessageRead('msg-burn-2', 'room-fed')

      expect(sendBurnReadReceiptMock).toHaveBeenCalledWith('room-fed', 'msg-burn-2')
      expect(sendReadReceiptByEventIdMock).not.toHaveBeenCalled()
    })

    it('焚毁强制回执发送失败不影响 markMessageRead 返回值，并改发 to-device 兜底', async () => {
      chatMessages['msg-burn-3'] = { message: { burnAfterRead: true, burnRemainingSeconds: 30, body: 'secret' } }
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      sendBurnReadReceiptMock.mockRejectedValue(new Error('receipt failed'))

      const { markMessageRead } = useBurnAfterRead()

      await expect(markMessageRead('msg-burn-3', 'room-fed')).resolves.toBe(true)
      expect(notifyBurnReadToSenderMock).toHaveBeenCalledWith('room-fed', 'msg-burn-3')
    })

    it('焚毁强制回执发送成功时不发 to-device 定向信号（避免双通道重复）', async () => {
      chatMessages['msg-burn-4'] = { message: { burnAfterRead: true, burnRemainingSeconds: 30, body: 'secret' } }
      markBurnReadMock.mockResolvedValue({ success: true, deleteAt: 0 })
      sendBurnReadReceiptMock.mockResolvedValue('msg-burn-4')

      const { markMessageRead } = useBurnAfterRead()
      await markMessageRead('msg-burn-4', 'room-fed')

      expect(sendBurnReadReceiptMock).toHaveBeenCalledWith('room-fed', 'msg-burn-4')
      expect(notifyBurnReadToSenderMock).not.toHaveBeenCalled()
    })
  })

  describe('getBurnStats', () => {
    it('空缓存时返回零值统计', async () => {
      getBurnStatsMock.mockResolvedValue({
        totalBurned: 0,
        totalPending: 0,
        roomsWithBurnEnabled: 0
      })
      const { getBurnStats } = useBurnAfterRead()
      const stats = await getBurnStats()
      expect(stats).toEqual({
        totalBurned: 0,
        totalPending: 0,
        roomsWithBurnEnabled: 0
      })
    })

    it('根据缓存统计启用的房间数', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      getBurnStatsMock.mockResolvedValue({
        totalBurned: 0,
        totalPending: 0,
        roomsWithBurnEnabled: 3
      })
      const { enableBurn, getBurnStats } = useBurnAfterRead()
      await enableBurn('room-1')
      await enableBurn('room-2')
      await enableBurn('room-3')

      const stats = await getBurnStats()
      expect(getBurnStatsMock).toHaveBeenCalledTimes(1)
      expect(stats.roomsWithBurnEnabled).toBe(3)
      expect(stats.totalBurned).toBe(0)
      expect(stats.totalPending).toBe(0)
    })

    it('混合启用/禁用状态的统计正确', async () => {
      enableBurnMock.mockResolvedValue({ enabled: true, burnAfterMs: 60000 })
      disableBurnMock.mockResolvedValue({ enabled: false, burnAfterMs: 0 })
      // 服务返回混合状态：启用 2 个
      getBurnStatsMock.mockResolvedValue({
        totalBurned: 0,
        totalPending: 0,
        roomsWithBurnEnabled: 2
      })
      const { enableBurn, disableBurn, getBurnStats } = useBurnAfterRead()
      await enableBurn('room-1')
      await enableBurn('room-2')
      await disableBurn('room-2')
      await enableBurn('room-3')

      const stats = await getBurnStats()
      // 服务层返回值原样透传
      expect(stats.roomsWithBurnEnabled).toBe(2)
    })
  })
})
