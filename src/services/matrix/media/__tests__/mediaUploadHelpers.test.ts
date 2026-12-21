import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chunkUploadService } from '@/services/performance/ChunkUploadService'
import type { MediaManager } from '../../sdk'
import { createUploadOptions, isPayloadTooLarge, uploadContentWithChunkFallback } from '../mediaUploadHelpers'

vi.mock('@/services/performance/ChunkUploadService', () => ({
  chunkUploadService: {
    upload: vi.fn()
  }
}))

describe('createUploadOptions', () => {
  it('should set type, name and includeFilename', () => {
    const opts = createUploadOptions('image/png', undefined, 'a.png', true)
    expect(opts.type).toBe('image/png')
    expect(opts.name).toBe('a.png')
    expect(opts.includeFilename).toBe(true)
    expect(opts.progressHandler).toBeUndefined()
  })

  it('should default includeFilename to true', () => {
    const opts = createUploadOptions('image/png')
    expect(opts.includeFilename).toBe(true)
  })

  it('should not include name when filename undefined', () => {
    const opts = createUploadOptions('image/png', undefined, undefined, true)
    expect(opts.name).toBeUndefined()
  })

  it('should report rounded percentage via progressHandler', () => {
    const onProgress = vi.fn()
    const opts = createUploadOptions('image/png', onProgress, undefined, true)

    opts.progressHandler?.({ loaded: 50, total: 100 })
    expect(onProgress).toHaveBeenCalledWith(50)

    opts.progressHandler?.({ loaded: 33, total: 100 })
    expect(onProgress).toHaveBeenCalledWith(33)
  })

  it('should skip progress reporting when total is 0', () => {
    const onProgress = vi.fn()
    const opts = createUploadOptions('image/png', onProgress, undefined, true)

    opts.progressHandler?.({ loaded: 10, total: 0 })
    expect(onProgress).not.toHaveBeenCalled()
  })
})

describe('isPayloadTooLarge', () => {
  it('should return true for httpStatus 413', () => {
    expect(isPayloadTooLarge({ httpStatus: 413 })).toBe(true)
  })

  it('should return true for errcode M_TOO_LARGE', () => {
    expect(isPayloadTooLarge({ errcode: 'M_TOO_LARGE' })).toBe(true)
  })

  it('should return false for other errors', () => {
    expect(isPayloadTooLarge({ httpStatus: 500 })).toBe(false)
    expect(isPayloadTooLarge(new Error('x'))).toBe(false)
    expect(isPayloadTooLarge(null)).toBe(false)
  })
})

describe('uploadContentWithChunkFallback', () => {
  const upload = chunkUploadService.upload as ReturnType<typeof vi.fn>

  beforeEach(() => {
    upload.mockReset()
  })

  it('should return content_uri from MediaManager upload', async () => {
    const getMedia = () =>
      ({ uploadContent: vi.fn().mockResolvedValue({ content_uri: 'mxc://ok' }) }) as unknown as MediaManager

    await expect(uploadContentWithChunkFallback(getMedia, new File(['x'], 'a.txt'), {})).resolves.toBe('mxc://ok')
  })

  it('should handle string upload response', async () => {
    const getMedia = () => ({ uploadContent: vi.fn().mockResolvedValue('mxc://str') }) as unknown as MediaManager

    await expect(uploadContentWithChunkFallback(getMedia, new File(['x'], 'a.txt'), {})).resolves.toBe('mxc://str')
  })

  it('should fall back to chunk upload on 413', async () => {
    const getMedia = () =>
      ({ uploadContent: vi.fn().mockRejectedValue({ httpStatus: 413 }) }) as unknown as MediaManager
    upload.mockResolvedValue({ mxcUrl: 'mxc://chunk' })

    await expect(uploadContentWithChunkFallback(getMedia, new File(['x'], 'a.txt'), {})).resolves.toBe('mxc://chunk')
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('真实主动取消的 AbortError 原样抛出，不回退分片也不再直传', async () => {
    const abortError = new Error('aborted')
    abortError.name = 'AbortError'
    const getMedia = () => ({ uploadContent: vi.fn().mockRejectedValue(abortError) }) as unknown as MediaManager

    await expect(uploadContentWithChunkFallback(getMedia, new File(['x'], 'a.txt'), {})).rejects.toBe(abortError)
    expect(upload).not.toHaveBeenCalled()
  })

  it('断网/status 0 的 ConnectionError 原样抛出（交上层正常失败/可重试提示），不回退分片', async () => {
    const connectionError = Object.assign(new Error('network down'), { name: 'ConnectionError', httpStatus: 0 })
    const getMedia = () => ({ uploadContent: vi.fn().mockRejectedValue(connectionError) }) as unknown as MediaManager

    await expect(uploadContentWithChunkFallback(getMedia, new File(['x'], 'a.txt'), {})).rejects.toBe(connectionError)
    expect(upload).not.toHaveBeenCalled()
  })

  it('should rethrow other errors', async () => {
    const getMedia = () => ({ uploadContent: vi.fn().mockRejectedValue(new Error('boom')) }) as unknown as MediaManager

    await expect(uploadContentWithChunkFallback(getMedia, new File(['x'], 'a.txt'), {})).rejects.toThrow('boom')
  })
})
