import { ref } from 'vue'
import { cryptoHealthMonitor } from '@/services/matrix/crypto/CryptoHealthMonitor'
import { cryptoSDKAdapter } from '@/services/matrix/crypto/CryptoSDKAdapter'
import { buildSessionUiaAuthData, getSessionUiaPassword } from '@/services/matrix/crypto/crossSigningLoginCredential'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'
import { matrixEncryptionContextService } from '@/services/matrix/crypto/MatrixEncryptionContextService'
import {
  type CrossSigningInfo,
  type VerificationRequest as CryptoVerificationRequest,
  type EncryptionSettings,
  type KeyBackupInfo,
  matrixEncryptionService,
  type SetupKeyBackupOptions
} from '@/services/matrix/crypto/MatrixEncryptionService'
import { matrixKeyBackupService } from '@/services/matrix/crypto/MatrixKeyBackupService'
import {
  matrixVerificationService,
  type VerificationTransaction
} from '@/services/matrix/crypto/MatrixVerificationService'
import { getMatrixClient } from '@/services/matrix/matrixClientAccessor'
import type { MatrixAuthData } from '@/types/matrix-extensions'
import { unknownToObject } from '@/utils/typeGuard'
import type { UseEncryptionResult } from './useEncryptionTypes'

export type { KeyRotationRecord } from '@/services/matrix/crypto/MatrixEncryptionService'
/** 待处理验证事务类型：页面经本 composable 消费，避免再直接 import crypto 服务模块 */
export type { VerificationTransaction }

export function useEncryption(): UseEncryptionResult {
  const isEncryptionEnabled = ref(false)
  const isCrossSigningReady = ref(false)

  async function isEncryptionAvailable() {
    return cryptoSDKAdapter.isEncryptionAvailable()
  }

  async function isRoomEncrypted(roomId: string) {
    return cryptoSDKAdapter.isRoomEncrypted(roomId)
  }

  async function enableRoomEncryption(roomId: string, settings?: Partial<EncryptionSettings>) {
    await matrixCryptoService.enableEncryption(
      roomId,
      settings?.algorithm as import('@/services/matrix/crypto/MatrixCryptoService').EncryptionAlgorithm | undefined
    )
  }

  async function getEncryptionSettings(roomId: string) {
    return matrixEncryptionService.getEncryptionSettings(roomId)
  }

  async function getCrossSigningInfo() {
    const status = await cryptoSDKAdapter.getCrossSigningStatus()
    return {
      isSetup: status.isSetup,
      publicKeysOnDevice: status.publicKeysOnDevice,
      privateKeysInSecretStorage: status.privateKeysInSecretStorage,
      privateKeysCachedLocally: status.privateKeysCachedLocally,
      ...(status.masterPublicKey === undefined ? {} : { masterPublicKey: status.masterPublicKey }),
      ...(status.selfSigningPublicKey === undefined ? {} : { selfSigningPublicKey: status.selfSigningPublicKey }),
      ...(status.userSigningPublicKey === undefined ? {} : { userSigningPublicKey: status.userSigningPublicKey })
    } satisfies CrossSigningInfo
  }

  async function getCrossSigningStatus() {
    return cryptoSDKAdapter.getCrossSigningStatus()
  }

  async function setupCrossSigning(authParams?: { password?: string; authData?: MatrixAuthData }) {
    await cryptoSDKAdapter.setupCrossSigning(authParams)
  }

  /**
   * 重置交叉签名与端到端加密状态（委托 SDK `CryptoApi.resetEncryption`）。
   * 会清空 4S 与密钥备份并重建交叉签名，必须提供 UIA 认证参数。
   */
  async function resetCrossSigning(authParams?: { password?: string; authData?: MatrixAuthData }): Promise<void> {
    await cryptoSDKAdapter.resetEncryption(authParams)
  }

  async function checkCrossSigningReady() {
    // 交叉签名私钥仅在 SSSS 中时全局 ready 为 true，但本机尚不能立即签名；
    // 此处作为验证/签名前置检查，必须使用本地就绪判定。
    const ready = await cryptoSDKAdapter.isCrossSigningReadyLocally()
    isCrossSigningReady.value = ready
    return ready
  }

  async function setupKeyBackup(input?: string | SetupKeyBackupOptions) {
    return cryptoSDKAdapter.setupKeyBackupWithOptions(input)
  }

  async function getKeyBackupInfo() {
    const backup = await matrixKeyBackupService.checkKeyBackup()
    if (!backup) return null
    return {
      version: backup.version,
      algorithm: backup.algorithm,
      authData: backup.auth_data,
      count: backup.count ?? 0,
      etag: backup.etag ?? ''
    } satisfies KeyBackupInfo
  }

  async function restoreFromBackup(recoveryKey: string) {
    return cryptoSDKAdapter.restoreFromBackup(recoveryKey)
  }

  async function restoreFromBackupWithPassphrase(passphrase: string) {
    return cryptoSDKAdapter.restoreFromBackupWithPassphrase(passphrase)
  }

  async function deleteKeyBackup() {
    const backup = await matrixKeyBackupService.checkKeyBackup()
    if (!backup) return
    const userId = getMatrixClient()?.getUserId?.() ?? null
    const auth = getSessionUiaPassword() ? buildSessionUiaAuthData(userId) : undefined
    if (auth) {
      await matrixKeyBackupService.deleteKeyBackupVersion(backup.version, auth)
    } else {
      await matrixKeyBackupService.deleteKeyBackupVersion(backup.version)
    }
  }

  /**
   * 确保密钥备份版本存在。
   *
   * 历史缺陷（F-11）：旧实现调用不存在的 `prepareKeyBackupVersion`，恒返回 null，
   * 导致移动端"启用备份"必然走失败分支。现直接使用 SDK 的 resetKeyBackup。
   *
   * @returns false 表示加密未启用
   */
  async function ensureKeyBackupVersion(): Promise<boolean> {
    return matrixEncryptionContextService.ensureKeyBackupVersion()
  }

  async function getKeyRotationStatus() {
    return matrixEncryptionService.getKeyRotationStatus()
  }

  async function rotateKeys() {
    return matrixEncryptionService.rotateKeys()
  }

  function getCurrentDeviceId() {
    return matrixEncryptionService.getCurrentDeviceId()
  }

  async function getRotationHistory(deviceId: string) {
    return matrixEncryptionService.getRotationHistory(deviceId)
  }

  async function configureKeyRotation(enabled: boolean, intervalDays?: number) {
    await matrixEncryptionService.configureKeyRotation(enabled, intervalDays)
  }

  async function checkNeedsRotation() {
    return matrixEncryptionService.checkNeedsRotation()
  }

  async function checkKeyValidity(keyId: string) {
    return matrixEncryptionService.checkKeyValidity(keyId)
  }

  async function revokeOldKeys(deviceId: string, keyIds: string[]) {
    return matrixEncryptionService.revokeOldKeys(deviceId, keyIds)
  }

  async function trustDevice(userId: string, deviceId: string) {
    await matrixCryptoService.verifyDevice(userId, deviceId)
  }

  async function untrustDevice(userId: string, deviceId: string) {
    await matrixCryptoService.unverifyDevice(userId, deviceId)
  }

  async function blockDevice(userId: string, deviceId: string) {
    await cryptoSDKAdapter.blockDevice(userId, deviceId)
  }

  async function unblockDevice(userId: string, deviceId: string) {
    await cryptoSDKAdapter.unblockDevice(userId, deviceId)
  }

  async function getDeviceTrustLevel(userId: string, deviceId: string) {
    const status = await matrixCryptoService.getDeviceVerificationStatus(userId, deviceId)
    return {
      isVerified: status.verified,
      isCrossSigningVerified: status.crossSigningVerified,
      isTofu: status.tofu ?? false
    }
  }

  async function requestDeviceVerification(userId: string, deviceId: string, _methods?: string[]) {
    return unknownToObject<CryptoVerificationRequest>(
      await matrixCryptoService.requestDeviceVerification(userId, deviceId)
    )
  }

  async function requestUserVerification(userId: string, _methods?: string[]) {
    return matrixVerificationService.startSasVerification(userId, '')
  }

  async function exportRoomKeys() {
    const result = await cryptoSDKAdapter.exportKeys()
    return result.data
  }

  async function importRoomKeys(keysJson: string) {
    return cryptoSDKAdapter.importKeys(keysJson)
  }

  /**
   * 列出某房间内尚未验证设备的 deviceId。
   *
   * 历史缺陷：这里是一个恒返回 `[]` 的桩，于是任何"本房间存在未验证设备"的警示
   * 永远不会触发（静默放行）。现委托给唯一事实源
   * （`CryptoDeviceAdapter.getUnverifiedDevicesInRoom`）。
   *
   * ⚠️ 语义：空数组 = 房间内设备都已验证；**无法判定时抛错**，
   * 调用方须把"抛错"与"空"区别对待，不能把失败当作"没有未验证设备"。
   *
   * @param roomId 房间 ID
   * @returns 未验证设备的 deviceId 列表
   * @throws 房间不在本地 store
   */
  async function getUnverifiedDevicesInRoom(roomId: string): Promise<string[]> {
    const devices = await cryptoSDKAdapter.getUnverifiedDevicesInRoom(roomId)
    return devices.map((device) => device.deviceId)
  }

  async function getUnverifiedDeviceDetailsInRoom(roomId: string) {
    return cryptoSDKAdapter.getUnverifiedDevicesInRoom(roomId)
  }

  function getCurrentSessionContext() {
    return matrixEncryptionContextService.getCurrentSessionContext()
  }

  async function getDeviceFingerprint(userId?: string | null, deviceId?: string | null) {
    return matrixEncryptionContextService.getDeviceFingerprint(userId, deviceId)
  }

  async function getHealthStatus() {
    return cryptoHealthMonitor.performCheck()
  }

  function registerHealthCallbacks(
    callbacks: import('@/services/matrix/crypto/CryptoHealthMonitor').CryptoHealthCallbacks
  ) {
    cryptoHealthMonitor.registerCallbacks(callbacks)
  }

  function startHealthMonitor() {
    cryptoHealthMonitor.start()
  }

  function stopHealthMonitor() {
    cryptoHealthMonitor.stop()
  }

  return {
    isEncryptionEnabled,
    isCrossSigningReady,
    isEncryptionAvailable,
    isRoomEncrypted,
    enableRoomEncryption,
    getEncryptionSettings,
    getCrossSigningInfo,
    getCrossSigningStatus,
    setupCrossSigning,
    resetCrossSigning,
    checkCrossSigningReady,
    setupKeyBackup,
    getKeyBackupInfo,
    restoreFromBackup,
    restoreFromBackupWithPassphrase,
    deleteKeyBackup,
    ensureKeyBackupVersion,
    getKeyRotationStatus,
    rotateKeys,
    getCurrentDeviceId,
    getRotationHistory,
    configureKeyRotation,
    checkNeedsRotation,
    checkKeyValidity,
    revokeOldKeys,
    trustDevice,
    untrustDevice,
    blockDevice,
    unblockDevice,
    getDeviceTrustLevel,
    requestDeviceVerification,
    requestUserVerification,
    startSasVerification: (userId: string, deviceId: string) =>
      matrixVerificationService.startSasVerification(userId, deviceId),
    startSasVerificationWithCurrentUser: (deviceId: string) =>
      matrixVerificationService.startSasVerificationWithCurrentUser(deviceId),
    acceptVerification: (transactionId: string) => matrixVerificationService.acceptVerification(transactionId),
    confirmSas: (transactionId: string) => matrixVerificationService.confirmSas(transactionId),
    cancelVerification: (transactionId: string, reason: string) =>
      matrixVerificationService.cancelVerification(transactionId, reason),
    getPendingVerifications: () => matrixVerificationService.getPendingVerifications(),
    getSasView: (transactionId: string) => matrixVerificationService.getSasView(transactionId),
    waitForSasView: (transactionId: string, options?: { shouldAbort?: () => boolean }) =>
      matrixVerificationService.waitForSasView(transactionId, options),
    waitForDeviceVerified: (
      userId: string,
      deviceId: string,
      options?: { timeoutMs?: number; intervalMs?: number; shouldAbort?: () => boolean }
    ) => matrixVerificationService.waitForDeviceVerified(userId, deviceId, options),
    exportRoomKeys,
    importRoomKeys,
    getUnverifiedDevicesInRoom,
    getUnverifiedDeviceDetailsInRoom,
    getCurrentSessionContext,
    getDeviceFingerprint,
    getHealthStatus,
    registerHealthCallbacks,
    startHealthMonitor,
    stopHealthMonitor
  }
}
