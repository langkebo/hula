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

  it('发送成功后登记账本，离线拒绝阅后即焚', () => {
    const src = read('src/services/matrix/messaging/MatrixMessageService.ts')
    expect(src).toContain('upsertBurnEntry')
    expect(src).toContain('matrixBurnAfterReadService.trackBurn')
    expect(src).toContain('阅后即焚消息需要在线发送')
  })

  it('4 处启动接口存在：start / rescan / stop', () => {
    const app = read('src/App.vue')
    expect(app).toContain('burnScheduler.start()')
    expect(app).toContain('burnScheduler.rescan()')
    expect(app).toContain('burnScheduler.stop()')
  })
})
