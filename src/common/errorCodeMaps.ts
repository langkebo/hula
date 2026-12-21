/**
 * Matrix / synapse-rust 错误码分类与 i18n 映射表。
 *
 * 供 `toAppError` 将 errcode 归类到 auth / validation 并选择对应的用户文案 key。
 */

/**
 * 鉴权类 errcode。
 *
 * `M_UNAUTHORIZED` 是 synapse-rust 的**非规范**扩展码（`ApiError::unauthorized`，
 * 实测 `POST /upload/token` 无 token 时返回 `{"errcode":"M_UNAUTHORIZED"}`）。
 * Matrix 规范只有 `M_UNKNOWN_TOKEN` / `M_MISSING_TOKEN`，但后端确实在用它，
 * 若不收录会被归为 fatal（用户看到「未知错误」而非「请重新登录」）。
 */
export const AUTH_ERRCODES = new Set([
  'M_UNKNOWN_TOKEN',
  'M_MISSING_TOKEN',
  'M_UNAUTHORIZED',
  'M_FORBIDDEN',
  'M_GUEST_ACCESS_FORBIDDEN'
])

/** 参数校验类 errcode。 */
export const VALIDATION_ERRCODES = new Set([
  'M_BAD_JSON',
  'M_NOT_JSON',
  // synapse-rust 的所有参数校验（`ApiError::invalid_param` / `validation`）都用这个码，
  // 例如 `GET /friends?limit=0` → 400 M_INVALID_PARAM。此前未收录 ⇒ 参数错误被归为 fatal。
  'M_INVALID_PARAM',
  'M_INVALID_EMAIL',
  'M_MISSING_PARAM',
  'M_INVALID_USERNAME',
  'M_WEAK_PASSWORD',
  'M_USER_IN_USE',
  'M_EXCLUSIVE',
  'M_THREEPID_IN_USE',
  'M_ROOM_IN_USE',
  'M_INVALID_ROOM_STATE',
  'M_UNSUPPORTED_ROOM_VERSION',
  'M_INCOMPATIBLE_ROOM_VERSION',
  'FRIEND_ALREADY_EXISTS',
  'FRIEND_REQUEST_PENDING'
])

/** Matrix errcode → i18n key 映射。 */
export const I18N_KEY_MAP: Record<string, string> = {
  M_FORBIDDEN: 'error.matrix.forbidden',
  M_UNKNOWN_TOKEN: 'error.matrix.unknown_token',
  M_MISSING_TOKEN: 'error.matrix.missing_token',
  // 非规范码，语义等同「凭证无效/缺失」⇒ 复用 unknown_token 的「会话已过期，请重新登录」
  M_UNAUTHORIZED: 'error.matrix.unknown_token',
  M_LIMIT_EXCEEDED: 'error.matrix.rate_limited',
  M_NOT_FOUND: 'error.matrix.not_found',
  M_BAD_JSON: 'error.matrix.bad_request',
  M_NOT_JSON: 'error.matrix.bad_request',
  M_INVALID_PARAM: 'error.matrix.bad_request',
  M_MISSING_PARAM: 'error.matrix.bad_request',
  M_INVALID_EMAIL: 'error.matrix.bad_request',
  M_USER_IN_USE: 'error.matrix.user_in_use',
  M_INVALID_USERNAME: 'error.matrix.invalid_username',
  M_WEAK_PASSWORD: 'error.matrix.weak_password',
  M_EXCLUSIVE: 'error.matrix.exclusive',
  M_GUEST_ACCESS_FORBIDDEN: 'error.matrix.guest_forbidden',
  M_THREEPID_IN_USE: 'error.matrix.threepid_in_use',
  M_THREEPID_NOT_FOUND: 'error.matrix.threepid_not_found',
  M_ROOM_IN_USE: 'error.matrix.room_in_use',
  M_INVALID_ROOM_STATE: 'error.matrix.invalid_room_state',
  M_UNSUPPORTED_ROOM_VERSION: 'error.matrix.unsupported_room_version',
  M_INCOMPATIBLE_ROOM_VERSION: 'error.matrix.incompatible_room_version',
  FRIEND_ALREADY_EXISTS: 'error.matrix.friend_exists',
  FRIEND_REQUEST_PENDING: 'error.matrix.friend_pending'
}

/**
 * 兜底路径可接受的 i18n key 白名单。
 *
 * `translateMatrixError`（@deprecated）的 `TranslatedError.userMessage` 字段语义是
 * 「用户文案」，但其当前实现里存的是 `error.matrix.*` key。这里只接受真实存在的 key：
 * 一旦该 deprecated 接口回归「返回已翻译整句」的语义，`i18nKey` 会退化为 undefined，
 * 展示层回落到 `message`，而不是把一整句译文塞进 key 字段（见 `toAppError` 兜底分支）。
 */
export const FALLBACK_I18N_KEYS: ReadonlySet<string> = new Set<string>([
  ...Object.values(I18N_KEY_MAP),
  'error.matrix.invalid_credentials',
  'error.matrix.network',
  'error.matrix.server_unavailable',
  'error.matrix.timeout',
  'error.matrix.uia_required',
  'error.matrix.saml_binding_required',
  'error.matrix.oidc_not_enabled',
  'error.matrix.cas_not_enabled',
  'error.matrix.unknown'
])
