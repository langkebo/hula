/** SDK 契约路由表：room 域的 synapse-rust vendor 扩展路由段（不含 Matrix 根前缀）。 */
export const ROOM_VENDOR_ROUTES = [
  {
    method: 'POST',
    path: '/client/v3/rooms/{room_id}/redact/{event_id}/{txn_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/my_rooms'
  },
  {
    method: 'GET',
    path: '/client/unstable/org.matrix.msc4354/rooms/{room_id}/sticky_events'
  },
  {
    method: 'POST',
    path: '/client/unstable/org.matrix.msc4354/rooms/{room_id}/sticky_events'
  },
  {
    method: 'DELETE',
    path: '/client/unstable/org.matrix.msc4354/rooms/{room_id}/sticky_events/{event_type}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/pinned_events'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/pinned_events'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/rooms/{room_id}/pinned_events/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/thread/{event_id}'
  },
  {
    method: 'POST',
    path: '/vendor/v1/translate'
  },
  {
    method: 'GET',
    path: '/vendor/v1/user/mutual_rooms'
  },
  {
    method: 'GET',
    path: '/vendor/v1/user/{user_id}/rooms'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/create_private'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/anti_screenshot'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/anti_screenshot'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/capabilities'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/convert/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/device/{device_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/encrypted_events'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/event/{event_id}/url'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/event_perspective'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/external_ids'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/fragments/{user_id}'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/get_membership_events'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/invites'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/keys'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/keys/claim'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/keys/count'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/keys/version'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/keys/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/members/recent'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/membership/{user_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/message_queue'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/metadata'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/notifications'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/permissions'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/receipts/{receipt_type}/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/reduced_events'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/rendered/'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/resolve'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/retention'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/room_keys/keys'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/search'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/service_types'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/sign/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/spaces'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/sync'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/timeline'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/translate/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/turn_server'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/unread_count'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/vault_data'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/vault_data'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/verify/{event_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/version'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/retention'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/private'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/private'
  }
] as const
