import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('burn after read wiring', () => {
  it('markBurnRead 只由 MatrixBurnAfterReadService 调用', () => {
    const hits = [
      'src/composables/useBurnAfterRead.ts',
      'src/services/matrix/messaging/MatrixBurnAfterReadService.ts',
      'src/composables/app/useWsEventHandler.ts'
    ].filter((f) => /manager\.markBurnRead\(/.test(read(f)))
    expect(hits).toEqual(['src/services/matrix/messaging/MatrixBurnAfterReadService.ts'])
  })

  it('发送成功后登记账本，并交由 track 补偿模块登记服务端', () => {
    const src = read('src/services/matrix/messaging/MatrixMessageService.ts')
    expect(src).toContain('upsertBurnEntry')
    expect(src).toContain('registerBurnTrack')
    expect(src).toContain('阅后即焚消息需要在线发送')
    // track 失败后的离线补偿与重试集中在 burnTrackRetry，避免发送路径吞掉失败。
    const retry = read('src/services/matrix/messaging/burnTrackRetry.ts')
    expect(retry).toContain('matrixBurnAfterReadService.trackBurn')
    expect(retry).toContain('flushBurnTrackRetries')
  })

  it('4 处启动接口存在：start / rescan / stop', () => {
    const app = read('src/App.vue')
    expect(app).toContain('burnScheduler.start()')
    expect(app).toContain('burnScheduler.rescan()')
    expect(app).toContain('burnScheduler.stop()')
  })

  it('冷启动恢复会话后重算焚毁定时器', () => {
    const app = read('src/App.vue')
    // 恢复会话前账本可能因 userId 为空全部跳过，必须在恢复完成后 rescan 才能 arm 定时器。
    expect(app).toContain('recoverColdStartSession().finally(() => burnScheduler.rescan())')
  })

  it('收到阅读回执后立即重算调度器', () => {
    const src = read('src/composables/app/useWsEventHandler.ts')
    const start = src.indexOf('MittEnum.BURN_MESSAGE_READ')
    const end = src.indexOf('MittEnum.WIDGET_CREATED')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    // 回执写入账本只是登记 deleteAt，不 rescan 就要等下一个 focus/visibility 事件才真正 arm。
    expect(src.slice(start, end)).toContain('burnScheduler.rescan()')
  })

  it('收到服务端焚毁事件但账本缺失时仍走持久层清理', () => {
    const src = read('src/composables/app/useWsEventHandler.ts')
    const start = src.indexOf('MittEnum.BURN_MESSAGE_BURNED')
    const end = src.indexOf('MittEnum.BURN_MESSAGE_READ')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    // 账本缺失分支若只删内存，SQLite/搜索索引会残留，重载后消息复活。
    expect(src.slice(start, end)).toContain('purgeLocalDeadline')
  })
})
