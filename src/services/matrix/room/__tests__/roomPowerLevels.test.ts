import { describe, expect, it } from 'vitest'
import {
  canWriteStateEventFromContent,
  canWriteStateEventInRoom,
  collectRoomCreators,
  isRoomVersionAtLeast,
  type PowerLevelsContent
} from '../roomPowerLevels'

const ROOM = '!room:test.server'
const CREATOR = '@creator:test.server'
const MEMBER = '@member:test.server'
const ADMIN = '@admin:test.server'
const EXTRA_CREATOR = '@extra:test.server'

interface MockEvent {
  content: unknown
  sender?: string | null
}

function makeClient(
  userId: string,
  events: { create?: MockEvent | null; power?: MockEvent | null }
): Parameters<typeof canWriteStateEventInRoom>[0] {
  return {
    getUserId: () => userId,
    getRoom: (roomId) =>
      roomId !== ROOM
        ? null
        : {
            currentState: {
              getStateEvents: (type: string) => {
                if (type === 'm.room.create') {
                  return events.create
                    ? { getContent: () => events.create?.content, getSender: () => events.create?.sender ?? null }
                    : null
                }
                if (type === 'm.room.power_levels') {
                  return events.power ? { getContent: () => events.power?.content } : null
                }
                return null
              }
            }
          }
  }
}

const standardPower: PowerLevelsContent = {
  users: { [ADMIN]: 50 },
  users_default: 0,
  state_default: 50,
  events: { 'm.room.topic': 75 }
}

describe('roomPowerLevels helpers', () => {
  it('collectRoomCreators unions sender, content.creator and additional_creators', () => {
    const creators = collectRoomCreators(
      { creator: '@old:test.server', additional_creators: [EXTRA_CREATOR, '', 7, null] },
      CREATOR
    )
    expect([...creators].sort()).toEqual([CREATOR, EXTRA_CREATOR, '@old:test.server'].sort())
  })

  it('isRoomVersionAtLeast only accepts numeric versions', () => {
    expect(isRoomVersionAtLeast('12', 12)).toBe(true)
    expect(isRoomVersionAtLeast('13', 12)).toBe(true)
    expect(isRoomVersionAtLeast('11', 12)).toBe(false)
    expect(isRoomVersionAtLeast(undefined, 12)).toBe(false)
    expect(isRoomVersionAtLeast('org.example.v12', 12)).toBe(false)
  })
})

describe('canWriteStateEventInRoom (MSC4289 creator power)', () => {
  it('grants v12 creator unlimited power for room state events', () => {
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '12' } },
      power: { content: standardPower }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.name')).toBe(true)
  })

  it('keeps v12 creator unlimited even when power_levels names them with a lower value', () => {
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '12' } },
      power: { content: { ...standardPower, users: { [CREATOR]: 0, [ADMIN]: 50 } } }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
  })

  it('grants additional_creators unlimited power in v12 rooms', () => {
    const client = makeClient(EXTRA_CREATOR, {
      create: {
        sender: CREATOR,
        content: { creator: CREATOR, room_version: '12', additional_creators: [EXTRA_CREATOR] }
      },
      power: { content: standardPower }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
  })

  it('still rejects ordinary members below the required threshold', () => {
    const client = makeClient(MEMBER, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '12' } },
      power: { content: standardPower }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(false)
  })

  it('respects events overrides for non-creator admins', () => {
    const client = makeClient(ADMIN, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '12' } },
      power: { content: standardPower }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.topic')).toBe(false)
  })

  it('allows v12 creator even when power_levels event is missing', () => {
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { room_version: '12' } },
      power: null
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
    const memberClient = makeClient(MEMBER, {
      create: { sender: CREATOR, content: { room_version: '12' } },
      power: null
    })
    expect(canWriteStateEventInRoom(memberClient, ROOM, 'm.room.avatar')).toBe(false)
  })

  it('keeps pre-v12 behaviour: power_levels users_default wins over creator fallback', () => {
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '11' } },
      power: { content: { ...standardPower, users: { [ADMIN]: 50, [CREATOR]: 0 } } }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(false)
  })

  it('gives pre-v12 creator the 100 fallback when power_levels has no matching entry', () => {
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '11' } },
      power: { content: { users: { [ADMIN]: 50 } } }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
  })

  it('does not assume unknown room versions are v12+', () => {
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { creator: CREATOR } },
      power: { content: standardPower }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(false)
  })

  it('falls back to legacy power_levels judgement when create event is missing', () => {
    const client = makeClient(ADMIN, {
      create: null,
      power: { content: { users: { [ADMIN]: 100 }, state_default: 50 } }
    })
    expect(canWriteStateEventInRoom(client, ROOM, 'm.room.avatar')).toBe(true)
  })

  it('returns false when client or room is unavailable', () => {
    expect(canWriteStateEventInRoom(null, ROOM, 'm.room.avatar')).toBe(false)
    const client = makeClient(CREATOR, {
      create: { sender: CREATOR, content: { creator: CREATOR, room_version: '12' } },
      power: { content: standardPower }
    })
    expect(canWriteStateEventInRoom(client, '!other:test.server', 'm.room.avatar')).toBe(false)
  })

  it('requires 100 for m.room.power_levels when the content has no state_default', () => {
    const content = { users: { [ADMIN]: 75 } }
    expect(canWriteStateEventFromContent(content, ADMIN, 'm.room.topic')).toBe(true)
    expect(canWriteStateEventFromContent(content, ADMIN, 'm.room.power_levels')).toBe(false)
  })
})
