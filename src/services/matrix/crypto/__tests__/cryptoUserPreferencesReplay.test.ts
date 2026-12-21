import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  reapplyPersistedCryptoPreferences: vi.fn(),
  logSpies: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

vi.mock('../cryptoUserPreferences', () => ({
  reapplyPersistedCryptoPreferences: () => hoisted.reapplyPersistedCryptoPreferences()
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => hoisted.logSpies
}))

import {
  registerCryptoUserPreferences,
  replayPersistedCryptoUserPreferences,
  resetCryptoUserPreferencesForTest
} from '../cryptoUserPreferencesReplay'

describe('replayPersistedCryptoUserPreferences', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCryptoUserPreferencesForTest()
    hoisted.reapplyPersistedCryptoPreferences.mockResolvedValue(undefined)
  })

  it('未注册 provider 时跳过重放', async () => {
    await replayPersistedCryptoUserPreferences()

    expect(hoisted.reapplyPersistedCryptoPreferences).not.toHaveBeenCalled()
    expect(hoisted.logSpies.debug).toHaveBeenCalled()
  })

  it('已注册 provider 时先确保加载再重放', async () => {
    const ensureLoaded = vi.fn()
    registerCryptoUserPreferences({
      ensureLoaded,
      isTrustCrossSignedDevicesEnabled: () => false,
      isDehydratedDeviceAutoMaintenanceEnabled: () => false
    })

    await replayPersistedCryptoUserPreferences()

    expect(ensureLoaded).toHaveBeenCalledTimes(1)
    expect(hoisted.reapplyPersistedCryptoPreferences).toHaveBeenCalledTimes(1)
  })

  it('重放抛错时只记 warn 不向外抛', async () => {
    registerCryptoUserPreferences({
      ensureLoaded: vi.fn(),
      isTrustCrossSignedDevicesEnabled: () => false,
      isDehydratedDeviceAutoMaintenanceEnabled: () => false
    })
    hoisted.reapplyPersistedCryptoPreferences.mockRejectedValue(new Error('crypto not ready'))

    await expect(replayPersistedCryptoUserPreferences()).resolves.toBeUndefined()
    expect(hoisted.logSpies.warn).toHaveBeenCalledTimes(1)
  })
})
