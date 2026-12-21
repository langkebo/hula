import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBackupDeleteWithUia } from '@/composables/encryption/useBackupDeleteWithUia'
import { clearSessionUiaPassword, setSessionUiaPassword } from '@/services/matrix/crypto/crossSigningLoginCredential'

const { deleteKeyBackupVersionMock, getMatrixClientMock } = vi.hoisted(() => ({
  deleteKeyBackupVersionMock: vi.fn(),
  getMatrixClientMock: vi.fn(() => ({
    getUserId: () => '@alice:example.com'
  }))
}))

vi.mock('@/services/matrix/crypto/MatrixKeyBackupService', () => ({
  matrixKeyBackupService: {
    deleteKeyBackupVersion: deleteKeyBackupVersionMock
  }
}))

vi.mock('@/services/matrix/matrixClientAccessor', () => ({
  getMatrixClient: getMatrixClientMock
}))

function createUiaError(session?: string): Error {
  const error = new Error('Unauthorized') as Error & { name: string; data?: { session?: string } }
  error.name = 'UIAError'
  error.data = session ? { session } : {}
  return error
}

describe('useBackupDeleteWithUia', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearSessionUiaPassword()
  })

  it('无会话密码时以无 auth 直接删除并触发 onDeleted', async () => {
    deleteKeyBackupVersionMock.mockResolvedValue(undefined)
    const onDeleted = vi.fn()
    const flow = useBackupDeleteWithUia({ onDeleted })

    const result = await flow.requestDelete('v1')

    expect(result).toEqual({ deleted: true, needsUia: false })
    expect(deleteKeyBackupVersionMock).toHaveBeenCalledWith('v1')
    expect(onDeleted).toHaveBeenCalledTimes(1)
    expect(flow.uiaDialogVisible.value).toBe(false)
  })

  it('存在会话密码时自动携带会话 UIA 凭据删除', async () => {
    setSessionUiaPassword('session-secret')
    deleteKeyBackupVersionMock.mockResolvedValue(undefined)
    const flow = useBackupDeleteWithUia()

    const result = await flow.requestDelete('v2')

    expect(result.deleted).toBe(true)
    expect(deleteKeyBackupVersionMock).toHaveBeenCalledWith('v2', {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: '@alice:example.com' },
      user: '@alice:example.com',
      password: 'session-secret'
    })
  })

  it('遇到 UIA 挑战时打开弹窗并用输入密码带 session 重试', async () => {
    deleteKeyBackupVersionMock.mockRejectedValueOnce(createUiaError('sess-1')).mockResolvedValueOnce(undefined)
    const onDeleted = vi.fn()
    const flow = useBackupDeleteWithUia({ onDeleted })

    const first = await flow.requestDelete('v3')

    expect(first).toEqual({ deleted: false, needsUia: true })
    expect(flow.uiaDialogVisible.value).toBe(true)
    expect(flow.uiaPassword.value).toBe('')
    expect(onDeleted).not.toHaveBeenCalled()

    flow.uiaPassword.value = 'login-secret'
    const confirmed = await flow.confirmUia()

    expect(confirmed).toBe(true)
    expect(deleteKeyBackupVersionMock).toHaveBeenLastCalledWith('v3', {
      type: 'm.login.password',
      password: 'login-secret',
      session: 'sess-1',
      user: '@alice:example.com',
      identifier: { type: 'm.id.user', user: '@alice:example.com' }
    })
    expect(flow.uiaDialogVisible.value).toBe(false)
    expect(flow.uiaPassword.value).toBe('')
    expect(onDeleted).toHaveBeenCalledTimes(1)
  })

  it('UIA 挑战无 session 时仍打开弹窗，空密码提交返回 false', async () => {
    deleteKeyBackupVersionMock.mockRejectedValueOnce(createUiaError())
    const flow = useBackupDeleteWithUia()

    const result = await flow.requestDelete('v4')

    expect(result.needsUia).toBe(true)
    expect(flow.uiaDialogVisible.value).toBe(true)
    expect(await flow.confirmUia()).toBe(false)
    expect(deleteKeyBackupVersionMock).toHaveBeenCalledTimes(1)
  })

  it('密码错误仍返回 UIA 挑战时保持弹窗并更新 session', async () => {
    deleteKeyBackupVersionMock
      .mockRejectedValueOnce(createUiaError('sess-old'))
      .mockRejectedValueOnce(createUiaError('sess-new'))
      .mockResolvedValueOnce(undefined)
    const flow = useBackupDeleteWithUia()

    await flow.requestDelete('v5')
    flow.uiaPassword.value = 'wrong-secret'
    expect(await flow.confirmUia()).toBe(false)
    expect(flow.uiaDialogVisible.value).toBe(true)
    expect(flow.uiaSubmitting.value).toBe(false)

    flow.uiaPassword.value = 'right-secret'
    expect(await flow.confirmUia()).toBe(true)
    expect(deleteKeyBackupVersionMock).toHaveBeenLastCalledWith('v5', {
      type: 'm.login.password',
      password: 'right-secret',
      session: 'sess-new',
      user: '@alice:example.com',
      identifier: { type: 'm.id.user', user: '@alice:example.com' }
    })
  })

  it('非 UIA 错误直接返回失败原因且不打开弹窗', async () => {
    const networkError = new Error('network down')
    deleteKeyBackupVersionMock.mockRejectedValueOnce(networkError)
    const onDeleted = vi.fn()
    const flow = useBackupDeleteWithUia({ onDeleted })

    const result = await flow.requestDelete('v6')

    expect(result).toEqual({ deleted: false, needsUia: false, error: networkError })
    expect(flow.uiaDialogVisible.value).toBe(false)
    expect(onDeleted).not.toHaveBeenCalled()
  })

  it('取消弹窗后清理密码与待删除版本', async () => {
    deleteKeyBackupVersionMock.mockRejectedValueOnce(createUiaError('sess-9'))
    const flow = useBackupDeleteWithUia()

    await flow.requestDelete('v7')
    flow.uiaPassword.value = 'typed'
    flow.cancelUia()

    expect(flow.uiaDialogVisible.value).toBe(false)
    expect(flow.uiaPassword.value).toBe('')
    expect(await flow.confirmUia()).toBe(false)
  })
})
