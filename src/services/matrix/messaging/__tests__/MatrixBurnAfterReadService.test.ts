import { error as logError } from '@tauri-apps/plugin-log'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

const mockManager = {
  enableBurn: vi.fn(),
  disableBurn: vi.fn(),
  getBurnSettings: vi.fn(),
  isBurnEnabled: vi.fn(),
  getPendingBurns: vi.fn(),
  getPendingBurnsPage: vi.fn(),
  markBurnRead: vi.fn(),
  cancelBurn: vi.fn(),
  setBurnConfig: vi.fn(),
  getBurnStats: vi.fn(),
  trackBurnMessage: vi.fn(),
  burnMessage: vi.fn()
}

import { matrixCryptoService } from '../../crypto/MatrixCryptoService'
import { matrixClientService } from '../../MatrixClientService'
import { MAX_PENDING_BURN_EVENTS, matrixBurnAfterReadService } from '../MatrixBurnAfterReadService'
import { makeBurnSettingsResponse, makeMarkBurnReadResponse } from './fixtures/burnSettings'

describe('MatrixBurnAfterReadService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue({
      getBurnAfterReadManager: () => mockManager
    } as never)
    mockManager.enableBurn.mockResolvedValue({ enabled: true, burn_after_ms: 60000, scope: 'room' })
    mockManager.disableBurn.mockResolvedValue({ enabled: false, burn_after_ms: 60000 })
    mockManager.getBurnSettings.mockResolvedValue({ enabled: true, burn_after_ms: 60000, scope: 'room' })
    mockManager.isBurnEnabled.mockResolvedValue(true)
    mockManager.getPendingBurns.mockResolvedValue([])
    mockManager.getPendingBurnsPage.mockResolvedValue({ items: [], total: 0, limit: 200, next_batch: null })
    mockManager.markBurnRead.mockResolvedValue({
      success: true,
      delete_ts: Date.now() + 60000,
      will_delete_at: Date.now() + 60000
    })
    mockManager.cancelBurn.mockResolvedValue({ success: true })
    mockManager.setBurnConfig.mockResolvedValue({ default_burn_ms: 60000 })
    mockManager.getBurnStats.mockResolvedValue({ total_burned: 0, total_pending: 0, rooms_with_burn_enabled: 0 })
    mockManager.trackBurnMessage.mockResolvedValue({
      event_id: '$test_event',
      ttl_ms: 60000,
      tracked: true
    })
    mockManager.burnMessage.mockResolvedValue(undefined)
  })

  describe('enableBurn', () => {
    it('should call SDK enableBurn and return settings', async () => {
      const result = await matrixBurnAfterReadService.enableBurn('!room:test', 60000)
      expect(mockManager.enableBurn).toHaveBeenCalledWith('!room:test', 60000)
      expect(result).toEqual({ enabled: true, burnAfterMs: 60000, scope: 'room' })
    })

    it('should return null on error when throwOnError is false', async () => {
      mockManager.enableBurn.mockRejectedValueOnce(new Error('Network error'))
      const result = await matrixBurnAfterReadService.enableBurn('!room:test')
      expect(result).toBeNull()
    })

    it('should throw on error when throwOnError is true', async () => {
      mockManager.enableBurn.mockRejectedValueOnce(new Error('Network error'))
      await expect(matrixBurnAfterReadService.enableBurn('!room:test', undefined, true)).rejects.toThrow()
    })
  })

  describe('disableBurn', () => {
    it('should call SDK disableBurn', async () => {
      const result = await matrixBurnAfterReadService.disableBurn('!room:test')
      expect(mockManager.disableBurn).toHaveBeenCalledWith('!room:test')
      expect(result?.enabled).toBe(false)
    })
  })

  describe('getBurnSettings', () => {
    it('should call SDK getBurnSettings', async () => {
      const result = await matrixBurnAfterReadService.getBurnSettings('!room:test')
      expect(mockManager.getBurnSettings).toHaveBeenCalledWith('!room:test')
      expect(result?.enabled).toBe(true)
      // 房间级开关必须透传 scope：UI 据此决定文案（房间级 = 对全体生效）
      expect(result?.scope).toBe('room')
    })

    it('forceRefresh 时显式绕过 SDK 缓存（别人关掉后本端才能看到）', async () => {
      await matrixBurnAfterReadService.getBurnSettings('!room:test', false, { forceRefresh: true })
      expect(mockManager.getBurnSettings).toHaveBeenCalledWith('!room:test', { forceRefresh: true })
    })

    it('后端未返回 scope 时兜底为 per_user', async () => {
      mockManager.getBurnSettings.mockResolvedValueOnce(makeBurnSettingsResponse())
      const result = await matrixBurnAfterReadService.getBurnSettings('!room:test')
      expect(result?.scope).toBe('per_user')
    })
  })

  describe('isBurnEnabled', () => {
    it('should return true when burn is enabled', async () => {
      const result = await matrixBurnAfterReadService.isBurnEnabled('!room:test')
      expect(result).toBe(true)
    })

    it('should return false on error when throwOnError is false (default)', async () => {
      mockManager.isBurnEnabled.mockRejectedValueOnce(new Error('Server error'))
      const result = await matrixBurnAfterReadService.isBurnEnabled('!room:test')
      expect(result).toBe(false)
    })

    // FT-131-A: 安全特性 isBurnEnabled 不能静默吞错，必须记录日志以便排查
    it('FT-131-A: 失败时记录 error 日志（不再静默吞错）', async () => {
      vi.mocked(logError).mockClear()
      mockManager.isBurnEnabled.mockRejectedValueOnce(new Error('Server error'))
      await matrixBurnAfterReadService.isBurnEnabled('!room:test')
      expect(logError).toHaveBeenCalled()
      expect(vi.mocked(logError).mock.calls[0][0]).toContain('isBurnEnabled')
    })

    // FT-131-A: 与其他方法一致，支持 throwOnError 选项让调用方可控地传播错误
    it('FT-131-A: throwOnError=true 时向上抛出错误', async () => {
      mockManager.isBurnEnabled.mockRejectedValueOnce(new Error('Server error'))
      await expect(matrixBurnAfterReadService.isBurnEnabled('!room:test', true)).rejects.toThrow('Server error')
    })
  })

  describe('markBurnRead', () => {
    it('should call SDK markBurnRead and use delete_ts', async () => {
      const result = await matrixBurnAfterReadService.markBurnRead('!room:test', '$event1')
      expect(mockManager.markBurnRead).toHaveBeenCalledWith('!room:test', '$event1')
      expect(result.success).toBe(true)
      expect(result.deleteAt).toBeGreaterThan(0)
    })

    it('delete_ts 是权威字段：与 will_delete_at 不同值时取 delete_ts', async () => {
      mockManager.markBurnRead.mockResolvedValueOnce(makeMarkBurnReadResponse({ delete_ts: 111, will_delete_at: 999 }))
      const result = await matrixBurnAfterReadService.markBurnRead('!room:test', '$event1')
      expect(result.deleteAt).toBe(111)
    })

    // S18: 旧后端缺字段时 SDK 会归一化为 success=true，不能据此判定焚毁成功
    it('S18: success 但缺少 delete_ts 时按失败处理', async () => {
      mockManager.markBurnRead.mockResolvedValueOnce(
        makeMarkBurnReadResponse({ delete_ts: undefined, will_delete_at: undefined })
      )

      const result = await matrixBurnAfterReadService.markBurnRead('!room:test', '$event1')

      expect(result).toEqual({ success: false, deleteAt: 0 })
    })
  })

  describe('trackBurn', () => {
    it('直接调用 SDK trackBurnMessage，并把媒体字段映射成 snake_case', async () => {
      const result = await matrixBurnAfterReadService.trackBurn('!room:test', {
        eventId: '$event1',
        ttlMs: 60000,
        media: [{ url: 'mxc://hs/a', thumbnailUrl: 'mxc://hs/a_thumb' }]
      })

      expect(mockManager.trackBurnMessage).toHaveBeenCalledWith('!room:test', {
        event_id: '$event1',
        ttl_ms: 60000,
        media: [{ url: 'mxc://hs/a', thumbnail_url: 'mxc://hs/a_thumb' }]
      })
      expect(result).toBe(true)
    })

    it('无媒体时省略 media 字段', async () => {
      await matrixBurnAfterReadService.trackBurn('!room:test', { eventId: '$event1', ttlMs: 60000 })
      expect(mockManager.trackBurnMessage).toHaveBeenCalledWith('!room:test', {
        event_id: '$event1',
        ttl_ms: 60000
      })
    })

    it('登记失败返回 false 且不抛出（不阻断发送）', async () => {
      mockManager.trackBurnMessage.mockRejectedValueOnce(new Error('network'))
      const result = await matrixBurnAfterReadService.trackBurn('!room:test', { eventId: '$event1', ttlMs: 60000 })
      expect(result).toBe(false)
    })
  })

  describe('cancelBurn', () => {
    it('should call SDK cancelBurn', async () => {
      const result = await matrixBurnAfterReadService.cancelBurn('!room:test', '$event1')
      expect(mockManager.cancelBurn).toHaveBeenCalledWith('!room:test', '$event1')
      expect(result).toBe(true)
    })
  })

  describe('getBurnStats', () => {
    it('should call SDK getBurnStats', async () => {
      const result = await matrixBurnAfterReadService.getBurnStats()
      expect(mockManager.getBurnStats).toHaveBeenCalled()
      expect(result).toEqual({ totalBurned: 0, totalPending: 0, roomsWithBurnEnabled: 0 })
    })
  })

  describe('burnMessage', () => {
    it('should call SDK burnMessage', async () => {
      const result = await matrixBurnAfterReadService.burnMessage('$event1')
      expect(mockManager.burnMessage).toHaveBeenCalledWith('$event1')
      expect(result).toBe(true)
    })
  })

  describe('setBurnConfig', () => {
    it('should call SDK setBurnConfig', async () => {
      const result = await matrixBurnAfterReadService.setBurnConfig(45000)
      expect(mockManager.setBurnConfig).toHaveBeenCalledWith(45000)
      expect(result).toBe(60000)
    })
  })

  describe('getPendingBurns', () => {
    // S13：翻页由 SDK 负责，服务层只消费全量结果并映射状态
    it('调用 SDK 全量接口并按状态映射可取消性', async () => {
      mockManager.getPendingBurns.mockResolvedValueOnce([
        {
          event_id: '$ev1',
          created_at: 1000,
          delete_ts: 61000,
          is_processed: false,
          is_dead_letter: false,
          state: 'pending'
        },
        {
          event_id: '$ev2',
          created_at: 2000,
          delete_ts: 62000,
          is_processed: true,
          is_dead_letter: false,
          state: 'redacted'
        }
      ])

      const result = await matrixBurnAfterReadService.getPendingBurns('!room:test')

      expect(mockManager.getPendingBurns).toHaveBeenCalledWith('!room:test')
      expect(mockManager.getPendingBurnsPage).not.toHaveBeenCalled()
      expect(result).toEqual([
        {
          eventId: '$ev1',
          createdAt: 1000,
          deleteAt: 61000,
          isProcessed: false,
          isDeadLetter: false,
          state: 'pending',
          cancellable: true
        },
        {
          eventId: '$ev2',
          createdAt: 2000,
          deleteAt: 62000,
          isProcessed: true,
          isDeadLetter: false,
          state: 'redacted',
          cancellable: false
        }
      ])
    })

    it('should return empty array on error', async () => {
      mockManager.getPendingBurns.mockRejectedValueOnce(new Error('error'))
      const result = await matrixBurnAfterReadService.getPendingBurns('!room:test')
      expect(result).toEqual([])
    })

    it('SDK 抛出的重复游标错误在 throwOnError=true 时向上传播', async () => {
      mockManager.getPendingBurns.mockRejectedValueOnce(new Error('repeated next_batch cursor'))

      await expect(matrixBurnAfterReadService.getPendingBurns('!room:test', true)).rejects.toThrow(/repeated/)
    })

    // S17 兜底：SDK 全量返回后仍有条目上限，避免异常数据集进入渲染层
    it('条目超过上限时抛错（throwOnError=true）', async () => {
      mockManager.getPendingBurns.mockResolvedValueOnce(
        Array.from({ length: MAX_PENDING_BURN_EVENTS + 1 }, (_, index) => ({
          event_id: `$ev${index}`,
          created_at: 0,
          delete_ts: 1000,
          is_processed: false,
          is_dead_letter: false,
          state: 'pending'
        }))
      )

      await expect(matrixBurnAfterReadService.getPendingBurns('!room:test', true)).rejects.toThrow(/最大条数/)
    })
  })

  describe('notifyBurnReadToSender', () => {
    const sendToDevice = vi.fn()
    const getSender = vi.fn(() => '@peer:hs')

    beforeEach(() => {
      sendToDevice.mockReset()
      sendToDevice.mockResolvedValue({ success: true })
      getSender.mockReset()
      getSender.mockReturnValue('@peer:hs')
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue({
        getRoom: vi.fn(() => ({ findEventById: vi.fn(() => ({ getSender })) })),
        getUserId: vi.fn(() => '@me:hs'),
        getToDeviceManager: () => ({ sendToDevice })
      } as never)
      vi.spyOn(matrixCryptoService, 'getDevices').mockResolvedValue([
        { deviceId: 'DEV_A', userId: '@peer:hs', isVerified: false, crossSigningVerified: false },
        { deviceId: 'DEV_B', userId: '@peer:hs', isVerified: false, crossSigningVerified: false }
      ])
    })

    it('按显式设备 ID 向原消息发送者的设备定向发送 com.tjg.burn_read', async () => {
      const result = await matrixBurnAfterReadService.notifyBurnReadToSender('!room:test', '$burn1')

      expect(matrixCryptoService.getDevices).toHaveBeenCalledWith('@peer:hs')
      expect(sendToDevice).toHaveBeenCalledWith('com.tjg.burn_read', {
        '@peer:hs': {
          DEV_A: { room_id: '!room:test', event_id: '$burn1', read_ts: expect.any(Number) },
          DEV_B: { room_id: '!room:test', event_id: '$burn1', read_ts: expect.any(Number) }
        }
      })
      expect(result).toBe(true)
    })

    it('发送者无可用设备时不发送通配符并返回 false', async () => {
      vi.spyOn(matrixCryptoService, 'getDevices').mockResolvedValue([])

      const result = await matrixBurnAfterReadService.notifyBurnReadToSender('!room:test', '$burn1')

      expect(sendToDevice).not.toHaveBeenCalled()
      expect(result).toBe(false)
    })

    it('目标事件不在本地时间线时返回 false 且不发请求', async () => {
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue({
        getRoom: vi.fn(() => ({ findEventById: vi.fn(() => undefined) })),
        getUserId: vi.fn(() => '@me:hs'),
        getToDeviceManager: () => ({ sendToDevice })
      } as never)

      const result = await matrixBurnAfterReadService.notifyBurnReadToSender('!room:test', '$missing')

      expect(sendToDevice).not.toHaveBeenCalled()
      expect(result).toBe(false)
    })

    it('目标事件由本人发送时跳过，不通知自己', async () => {
      getSender.mockReturnValue('@me:hs')

      const result = await matrixBurnAfterReadService.notifyBurnReadToSender('!room:test', '$burn1')

      expect(sendToDevice).not.toHaveBeenCalled()
      expect(result).toBe(false)
    })

    it('to-device 发送异常时返回 false', async () => {
      sendToDevice.mockRejectedValueOnce(new Error('network'))

      const result = await matrixBurnAfterReadService.notifyBurnReadToSender('!room:test', '$burn1')

      expect(result).toBe(false)
    })

    it('throwOnError 为 true 时抛出异常', async () => {
      sendToDevice.mockRejectedValueOnce(new Error('network'))

      await expect(matrixBurnAfterReadService.notifyBurnReadToSender('!room:test', '$burn1', true)).rejects.toThrow(
        'network'
      )
    })
  })
})
