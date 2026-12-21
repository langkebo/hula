import { computed, ref } from 'vue'
import type { KeyBackupTrustStatus } from '@/services/matrix/crypto/keyBackupTypes'
import { matrixCryptoService } from '@/services/matrix/crypto/MatrixCryptoService'
import { useEncryptionStore } from '@/stores/domains/settings/encryption'
import { useKeyExport } from './useKeyExport'
import { type KeyImportOutcome, useKeyImport } from './useKeyImport'

/** 备份摘要：version 为空表示服务端未返回版本号 */
interface SecurityBackupInfo {
  version: string | null
  count: number
}

/** 恢复密钥导出结果：失败原因由调用方翻译成本端文案 */
type RecoveryKeyExportResult = { ok: true } | { ok: false; reason: 'encryption-disabled' | 'empty' }

/** 备份信任状态兜底（加密未初始化或旧测试 mock 未提供时） */
const UNAVAILABLE_BACKUP_TRUST: KeyBackupTrustStatus = {
  level: 'unavailable',
  trusted: false,
  matchesDecryptionKey: false,
  version: null
}

/**
 * 安全设置的共享状态与动作（桌面 Settings → 安全 / 移动 我的 → 安全）。
 *
 * 两端此前各自从 `encryptionStore` 推导「加密开关 / 交叉签名 / 备份状态」，
 * 并各自实现恢复密钥导出的前置判断 —— 判定口径一旦分叉，同一账号在两端
 * 会显示不同的安全状态。这里只收敛**判定与数据**，提示文案与控件仍由各端负责。
 */
export function useSecuritySettings() {
  const encryptionStore = useEncryptionStore()
  const { isExporting, exportKeys } = useKeyExport()
  const { isImporting, importKeysFromFile } = useKeyImport()

  /** 设备密钥刷新是否进行中（用于按钮 loading 与防重入） */
  const deviceKeysRefreshing = ref(false)

  const encryptionEnabled = computed(() => encryptionStore.encryptionEnabled)
  const securityKeyConfigured = computed(() => encryptionStore.securityKeyEstablished)
  const hasBackup = computed(() => encryptionStore.backupEnabled)
  const backupInfo = computed<SecurityBackupInfo | null>(() =>
    encryptionStore.backupEnabled
      ? { version: encryptionStore.backupVersion || null, count: encryptionStore.backupKeyCount }
      : null
  )
  const backupLoading = computed(() => encryptionStore.loading)
  const backupTrust = computed<KeyBackupTrustStatus>(() => encryptionStore.backupTrust ?? UNAVAILABLE_BACKUP_TRUST)

  /** 拉取加密 + 备份聚合状态（内部 allSettled，单项失败不影响其余项） */
  async function refreshEncryptionStatus(): Promise<void> {
    await encryptionStore.loadEncryptionStatus()
  }

  /** 备份创建/恢复完成后只刷新备份分支，避免整页状态重载 */
  async function refreshBackupStatus(): Promise<void> {
    await encryptionStore.loadBackupStatus()
  }

  /** 安全密钥创建成功的本地标记（服务端状态由下次 refresh 校准） */
  function markSecurityKeyConfigured(): void {
    encryptionStore.markSecurityKeyConfigured()
  }

  /**
   * 导出房间恢复密钥。
   *
   * 未开启加密时直接返回 `encryption-disabled`，而不是让 SDK 导出空内容 ——
   * 否则两端只能显示「导出失败/为空」，用户看不出根因。
   * SDK 异常仍向上抛出，由调用方决定日志与提示。
   */
  async function exportRecoveryKeys(fileName: string): Promise<RecoveryKeyExportResult> {
    if (!encryptionEnabled.value) return { ok: false, reason: 'encryption-disabled' }
    const data = await exportKeys(fileName)
    return data ? { ok: true } : { ok: false, reason: 'empty' }
  }

  /**
   * 从导出文件导入房间密钥（与导出共用同一套格式，形成导出-导入闭环）。
   *
   * 未开启加密时直接返回 `disabled`；文件读取、解析与导入异常均
   * 转为失败原因返回，由调用方翻译成本端提示。
   */
  async function importRecoveryKeys(file: File): Promise<KeyImportOutcome> {
    if (!encryptionEnabled.value) return { ok: false, reason: 'disabled' }
    return importKeysFromFile(file)
  }

  /**
   * 触发 SDK 重新拉取所有已知用户的设备密钥（修复过期设备密钥缓存）。
   *
   * 返回 `false` 表示加密未启用、SDK 不支持或上一次刷新仍在进行中。
   * SDK 异常向上抛出，由调用方决定日志与提示。
   */
  async function refreshTrackedDeviceKeys(): Promise<boolean> {
    if (deviceKeysRefreshing.value) return false
    deviceKeysRefreshing.value = true
    try {
      return await matrixCryptoService.refreshTrackedDeviceKeys()
    } finally {
      deviceKeysRefreshing.value = false
    }
  }

  return {
    encryptionEnabled,
    securityKeyConfigured,
    hasBackup,
    backupInfo,
    backupLoading,
    backupTrust,
    exportLoading: isExporting,
    importLoading: isImporting,
    deviceKeysRefreshing,
    refreshEncryptionStatus,
    refreshBackupStatus,
    markSecurityKeyConfigured,
    exportRecoveryKeys,
    importRecoveryKeys,
    refreshTrackedDeviceKeys
  }
}
