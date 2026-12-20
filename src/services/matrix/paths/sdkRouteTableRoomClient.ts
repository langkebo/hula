/** SDK 契约路由表：room 域的 Matrix 客户端路由段（不含 Matrix 根前缀）。 */
export const ROOM_CLIENT_ROUTES = [
  {
    method: 'POST',
    path: '/client/v3/createRoom'
  },
  {
    method: 'POST',
    path: '/client/v3/join/{room_id_or_alias}'
  },
  {
    method: 'POST',
    path: '/client/v3/knock/{room_id_or_alias}'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/account_data/{type}'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/account_data/{type}'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/aliases'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/ban'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/event/{event_id}'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/forget'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/initialSync'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/invite'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/join'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/joined_members'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/kick'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/leave'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/members'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/messages'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/read_markers'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/read_markers'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/receipt/{receipt_type}/{event_id}'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/redact/{event_id}/{txn_id}'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/send/{event_type}/{txn_id}'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/send/{event_type}/{txn_id}'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/state'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/state/m.room.power_levels/'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/state/m.room.power_levels/'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/state/{event_type}'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/state/{event_type}'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/state/{event_type}'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/state/{event_type}/'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/state/{event_type}/'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/state/{event_type}/{state_key}'
  },
  {
    method: 'PUT',
    path: '/client/v3/rooms/{room_id}/state/{event_type}/{state_key}'
  },
  {
    method: 'GET',
    path: '/client/v3/rooms/{room_id}/threads/{thread_id}'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/unban'
  },
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/upgrade'
  },
  {
    method: 'GET',
    path: '/client/unstable/uk.half-shot.msc2666/user/mutual_rooms'
  }
] as const
