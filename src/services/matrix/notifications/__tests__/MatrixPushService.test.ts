import type { IPusher } from 'matrix-js-sdk'
import { PushRuleActionName } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MatrixRequestDeduper } from '../../MatrixRequestDeduper'
import { matrixPushService } from '../MatrixPushService'

describe('MatrixPushService', () => {
  let mockPushManager: {
    getPushers: ReturnType<typeof vi.fn>
    setPusher: ReturnType<typeof vi.fn>
    removePusher: ReturnType<typeof vi.fn>
    getPushRules: ReturnType<typeof vi.fn>
    setPushRuleEnabled: ReturnType<typeof vi.fn>
    setPushRuleActions: ReturnType<typeof vi.fn>
    createPushRule: ReturnType<typeof vi.fn>
    deletePushRule: ReturnType<typeof vi.fn>
    muteRoom: ReturnType<typeof vi.fn>
    unmuteRoom: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    vi.clearAllMocks()
    // FT-132: 清理 MatrixRequestDeduper 静态缓存，避免测试间状态泄漏
    MatrixRequestDeduper.clear()
    mockPushManager = {
      getPushers: vi.fn().mockResolvedValue([]),
      setPusher: vi.fn().mockResolvedValue(undefined),
      removePusher: vi.fn().mockResolvedValue(undefined),
      getPushRules: vi.fn().mockResolvedValue({
        global: { room: [{ rule_id: '!room:server', enabled: true }] }
      }),
      setPushRuleEnabled: vi.fn().mockResolvedValue(undefined),
      setPushRuleActions: vi.fn().mockResolvedValue(undefined),
      createPushRule: vi.fn().mockResolvedValue(undefined),
      deletePushRule: vi.fn().mockResolvedValue(undefined),
      muteRoom: vi.fn().mockResolvedValue(undefined),
      unmuteRoom: vi.fn().mockResolvedValue(undefined)
    }
    // 故意不提供 http.authedRequest —— 服务已改为直接调用 getPushManager()，不再依赖 HTTP 兜底
    // getPushRules 由 PushManager 提供（client.getPushManager().getPushRules()），不放在 client 上
    vi.spyOn(matrixPushService as any, 'getClient').mockReturnValue({
      getPushManager: () => mockPushManager,
      getDeviceId: () => 'TEST_DEVICE_ID'
    })
  })

  describe('getPushers', () => {
    it('should get pushers list', async () => {
      mockPushManager.getPushers.mockResolvedValue([{ pushkey: 'pk1', app_id: 'app' }])
      const result = await matrixPushService.getPushers()
      expect(result).toHaveLength(1)
      expect(mockPushManager.getPushers).toHaveBeenCalledTimes(1)
    })

    it('should return empty array when no pushers', async () => {
      const result = await matrixPushService.getPushers()
      expect(result).toEqual([])
    })

    // FT-132: 并发调用去重，两次 getPushers 只调用一次 getPushManager().getPushers
    it('并发调用去重：两次 getPushers 只调用一次 (FT-132)', async () => {
      mockPushManager.getPushers.mockResolvedValue([{ pushkey: 'pk1', app_id: 'app' }])
      const [r1, r2] = await Promise.all([matrixPushService.getPushers(), matrixPushService.getPushers()])
      expect(r1).toEqual(r2)
      expect(mockPushManager.getPushers).toHaveBeenCalledTimes(1)
    })

    it('should throw on error', async () => {
      mockPushManager.getPushers.mockRejectedValue(new Error('HTTP 500'))
      await expect(matrixPushService.getPushers()).rejects.toThrow('HTTP 500')
    })
  })

  describe('getPushRules', () => {
    it('should get push rules', async () => {
      const result = await matrixPushService.getPushRules()
      expect(result.global.room).toHaveLength(1)
    })
  })

  describe('unregisterPusher', () => {
    it('should unregister pusher via PushManager', async () => {
      await matrixPushService.unregisterPusher('pk1', 'app')
      expect(mockPushManager.removePusher).toHaveBeenCalledWith('pk1', 'app', 'TEST_DEVICE_ID')
    })
  })

  describe('registerPusher', () => {
    it('should register pusher with device_id and profile_tag', async () => {
      await matrixPushService.registerPusher({
        pushkey: 'pk1',
        kind: 'http',
        app_id: 'app',
        app_display_name: 'App',
        device_display_name: 'Dev',
        lang: 'en',
        data: { url: 'https://push.example.com' },
        profile_tag: 'web'
      } as IPusher)
      expect(mockPushManager.setPusher).toHaveBeenCalledWith({
        pushkey: 'pk1',
        kind: 'http',
        app_id: 'app',
        app_display_name: 'App',
        device_display_name: 'Dev',
        lang: 'en',
        data: { url: 'https://push.example.com' },
        device_id: 'TEST_DEVICE_ID',
        profile_tag: 'web'
      })
    })
  })

  describe('muteRoom / unmuteRoom', () => {
    it('should mute room', async () => {
      await matrixPushService.muteRoom('!room:server')
      expect(mockPushManager.muteRoom).toHaveBeenCalledWith('!room:server')
    })

    it('should unmute room', async () => {
      await matrixPushService.unmuteRoom('!room:server')
      expect(mockPushManager.unmuteRoom).toHaveBeenCalledWith('!room:server')
    })
  })

  describe('isRoomMuted', () => {
    it('should return true for muted room', async () => {
      const result = await matrixPushService.isRoomMuted('!room:server')
      expect(result).toBe(true)
    })

    it('should return false for unmuted room', async () => {
      const result = await matrixPushService.isRoomMuted('!other:server')
      expect(result).toBe(false)
    })

    // FT-124: getPushRules 失败时应抛出错误，不能静默返回 false（掩盖鉴权失败/网络错误）
    it('getPushRules 失败时抛出错误而非静默返回 false (FT-124)', async () => {
      mockPushManager.getPushRules.mockRejectedValue(new Error('HTTP 401'))

      await expect(matrixPushService.isRoomMuted('!room:server')).rejects.toThrow('HTTP 401')
    })
  })

  describe('addPushRule / deletePushRule', () => {
    it('should add push rule', async () => {
      await matrixPushService.addPushRule('global', 'room', '!room:server', [PushRuleActionName.Notify])
      expect(mockPushManager.createPushRule).toHaveBeenCalledWith('global', 'room', '!room:server', {
        actions: [PushRuleActionName.Notify]
      })
    })

    it('should delete push rule', async () => {
      await matrixPushService.deletePushRule('global', 'room', '!room:server')
      expect(mockPushManager.deletePushRule).toHaveBeenCalledWith('global', 'room', '!room:server')
    })
  })

  describe('setPushRuleEnabled / setPushRuleActions', () => {
    it('should set push rule enabled', async () => {
      await matrixPushService.setPushRuleEnabled('global', 'room', '!room:server', false)
      expect(mockPushManager.setPushRuleEnabled).toHaveBeenCalledWith('global', 'room', '!room:server', false)
    })

    it('should set push rule actions', async () => {
      await matrixPushService.setPushRuleActions('global', 'room', '!room:server', [PushRuleActionName.DontNotify])
      expect(mockPushManager.setPushRuleActions).toHaveBeenCalledWith('global', 'room', '!room:server', [
        PushRuleActionName.DontNotify
      ])
    })
  })

  describe('默认通知规则读写（K-75）', () => {
    it('setRoomSoundEnabled 定位 underride 规则并保留 notify 等既有 actions', async () => {
      mockPushManager.getPushRules.mockResolvedValue({
        global: {
          underride: [
            {
              rule_id: '.m.rule.room_one_to_one',
              enabled: true,
              actions: ['notify', { set_tweak: 'sound', value: 'default' }, { set_tweak: 'highlight', value: false }]
            }
          ]
        }
      })

      await matrixPushService.setRoomSoundEnabled('.m.rule.room_one_to_one', false)

      expect(mockPushManager.setPushRuleActions).toHaveBeenCalledWith(
        'global',
        'underride',
        '.m.rule.room_one_to_one',
        ['notify', { set_tweak: 'highlight', value: false }, { set_tweak: 'sound', value: 'none' }]
      )
    })

    it('setRoomSoundEnabled 为缺少 sound tweak 的规则补齐 sound 设置', async () => {
      mockPushManager.getPushRules.mockResolvedValue({
        global: {
          underride: [
            {
              rule_id: '.m.rule.message',
              enabled: true,
              actions: ['notify', { set_tweak: 'highlight', value: false }]
            }
          ]
        }
      })

      await matrixPushService.setRoomSoundEnabled('.m.rule.message', true)

      expect(mockPushManager.setPushRuleActions).toHaveBeenCalledWith('global', 'underride', '.m.rule.message', [
        'notify',
        { set_tweak: 'highlight', value: false },
        { set_tweak: 'sound', value: 'default' }
      ])
    })

    it('setRoomRuleEnabled 定位 underride 规则而非新建 room 规则', async () => {
      mockPushManager.getPushRules.mockResolvedValue({
        global: {
          underride: [{ rule_id: '.m.rule.message', enabled: true, actions: ['notify'] }]
        }
      })

      await matrixPushService.setRoomRuleEnabled('.m.rule.message', false)

      expect(mockPushManager.setPushRuleEnabled).toHaveBeenCalledWith('global', 'underride', '.m.rule.message', false)
    })

    it('规则整体缺失时回落 underride 且保留默认 notify 动作', async () => {
      mockPushManager.getPushRules.mockResolvedValue({ global: {} })

      await matrixPushService.setRoomSoundEnabled('.m.rule.message', false)

      expect(mockPushManager.setPushRuleActions).toHaveBeenCalledWith('global', 'underride', '.m.rule.message', [
        'notify',
        { set_tweak: 'sound', value: 'none' }
      ])
    })
  })
})
