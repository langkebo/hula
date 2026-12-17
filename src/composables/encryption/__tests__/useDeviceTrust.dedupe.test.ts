import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDevices: vi.fn(),
  getDeviceVerificationStatus: vi.fn()
}))

vi.mock('@/services/matrix/crypto/CryptoSDKAdapter', () => ({
  cryptoSDKAdapter: { getDevices: mocks.getDevices }
}))

vi.mock('@/services/matrix/crypto/MatrixCryptoService', () => ({
  matrixCryptoService: { getDeviceVerificationStatus: mocks.getDeviceVerificationStatus }
}))

import { useDeviceTrust } from '../useDeviceTrust'

describe('useDeviceTrust 设备去重', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getDeviceVerificationStatus.mockResolvedValue({
      verified: false,
      crossSigningVerified: false,
      tofu: false
    })
  })

  it('同一 userId + deviceId 的重复行只保留一条', async () => {
    mocks.getDevices.mockResolvedValue([
      { deviceId: 'DEV1', userId: '@u:s', displayName: 'A', isVerified: false },
      { deviceId: 'DEV1', userId: '@u:s', displayName: 'A', isVerified: false },
      { deviceId: 'DEV2', userId: '@u:s', displayName: 'B', isVerified: false }
    ])

    const trust = useDeviceTrust()
    await trust.loadDevices('@u:s')

    expect(trust.devices.value.map((device) => device.deviceId)).toEqual(['DEV1', 'DEV2'])
  })
})
