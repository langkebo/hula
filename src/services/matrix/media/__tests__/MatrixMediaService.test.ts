import type { MatrixClient } from 'matrix-js-sdk'
import type { MediaManager } from 'matrix-js-sdk/media'
import type { TelemetryManager } from 'matrix-js-sdk/telemetry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixAttachmentEncryptionService } from '../../crypto/MatrixAttachmentEncryptionService'
import { matrixClientService } from '../../MatrixClientService'
import { decryptAttachment as sdkDecryptAttachment, encryptAttachment as sdkEncryptAttachment } from '../../sdk'
import { matrixMediaService } from '../MatrixMediaService'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

vi.mock('@/utils/ImageUtils', () => ({
  compressImage: vi.fn(),
  isImageFile: vi.fn(() => true),
  formatFileSize: vi.fn((size: number) => `${size} B`)
}))

const cryptoStub = {
  encryptAttachment: sdkEncryptAttachment,
  decryptAttachment: sdkDecryptAttachment
}

const mockClient = {
  getHomeserverUrl: vi.fn(() => 'https://matrix.test'),
  getAccessToken: vi.fn(() => 'token123'),
  getCrypto: vi.fn(() => cryptoStub),
  getMediaManager: vi.fn(() => ({
    uploadContent: vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/uploaded123' })
  })),
  // mxc → http 的真实归属是 ProfileManager（SDK：lib/models/MSC3089Branch.js:137）。
  // 刻意不在 client 本体上提供 mxcUrlToHttp —— 若实现回退成 client.mxcUrlToHttp，解析结果会是 null，用例即红。
  getProfileManager: vi.fn(() => ({
    mxcUrlToHttp: vi.fn((url: string) => url.replace('mxc://', 'https://matrix.test/_matrix/media/r0/download/'))
  }))
}

describe('MatrixMediaService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    vi.spyOn(matrixClientService, 'getTelemetry').mockReturnValue(null)
    vi.spyOn(matrixClientService, 'getHomeserverUrl').mockReturnValue('https://matrix.test')
    vi.spyOn(matrixClientService, 'getAccessToken').mockReturnValue('token123')
  })

  afterEach(() => {
    vi.resetAllMocks()
    vi.unstubAllGlobals()
  })

  describe('setCompressOptions', () => {
    it('should update compress options', () => {
      expect(() =>
        matrixMediaService.setCompressOptions({
          quality: 0.5,
          maxWidth: 800,
          maxHeight: 600
        })
      ).not.toThrow()
    })
  })

  describe('setEnableCompression', () => {
    it('should toggle compression', () => {
      expect(() => {
        matrixMediaService.setEnableCompression(false)
        matrixMediaService.setEnableCompression(true)
      }).not.toThrow()
    })
  })

  describe('uploadFile', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      await expect(matrixMediaService.uploadFile(file)).rejects.toThrow('客户端未初始化')
    })
  })

  describe('uploadImage', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const file = new File(['content'], 'test.png', { type: 'image/png' })
      await expect(matrixMediaService.uploadImage(file)).rejects.toThrow('客户端未初始化')
    })
  })

  describe('uploadVideo', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const file = new File(['content'], 'test.mp4', { type: 'video/mp4' })
      await expect(matrixMediaService.uploadVideo(file)).rejects.toThrow('客户端未初始化')
    })
  })

  describe('uploadAudio', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const file = new File(['content'], 'test.ogg', { type: 'audio/ogg' })
      await expect(matrixMediaService.uploadAudio(file)).rejects.toThrow('客户端未初始化')
    })
  })

  describe('uploadBlob', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const blob = new Blob(['content'], { type: 'application/octet-stream' })
      await expect(matrixMediaService.uploadBlob(blob, 'test.bin', 'application/octet-stream')).rejects.toThrow(
        '客户端未初始化'
      )
    })
  })

  describe('uploadEncryptedFile', () => {
    it('should upload encrypted payload and return Matrix file descriptor', async () => {
      const uploadContent = vi.fn().mockResolvedValue({
        content_uri: 'mxc://matrix.org/encrypted123'
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: () => cryptoStub,
        getMediaManager: () => ({ uploadContent }),
        getProfileManager: () => ({ mxcUrlToHttp: vi.fn() })
      } as unknown as MatrixClient)

      const file = new File(['secret-content'], 'secret.txt', { type: 'text/plain' })
      const result = await matrixMediaService.uploadEncryptedFile(file)

      expect(uploadContent).toHaveBeenCalledTimes(1)
      expect(uploadContent.mock.calls[0]?.[0]).toBeInstanceOf(Blob)
      expect(result).toMatchObject({
        contentUri: 'mxc://matrix.org/encrypted123',
        size: file.size,
        mimetype: 'text/plain',
        encryptedFile: {
          url: 'mxc://matrix.org/encrypted123',
          v: 'v2',
          key: {
            alg: 'A256CTR',
            kty: 'oct'
          }
        }
      })
      expect(result.encryptedFile.hashes.sha256).toMatch(/\S+/)
      expect(result.encryptedFile.iv).toMatch(/\S+/)
    })

    it('should throw when crypto is not enabled on the client', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: () => undefined,
        getMediaManager: () => ({ uploadContent: vi.fn() }),
        getProfileManager: () => ({ mxcUrlToHttp: vi.fn() })
      } as unknown as MatrixClient)

      const file = new File(['secret-content'], 'secret.txt', { type: 'text/plain' })
      await expect(matrixMediaService.uploadEncryptedFile(file)).rejects.toThrow('加密未启用')
    })

    it('should wait for in-flight system-resume reconnect before encrypting', async () => {
      const uploadContent = vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/reconnected123' })
      let cryptoReady = false
      let finishWaiting!: () => void
      const waitForReconnectIdle = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishWaiting = () => {
              cryptoReady = true
              resolve()
            }
          })
      )
      vi.spyOn(matrixClientService, 'waitForReconnectIdle').mockImplementation(waitForReconnectIdle)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getCrypto: () => (cryptoReady ? cryptoStub : undefined),
        getMediaManager: () => ({ uploadContent }),
        getProfileManager: () => ({ mxcUrlToHttp: vi.fn() })
      } as unknown as MatrixClient)

      const file = new File(['secret-content'], 'secret.txt', { type: 'text/plain' })
      let settled = false
      const uploadPromise = matrixMediaService.uploadEncryptedFile(file).finally(() => {
        settled = true
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(waitForReconnectIdle).toHaveBeenCalledTimes(1)
      expect(settled).toBe(false)

      finishWaiting()
      const result = await uploadPromise
      expect(result.contentUri).toBe('mxc://matrix.org/reconnected123')
      expect(uploadContent).toHaveBeenCalledTimes(1)
    })
  })

  describe('downloadEncryptedFileBytes', () => {
    it('should download ciphertext and decrypt it back to plaintext', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)
      const sourceFile = new File(['secret-content'], 'secret.txt', { type: 'text/plain' })
      const encryptedPayload = await matrixAttachmentEncryptionService.encryptAttachment(sourceFile, cryptoStub)
      const ciphertext = await encryptedPayload.encryptedData.arrayBuffer()
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(ciphertext, {
          status: 200
        })
      )

      vi.stubGlobal('fetch', fetchMock)

      const result = await matrixMediaService.downloadEncryptedFileBytes({
        ...encryptedPayload.encryptedFile,
        url: 'https://example.com/encrypted.bin'
      })

      expect(fetchMock).toHaveBeenCalled()
      expect(fetchMock.mock.calls[0]?.[0]).toBe('https://example.com/encrypted.bin')
      expect(new TextDecoder().decode(result)).toBe('secret-content')
    })
  })

  describe('signed media download', () => {
    const expires = Math.floor(Date.now() / 1000) + 300
    const signedParams = { serverName: 'matrix.test', mediaId: 'media1', signature: 'sig', expires }
    const signedUrl =
      'https://matrix.test/_matrix/media/v3/download_signed/matrix.test/media1?signature=sig&expires=1893456000'

    const signedClient = {
      getMediaManager: () => ({ getDownloadUrl: vi.fn(() => signedUrl) })
    } as unknown as MatrixClient

    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      expect(() => matrixMediaService.getSignedMediaDownloadUrl(signedParams)).toThrow('客户端未初始化')
      await expect(matrixMediaService.downloadSignedFileBytes(signedParams)).rejects.toThrow('客户端未初始化')
    })

    it('should build the signed download url through the SDK media manager', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(signedClient)

      expect(matrixMediaService.getSignedMediaDownloadUrl(signedParams)).toBe(signedUrl)
    })

    it('should download signed media bytes without an Authorization header', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(signedClient)
      const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)

      const result = await matrixMediaService.downloadSignedFileBytes(signedParams)

      expect(fetchMock).toHaveBeenCalledWith(signedUrl, expect.objectContaining({}))
      expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.headers).toBeUndefined()
      expect(result).toEqual(new Uint8Array([1, 2, 3]))
    })

    it('should propagate download failures', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(signedClient)
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('denied', { status: 403 })))

      await expect(matrixMediaService.downloadSignedFileBytes(signedParams)).rejects.toThrow()
    })

    it('should throw when the signature has expired', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(signedClient)

      expect(() =>
        matrixMediaService.getSignedMediaDownloadUrl({
          ...signedParams,
          expires: Math.floor(Date.now() / 1000) - 1
        })
      ).toThrow()
    })
  })

  describe('getMediaUrl', () => {
    it('should return null for invalid mxc url', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      expect(matrixMediaService.getMediaUrl('')).toBeNull()
      expect(matrixMediaService.getMediaUrl('https://example.com/image.png')).toBeNull()
    })

    it('should throw error when client is not initialized', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      expect(() => matrixMediaService.getMediaUrl('mxc://matrix.org/abc123')).toThrow('客户端未初始化')
    })
  })

  describe('getThumbnailUrl', () => {
    it('should return null for invalid mxc url', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(mockClient as unknown as MatrixClient)

      expect(matrixMediaService.getThumbnailUrl('', 100, 100)).toBeNull()
      expect(matrixMediaService.getThumbnailUrl('invalid-url', 100, 100)).toBeNull()
    })

    it('should throw error when client is not initialized', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      expect(() => matrixMediaService.getThumbnailUrl('mxc://matrix.org/abc123', 100, 100)).toThrow('客户端未初始化')
    })
  })

  describe('successful uploads', () => {
    beforeEach(() => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          uploadContent: vi.fn().mockResolvedValue({
            content_uri: 'mxc://matrix.org/uploaded123'
          })
        }),
        getProfileManager: () => ({
          mxcUrlToHttp: vi.fn().mockReturnValue('https://matrix.org/media/uploaded123')
        })
      } as unknown as MatrixClient)
      vi.mocked(matrixClientService.getTelemetry).mockReturnValue({
        trackMediaUploaded: vi.fn()
      } as unknown as TelemetryManager)
    })

    it('should upload file successfully', async () => {
      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      const result = await matrixMediaService.uploadFile(file)

      expect(result.contentUri).toBe('mxc://matrix.org/uploaded123')
      expect(result.mimetype).toBe('text/plain')
    })

    it('should derive mimetype from the file name when file.type is empty', async () => {
      const uploadContent = vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/uploaded123' })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ uploadContent }),
        getProfileManager: () => ({ mxcUrlToHttp: vi.fn() })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.uploadFile(new File(['content'], '季度报告.PDF'))

      expect(result.mimetype).toBe('application/pdf')
      expect(uploadContent).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ type: 'application/pdf' }))
    })

    it('should sniff the file header when neither type nor extension is available', async () => {
      const uploadContent = vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/uploaded123' })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ uploadContent }),
        getProfileManager: () => ({ mxcUrlToHttp: vi.fn() })
      } as unknown as MatrixClient)

      const file = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], 'screenshot')
      const result = await matrixMediaService.uploadFile(file)

      expect(result.mimetype).toBe('image/png')
      expect(uploadContent).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ type: 'image/png' }))
    })

    it('should forward upload progress to callback', async () => {
      // MediaManager.uploadContent passes opts to http.uploadContent which reads
      // opts.progressHandler (not opts.progress). The mock simulates this behavior.
      const uploadContent = vi
        .fn()
        .mockImplementation(
          async (_file: File, opts?: { progressHandler?: (progress: { loaded: number; total: number }) => void }) => {
            opts?.progressHandler?.({ loaded: 25, total: 100 })
            opts?.progressHandler?.({ loaded: 100, total: 100 })
            return { content_uri: 'mxc://matrix.org/uploaded123' }
          }
        )

      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ uploadContent }),
        getProfileManager: () => ({
          mxcUrlToHttp: vi.fn().mockReturnValue('https://matrix.org/media/uploaded123')
        })
      } as unknown as MatrixClient)

      const onProgress = vi.fn()
      const file = new File(['content'], 'test.txt', { type: 'text/plain' })

      await matrixMediaService.uploadFile(file, onProgress)

      expect(onProgress).toHaveBeenNthCalledWith(1, 25)
      expect(onProgress).toHaveBeenNthCalledWith(2, 100)
    })

    it('should get media url successfully', () => {
      const url = matrixMediaService.getMediaUrl('mxc://matrix.org/abc123')
      expect(url).toBe('https://matrix.org/media/uploaded123')
    })

    it('should get thumbnail url with dimensions', () => {
      const url = matrixMediaService.getThumbnailUrl('mxc://matrix.org/abc123', 100, 100)
      expect(url).toBe('https://matrix.org/media/uploaded123')
    })

    // 回归防护：client 级方法缺失时（旧 SDK / manager 未装载）必须回退 ProfileManager。
    // SDK-1（2026-11-05）后 client.mxcUrlToHttp 已存在，故「优先 client」由下一条用例锁住。
    it('把尺寸按 (width, height, "scale") 传给 ProfileManager.mxcUrlToHttp', () => {
      const mxcUrlToHttp = vi.fn().mockReturnValue('https://matrix.org/media/thumb')
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getProfileManager: () => ({ mxcUrlToHttp })
      } as unknown as MatrixClient)

      expect(matrixMediaService.getThumbnailUrl('mxc://matrix.org/abc123', 64, 48)).toBe(
        'https://matrix.org/media/thumb'
      )
      expect(mxcUrlToHttp).toHaveBeenCalledWith('mxc://matrix.org/abc123', 64, 48, 'scale')
    })

    // SDK-1（2026-11-05）：client.mxcUrlToHttp 已由 SDK 本体提供（与 content-repo 共用实现），
    // 不再是「幻影方法」。此前的判据「有 client.mxcUrlToHttp 就返回 null」已失效 —— 它会把正常
    // 解析路径一起否掉。现锁「优先用它、不触碰 ProfileManager」。
    it('优先使用 client.mxcUrlToHttp（不触碰 ProfileManager）', () => {
      const direct = vi.fn().mockReturnValue('https://matrix.org/media/direct')
      const fromManager = vi.fn().mockReturnValue('https://matrix.org/media/from-manager')
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        mxcUrlToHttp: direct,
        getProfileManager: () => ({ mxcUrlToHttp: fromManager })
      } as unknown as MatrixClient)

      expect(matrixMediaService.getMediaUrl('mxc://matrix.org/abc123')).toBe('https://matrix.org/media/direct')
      expect(direct).toHaveBeenCalledWith('mxc://matrix.org/abc123')
      expect(fromManager).not.toHaveBeenCalled()
    })

    it('两种解析能力都不可用时返回 null（绝不把 mxc:// 原样返回）', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({} as unknown as MatrixClient)

      expect(matrixMediaService.getMediaUrl('mxc://matrix.org/abc123')).toBeNull()
    })
  })

  describe('getMediaConfig', () => {
    it('should get media config via MediaManager.getMediaConfig(false)', async () => {
      const getMediaConfig = vi.fn().mockResolvedValue({ 'm.upload.size': 52428800 })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ getMediaConfig })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getMediaConfig()

      expect(getMediaConfig).toHaveBeenCalledWith(false)
      expect(result['m.upload.size']).toBe(52428800)
    })

    it('should throw on error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaConfig: vi.fn().mockRejectedValue(new Error('fail'))
        })
      } as unknown as MatrixClient)

      await expect(matrixMediaService.getMediaConfig()).rejects.toThrow('fail')
    })
  })

  describe('getAuthenticatedMediaConfig', () => {
    it('should get authenticated media config via MediaManager.getMediaConfig(true)', async () => {
      const getMediaConfig = vi.fn().mockResolvedValue({ authenticated_media: true })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ getMediaConfig })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getAuthenticatedMediaConfig()

      expect(getMediaConfig).toHaveBeenCalledWith(true)
      expect(result?.authenticated_media).toBe(true)
    })

    it('should return null on error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaConfig: vi.fn().mockRejectedValue(new Error('fail'))
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getAuthenticatedMediaConfig()
      expect(result).toBeNull()
    })
  })

  describe('deleteMedia', () => {
    it('should delete media via MediaManager.deleteMedia', async () => {
      const deleteMedia = vi.fn().mockResolvedValue(undefined)
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ deleteMedia })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.deleteMedia('matrix.org', 'media123')

      expect(deleteMedia).toHaveBeenCalledWith('matrix.org', 'media123')
      expect(result).toBe(true)
    })

    it('should throw on delete error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          deleteMedia: vi.fn().mockRejectedValue(new Error('forbidden'))
        })
      } as unknown as MatrixClient)

      await expect(matrixMediaService.deleteMedia('matrix.org', 'media123')).rejects.toThrow('forbidden')
    })
  })

  describe('getQuotaAlerts', () => {
    it('should get quota alerts via MediaManager.getMediaQuotaAlerts', async () => {
      const getMediaQuotaAlerts = vi.fn().mockResolvedValue({
        alerts: [{ alert_id: 'a1', alert_type: 'warning' }]
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ getMediaQuotaAlerts })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaAlerts()

      expect(getMediaQuotaAlerts).toHaveBeenCalledTimes(1)
      expect(result).toEqual({ ok: true, alerts: [{ alert_id: 'a1', alert_type: 'warning' }] })
    })

    it('should return failure reason on error instead of empty array', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaQuotaAlerts: vi.fn().mockRejectedValue(new Error('fail'))
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaAlerts()
      // 失败不能折叠成 []，否则 UI 会把「取不到告警」画成「暂无告警」
      expect(result).toEqual({ ok: false, reason: 'unavailable' })
    })

    it('should classify missing endpoint as unsupported', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaQuotaAlerts: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { statusCode: 404 }))
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaAlerts()
      expect(result).toEqual({ ok: false, reason: 'unsupported' })
    })
  })

  describe('checkQuota', () => {
    it('should check quota via MediaManager.checkMediaQuota', async () => {
      const checkMediaQuota = vi.fn().mockResolvedValue({
        limit: 104857600,
        used: 52428800,
        remaining: 52428800,
        rule: 'default'
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ checkMediaQuota })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.checkQuota()

      expect(checkMediaQuota).toHaveBeenCalledTimes(1)
      expect(result?.limit).toBe(104857600)
      expect(result?.used).toBe(52428800)
      expect(result?.remaining).toBe(52428800)
      expect(result?.unlimited).toBe(false)
    })

    it('should treat unlimited quota (limit=0 && unlimited) as valid, not unavailable', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          checkMediaQuota: vi.fn().mockResolvedValue({
            limit: 0,
            used: 52428800,
            remaining: null,
            unlimited: true,
            limit_source: 'none',
            max_file_size: 104857600
          })
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.checkQuota()

      expect(result).toMatchObject({
        limit: 0,
        used: 52428800,
        remaining: null,
        unlimited: true,
        limitSource: 'none',
        maxFileSize: 104857600
      })
    })

    it('should fall back to limit-used when remaining is missing', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          checkMediaQuota: vi.fn().mockResolvedValue({ limit: 1000, used: 400 })
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.checkQuota()
      expect(result?.remaining).toBe(600)
    })

    it('should return null when limit<=0 without the unlimited flag', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          checkMediaQuota: vi.fn().mockResolvedValue({ limit: 0, used: 0, remaining: 0 })
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.checkQuota()
      expect(result).toBeNull()
    })

    it('should return null on error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          checkMediaQuota: vi.fn().mockRejectedValue(new Error('fail'))
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.checkQuota()
      expect(result).toBeNull()
    })
  })

  describe('getQuotaStats', () => {
    it('should get quota stats via MediaManager.getMediaQuotaStats', async () => {
      const getMediaQuotaStats = vi.fn().mockResolvedValue({
        user_id: '@test:example.com',
        storage_bytes: 52428800,
        media_count: 42,
        limit_bytes: 104857600,
        statistics: {}
      })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ getMediaQuotaStats })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaStats()

      expect(getMediaQuotaStats).toHaveBeenCalledTimes(1)
      expect(result.ok).toBe(true)
      expect(result.ok && result.stats.storageBytes).toBe(52428800)
      expect(result.ok && result.stats.mediaCount).toBe(42)
      expect(result.ok && result.stats.limitBytes).toBe(104857600)
    })

    it('should prefer effective_limit_bytes and expose unlimited / limit_source', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaQuotaStats: vi.fn().mockResolvedValue({
            user_id: '@test:example.com',
            storage_bytes: 52428800,
            media_count: 42,
            limit_bytes: 0,
            effective_limit_bytes: 104857600,
            unlimited: false,
            limit_source: 'server',
            max_file_size: 10485760,
            statistics: {}
          })
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaStats()

      expect(result.ok).toBe(true)
      expect(result.ok && result.stats.limitBytes).toBe(104857600)
      expect(result.ok && result.stats.limitSource).toBe('server')
      expect(result.ok && result.stats.unlimited).toBe(false)
      expect(result.ok && result.stats.maxFileSize).toBe(10485760)
    })

    it('should mark stats as unlimited when the server reports no limit', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaQuotaStats: vi.fn().mockResolvedValue({
            user_id: '@test:example.com',
            storage_bytes: 1024,
            media_count: 1,
            limit_bytes: 0,
            effective_limit_bytes: 0,
            unlimited: true,
            limit_source: 'none',
            statistics: {}
          })
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaStats()
      expect(result.ok && result.stats.unlimited).toBe(true)
      expect(result.ok && result.stats.limitBytes).toBe(0)
    })

    it('should report unavailable (not null) on generic error', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaQuotaStats: vi.fn().mockRejectedValue(new Error('fail'))
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaStats()
      expect(result).toEqual({ ok: false, reason: 'unavailable' })
    })

    it('should report unsupported when the homeserver has no quota endpoint', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({
          getMediaQuotaStats: vi
            .fn()
            .mockRejectedValue(Object.assign(new Error('not found'), { errorCode: 'M_UNRECOGNIZED', statusCode: 404 }))
        })
      } as unknown as MatrixClient)

      const result = await matrixMediaService.getQuotaStats()
      expect(result).toEqual({ ok: false, reason: 'unsupported' })
    })
  })

  describe('uploadContentWithId', () => {
    it('should throw error when client is not initialized', async () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)

      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      await expect(matrixMediaService.uploadContentWithId('server', 'id', file)).rejects.toThrow('客户端未初始化')
    })

    it('should upload content with id via MediaManager.uploadContentWithId', async () => {
      const uploadContentWithId = vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/named123' })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ uploadContentWithId })
      } as unknown as MatrixClient)

      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      const result = await matrixMediaService.uploadContentWithId('matrix.org', 'named-id', file)

      expect(uploadContentWithId).toHaveBeenCalledWith('matrix.org', 'named-id', file, 'text/plain')
      expect(result.contentUri).toBe('mxc://matrix.org/named123')
      expect(result.mimetype).toBe('text/plain')
    })

    it('should derive mimetype from the file name when file.type is empty', async () => {
      const uploadContentWithId = vi.fn().mockResolvedValue({ content_uri: 'mxc://matrix.org/named123' })
      vi.mocked(matrixClientService.getClient).mockReturnValue({
        getMediaManager: () => ({ uploadContentWithId })
      } as unknown as MatrixClient)

      const file = new File(['content'], 'report.pdf')
      const result = await matrixMediaService.uploadContentWithId('matrix.org', 'named-id', file)

      expect(uploadContentWithId).toHaveBeenCalledWith('matrix.org', 'named-id', file, 'application/pdf')
      expect(result.mimetype).toBe('application/pdf')
    })
  })
})

describe('getMedia (private accessor)', () => {
  it('returns the MediaManager instance from the current client', () => {
    const mediaManager = { previewUrl: vi.fn() } as unknown as MediaManager
    vi.mocked(matrixClientService.getClient).mockReturnValue({
      getMediaManager: vi.fn(() => mediaManager)
    } as unknown as MatrixClient)

    // 通过反射验证 getMedia 返回值
    const svc = matrixMediaService as unknown as { getMedia: () => MediaManager }
    expect(svc.getMedia()).toBe(mediaManager)
  })
})
