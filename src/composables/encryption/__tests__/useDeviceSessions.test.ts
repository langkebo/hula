import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDeviceSessions } from '../useDeviceSessions'

const {
  getCurrentSessionContextMock,
  getDevicesMock,
  getCurrentDeviceIdMock,
  deleteDeviceMock,
  deleteDevicesMock,
  updateDeviceMock,
  getDeviceVerificationStatusMock,
  startSasVerificationMock,
  waitForDeviceManagerMock,
  getUserDeviceIdsWithKeysMock
} = vi.hoisted(() => ({
  getCurrentSessionContextMock: vi.fn(),
  getDevicesMock: vi.fn(),
  getCurrentDeviceIdMock: vi.fn(),
  deleteDeviceMock: vi.fn(),
  deleteDevicesMock: vi.fn(),
  updateDeviceMock: vi.fn(),
  getDeviceVerificationStatusMock: vi.fn(),
  startSasVerificationMock: vi.fn(),
  waitForDeviceManagerMock: vi.fn(),
  getUserDeviceIdsWithKeysMock: vi.fn()
}))

vi.mock('@/services/matrix/crypto/MatrixEncryptionContextService', () => ({
  matrixEncryptionContextService: {
    getCurrentSessionContext: () => getCurrentSessionContextMock()
  }
}))

vi.mock('@/services/matrix/crypto/MatrixCryptoService', () => ({
  matrixCryptoService: {
    getDeviceVerificationStatus: (...args: unknown[]) => getDeviceVerificationStatusMock(...args)
  },
  default: {
    getDeviceVerificationStatus: (...args: unknown[]) => getDeviceVerificationStatusMock(...args)
  }
}))

vi.mock('@/services/matrix/crypto/MatrixVerificationService', () => ({
  matrixVerificationService: {
    startSasVerification: (...args: unknown[]) => startSasVerificationMock(...args)
  }
}))

vi.mock('@/services/matrix/user/MatrixDeviceService', () => ({
  matrixDeviceService: {
    getDevices: () => getDevicesMock(),
    getCurrentDeviceId: () => getCurrentDeviceIdMock(),
    deleteDevice: (deviceId: string) => deleteDeviceMock(deviceId),
    deleteDevices: (deviceIds: string[]) => deleteDevicesMock(deviceIds),
    updateDevice: (deviceId: string, displayName: string) => updateDeviceMock(deviceId, displayName),
    waitForDeviceManager: () => waitForDeviceManagerMock(),
    getUserDeviceIdsWithKeys: (userId: string) => getUserDeviceIdsWithKeysMock(userId)
  }
}))

describe('useDeviceSessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getCurrentSessionContextMock.mockReturnValue({ userId: '@alice:example.com', deviceId: 'CURRENT' })
    getCurrentDeviceIdMock.mockReturnValue('CURRENT')
    waitForDeviceManagerMock.mockResolvedValue(true)
    getUserDeviceIdsWithKeysMock.mockResolvedValue(new Set(['CURRENT', 'OTHER']))
    getDevicesMock.mockResolvedValue([
      { device_id: 'CURRENT', display_name: 'This device', last_seen_ts: 1000, last_seen_ip: '10.0.0.1' },
      { deviceId: 'OTHER', displayName: 'Laptop', lastSeenTs: 2000, lastSeenIp: '10.0.0.2' }
    ])
    getDeviceVerificationStatusMock.mockImplementation(async (_userId: string, deviceId: string) => ({
      verified: deviceId === 'CURRENT',
      crossSigningVerified: deviceId === 'CURRENT',
      tofu: false
    }))
  })

  it('把会话行归一化为统一字段并补全验证状态', async () => {
    const { devices, currentDeviceId, otherDevices, isCurrentDevice, loadDevices } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(true)

    expect(currentDeviceId.value).toBe('CURRENT')
    expect(devices.value).toEqual([
      {
        deviceId: 'CURRENT',
        displayName: 'This device',
        lastSeenTs: 1000,
        lastSeenIp: '10.0.0.1',
        isVerified: true,
        crossSigningVerified: true,
        hasDeviceKeys: true
      },
      {
        deviceId: 'OTHER',
        displayName: 'Laptop',
        lastSeenTs: 2000,
        lastSeenIp: '10.0.0.2',
        isVerified: false,
        crossSigningVerified: false,
        hasDeviceKeys: true
      }
    ])
    expect(otherDevices.value.map((device) => device.deviceId)).toEqual(['OTHER'])
    expect(isCurrentDevice('CURRENT')).toBe(true)
    expect(isCurrentDevice('OTHER')).toBe(false)
    expect(waitForDeviceManagerMock).toHaveBeenCalledTimes(1)
  })

  it('未上传 device_keys 的旧设备标记 hasDeviceKeys=false 且禁止发起验证', async () => {
    getUserDeviceIdsWithKeysMock.mockResolvedValue(new Set(['CURRENT']))
    const { devices, loadDevices, startVerification } = useDeviceSessions()

    await loadDevices()

    const other = devices.value.find((device) => device.deviceId === 'OTHER')
    expect(other?.hasDeviceKeys).toBe(false)
    await expect(startVerification('OTHER')).rejects.toThrow('DEVICE_NOT_KNOWN')
    expect(startSasVerificationMock).not.toHaveBeenCalled()
  })

  it('会话拉取失败时返回 false 并清空列表', async () => {
    getDevicesMock.mockRejectedValue(new Error('network down'))
    const { devices, loadDevices } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(false)
    expect(devices.value).toEqual([])
  })

  it('单设备验证状态读取失败时按未验证处理', async () => {
    getDeviceVerificationStatusMock.mockRejectedValue(new Error('crypto unavailable'))
    const { devices, loadDevices } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(true)
    expect(devices.value.every((device) => device.isVerified === false)).toBe(true)
    expect(devices.value.every((device) => device.crossSigningVerified === false)).toBe(true)
  })

  it('无会话用户时不查验证状态，发起验证会拒绝', async () => {
    getCurrentSessionContextMock.mockReturnValue({ userId: null, deviceId: null })
    const { devices, loadDevices, startVerification } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(true)
    expect(devices.value.every((device) => device.isVerified === false)).toBe(true)
    expect(getDeviceVerificationStatusMock).not.toHaveBeenCalled()
    await expect(startVerification('OTHER')).rejects.toThrow()
  })

  it('删除/重命名设备后重新加载列表', async () => {
    const { loadDevices, deleteDevice, deleteDevices, renameDevice } = useDeviceSessions()
    await loadDevices()

    deleteDeviceMock.mockResolvedValue(undefined)
    await deleteDevice('OTHER')
    expect(deleteDeviceMock).toHaveBeenCalledWith('OTHER')
    expect(getDevicesMock).toHaveBeenCalledTimes(2)

    await deleteDevices([])
    expect(deleteDevicesMock).not.toHaveBeenCalled()

    deleteDevicesMock.mockResolvedValue(undefined)
    await deleteDevices(['A', 'B'])
    expect(deleteDevicesMock).toHaveBeenCalledWith(['A', 'B'])

    updateDeviceMock.mockResolvedValue(undefined)
    await renameDevice('CURRENT', 'New name')
    expect(updateDeviceMock).toHaveBeenCalledWith('CURRENT', 'New name')
  })

  it('使用当前会话用户发起 SAS 验证', async () => {
    startSasVerificationMock.mockResolvedValue('tx-1')
    const { loadDevices, startVerification } = useDeviceSessions()
    await loadDevices()

    await expect(startVerification('OTHER')).resolves.toBe('tx-1')
    expect(startSasVerificationMock).toHaveBeenCalledWith('@alice:example.com', 'OTHER')
  })

  it('服务端返回重复设备行时按 deviceId 去重（K-42）', async () => {
    getDevicesMock.mockResolvedValue([
      { device_id: 'CURRENT', display_name: 'This device', last_seen_ts: 1000 },
      { device_id: 'OTHER', display_name: 'Laptop', last_seen_ts: 2000 },
      { deviceId: 'OTHER', displayName: 'Duplicate Laptop', lastSeenTs: 3000 }
    ])
    const { devices, loadDevices } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(true)
    expect(devices.value.map((device) => device.deviceId)).toEqual(['CURRENT', 'OTHER'])
    expect(devices.value[1]?.displayName).toBe('Laptop')
  })

  it('等待 DeviceManager 就绪后再读取当前设备，避免当前设备被当作其他设备（K-76）', async () => {
    let ready = false
    getCurrentDeviceIdMock.mockImplementation(() => (ready ? 'CURRENT' : null))
    waitForDeviceManagerMock.mockImplementation(async () => {
      ready = true
      return true
    })
    const { currentDeviceId, otherDevices, loadDevices } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(true)

    expect(currentDeviceId.value).toBe('CURRENT')
    expect(otherDevices.value.map((device) => device.deviceId)).toEqual(['OTHER'])
  })

  it('等待 DeviceManager 就绪后再读取会话用户，避免冷启动 userId 为空阻断设备验证', async () => {
    let ready = false
    getCurrentSessionContextMock.mockImplementation(() =>
      ready ? { userId: '@alice:example.com', deviceId: 'CURRENT' } : { userId: null, deviceId: null }
    )
    getCurrentDeviceIdMock.mockImplementation(() => (ready ? 'CURRENT' : null))
    waitForDeviceManagerMock.mockImplementation(async () => {
      ready = true
      return true
    })
    const { devices, userId, currentDeviceId, loadDevices, startVerification } = useDeviceSessions()

    await expect(loadDevices()).resolves.toBe(true)

    expect(userId.value).toBe('@alice:example.com')
    expect(currentDeviceId.value).toBe('CURRENT')
    expect(getUserDeviceIdsWithKeysMock).toHaveBeenCalledWith('@alice:example.com')
    expect(devices.value).toHaveLength(2)
    startSasVerificationMock.mockResolvedValue('tx-1')
    await expect(startVerification('OTHER')).resolves.toBe('tx-1')
  })

  it('批量删除时过滤当前设备，避免 SDK 整批拒绝（K-76）', async () => {
    const { loadDevices, deleteDevices } = useDeviceSessions()
    await loadDevices()

    deleteDevicesMock.mockResolvedValue(undefined)
    await deleteDevices(['CURRENT', 'OTHER'])

    expect(deleteDevicesMock).toHaveBeenCalledWith(['OTHER'])
  })

  it('并发加载时旧请求结果不覆盖新结果（K-42）', async () => {
    let resolveFirst: (value: unknown) => void = () => {}
    const firstRequest = new Promise((resolve) => {
      resolveFirst = resolve
    })
    getDevicesMock
      .mockImplementationOnce(() => firstRequest)
      .mockResolvedValueOnce([
        { device_id: 'CURRENT', display_name: 'This device' },
        { device_id: 'NEW', display_name: 'New device' }
      ])
    const { devices, loading, loadDevices } = useDeviceSessions()

    const firstLoad = loadDevices()
    const secondLoad = loadDevices()
    await secondLoad
    resolveFirst([
      { device_id: 'CURRENT', display_name: 'This device' },
      { device_id: 'STALE', display_name: 'Stale device' }
    ])
    await firstLoad

    expect(devices.value.map((device) => device.deviceId)).toEqual(['CURRENT', 'NEW'])
    expect(loading.value).toBe(false)
  })
})
