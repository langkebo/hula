import { afterEach, describe, expect, it, vi } from 'vitest'
import { profileService } from '../../user/MatrixProfileService'
import { createProfileUpdatesExtension } from '../profileUpdatesExtension'

const { loggerSpy } = vi.hoisted(() => ({
  loggerSpy: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => loggerSpy
}))

describe('createProfileUpdatesExtension (MSC4204)', () => {
  const createExtension = () => createProfileUpdatesExtension()

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('扩展名为 profile_updates，使用 PostProcess 阶段并请求启用', async () => {
    const extension = createExtension()

    expect(extension.name()).toBe('profile_updates')
    expect(String(extension.when())).toBe('ExtState.PostProcess')
    await expect(extension.onRequest(true)).resolves.toEqual({ enabled: true })
  })

  it('消费 users 推送并忽略空载荷/初始同步布尔回显', async () => {
    const extension = createExtension()
    const applySpy = vi.spyOn(profileService, 'applyProfileUpdates').mockReturnValue(['!room:matrix.org'])

    await expect(extension.onResponse(true as unknown as object)).resolves.toBeUndefined()
    await expect(extension.onResponse({})).resolves.toBeUndefined()
    await expect(
      extension.onResponse({
        users: {
          '@peer:matrix.org': { displayname: '新昵称', avatar_url: 'mxc://matrix.org/new', updated_ts: 100 }
        }
      })
    ).resolves.toBeUndefined()

    expect(applySpy).toHaveBeenCalledTimes(1)
    expect(applySpy).toHaveBeenCalledWith({
      '@peer:matrix.org': { displayname: '新昵称', avatar_url: 'mxc://matrix.org/new', updated_ts: 100 }
    })
    expect(loggerSpy.info).toHaveBeenCalled()
  })
})
