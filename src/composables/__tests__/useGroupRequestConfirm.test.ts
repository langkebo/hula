import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'

const joinRoomMock = vi.hoisted(() => vi.fn())

vi.mock('@/services/matrix/room/MembershipService', () => ({
  matrixRoomMembershipService: { joinRoom: joinRoomMock }
}))

const target = reactive({
  addGroupTargetName: '',
  addGroupTargetAvatar: '',
  addGroupTargetAccount: ''
})

vi.mock('@/stores/domains/widget/global', () => ({
  useGlobalStore: () => target
}))

import { useGroupRequestConfirm } from '../useGroupRequestConfirm'

const resetTarget = () => {
  target.addGroupTargetName = ''
  target.addGroupTargetAvatar = ''
  target.addGroupTargetAccount = ''
}

describe('useGroupRequestConfirm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetTarget()
  })

  it('userInfo 从全局 store 读取目标群信息并保持响应', () => {
    target.addGroupTargetName = '产品群'
    target.addGroupTargetAvatar = 'https://example.com/a.png'
    target.addGroupTargetAccount = '#group:tjg.im'

    const { userInfo } = useGroupRequestConfirm()

    expect(userInfo.value).toEqual({
      name: '产品群',
      avatar: 'https://example.com/a.png',
      account: '#group:tjg.im'
    })

    target.addGroupTargetName = '研发群'
    expect(userInfo.value.name).toBe('研发群')
  })

  it('全局 store 未提供目标时各字段回退为空串', () => {
    const { userInfo } = useGroupRequestConfirm()

    expect(userInfo.value).toEqual({ name: '', avatar: '', account: '' })
  })

  it('syncDefaultMessage 写入字符串默认文案，未传默认文案时为空串', () => {
    const { requestMsg, syncDefaultMessage } = useGroupRequestConfirm('你好，我想加入')

    expect(requestMsg.value).toBe('')
    syncDefaultMessage()
    expect(requestMsg.value).toBe('你好，我想加入')

    const noDefault = useGroupRequestConfirm()
    noDefault.syncDefaultMessage()
    expect(noDefault.requestMsg.value).toBe('')
  })

  it('默认文案为 getter 时随依赖变化同步更新', async () => {
    const name = ref('张三')
    const { requestMsg } = useGroupRequestConfirm(() => `我是 ${name.value}`)

    // watch 非 immediate：首次渲染由视图 onMounted 调用 syncDefaultMessage 补齐
    expect(requestMsg.value).toBe('')

    name.value = '李四'
    await nextTick()
    expect(requestMsg.value).toBe('我是 李四')
  })

  it('目标账号为空时 submitRequest 返回 false 且不调用加入房间', async () => {
    const { submitRequest } = useGroupRequestConfirm()

    await expect(submitRequest()).resolves.toBe(false)
    expect(joinRoomMock).not.toHaveBeenCalled()
  })

  it('目标账号存在时调用 joinRoom 并返回 true', async () => {
    target.addGroupTargetAccount = '#group:tjg.im'
    joinRoomMock.mockResolvedValueOnce(undefined)
    const { submitRequest } = useGroupRequestConfirm()

    await expect(submitRequest()).resolves.toBe(true)
    expect(joinRoomMock).toHaveBeenCalledWith('#group:tjg.im')
  })

  it('joinRoom 失败时错误向上抛出', async () => {
    target.addGroupTargetAccount = '#group:tjg.im'
    joinRoomMock.mockRejectedValueOnce(new Error('forbidden'))
    const { submitRequest } = useGroupRequestConfirm()

    await expect(submitRequest()).rejects.toThrow('forbidden')
  })
})
