import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useKeyImport } from '@/composables/encryption/useKeyImport'

const { importKeysMock } = vi.hoisted(() => ({
  importKeysMock: vi.fn()
}))

vi.mock('@/services/matrix/crypto/CryptoSDKAdapter', () => ({
  cryptoSDKAdapter: {
    importKeys: importKeysMock
  }
}))

function createFile(content: string): File {
  return {
    name: 'tjg-keys.json',
    text: () => Promise.resolve(content)
  } as unknown as File
}

describe('useKeyImport', () => {
  beforeEach(() => {
    importKeysMock.mockReset()
  })

  it('合法导出文件导入成功并返回导入数量', async () => {
    const payload = JSON.stringify([{ room_id: '!r:test', session_id: 's1', session_key: 'k1' }])
    importKeysMock.mockResolvedValueOnce({ imported: 1, total: 1 }) // fixture-literal-ok: 内部 CryptoSDKAdapter 导入计数桩
    const { importKeysFromFile, isImporting } = useKeyImport()

    const result = await importKeysFromFile(createFile(payload))

    expect(result).toEqual({ ok: true, imported: 1 })
    expect(importKeysMock).toHaveBeenCalledWith(payload)
    expect(isImporting.value).toBe(false)
  })

  it('非法 JSON 文件返回 invalid 原因而非抛出异常', async () => {
    importKeysMock.mockRejectedValueOnce(new Error('[KeyBackup] 备份文件不是合法 JSON: Unexpected token'))
    const { importKeysFromFile } = useKeyImport()

    const result = await importKeysFromFile(createFile('not-json'))

    expect(result).toEqual({ ok: false, reason: 'invalid' })
  })

  it('结构不符合 key 备份格式时返回 invalid 原因', async () => {
    importKeysMock.mockRejectedValueOnce(new Error('[KeyBackup] 导入数据格式无效：room_keys 必须为数组'))
    const { importKeysFromFile } = useKeyImport()

    const result = await importKeysFromFile(createFile('{"room_keys":{}}'))

    expect(result).toEqual({ ok: false, reason: 'invalid' })
  })

  it('文件中没有密钥时返回 empty 原因', async () => {
    importKeysMock.mockResolvedValueOnce({ imported: 0, total: 0 }) // fixture-literal-ok: 内部 CryptoSDKAdapter 导入计数桩
    const { importKeysFromFile } = useKeyImport()

    const result = await importKeysFromFile(createFile('[]'))

    expect(result).toEqual({ ok: false, reason: 'empty' })
  })

  it('SDK 导入异常返回 failed 原因', async () => {
    importKeysMock.mockRejectedValueOnce(new Error('network down'))
    const { importKeysFromFile } = useKeyImport()

    const result = await importKeysFromFile(createFile('[]'))

    expect(result).toEqual({ ok: false, reason: 'failed' })
  })

  it('读取文件失败返回 failed 原因并复位加载态', async () => {
    const brokenFile = {
      name: 'tjg-keys.json',
      text: () => Promise.reject(new Error('read failed'))
    } as unknown as File
    const { importKeysFromFile, isImporting } = useKeyImport()

    const result = await importKeysFromFile(brokenFile)

    expect(result).toEqual({ ok: false, reason: 'failed' })
    expect(isImporting.value).toBe(false)
    expect(importKeysMock).not.toHaveBeenCalled()
  })
})
