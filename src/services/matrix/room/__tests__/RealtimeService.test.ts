// fixture-literal-ok-file: 本文件的 mock 全是**内部转换函数**的返回值（convertRoomToRoomInfo / convertEventToMessage 等，结构由本仓定义），与后端 wire 响应无关；后端契约类夹具见 admin/__tests__/fixtures/*.ts。
import type { MatrixEvent, Room } from 'matrix-js-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matrixClientService } from '../../MatrixClientService'

vi.mock('@tauri-apps/plugin-log', () => ({
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn()
}))

const convertEventToMessageTypeMock = vi.fn()
const convertEventToMessageMock = vi.fn()
vi.mock('../../MatrixEventService', () => ({
  matrixEventService: {
    convertEventToMessageType: (e: MatrixEvent) => convertEventToMessageTypeMock(e),
    convertEventToMessage: (e: MatrixEvent, room: Room) => convertEventToMessageMock(e, room)
  }
}))

const applySlidingSyncUnreadCountsMock = vi.fn()
vi.mock('../../sync/MatrixSlidingSyncService', () => ({
  default: {
    applySlidingSyncUnreadCounts: (infos: unknown[]) => applySlidingSyncUnreadCountsMock(infos)
  }
}))

const getUnreadCountMock = vi.fn()
vi.mock('../../messaging/MatrixReadStateService', () => ({
  matrixReadStateService: {
    getUnreadCount: (id: string) => getUnreadCountMock(id)
  }
}))

const convertRoomToRoomInfoMock = vi.fn()
vi.mock('../CreationService', () => ({
  matrixRoomCreationService: {
    convertRoomToRoomInfo: (room: Room) => convertRoomToRoomInfoMock(room)
  }
}))

const { MatrixRoomRealtimeService } = await import('../RealtimeService')
const { RoomTypeEnum } = await import('@/enums')

const makeRoom = (overrides: Partial<Room> = {}): Room =>
  ({
    roomId: '!r:e',
    name: 'Room',
    getMxcAvatarUrl: () => 'mxc://a',
    getJoinedMemberCount: () => 3,
    getJoinedMembers: () => [{ userId: '@me:e' }, { userId: '@other:e' }],
    getLiveTimeline: () => ({ getEvents: () => [{ getTs: () => 999 }] }),
    ...overrides
  }) as unknown as Room

describe('MatrixRoomRealtimeService', () => {
  let service: InstanceType<typeof MatrixRoomRealtimeService>

  beforeEach(() => {
    vi.spyOn(matrixClientService, 'getClient').mockReturnValue(null)
    service = new MatrixRoomRealtimeService()
    convertEventToMessageTypeMock.mockReset()
    convertEventToMessageMock.mockReset()
    applySlidingSyncUnreadCountsMock.mockReset()
    getUnreadCountMock.mockReset()
    convertRoomToRoomInfoMock.mockReset()
  })

  describe('convertRoomToSession', () => {
    const mockClient = (directRoomId?: string) =>
      ({
        getUserId: () => '@me:e',
        getAccountData: (type: string) =>
          type === 'm.direct' && directRoomId ? { getContent: () => ({ '@other:e': [directRoomId] }) } : undefined
      }) as never

    it('maps fields, chooses SINGLE type for DM, fills detailId with counterpart', () => {
      getUnreadCountMock.mockReturnValueOnce(7)
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue(mockClient('!r:e'))
      const room = makeRoom({ getJoinedMemberCount: () => 2 })
      expect(service.convertRoomToSession(room)).toEqual({
        roomId: '!r:e',
        name: 'Room',
        avatar: 'mxc://a',
        type: RoomTypeEnum.SINGLE,
        unreadCount: 7,
        activeTime: 999,
        detailId: '@other:e',
        account: '@other:e'
      })
    })

    it('SINGLE 房间用「除自己外的另一名成员」填充 detailId（供下游 counterpart 去重）', () => {
      getUnreadCountMock.mockReturnValueOnce(0)
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue(mockClient('!r:e'))
      const room = makeRoom({
        getJoinedMemberCount: () => 2,
        getJoinedMembers: () => [{ userId: '@me:e' }, { userId: '@test1:matrix.test' }] as never
      })
      const session = service.convertRoomToSession(room)
      expect(session.type).toBe(RoomTypeEnum.SINGLE)
      expect(session.detailId).toBe('@test1:matrix.test')
      expect(session.account).toBe('@test1:matrix.test')
    })

    it('K-37：2 人私密房/小群没有 DM 标记时仍判 GROUP 且不填 detailId', () => {
      getUnreadCountMock.mockReturnValueOnce(0)
      vi.spyOn(matrixClientService, 'getClient').mockReturnValue(mockClient())
      const room = makeRoom({
        roomId: '!private:e',
        getJoinedMemberCount: () => 2,
        getJoinedMembers: () => [{ userId: '@me:e' }, { userId: '@test1:matrix.test' }] as never
      })
      const session = service.convertRoomToSession(room)
      expect(session.type).toBe(RoomTypeEnum.GROUP)
      expect(session.detailId).toBeUndefined()
    })

    it('chooses GROUP type when !== 2 members (no detailId)', () => {
      getUnreadCountMock.mockReturnValueOnce(0)
      const room = makeRoom()
      const session = service.convertRoomToSession(room)
      expect(session.type).toBe(RoomTypeEnum.GROUP)
      expect(session.detailId).toBeUndefined()
    })

    it('falls back to "Unknown Room" when name is empty', () => {
      getUnreadCountMock.mockReturnValueOnce(0)
      const room = makeRoom({ name: '' })
      expect(service.convertRoomToSession(room).name).toBe('Unknown Room')
    })

    it('activeTime=0 when timeline is empty', () => {
      getUnreadCountMock.mockReturnValueOnce(0)
      const room = makeRoom({
        getLiveTimeline: () => ({ getEvents: () => [] }) as unknown as ReturnType<Room['getLiveTimeline']>
      })
      expect(service.convertRoomToSession(room).activeTime).toBe(0)
    })
  })

  describe('event subscriptions', () => {
    const setupClient = (rooms: Room[] = []) => {
      const on = vi.fn()
      const getRoom = vi.fn()
      vi.mocked(matrixClientService.getClient).mockReturnValue({ on, getRoom, getRooms: () => rooms } as never)
      return { on, getRoom }
    }

    it('onTimelineEvent bails out when client is null', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce(null)
      expect(() => service.onTimelineEvent(() => {})).not.toThrow()
    })

    it('onTimelineEvent skips when room is undefined', () => {
      const { on } = setupClient()
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]
      handler({ getType: () => 'm.room.message', getContent: () => ({}) }, undefined)
      expect(cb).not.toHaveBeenCalled()
    })

    it('onTimelineEvent skips events emitted from a thread timeline (D14)', () => {
      const { on } = setupClient()
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]
      const threadTimeline = { getTimelineSet: () => ({ thread: { id: '$root' } }) }
      handler({ getType: () => 'm.room.message', getContent: () => ({}) }, makeRoom(), false, false, {
        timeline: threadTimeline
      })
      expect(cb).not.toHaveBeenCalled()
      expect(convertEventToMessageMock).not.toHaveBeenCalled()
    })

    it('onTimelineEvent dispatches events from the room main timeline (D14)', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      convertEventToMessageMock.mockReturnValueOnce({ id: 'm1' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]
      const mainTimeline = { getTimelineSet: () => ({ thread: undefined }) }
      handler({ getType: () => 'm.room.message', getContent: () => ({}) }, makeRoom(), false, false, {
        timeline: mainTimeline
      })
      expect(cb).toHaveBeenCalledWith(
        expect.objectContaining({ roomId: '!r:e', eventType: 'm.room.message', message: { id: 'm1' } })
      )
    })

    it('onTimelineEvent converts room info; message for m.room.message', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      convertEventToMessageMock.mockReturnValueOnce({ id: 'm1' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]
      const event = { getType: () => 'm.room.message', getContent: () => ({}) }
      handler(event, makeRoom())
      expect(cb).toHaveBeenCalledWith({
        roomId: '!r:e',
        eventType: 'm.room.message',
        event,
        roomInfo: { roomId: '!r:e' },
        message: { id: 'm1' }
      })
      expect(convertEventToMessageMock).toHaveBeenCalled()
    })

    it('K-73：时间线上更新的 m.room.name 回写 RoomState，覆盖过期的摘要名称', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]

      const oldEvent = { getId: () => '$old', getTs: () => 100 }
      const setStateEvents = vi.fn()
      const room = makeRoom({
        currentState: {
          getStateEvents: () => oldEvent,
          setStateEvents
        } as never
      })
      const newEvent = {
        getType: () => 'm.room.name',
        getStateKey: () => '',
        isRedacted: () => false,
        getId: () => '$new',
        getTs: () => 200,
        getContent: () => ({ name: '新群名' })
      }
      handler(newEvent, room)

      expect(setStateEvents).toHaveBeenCalledWith([newEvent])
    })

    it('K-73：同事件 ID 但摘要内容被 SDK 覆盖时仍回写最新群名', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]

      const staleStateEvent = {
        getId: () => '$same',
        getTs: () => 200,
        getContent: () => ({ name: '旧群名' })
      }
      const setStateEvents = vi.fn()
      const room = makeRoom({
        currentState: {
          getStateEvents: () => staleStateEvent,
          setStateEvents
        } as never
      })
      const timelineEvent = {
        getType: () => 'm.room.name',
        getStateKey: () => '',
        isRedacted: () => false,
        getId: () => '$same',
        getTs: () => 200,
        getContent: () => ({ name: '新群名' })
      }
      handler(timelineEvent, room)

      expect(setStateEvents).toHaveBeenCalledWith([timelineEvent])
    })

    it('K-73：同事件 ID 且内容一致时不重复回写', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]

      const setStateEvents = vi.fn()
      const room = makeRoom({
        currentState: {
          getStateEvents: () => ({
            getId: () => '$same',
            getTs: () => 200,
            getContent: () => ({ name: '新群名' })
          }),
          setStateEvents
        } as never
      })
      const timelineEvent = {
        getType: () => 'm.room.name',
        getStateKey: () => '',
        isRedacted: () => false,
        getId: () => '$same',
        getTs: () => 200,
        getContent: () => ({ name: '新群名' })
      }
      handler(timelineEvent, room)

      expect(setStateEvents).not.toHaveBeenCalled()
    })

    it('K-73：较旧的 m.room.topic 不回写 RoomState', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      const handler = on.mock.calls[0][1]

      const setStateEvents = vi.fn()
      const room = makeRoom({
        currentState: {
          getStateEvents: () => ({ getId: () => '$new', getTs: () => 300 }),
          setStateEvents
        } as never
      })
      const oldEvent = {
        getType: () => 'm.room.topic',
        getStateKey: () => '',
        isRedacted: () => false,
        getId: () => '$old',
        getTs: () => 200,
        getContent: () => ({ topic: '旧主题' })
      }
      handler(oldEvent, room)

      expect(setStateEvents).not.toHaveBeenCalled()
    })

    it('onTimelineEvent converts message for m.room.encrypted', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      convertEventToMessageTypeMock.mockReturnValueOnce({ id: 'enc' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      on.mock.calls[0][1]({ getType: () => 'm.room.encrypted', getContent: () => ({}) }, makeRoom())
      expect(convertEventToMessageTypeMock).toHaveBeenCalled()
      expect(cb.mock.calls[0][0].message).toEqual({ id: 'enc' })
    })

    it.each(['m.beacon_info', 'org.matrix.msc3672.beacon_info'])(
      'onTimelineEvent dispatches %s through convertEventToMessage',
      (eventType) => {
        const { on } = setupClient()
        convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
        convertEventToMessageMock.mockReturnValueOnce({ id: 'beacon' })
        const cb = vi.fn()
        service.onTimelineEvent(cb)
        on.mock.calls[0][1]({ getType: () => eventType, getContent: () => ({}) }, makeRoom())
        expect(convertEventToMessageMock).toHaveBeenCalled()
        expect(convertEventToMessageTypeMock).not.toHaveBeenCalled()
        expect(cb.mock.calls[0][0].message).toEqual({ id: 'beacon' })
      }
    )

    it.each(['m.beacon', 'org.matrix.msc3672.beacon'])(
      'onTimelineEvent leaves message null for %s (position updates are not independent bubbles)',
      (eventType) => {
        const { on } = setupClient()
        convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
        const cb = vi.fn()
        service.onTimelineEvent(cb)
        on.mock.calls[0][1]({ getType: () => eventType, getContent: () => ({}) }, makeRoom())
        expect(convertEventToMessageMock).not.toHaveBeenCalled()
        expect(convertEventToMessageTypeMock).not.toHaveBeenCalled()
        expect(cb.mock.calls[0][0].message).toBeNull()
      }
    )

    it('onTimelineEvent leaves message null for m.room.redaction and does not patch targets itself', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      const findEventById = vi.fn()
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      on.mock.calls[0][1](
        {
          getType: () => 'm.room.redaction',
          getContent: () => ({ redacts: '$msg' }),
          getSender: () => '@alice:e'
        },
        makeRoom({ findEventById } as unknown as Partial<Room>)
      )

      // 目标事件由 SDK 的 tryApplyRedaction 置为撤回态，撤回提示由 RoomEvent.Redaction 驱动
      expect(findEventById).not.toHaveBeenCalled()
      expect(cb.mock.calls[0][0].message).toBeNull()
      expect(cb.mock.calls[0][0].recall).toBeUndefined()
    })

    it('onTimelineEvent leaves message null for non-message events', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      const cb = vi.fn()
      service.onTimelineEvent(cb)
      on.mock.calls[0][1]({ getType: () => 'm.room.member', getContent: () => ({}) }, makeRoom())
      expect(cb.mock.calls[0][0].message).toBeNull()
      expect(convertEventToMessageTypeMock).not.toHaveBeenCalled()
    })

    it('onTimelineEvent retries encrypted events and re-emits once they become decrypted messages', () => {
      vi.useFakeTimers()
      try {
        const { on } = setupClient()
        const room = makeRoom()
        let eventType = 'm.room.encrypted'
        const event = {
          getType: () => eventType,
          getContent: () => ({ body: eventType === 'm.room.message' ? 'hello' : undefined })
        }

        convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
        convertEventToMessageTypeMock.mockReturnValueOnce({ id: 'enc' })
        convertEventToMessageMock.mockReturnValueOnce({ id: 'dec' })

        const cb = vi.fn()
        service.onTimelineEvent(cb)
        on.mock.calls[0][1](event, room)

        expect(cb).toHaveBeenCalledTimes(1)
        expect(cb.mock.calls[0][0]).toMatchObject({
          eventType: 'm.room.encrypted',
          message: { id: 'enc' }
        })

        eventType = 'm.room.message'
        vi.advanceTimersByTime(250)

        expect(cb).toHaveBeenCalledTimes(2)
        expect(cb.mock.calls[1][0]).toMatchObject({
          eventType: 'm.room.message',
          message: { id: 'dec' }
        })
        expect(convertEventToMessageMock).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it.each(['m.beacon_info', 'org.matrix.msc3672.beacon_info'])(
      'onTimelineEvent re-emits a decrypted %s event through convertEventToMessage',
      (eventType) => {
        vi.useFakeTimers()
        try {
          const { on } = setupClient()
          const room = makeRoom()
          let type = 'm.room.encrypted'
          const event = {
            getType: () => type,
            getContent: () => ({})
          }

          convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
          convertEventToMessageTypeMock.mockReturnValueOnce({ id: 'enc' })
          convertEventToMessageMock.mockReturnValueOnce({ id: 'beacon' })

          const cb = vi.fn()
          service.onTimelineEvent(cb)
          on.mock.calls[0][1](event, room)

          expect(cb).toHaveBeenCalledTimes(1)
          expect(cb.mock.calls[0][0]).toMatchObject({
            eventType: 'm.room.encrypted',
            message: { id: 'enc' }
          })

          type = eventType
          vi.advanceTimersByTime(250)

          expect(cb).toHaveBeenCalledTimes(2)
          expect(cb.mock.calls[1][0]).toMatchObject({
            eventType,
            message: { id: 'beacon' }
          })
          expect(convertEventToMessageMock).toHaveBeenCalledWith(event, room)
        } finally {
          vi.useRealTimers()
        }
      }
    )

    it('onTimelineEvent 转换抛错时不穿透处理器，并回调 onError', () => {
      const { on } = setupClient()
      const error = new Error('convert failed')
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      convertEventToMessageMock.mockImplementationOnce(() => {
        throw error
      })
      const cb = vi.fn()
      const onError = vi.fn()
      service.onTimelineEvent(cb, onError)
      const handler = on.mock.calls[0][1]

      expect(() => handler({ getType: () => 'm.room.message', getContent: () => ({}) }, makeRoom())).not.toThrow()
      expect(cb).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith({ roomId: '!r:e', error })
    })

    it('onTimelineEvent 上层回调抛错时同样被兜住并回调 onError', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      convertEventToMessageMock.mockReturnValueOnce({ id: 'm1' })
      const error = new Error('callback failed')
      const cb = vi.fn(() => {
        throw error
      })
      const onError = vi.fn()
      service.onTimelineEvent(cb, onError)
      const handler = on.mock.calls[0][1]

      expect(() => handler({ getType: () => 'm.room.message', getContent: () => ({}) }, makeRoom())).not.toThrow()
      expect(onError).toHaveBeenCalledWith({ roomId: '!r:e', error })
    })

    it('onTimelineEvent 未传 onError 时只吞掉异常，不向外抛', () => {
      const { on } = setupClient()
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      convertEventToMessageMock.mockImplementationOnce(() => {
        throw new Error('boom')
      })
      service.onTimelineEvent(vi.fn())
      const handler = on.mock.calls[0][1]

      expect(() => handler({ getType: () => 'm.room.message', getContent: () => ({}) }, makeRoom())).not.toThrow()
    })

    it('onTimelineEvent 加密重试路径抛错时回调 onError', () => {
      vi.useFakeTimers()
      try {
        const { on } = setupClient()
        const room = makeRoom()
        let eventType = 'm.room.encrypted'
        const event = {
          getType: () => eventType,
          getContent: () => ({})
        }
        const error = new Error('retry failed')

        convertRoomToRoomInfoMock.mockReturnValue({ roomId: '!r:e' })
        convertEventToMessageTypeMock.mockReturnValueOnce({ id: 'enc' })
        convertEventToMessageMock.mockImplementationOnce(() => {
          throw error
        })

        const cb = vi.fn()
        const onError = vi.fn()
        service.onTimelineEvent(cb, onError)
        on.mock.calls[0][1](event, room)

        eventType = 'm.room.message'
        expect(() => vi.advanceTimersByTime(250)).not.toThrow()

        expect(cb).toHaveBeenCalledTimes(1)
        expect(onError).toHaveBeenCalledWith({ roomId: '!r:e', error })
      } finally {
        vi.useRealTimers()
      }
    })

    it('onRoomNameChange forwards roomId + name', () => {
      const roomOn = vi.fn()
      const room = makeRoom({ roomId: '!r:e', name: 'N', on: roomOn } as unknown as Partial<Room>)
      setupClient([room])
      const cb = vi.fn()
      service.onRoomNameChange(cb)
      // 绑定前 name 已就绪时补发一次，避免监听晚于初始 state 到达而漏掉名称
      expect(cb).toHaveBeenCalledWith('!r:e', 'N')

      // 名称由 Room 实例 emit（client 不转发），绑定后的变更继续转发
      const handler = roomOn.mock.calls[0][1] as () => void
      room.name = 'N2'
      handler()
      expect(cb).toHaveBeenLastCalledWith('!r:e', 'N2')
    })

    it('K-73：client 已绑定后新增的 onRoomNameChange 仍会挂载并补发已校正的群名', () => {
      const roomOn = vi.fn()
      const room = makeRoom({ roomId: '!r:e', name: '最新群名', on: roomOn } as unknown as Partial<Room>)
      setupClient([room])
      // 先注册 timeline 让 service 绑定当前 client，再注册 name binder
      service.onTimelineEvent(() => {})
      const cb = vi.fn()
      service.onRoomNameChange(cb)

      expect(roomOn).toHaveBeenCalled()
      expect(cb).toHaveBeenCalledWith('!r:e', '最新群名')
    })

    it('onRoomAvatarChange forwards roomId + avatar, defaults to null', () => {
      const { on, getRoom } = setupClient()
      getRoom.mockReturnValueOnce(makeRoom({ getMxcAvatarUrl: () => null }))
      const cb = vi.fn()
      service.onRoomAvatarChange(cb)
      on.mock.calls[0][1]({ getType: () => 'm.room.avatar' }, { roomId: '!r:e' })
      expect(cb).toHaveBeenCalledWith('!r:e', null)
    })

    it('onRoomTopicChange forwards roomId + topic from m.room.topic state event', () => {
      const { on } = setupClient()
      const cb = vi.fn()
      service.onRoomTopicChange(cb)
      on.mock.calls[0][1](
        { getType: () => 'm.room.topic', getContent: () => ({ topic: '新话题' }) },
        { roomId: '!r:e' }
      )
      expect(cb).toHaveBeenCalledWith('!r:e', '新话题')

      on.mock.calls[0][1]({ getType: () => 'm.room.topic', getContent: () => ({}) }, { roomId: '!r:e' })
      expect(cb).toHaveBeenLastCalledWith('!r:e', null)
    })

    it('onRoomTopicChange ignores non-topic state events', () => {
      const { on } = setupClient()
      const cb = vi.fn()
      service.onRoomTopicChange(cb)
      on.mock.calls[0][1]({ getType: () => 'm.room.name', getContent: () => ({ name: 'x' }) }, { roomId: '!r:e' })
      expect(cb).not.toHaveBeenCalled()
    })

    it('onRoomMemberChange looks up room via client.getRoom and delegates convertRoomToRoomInfo', () => {
      const { on, getRoom } = setupClient()
      getRoom.mockReturnValueOnce(makeRoom())
      convertRoomToRoomInfoMock.mockReturnValueOnce({ roomId: '!r:e' })
      const cb = vi.fn()
      service.onRoomMemberChange(cb)
      on.mock.calls[0][1]({ getType: () => 'm.room.member' }, { roomId: '!r:e' }, { roomId: '!r:e' })
      expect(cb).toHaveBeenCalledWith('!r:e', { roomId: '!r:e' })
    })

    it('onRoomMemberChange skips when client.getRoom returns null', () => {
      const { on, getRoom } = setupClient()
      getRoom.mockReturnValueOnce(null)
      const cb = vi.fn()
      service.onRoomMemberChange(cb)
      on.mock.calls[0][1]({}, { roomId: '!missing' }, { roomId: '!missing' })
      expect(cb).not.toHaveBeenCalled()
    })
  })

  describe('getRoomName / getRoomAvatarUrl', () => {
    it('returns null when client is missing', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue(null)
      expect(service.getRoomName('!r')).toBeNull()
      expect(service.getRoomAvatarUrl('!r')).toBeNull()
    })

    it('returns null when room is missing', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => null } as never)
      expect(service.getRoomName('!r')).toBeNull()
      expect(service.getRoomAvatarUrl('!r')).toBeNull()
    })

    it('returns name/avatar when present', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValue({ getRoom: () => makeRoom() } as never)
      expect(service.getRoomName('!r')).toBe('Room')
      expect(service.getRoomAvatarUrl('!r')).toBe('mxc://a')
    })
  })

  describe('getVisibleRoomSessions', () => {
    it('returns [] when client is missing', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce(null)
      expect(service.getVisibleRoomSessions([])).toEqual([])
    })

    it('marks isFavorite=true when other member is in specialFriends', () => {
      getUnreadCountMock.mockReturnValue(0)
      const room = makeRoom({
        getJoinedMembers: () =>
          [{ userId: '@me:e' }, { userId: '@fav:e' }] as unknown as ReturnType<Room['getJoinedMembers']>
      })
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce({
        getUserId: () => '@me:e',
        getVisibleRooms: () => [room]
      } as never)
      const out = service.getVisibleRoomSessions(['@fav:e'])
      expect(out).toHaveLength(1)
      expect(out[0].isFavorite).toBe(true)
    })

    it('isFavorite=false when other member is not in specialFriends', () => {
      getUnreadCountMock.mockReturnValue(0)
      const room = makeRoom({
        getJoinedMembers: () =>
          [{ userId: '@me:e' }, { userId: '@nope:e' }] as unknown as ReturnType<Room['getJoinedMembers']>
      })
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce({
        getUserId: () => '@me:e',
        getVisibleRooms: () => [room]
      } as never)
      expect(service.getVisibleRoomSessions(['@fav:e'])[0].isFavorite).toBe(false)
    })
  })

  describe('getAllRoomInfos', () => {
    it('returns [] when client is missing', () => {
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce(null)
      expect(service.getAllRoomInfos()).toEqual([])
      expect(applySlidingSyncUnreadCountsMock).not.toHaveBeenCalled()
    })

    it('converts all rooms and passes them through slidingSync', () => {
      const rooms = [makeRoom(), makeRoom({ roomId: '!r2:e' })]
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce({ getRooms: () => rooms } as never)
      convertRoomToRoomInfoMock.mockImplementation((r: Room) => ({ roomId: r.roomId }))
      const out = service.getAllRoomInfos()
      expect(out).toEqual([{ roomId: '!r:e' }, { roomId: '!r2:e' }])
      expect(applySlidingSyncUnreadCountsMock).toHaveBeenCalledWith(out)
    })

    it('filters rooms where current user membership is leave or ban', () => {
      const joined = makeRoom({ roomId: '!joined:e' })
      const leftByState = makeRoom({
        roomId: '!left:e',
        // Sliding Sync 会把 MyMembership 强制写成 join，需回退看自身 member state
        getMyMembership: () => 'join',
        getMember: () => ({ membership: 'leave' }) as never
      })
      const banned = makeRoom({ roomId: '!banned:e', getMyMembership: () => 'ban' })
      vi.mocked(matrixClientService.getClient).mockReturnValueOnce({
        getUserId: () => '@me:e',
        getRooms: () => [joined, leftByState, banned]
      } as never)
      convertRoomToRoomInfoMock.mockImplementation((r: Room) => ({ roomId: r.roomId }))

      const out = service.getAllRoomInfos()

      expect(out).toEqual([{ roomId: '!joined:e' }])
    })
  })
})
