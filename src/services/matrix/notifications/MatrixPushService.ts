import type {
  ICreatePushRuleRequest,
  IPushAckResponse,
  IPushDevice,
  IPusher,
  IPusherRequest,
  IPushRule,
  IPushRules,
  IRegisterPushDeviceRequest,
  ISendPushNotificationRequest,
  MatrixClient,
  PushRuleAction
} from '@/services/matrix/sdk'
import { createLogger } from '@/utils/Logger'
import { BaseMatrixService } from '../BaseMatrixService'
import { MatrixRequestDeduper } from '../MatrixRequestDeduper'
import { PushRuleActionName, PushRuleKind, TweakName } from '../sdkRuntimeConstants'
import { shouldNotifyForEventType } from './pushRules'

const logger = createLogger('MatrixPushService')

type PushRuleScope = 'global' | string

/** 推送规则条件：直接复用 SDK 中 `IPushRule` 的声明，避免另抄一份结构。 */
type PushRuleConditions = NonNullable<IPushRule['conditions']>

/** 注册 pusher 的扩展请求体：tjg 需显式控制 device_id，而 SDK 请求类型把它 Omit 掉了。 */
type PusherWithDeviceId = IPusher & { device_id?: string; profile_tag?: string }

class MatrixPushService extends BaseMatrixService {
  /**
   * 获取当前账号已注册的全部推送设备（pusher）。
   *
   * 高频读取，经 `MatrixRequestDeduper` 并发去重，避免重复 HTTP 请求。
   */
  async getPushers(): Promise<IPusher[]> {
    // FT-132: 高频读取请求并发去重，避免并发调用发送多次 HTTP 请求
    return MatrixRequestDeduper.dedupe('pushers:list', async () => {
      const client = this.getClient()
      try {
        // SDK 的 PushManager.getPushers 返回 lib/push 的 IPusher（data 可选），与对外
        // 顶层 IPusher 类型在 data/kind/device_id 上存在差异，此处做边界类型桥接。
        return (await client.getPushManager().getPushers()) as IPusher[]
      } catch (err) {
        logger.error(`[MatrixPush] 获取 pushers 失败: ${err}`)
        throw err
      }
    })
  }

  /**
   * 获取当前账号的完整推送规则集合。
   */
  async getPushRules(): Promise<IPushRules> {
    const client = this.getClient()
    try {
      return await client.getPushManager().getPushRules()
    } catch (err) {
      logger.error(`[MatrixPush] 获取 push rules 失败: ${err}`)
      throw err
    }
  }

  /**
   * 注销指定的推送设备。
   *
   * 按 pushkey + appId 删除，并携带当前 device_id 以匹配 SDK 契约。
   */
  async unregisterPusher(pushkey: string, appId: string): Promise<void> {
    const client = this.getClient()
    try {
      // 使用 SDK PushManager.removePusher（SDK-7: 支持 deviceId 参数）
      await client.getPushManager().removePusher(pushkey, appId, client.getDeviceId() || undefined)
      logger.info(`[MatrixPush] 注销 pusher 成功: ${appId}/${pushkey}`)
    } catch (err) {
      logger.error(`[MatrixPush] 注销 pusher 失败: ${err}`)
      throw err
    }
  }

  /**
   * 启用或停用指定作用域下的单条推送规则。
   */
  async setPushRuleEnabled(scope: PushRuleScope, kind: PushRuleKind | string, ruleId: string, enabled: boolean) {
    const client = this.getClient()
    try {
      await client.getPushManager().setPushRuleEnabled(scope, kind as PushRuleKind, ruleId, enabled)
      logger.info(`[MatrixPush] 设置规则 enabled 成功: ${scope}/${String(kind)}/${ruleId} -> ${enabled}`)
    } catch (err) {
      logger.error(`[MatrixPush] 设置规则 enabled 失败: ${err}`)
      throw err
    }
  }

  async setPushRuleActions(
    scope: PushRuleScope,
    kind: PushRuleKind | string,
    ruleId: string,
    actions: PushRuleAction[]
  ) {
    const client = this.getClient()
    try {
      await client.getPushManager().setPushRuleActions(scope, kind as PushRuleKind, ruleId, actions)
      logger.info(`[MatrixPush] 设置规则 actions 成功: ${scope}/${String(kind)}/${ruleId}`)
    } catch (err) {
      logger.error(`[MatrixPush] 设置规则 actions 失败: ${err}`)
      throw err
    }
  }

  /**
   * 静音指定房间（新增 room 级 mute 推送规则）。
   */
  async muteRoom(roomId: string): Promise<void> {
    const client = this.getClient()
    try {
      await client.getPushManager().muteRoom(roomId)
      logger.info(`[MatrixPush] 房间静音成功: ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixPush] 房间静音失败: ${err}`)
      throw err
    }
  }

  /**
   * 取消指定房间的静音状态。
   */
  async unmuteRoom(roomId: string): Promise<void> {
    const client = this.getClient()
    try {
      await client.getPushManager().unmuteRoom(roomId)
      logger.info(`[MatrixPush] 取消房间静音成功: ${roomId}`)
    } catch (err) {
      logger.error(`[MatrixPush] 取消房间静音失败: ${err}`)
      throw err
    }
  }

  /**
   * 注册一个推送设备。
   *
   * 显式控制 device_id（SDK 默认由自身注入），故对请求体做字段扩展后再提交。
   */
  async registerPusher(pusher: IPusher): Promise<void> {
    const client = this.getClient()
    try {
      const deviceId = client.getDeviceId()
      const pusherData = pusher as PusherWithDeviceId

      // 使用 SDK PushManager（SDK-7: device_id 必填化）
      // SDK 的 IPusherRequest 通过 Omit 移除了 device_id 字段（由 SDK 自动注入当前 device_id），
      // 但 tjg 需要显式控制 device_id，因此扩展类型以允许该字段
      const pusherRequest = {
        pushkey: pusher.pushkey,
        kind: pusher.kind,
        app_id: pusher.app_id,
        app_display_name: pusher.app_display_name,
        device_display_name: pusher.device_display_name,
        lang: pusher.lang,
        data: pusher.data,
        device_id: pusherData.device_id || deviceId || undefined
      } as IPusherRequest & { device_id?: string }
      if (pusherData.profile_tag) {
        pusherRequest.profile_tag = pusherData.profile_tag
      }
      await client.getPushManager().setPusher(pusherRequest)
      logger.info(`[MatrixPush] 注册 pusher 成功: ${pusher.app_id}/${pusher.pushkey}`)
    } catch (err) {
      logger.error(`[MatrixPush] 注册 pusher 失败: ${err}`)
      throw err
    }
  }

  /**
   * 列出当前账号已注册的推送设备（VEN-02）。
   */
  async getPushDevices(): Promise<IPushDevice[]> {
    const client = this.getClient()
    try {
      return await client.getNotificationsManager().getPushDevices()
    } catch (err) {
      logger.error(`[MatrixPush] 获取推送设备失败: ${err}`)
      throw err
    }
  }

  /**
   * 注册推送设备（VEN-02）。
   */
  async registerPushDevice(body: IRegisterPushDeviceRequest): Promise<IPushDevice> {
    const client = this.getClient()
    try {
      const device = await client.getNotificationsManager().registerPushDevice(body)
      logger.info(`[MatrixPush] 注册推送设备成功: ${device.device_id}`)
      return device
    } catch (err) {
      logger.error(`[MatrixPush] 注册推送设备失败: ${err}`)
      throw err
    }
  }

  /**
   * 注销指定推送设备（VEN-02）。
   */
  async unregisterPushDevice(deviceId: string): Promise<IPushAckResponse> {
    const client = this.getClient()
    try {
      const ack = await client.getNotificationsManager().unregisterPushDevice(deviceId)
      logger.info(`[MatrixPush] 注销推送设备成功: ${deviceId}`)
      return ack
    } catch (err) {
      logger.error(`[MatrixPush] 注销推送设备失败: ${err}`)
      throw err
    }
  }

  /**
   * 向指定设备发送一条测试推送（VEN-02）。
   */
  async sendPushNotification(body: ISendPushNotificationRequest): Promise<IPushAckResponse> {
    const client = this.getClient()
    try {
      return await client.getNotificationsManager().sendPushNotification(body)
    } catch (err) {
      logger.error(`[MatrixPush] 发送测试推送失败: ${err}`)
      throw err
    }
  }

  async addPushRule(
    scope: PushRuleScope,
    kind: PushRuleKind | string,
    ruleId: string,
    actions: PushRuleAction[],
    conditions?: PushRuleConditions,
    pattern?: string
  ): Promise<void> {
    const client = this.getClient()
    try {
      const rule: { actions: PushRuleAction[]; conditions?: PushRuleConditions; pattern?: string } = {
        actions
      }
      if (conditions) rule.conditions = conditions
      if (pattern) rule.pattern = pattern
      await client.getPushManager().createPushRule(scope, kind as PushRuleKind, ruleId, rule as ICreatePushRuleRequest)
      logger.info(`[MatrixPush] 创建推送规则成功: ${scope}/${String(kind)}/${ruleId}`)
    } catch (err) {
      logger.error(`[MatrixPush] 创建推送规则失败: ${err}`)
      throw err
    }
  }

  /**
   * 删除指定作用域下的单条推送规则。
   */
  async deletePushRule(scope: PushRuleScope, kind: PushRuleKind | string, ruleId: string): Promise<void> {
    const client = this.getClient()
    try {
      await client.getPushManager().deletePushRule(scope, kind as PushRuleKind, ruleId)
      logger.info(`[MatrixPush] 删除推送规则成功: ${scope}/${String(kind)}/${ruleId}`)
    } catch (err) {
      logger.error(`[MatrixPush] 删除推送规则失败: ${err}`)
      throw err
    }
  }

  /**
   * 判断指定房间是否处于静音状态。
   *
   * 不吞掉 `getPushRules` 的错误：鉴权/网络异常应抛出，仅「成功获取但无匹配规则」才返回 false。
   */
  async isRoomMuted(roomId: string): Promise<boolean> {
    // FT-124: 不吞掉 getPushRules 的错误。鉴权失败/网络错误应抛出，
    // 仅当 push rules 成功获取但无匹配规则时返回 false。
    const rules = await this.getPushRules()
    const roomRules = rules.global?.room ?? []
    return roomRules.some((rule: IPushRule) => rule.rule_id === roomId && rule.enabled !== false)
  }

  subscribePushRules(listener: (rules: IPushRules) => void): () => void {
    const client = this.getClient() as MatrixClient & {
      on(event: string, callback: (...args: unknown[]) => void): void
      removeListener?: (event: string, callback: (...args: unknown[]) => void) => void
      off?: (event: string, callback: (...args: unknown[]) => void) => void
    }

    const handler = (...args: unknown[]) => listener(args[0] as IPushRules)
    client.on('pushRules', handler)

    return () => {
      if (typeof client.removeListener === 'function') {
        client.removeListener('pushRules', handler)
        return
      }
      if (typeof client.off === 'function') {
        client.off('pushRules', handler)
      }
    }
  }

  /**
   * 切换全局主开关（`.m.rule.master`）。
   *
   * 注意入参语义取反：传入 `true` 表示启用通知，对应停用 master 拦截规则。
   */
  async setMasterRuleEnabled(enabled: boolean): Promise<void> {
    await this.setPushRuleEnabled('global', PushRuleKind.Override, '.m.rule.master', !enabled)
  }

  /**
   * 在全局规则集中按 rule_id 定位默认规则及其所属 kind。
   *
   * `.m.rule.room_one_to_one` / `.m.rule.message` 等默认规则位于 `underride`，
   * 只查 `room` 会查不到并以错误 kind 写入（服务端会额外建一条同名 room 规则）。
   */
  private resolveGlobalPushRule(
    rules: IPushRules,
    ruleId: string
  ): { kind: PushRuleKind; rule: IPushRule } | undefined {
    const kinds: PushRuleKind[] = [
      PushRuleKind.Override,
      PushRuleKind.Underride,
      PushRuleKind.RoomSpecific,
      PushRuleKind.ContentSpecific,
      PushRuleKind.SenderSpecific
    ]
    for (const kind of kinds) {
      const rule = rules.global?.[kind]?.find((item: IPushRule) => item.rule_id === ruleId)
      if (rule) {
        return { kind, rule }
      }
    }
    return undefined
  }

  /**
   * 合并 sound tweak：保留 notify / highlight 等既有动作，只替换 sound 项。
   * 原实现直接覆盖整个 actions，会把 `notify` 一起抹掉导致规则不再通知。
   */
  private mergeSoundTweak(actions: PushRuleAction[], enabled: boolean): PushRuleAction[] {
    const preserved = actions.filter((action) => {
      if (typeof action === 'string') {
        return true
      }
      return (action as { set_tweak?: string }).set_tweak !== TweakName.Sound
    })
    const base: PushRuleAction[] = preserved.length > 0 ? preserved : [PushRuleActionName.Notify as PushRuleAction]
    return [...base, { set_tweak: TweakName.Sound, value: enabled ? 'default' : 'none' }]
  }

  /**
   * 设置默认通知规则的提示音（通过 sound tweak 的 `default` / `none` 切换）。
   */
  async setRoomSoundEnabled(ruleId: string, enabled: boolean): Promise<void> {
    const rules = await this.getPushRules()
    const located = this.resolveGlobalPushRule(rules, ruleId)
    const kind = located?.kind ?? PushRuleKind.Underride
    const actions = this.mergeSoundTweak(located?.rule.actions ?? [], enabled)
    await this.setPushRuleActions('global', kind, ruleId, actions)
  }

  /**
   * 启用或停用默认通知规则（按规则实际所属 kind 写入）。
   */
  async setRoomRuleEnabled(ruleId: string, enabled: boolean): Promise<void> {
    const rules = await this.getPushRules()
    const located = this.resolveGlobalPushRule(rules, ruleId)
    const kind = located?.kind ?? PushRuleKind.Underride
    await this.setPushRuleEnabled('global', kind, ruleId, enabled)
  }

  /**
   * 从推送规则集合中提取 override 类规则。
   */
  getOverrideRules(rules: IPushRules): IPushRule[] {
    return rules.global?.override ?? []
  }

  /**
   * 从推送规则集合中提取 room 类规则。
   */
  getRoomRules(rules: IPushRules): IPushRule[] {
    return rules.global?.room ?? []
  }

  /**
   * §9.2.5 判断事件类型是否应触发推送通知
   *
   * 覆盖 Matrix 核心事件 + Tjg 扩展事件（好友请求/Widget/AI 工具结果）。
   */
  shouldNotify(eventType: string): boolean {
    return shouldNotifyForEventType(eventType)
  }
}

export type { IPusher, IPushRule, IPushRules } from '@/services/matrix/sdk'
export const matrixPushService = new MatrixPushService()
