/**
 * matrix-js-sdk 契约路由表的本地镜像（仅 burn-after-read / friend / room / widget）。
 *
 * 首屏静态闭包不得引入 matrix-js-sdk；路由表是纯静态数据，因此镜像到本地模块，
 * 由 `src/services/matrix/paths/__tests__/sdkRouteTables.drift.test.ts` 与 SDK 真值做漂移校验。
 * 更新 SDK 后若漂移测试失败，请重新生成本文件。
 */
export const SDK_ROUTE_TABLES = {
  'burn-after-read': [
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/burn/pending'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/user/burn/stats'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/burn/{event_id}'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/burn'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/user/burn/config'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/burn'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/rooms/{room_id}/burn/{event_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/burn/track'
    }
  ],
  friend: [
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/friends/groups/{group_id}'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/friends/groups/{group_id}/remove/{user_id}'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/friends/{user_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/check/{user_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/dm/{user_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/groups'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/groups/{group_id}/friends'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/requests/incoming'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/requests/outgoing'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/search'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/suggestions'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/{user_id}/groups'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/{user_id}/info'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/friends/{user_id}/status'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/groups/{group_id}/add/{user_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/request'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/request/{user_id}/accept'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/request/{user_id}/cancel'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/request/{user_id}/reject'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/friends/groups/{group_id}/name'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/friends/{user_id}/displayname'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/friends/{user_id}/note'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/dm/{user_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/groups'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/friends/search'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/friends/{user_id}/status'
    }
  ],
  room: [
    {
      method: 'POST',
      path: '/_matrix/client/v3/createRoom'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/join/{room_id_or_alias}'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/knock/{room_id_or_alias}'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/account_data/{type}'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/account_data/{type}'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/aliases'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/ban'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/event/{event_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/forget'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/initialSync'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/invite'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/join'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/joined_members'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/kick'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/leave'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/members'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/messages'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/read_markers'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/read_markers'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/receipt/{receipt_type}/{event_id}'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/redact/{event_id}/{txn_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/send/{event_type}/{txn_id}'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/send/{event_type}/{txn_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/state'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/state/m.room.power_levels/'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/state/m.room.power_levels/'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}/'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}/'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}/{state_key}'
    },
    {
      method: 'PUT',
      path: '/_matrix/client/v3/rooms/{room_id}/state/{event_type}/{state_key}'
    },
    {
      method: 'GET',
      path: '/_matrix/client/v3/rooms/{room_id}/threads/{thread_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/unban'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/upgrade'
    },
    {
      method: 'GET',
      path: '/_matrix/client/unstable/uk.half-shot.msc2666/user/mutual_rooms'
    },
    {
      method: 'POST',
      path: '/_matrix/client/v3/rooms/{room_id}/redact/{event_id}/{txn_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/my_rooms'
    },
    {
      method: 'GET',
      path: '/_matrix/client/unstable/org.matrix.msc4354/rooms/{room_id}/sticky_events'
    },
    {
      method: 'POST',
      path: '/_matrix/client/unstable/org.matrix.msc4354/rooms/{room_id}/sticky_events'
    },
    {
      method: 'DELETE',
      path: '/_matrix/client/unstable/org.matrix.msc4354/rooms/{room_id}/sticky_events/{event_type}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/pinned_events'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/pinned_events'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/rooms/{room_id}/pinned_events/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/thread/{event_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/translate'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/user/mutual_rooms'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/user/{user_id}/rooms'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/create_private'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/anti_screenshot'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/anti_screenshot'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/capabilities'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/convert/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/device/{device_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/encrypted_events'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/event/{event_id}/url'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/event_perspective'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/external_ids'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/fragments/{user_id}'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/get_membership_events'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/invites'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/keys'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/keys/claim'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/keys/count'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/keys/version'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/keys/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/members/recent'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/membership/{user_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/message_queue'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/metadata'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/notifications'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/permissions'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/receipts/{receipt_type}/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/reduced_events'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/rendered/'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/resolve'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/retention'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/room_keys/keys'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/search'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/service_types'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/sign/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/spaces'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/sync'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/timeline'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/translate/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/turn_server'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/unread_count'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/vault_data'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/vault_data'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/rooms/{room_id}/verify/{event_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/version'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/retention'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/private'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/private'
    }
  ],
  widget: [
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/widgets'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/widgets/jitsi/config'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/rooms/{room_id}/widgets/{widget_id}/capabilities'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/rooms/{room_id}/widgets/{widget_id}/capabilities'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/widgets'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/widgets/sessions/{session_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/widgets/sessions/{session_id}'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/widgets/{widget_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/widgets/{widget_id}'
    },
    {
      method: 'PUT',
      path: '/_matrix/vendor/v1/widgets/{widget_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/widgets/{widget_id}/config'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/widgets/{widget_id}/permissions'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/widgets/{widget_id}/permissions'
    },
    {
      method: 'DELETE',
      path: '/_matrix/vendor/v1/widgets/{widget_id}/permissions/{user_id}'
    },
    {
      method: 'GET',
      path: '/_matrix/vendor/v1/widgets/{widget_id}/sessions'
    },
    {
      method: 'POST',
      path: '/_matrix/vendor/v1/widgets/{widget_id}/sessions'
    }
  ]
} as const
