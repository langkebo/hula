/**
 * SDK 契约路由表：burn-after-read / friend / widget 域的原始路由（不含 Matrix 根前缀）。
 */

/** burn-after-read 域的原始路由表。 */
export const BURN_AFTER_READ_ROUTES = [
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/burn/pending'
  },
  {
    method: 'GET',
    path: '/vendor/v1/user/burn/stats'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/burn/{event_id}'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/burn'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/user/burn/config'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/burn'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/rooms/{room_id}/burn/{event_id}'
  },
  {
    method: 'POST',
    path: '/vendor/v1/rooms/{room_id}/burn/track'
  }
] as const

/** friend 域的原始路由表。 */
export const FRIEND_ROUTES = [
  {
    method: 'DELETE',
    path: '/vendor/v1/friends/groups/{group_id}'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/friends/groups/{group_id}/remove/{user_id}'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/friends/{user_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/check/{user_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/dm/{user_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/groups'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/groups/{group_id}/friends'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/requests/incoming'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/requests/outgoing'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/search'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/suggestions'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/{user_id}/groups'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/{user_id}/info'
  },
  {
    method: 'GET',
    path: '/vendor/v1/friends/{user_id}/status'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/groups/{group_id}/add/{user_id}'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/request'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/request/{user_id}/accept'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/request/{user_id}/cancel'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/request/{user_id}/reject'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/friends/groups/{group_id}/name'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/friends/{user_id}/displayname'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/friends/{user_id}/note'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/dm/{user_id}'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/groups'
  },
  {
    method: 'POST',
    path: '/vendor/v1/friends/search'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/friends/{user_id}/status'
  }
] as const

/** widget 域的原始路由表。 */
export const WIDGET_ROUTES = [
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/widgets'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/widgets/jitsi/config'
  },
  {
    method: 'GET',
    path: '/vendor/v1/rooms/{room_id}/widgets/{widget_id}/capabilities'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/rooms/{room_id}/widgets/{widget_id}/capabilities'
  },
  {
    method: 'POST',
    path: '/vendor/v1/widgets'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/widgets/sessions/{session_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/widgets/sessions/{session_id}'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/widgets/{widget_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/widgets/{widget_id}'
  },
  {
    method: 'PUT',
    path: '/vendor/v1/widgets/{widget_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/widgets/{widget_id}/config'
  },
  {
    method: 'GET',
    path: '/vendor/v1/widgets/{widget_id}/permissions'
  },
  {
    method: 'POST',
    path: '/vendor/v1/widgets/{widget_id}/permissions'
  },
  {
    method: 'DELETE',
    path: '/vendor/v1/widgets/{widget_id}/permissions/{user_id}'
  },
  {
    method: 'GET',
    path: '/vendor/v1/widgets/{widget_id}/sessions'
  },
  {
    method: 'POST',
    path: '/vendor/v1/widgets/{widget_id}/sessions'
  }
] as const
