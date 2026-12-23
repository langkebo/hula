# K-81-2 空间管理入口缺失修复计划

## 目标

补齐创建空间后的子房间、空间设置、公开空间目录入口，覆盖桌面端与移动端。

## 问题与根因

1. `MatrixSpaceService.createSpace` 直接调用 `client.createRoom`，未订阅 Sliding Sync 且不等待房间进入客户端 store；创建后桌面端 `canManageSpace` 读不到房间，子房间/邀请/空间设置入口不可用。
2. 空间列表底部「发现空间」仍跳转 `/search?type=space`，空查询时只是普通搜索占位，不打开公开空间目录。
3. 移动端空间页只有创建空间入口，缺少公开空间目录入口。

## 实施步骤

1. 服务层：`MatrixSpaceService.createSpace` 创建后订阅房间并等待进入 store；`MatrixClientService` / `MatrixClientRoom` 暴露 `waitForRoomAvailable`。
2. 桌面端：`SpaceListPane` 的「发现空间」改为发出 `discover` 事件，`SpaceList` 打开 `PublicSpaceDiscoveryDialog`。
3. 桌面端权限：`useSpaceChildrenState` 的 `canManageSelectedSpace` 改为响应式，房间同步/权限读取后可刷新。
4. 移动端：新增 `SpaceDiscoverSheet`，复用 `MatrixSpaceService` 的公开空间、搜索、层级、加入/申请加入接口；`SpaceView` 增加「发现空间」入口。
5. 测试与门禁：补充上述路径的单元测试，更新问题清单与 Task15 验收记录，运行 `.rules` 全部门禁。
