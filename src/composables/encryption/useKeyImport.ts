import { ref } from 'vue'
import { cryptoSDKAdapter } from '@/services/matrix/crypto/CryptoSDKAdapter'

/**
 * 密钥导入结果。
 *
 * `disabled` 表示当前未启用加密，`invalid` 表示文件不是合法的密钥导出格式，
 * `empty` 表示解析成功但没有可导入的条目，`failed` 表示读取文件或 SDK 导入过程出现其他异常；
 * 失败原因由调用方翻译成本端文案。
 */
export type KeyImportOutcome =
  | { ok: true; imported: number }
  | { ok: false; reason: 'disabled' | 'invalid' | 'empty' | 'failed' }

/**
 * 房间密钥导入：文件读取 + 解析校验 + SDK 导入的唯一实现。
 *
 * 桌面安全设置页与移动安全设置页共用，解析与导入统一复用
 * `CryptoKeyBackupAdapter.importKeys`，避免两端各写一套校验。
 */
export function useKeyImport() {
  const isImporting = ref(false)

  /**
   * 从本地密钥导出文件导入房间密钥。
   * @param file 用户选择的密钥导出文件（JSON）
   * @returns 导入结果；非法文件不会抛出异常，而是返回失败原因
   */
  async function importKeysFromFile(file: File): Promise<KeyImportOutcome> {
    if (isImporting.value) return { ok: false, reason: 'failed' }
    isImporting.value = true
    try {
      const text = await file.text()
      const { imported } = await cryptoSDKAdapter.importKeys(text)
      if (imported <= 0) return { ok: false, reason: 'empty' }
      return { ok: true, imported }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // parseRoomKeysExport 的校验错误统一带 [KeyBackup] 前缀，与 SDK 导入异常区分
      return { ok: false, reason: message.includes('[KeyBackup]') ? 'invalid' : 'failed' }
    } finally {
      isImporting.value = false
    }
  }

  return { isImporting, importKeysFromFile }
}
