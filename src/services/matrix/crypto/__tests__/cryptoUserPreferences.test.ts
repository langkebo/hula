import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  getCrypto: vi.fn(),
  getExtendedClient: vi.fn(),
  logSpies: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

vi.mock('../CryptoSDKAdapter', () => ({
  cryptoSDKAdapter: {
    getCrypto: () => hoisted.getCrypto(),
    getExtendedClient: () => hoisted.getExtendedClient()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => hoisted.logSpies
}))

import {
  applyDehydratedDeviceAutoMaintenance,
  applyTrustCrossSignedDevices,
  reapplyPersistedCryptoPreferences
} from '../cryptoUserPreferences'
import { registerCryptoUserPreferences, resetCryptoUserPreferencesForTest } from '../cryptoUserPreferencesReplay'

function createCrypto(overrides: Record<string, unknown> = {}) {
  return {
    setTrustCrossSignedDevices: vi.fn(),
    getTrustCrossSignedDevices: vi.fn(),
    isDehydrationSupported: vi.fn().mockResolvedValue(true),
    startDehydration: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }
}

describe('cryptoUserPreferences', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCryptoUserPreferencesForTest()
    hoisted.getExtendedClient.mockReturnValue({ getDehydratedDeviceManager: () => ({ stop: vi.fn() }) })
  })

  describe('applyTrustCrossSignedDevices', () => {
    it('显式下发 false（覆盖 SDK 默认 true）', () => {
      const crypto = createCrypto()
      hoisted.getCrypto.mockReturnValue(crypto)

      expect(applyTrustCrossSignedDevices(false)).toBe(true)
      expect(crypto.setTrustCrossSignedDevices).toHaveBeenCalledWith(false)
    })

    it('显式下发 true', () => {
      const crypto = createCrypto()
      hoisted.getCrypto.mockReturnValue(crypto)

      expect(applyTrustCrossSignedDevices(true)).toBe(true)
      expect(crypto.setTrustCrossSignedDevices).toHaveBeenCalledWith(true)
    })

    it('crypto 未就绪时返回 false 且不抛错', () => {
      hoisted.getCrypto.mockImplementation(() => {
        throw new Error('client not ready')
      })

      expect(applyTrustCrossSignedDevices(false)).toBe(false)
    })

    it('缺少 SDK 方法时返回 false', () => {
      hoisted.getCrypto.mockReturnValue({})

      expect(applyTrustCrossSignedDevices(true)).toBe(false)
    })

    it('SDK 抛错时返回 false', () => {
      hoisted.getCrypto.mockReturnValue(
        createCrypto({
          setTrustCrossSignedDevices: vi.fn(() => {
            throw new Error('boom')
          })
        })
      )

      expect(applyTrustCrossSignedDevices(true)).toBe(false)
      expect(hoisted.logSpies.warn).toHaveBeenCalled()
    })
  })

  describe('applyDehydratedDeviceAutoMaintenance', () => {
    it('关闭时不启动脱水、不调用 resetEncryption，仅停止维护定时器', async () => {
      const stop = vi.fn()
      const resetEncryption = vi.fn()
      const crypto = createCrypto({ resetEncryption })
      hoisted.getCrypto.mockReturnValue(crypto)
      hoisted.getExtendedClient.mockReturnValue({ getDehydratedDeviceManager: () => ({ stop }) })

      await expect(applyDehydratedDeviceAutoMaintenance(false)).resolves.toBe(true)

      expect(crypto.startDehydration).not.toHaveBeenCalled()
      expect(resetEncryption).not.toHaveBeenCalled()
      expect(stop).toHaveBeenCalledTimes(1)
    })

    it('开启时校验支持并在支持后以 createNewKey=false 启动脱水', async () => {
      const crypto = createCrypto()
      hoisted.getCrypto.mockReturnValue(crypto)

      await expect(applyDehydratedDeviceAutoMaintenance(true)).resolves.toBe(true)

      expect(crypto.isDehydrationSupported).toHaveBeenCalledTimes(1)
      expect(crypto.startDehydration).toHaveBeenCalledWith({ createNewKey: false })
    })

    it('当前环境不支持脱水时返回 false 且不启动', async () => {
      const crypto = createCrypto({ isDehydrationSupported: vi.fn().mockResolvedValue(false) })
      hoisted.getCrypto.mockReturnValue(crypto)

      await expect(applyDehydratedDeviceAutoMaintenance(true)).resolves.toBe(false)
      expect(crypto.startDehydration).not.toHaveBeenCalled()
    })

    it('crypto 未就绪时返回 false', async () => {
      hoisted.getCrypto.mockImplementation(() => {
        throw new Error('client not ready')
      })

      await expect(applyDehydratedDeviceAutoMaintenance(true)).resolves.toBe(false)
    })

    it('启动脱水抛错时返回 false', async () => {
      const crypto = createCrypto({
        startDehydration: vi.fn().mockRejectedValue(new Error('secret storage not ready'))
      })
      hoisted.getCrypto.mockReturnValue(crypto)

      await expect(applyDehydratedDeviceAutoMaintenance(true)).resolves.toBe(false)
      expect(hoisted.logSpies.warn).toHaveBeenCalled()
    })
  })

  describe('reapplyPersistedCryptoPreferences', () => {
    it('未注册 provider 时直接返回', async () => {
      const crypto = createCrypto()
      hoisted.getCrypto.mockReturnValue(crypto)

      await reapplyPersistedCryptoPreferences()

      expect(crypto.setTrustCrossSignedDevices).not.toHaveBeenCalled()
      expect(crypto.startDehydration).not.toHaveBeenCalled()
    })

    it('按持久化偏好同步信任策略并仅在开启时维护脱水设备', async () => {
      const crypto = createCrypto()
      hoisted.getCrypto.mockReturnValue(crypto)
      const stop = vi.fn()
      hoisted.getExtendedClient.mockReturnValue({ getDehydratedDeviceManager: () => ({ stop }) })
      registerCryptoUserPreferences({
        ensureLoaded: vi.fn(),
        isTrustCrossSignedDevicesEnabled: () => false,
        isDehydratedDeviceAutoMaintenanceEnabled: () => false
      })

      await reapplyPersistedCryptoPreferences()

      expect(crypto.setTrustCrossSignedDevices).toHaveBeenCalledWith(false)
      expect(crypto.startDehydration).not.toHaveBeenCalled()
      expect(stop).toHaveBeenCalledTimes(1)
    })
  })
})
