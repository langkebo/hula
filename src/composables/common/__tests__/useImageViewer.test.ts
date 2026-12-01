import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MsgEnum } from '@/enums'
import { useImageViewer } from '../useImageViewer'

const {
  getByLabelMock,
  createWebviewWindowMock,
  sendWindowPayloadMock,
  getMediaUrlMock,
  checkFileExistsMock,
  getFileStatusMock,
  downloadEncryptedFileMock,
  updateFileStatusMock,
  resetImageListMock,
  getFilesMetaMock,
  emitMock,
  showMock,
  setFocusMock
} = vi.hoisted(() => ({
  getByLabelMock: vi.fn(),
  createWebviewWindowMock: vi.fn(),
  sendWindowPayloadMock: vi.fn(),
  getMediaUrlMock: vi.fn(),
  checkFileExistsMock: vi.fn(),
  getFileStatusMock: vi.fn(),
  downloadEncryptedFileMock: vi.fn(),
  updateFileStatusMock: vi.fn(),
  resetImageListMock: vi.fn(),
  getFilesMetaMock: vi.fn(),
  emitMock: vi.fn(),
  showMock: vi.fn(),
  setFocusMock: vi.fn()
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getByLabel: getByLabelMock
  }
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]))
}))

vi.mock('@/composables/common/useWindow', () => ({
  useWindow: () => ({
    createWebviewWindow: createWebviewWindowMock,
    sendWindowPayload: sendWindowPayloadMock
  })
}))

vi.mock('@/services/matrix/media/MatrixMediaService', () => ({
  matrixMediaService: {
    getMediaUrl: getMediaUrlMock
  }
}))

const messageMap: Record<string, unknown> = {}

vi.mock('@/stores/domains/chat/chat', () => ({
  useChatStore: () => ({
    currentMessageMap: messageMap
  })
}))

vi.mock('@/stores/domains/widget/fileDownload', () => ({
  useFileDownloadStore: () => ({
    checkFileExists: checkFileExistsMock,
    getFileStatus: getFileStatusMock,
    downloadEncryptedFile: downloadEncryptedFileMock,
    updateFileStatus: updateFileStatusMock
  })
}))

vi.mock('@/stores/domains/widget/imageViewer', () => ({
  useImageViewer: () => ({
    resetImageList: resetImageListMock
  })
}))

vi.mock('@/utils/PathUtil', () => ({
  getFilesMeta: getFilesMetaMock
}))

const ENCRYPTED_FILE = {
  url: 'mxc://server/cipher',
  v: 'v2',
  key: { kty: 'oct', k: 'secret' },
  iv: 'iv',
  hashes: { sha256: 'hash' }
}

const setMessage = (url: string, body: Record<string, unknown>) => {
  messageMap[url] = {
    message: {
      type: MsgEnum.IMAGE,
      body: { url, ...body }
    }
  }
}

const getPayload = () =>
  sendWindowPayloadMock.mock.calls[0][1] as {
    list: string[]
    index: number
    originalList: string[]
    localPaths: string[]
    mimeTypes: string[]
    encryptedFiles: (Record<string, unknown> | null)[]
    fileNames: string[]
  }

// jsdom 不会真正加载图片，用可控的 Image 桩让尺寸探测立即返回
class MockImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 100
  naturalHeight = 80
  width = 100
  height = 80
  set src(_value: string) {
    setTimeout(() => this.onload?.(), 0)
  }
}

describe('useImageViewer 独立窗口载荷', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', MockImage)
    vi.clearAllMocks()
    for (const key of Object.keys(messageMap)) {
      delete messageMap[key]
    }
    getByLabelMock.mockResolvedValue(null)
    getMediaUrlMock.mockReturnValue('https://server/_matrix/media/plain')
    checkFileExistsMock.mockResolvedValue(false)
    getFileStatusMock.mockReturnValue(null)
    getFilesMetaMock.mockResolvedValue([{ exists: true }])
  })

  it('加密图不回退密文地址，并携带加密描述与本地路径', async () => {
    setMessage('mxc://server/cipher', {
      mimetype: 'image/png',
      fileName: 'secret.png',
      localPath: '/data/encrypted/secret.png',
      encryptedFile: ENCRYPTED_FILE
    })

    await useImageViewer().openImageViewer('mxc://server/cipher')

    const payload = getPayload()
    // 远端密文地址绝不能作为展示地址下发
    expect(payload.list).toEqual([''])
    expect(payload.originalList).toEqual(['mxc://server/cipher'])
    expect(payload.localPaths).toEqual(['/data/encrypted/secret.png'])
    expect(payload.encryptedFiles[0]).toEqual(ENCRYPTED_FILE)
    expect(payload.fileNames).toEqual(['secret.png'])
    expect(getMediaUrlMock).not.toHaveBeenCalled()
  })

  it('消息体 localPath 已失效时不下发本地路径', async () => {
    getFilesMetaMock.mockResolvedValue([{ exists: false }])
    setMessage('mxc://server/cipher', {
      encryptedFile: ENCRYPTED_FILE,
      localPath: '/data/encrypted/missing.png'
    })

    await useImageViewer().openImageViewer('mxc://server/cipher')

    const payload = getPayload()
    expect(payload.localPaths).toEqual([''])
    expect(payload.list).toEqual([''])
  })

  it('未加密 mxc 图片解析为可加载的 HTTP 地址，原始地址保留用于另存为', async () => {
    setMessage('mxc://server/plain', { mimetype: 'image/jpeg' })

    await useImageViewer().openImageViewer('mxc://server/plain')

    const payload = getPayload()
    expect(payload.list).toEqual(['https://server/_matrix/media/plain'])
    expect(payload.originalList).toEqual(['mxc://server/plain'])
    expect(payload.encryptedFiles[0]).toBeNull()
  })

  it('mxc 解析失败时回退原始地址，不阻断查看器打开', async () => {
    getMediaUrlMock.mockImplementation(() => {
      throw new Error('客户端未初始化')
    })
    setMessage('mxc://server/plain', {})

    await useImageViewer().openImageViewer('mxc://server/plain')

    expect(getPayload().list).toEqual(['mxc://server/plain'])
  })

  it('自定义图片列表按原始地址定位索引，避免错位', async () => {
    setMessage('mxc://server/a', {})
    setMessage('mxc://server/b', {})

    await useImageViewer().openImageViewer('mxc://server/b', [MsgEnum.IMAGE], ['mxc://server/a', 'mxc://server/b'])

    const payload = getPayload()
    expect(payload.originalList).toEqual(['mxc://server/a', 'mxc://server/b'])
    expect(payload.index).toBe(1)
    expect(resetImageListMock).toHaveBeenCalledWith(payload.list, 1, ['mxc://server/a', 'mxc://server/b'])
  })

  it('已存在查看器窗口时刷新载荷并通知窗口更新', async () => {
    getByLabelMock.mockResolvedValue({
      emit: emitMock,
      show: showMock,
      setFocus: setFocusMock
    })
    setMessage('mxc://server/plain', {})

    await useImageViewer().openImageViewer('mxc://server/plain')

    expect(sendWindowPayloadMock).toHaveBeenCalledTimes(1)
    expect(emitMock).toHaveBeenCalledWith('update-image', expect.objectContaining({ index: 0 }))
    expect(createWebviewWindowMock).not.toHaveBeenCalled()
  })
})
