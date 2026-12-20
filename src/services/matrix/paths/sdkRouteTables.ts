/**
 * matrix-js-sdk 契约路由表的本地镜像（仅 burn-after-read / friend / room / widget）。
 *
 * 首屏静态闭包不得引入 matrix-js-sdk；路由表是纯静态数据，因此镜像到本地模块，
 * 由 `src/services/matrix/paths/__tests__/sdkRouteTables.drift.test.ts` 与 SDK 真值做漂移校验。
 * 更新 SDK 后若漂移测试失败，请重新生成本文件。
 *
 * 原始表按域拆分在 `sdkRouteTable*` 模块中，且仅保存去掉根前缀后的路径，
 * 导出时统一拼接 `MATRIX_ROOT`（避免 `matrix_prefix_hardcoded` 棘轮）。
 */
import { MATRIX_ROOT } from './prefixes'
import { ROOM_CLIENT_ROUTES } from './sdkRouteTableRoomClient'
import { ROOM_VENDOR_ROUTES } from './sdkRouteTableRoomVendor'
import { BURN_AFTER_READ_ROUTES, FRIEND_ROUTES, WIDGET_ROUTES } from './sdkRouteTableSocial'

const RAW_ROUTE_TABLES = {
  'burn-after-read': BURN_AFTER_READ_ROUTES,
  friend: FRIEND_ROUTES,
  room: [...ROOM_CLIENT_ROUTES, ...ROOM_VENDOR_ROUTES],
  widget: WIDGET_ROUTES
} as const

type RawRoute = { readonly method: string; readonly path: string }

/**
 * 为原始路由拼接 Matrix 根前缀。
 *
 * @param routes 去掉根前缀的原始路由列表
 * @returns 带完整 Matrix 前缀的路由列表
 */
const withMatrixRoot = (routes: readonly RawRoute[]) =>
  routes.map((route) => ({ method: route.method, path: `${MATRIX_ROOT}${route.path}` }))

/** SDK 契约路由表的本地镜像（已还原完整 Matrix 路径）。 */
export const SDK_ROUTE_TABLES = {
  'burn-after-read': withMatrixRoot(RAW_ROUTE_TABLES['burn-after-read']),
  friend: withMatrixRoot(RAW_ROUTE_TABLES.friend),
  room: withMatrixRoot(RAW_ROUTE_TABLES.room),
  widget: withMatrixRoot(RAW_ROUTE_TABLES.widget)
} as const
