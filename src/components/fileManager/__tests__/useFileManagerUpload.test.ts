import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type Ref, ref } from 'vue'
import { MsgEnum } from '@/enums'
import { TauriCommand } from '@/enums/tauri'
import { useFileManagerUpload } from '../useFileManagerUpload'

const {
  showFeedbackMock,
  ensureSessionReadyMock,
  getSessionListMock,
  uploadFileMock,
  uploadEncryptedFileMock,
  sendStructuredMessageMock,
  requireRoomEncryptionStateMock,
  invokeSilentlyMock,
  getUserIdMock,
  waitForSlidingSyncReadyMock,
  retryLoadMock
} = vi.hoisted(() => ({
  showFeedbackMock: vi.fn(),
  ensureSessionReadyMock: vi.fn(),
  getSessionListMock: vi.fn(),
  uploadFileMock: vi.fn(),
  uploadEncryptedFileMock: vi.fn(),
  sendStructuredMessageMock: vi.fn(),
  requireRoomEncryptionStateMock: vi.fn(),
  invokeSilentlyMock: vi.fn(),
  getUserIdMock: vi.fn(),
  waitForSlidingSyncReadyMock: vi.fn(),
  retryLoadMock: vi.fn()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string>) => (params ? `${key}:${JSON.stringify(params)}` : key)
  })
}))

vi.mock('@/composables/common/useActionFeedback', () => ({
  useActionFeedback: () => ({ showFeedback: showFeedbackMock, showError: vi.fn() })
}))

vi.mock('@/composables/common/useWindowSessionReady', () => ({
  useWindowSessionReady: () => ({ ensureSessionReady: ensureSessionReadyMock })
}))

vi.mock('@/services/matrix/auth/MatrixSessionService', () => ({
  matrixSessionService: { getSessionList: getSessionListMock }
}))

vi.mock('@/services/matrix/media/MatrixMediaService', () => ({
  matrixMediaService: { uploadFile: uploadFileMock, uploadEncryptedFile: uploadEncryptedFileMock }
}))

vi.mock('@/services/matrix/messaging/MatrixMessageService', () => ({
  matrixMessageService: { sendStructuredMessage: sendStructuredMessageMock }
}))

vi.mock('@/services/matrix/crypto/CryptoSDKAdapter', () => ({
  cryptoSDKAdapter: { requireRoomEncryptionState: requireRoomEncryptionStateMock }
}))

vi.mock('@/services/matrix/MatrixClientService', () => ({
  matrixClientService: {
    getUserId: getUserIdMock,
    waitForSlidingSyncReady: waitForSlidingSyncReadyMock
  }
}))

vi.mock('@/stores/domains/user/user', () => ({
  useUserStore: () => ({
    userInfo: { uid: '@testuser1:matrix.test' },
    currentUserDisplayName: 'Test User 1'
  })
}))

vi.mock('@/utils/TauriInvokeHandler', () => ({
  invokeSilently: invokeSilentlyMock
}))

function makeChangeEvent(file: File | null) {
  const input = { files: file ? [file] : [], value: 'demo.txt' }
  return { target: input } as unknown as Event
}

function setup(selectedRoomValue = '', inputRef?: Ref<HTMLInputElement | null>) {
  const selectedRoom = ref(selectedRoomValue)
  const upload = useFileManagerUpload({
    selectedRoom,
    retryLoad: retryLoadMock,
    ...(inputRef ? { uploadInputRef: inputRef } : {})
  })
  return { selectedRoom, upload }
}

describe('useFileManagerUpload', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureSessionReadyMock.mockResolvedValue('ready')
    getSessionListMock.mockResolvedValue([
      { roomId: '!room-a:matrix.test', name: 'Alice', membership: 'join', unreadCount: 0, activeTime: 0, type: 0 },
      {
        roomId: '!room-b:matrix.test',
        name: 'Bob',
        remark: 'Bob 备注',
        membership: 'join',
        unreadCount: 0,
        activeTime: 0,
        type: 0
      },
      {
        roomId: '!room-invite:matrix.test',
        name: 'Invite',
        membership: 'invite',
        unreadCount: 0,
        activeTime: 0,
        type: 0
      }
    ])
    uploadFileMock.mockResolvedValue({ contentUri: 'mxc://matrix.test/plain', size: 3, mimetype: 'text/plain' })
    uploadEncryptedFileMock.mockResolvedValue({
      contentUri: 'mxc://matrix.test/enc',
      size: 3,
      mimetype: 'text/plain',
      encryptedFile: { url: 'mxc://matrix.test/enc', key: {} }
    })
    sendStructuredMessageMock.mockResolvedValue({ event_id: '$event-1' })
    requireRoomEncryptionStateMock.mockResolvedValue(false)
    invokeSilentlyMock.mockResolvedValue(undefined)
    getUserIdMock.mockReturnValue('@testuser1:matrix.test')
    waitForSlidingSyncReadyMock.mockResolvedValue(true)
    retryLoadMock.mockResolvedValue(undefined)
  })

  it('加载目标会话时过滤邀请会话并预选当前筛选会话', async () => {
    const { upload } = setup('!room-b:matrix.test')

    await upload.loadUploadTargets()

    expect(upload.targetOptions.value).toEqual([
      { label: 'Alice', value: '!room-a:matrix.test' },
      { label: 'Bob 备注', value: '!room-b:matrix.test' }
    ])
    expect(upload.targetRoomId.value).toBe('!room-b:matrix.test')
    expect(waitForSlidingSyncReadyMock).toHaveBeenCalledWith(10000)
    expect(waitForSlidingSyncReadyMock.mock.invocationCallOrder[0]).toBeLessThan(
      getSessionListMock.mock.invocationCallOrder[0]!
    )
  })

  it('会话未就绪时目标列表为空', async () => {
    ensureSessionReadyMock.mockResolvedValue('no-session')
    const { upload } = setup()

    await upload.loadUploadTargets()

    expect(getSessionListMock).not.toHaveBeenCalled()
    expect(upload.targetOptions.value).toEqual([])
  })

  it('未选择目标会话时上传给出警告且不触发上传', async () => {
    const { upload } = setup()
    await upload.loadUploadTargets()

    await upload.handleUploadChange(makeChangeEvent(new File(['abc'], 'demo.txt', { type: 'text/plain' })))

    expect(showFeedbackMock).toHaveBeenCalledWith('fileManager.upload.noTarget', 'warning')
    expect(uploadFileMock).not.toHaveBeenCalled()
    expect(sendStructuredMessageMock).not.toHaveBeenCalled()
  })

  it('会话未就绪时上传给出错误提示且不触发上传', async () => {
    const { upload } = setup()
    await upload.loadUploadTargets()
    upload.targetRoomId.value = '!room-a:matrix.test'
    ensureSessionReadyMock.mockResolvedValue('error')

    await upload.handleUploadChange(makeChangeEvent(new File(['abc'], 'demo.txt', { type: 'text/plain' })))

    expect(showFeedbackMock).toHaveBeenCalledWith('fileManager.upload.noSession', 'error')
    expect(uploadFileMock).not.toHaveBeenCalled()
  })

  it('明文房间上传成功后发送文件消息、保存本地消息并刷新列表', async () => {
    const { upload } = setup()
    await upload.loadUploadTargets()
    upload.targetRoomId.value = '!room-a:matrix.test'

    await upload.handleUploadChange(makeChangeEvent(new File(['abc'], 'demo.txt', { type: 'text/plain' })))

    expect(uploadFileMock).toHaveBeenCalledTimes(1)
    expect(uploadEncryptedFileMock).not.toHaveBeenCalled()
    expect(sendStructuredMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: '!room-a:matrix.test',
        msgType: MsgEnum.FILE,
        body: {
          url: 'mxc://matrix.test/plain',
          fileName: 'demo.txt',
          size: 3,
          mimetype: 'text/plain'
        }
      })
    )
    expect(invokeSilentlyMock).toHaveBeenCalledWith(
      TauriCommand.SAVE_MSG,
      expect.objectContaining({
        data: expect.objectContaining({
          message: expect.objectContaining({
            id: '$event-1',
            roomId: '!room-a:matrix.test',
            type: MsgEnum.FILE,
            body: expect.objectContaining({ url: 'mxc://matrix.test/plain', fileName: 'demo.txt' })
          }),
          fromUser: expect.objectContaining({ uid: '@testuser1:matrix.test', nickname: 'Test User 1' })
        })
      })
    )
    expect(showFeedbackMock).toHaveBeenCalledWith('fileManager.upload.success:{"room":"Alice"}', 'success')
    expect(retryLoadMock).toHaveBeenCalledTimes(1)
    expect(upload.uploading.value).toBe(false)
  })

  it('加密房间走加密上传并在消息体写入 encryptedFile', async () => {
    requireRoomEncryptionStateMock.mockResolvedValue(true)
    const { upload } = setup()
    await upload.loadUploadTargets()
    upload.targetRoomId.value = '!room-a:matrix.test'

    await upload.handleUploadChange(makeChangeEvent(new File(['abc'], 'secret.txt', { type: 'text/plain' })))

    expect(uploadEncryptedFileMock).toHaveBeenCalledTimes(1)
    expect(uploadFileMock).not.toHaveBeenCalled()
    expect(sendStructuredMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          fileName: 'secret.txt',
          encryptedFile: expect.objectContaining({ url: 'mxc://matrix.test/enc' })
        })
      })
    )
    const [payload] = sendStructuredMessageMock.mock.calls[0]!
    expect(payload.body.url).toBeUndefined()
  })

  it('上传失败时提示失败且不刷新列表', async () => {
    uploadFileMock.mockRejectedValue(new Error('network down'))
    const { upload } = setup()
    await upload.loadUploadTargets()
    upload.targetRoomId.value = '!room-a:matrix.test'

    await upload.handleUploadChange(makeChangeEvent(new File(['abc'], 'demo.txt', { type: 'text/plain' })))

    expect(showFeedbackMock).toHaveBeenCalledWith('fileManager.upload.failed', 'error')
    expect(sendStructuredMessageMock).not.toHaveBeenCalled()
    expect(retryLoadMock).not.toHaveBeenCalled()
    expect(upload.uploading.value).toBe(false)
  })

  it('点击上传按钮时触发隐藏 file input，未选目标时不触发', async () => {
    const inputRef = ref<HTMLInputElement | null>(null)
    const { upload } = setup('', inputRef)
    const clickMock = vi.fn()
    inputRef.value = { click: clickMock } as unknown as HTMLInputElement

    upload.triggerUpload()
    expect(clickMock).not.toHaveBeenCalled()

    upload.targetRoomId.value = '!room-a:matrix.test'
    upload.triggerUpload()
    expect(clickMock).toHaveBeenCalledTimes(1)
  })

  it('当前筛选会话变化时同步上传目标', async () => {
    const { selectedRoom, upload } = setup()
    await upload.loadUploadTargets()

    selectedRoom.value = '!room-b:matrix.test'
    await Promise.resolve()
    expect(upload.targetRoomId.value).toBe('!room-b:matrix.test')

    selectedRoom.value = '!not-exist:matrix.test'
    await Promise.resolve()
    expect(upload.targetRoomId.value).toBe('!room-b:matrix.test')
  })
})
