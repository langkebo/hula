# D-27 解散群与 D-26 在线成员状态实时刷新修复计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让「解散群」真正写入 `m.room.tombstone`、移除其他成员并由群主退出；同时修复在线被踢成员状态不实时刷新的链路（服务端通知缺失 + 客户端自离开处理）。

**Architecture:** D-27 在 `MatrixRoomMembershipService` 新增 `dissolveRoom`，通过 SDK `client.kick` / `client.sendStateEvent('m.room.tombstone')` / `matrixClientService.leaveRoom` 完成，门面与桌面/移动端入口统一改为调用它。D-26 服务端在 `apply_moderation_transition` 提交事务后补 `event_writer.on_event_committed(&event)` 唤醒 Sliding Sync 长轮询；客户端在 `onRoomMemberChange` 检测自身 membership 变为 leave/ban 后更新 `myMembership`、移除本地房间/会话并触发路由回退，`getAllRoomInfos` 过滤已离开房间。

**Tech Stack:** Vue 3 + TypeScript、Pinia、matrix-js-sdk（vendored）、Rust / synapse-rust。

## Global Constraints

- 禁止在组件/store 内直接调用 matrix-js-sdk 或裸 fetch（R1）；SDK 能力通过服务层封装。
- 不修改 `.rules` 与 `node_modules` 内 vendored SDK。
- 移动端不新增 admin/AI 入口（R2）。
- 不新增硬编码颜色、不新增 `isMobile()` 内联分支。

---

### Task 1: D-27 服务层 `dissolveRoom`

**Files:**
- Modify: `src/services/matrix/room/MembershipService.ts`
- Modify: `src/services/matrix/room/RoomFacade.ts`
- Test: `src/services/matrix/room/__tests__/MembershipService.test.ts`

**Interfaces:**
- Produces: `MatrixRoomMembershipService.dissolveRoom(roomId: string, reason?: string): Promise<void>`；`MatrixRoomActionFacade.dissolveRoom(roomId: string, reason?: string): Promise<void>`。

- [ ] 写失败测试：mock client `getUserId`/`getRoom`/`kick`/`sendStateEvent`，断言踢出 join/invite 且排除自己、发送 `m.room.tombstone`、调用 `leaveRoom`、轮换会话；tombstone 失败时不 leave；离线抛错。
- [ ] 实现 `dissolveRoom` 并在门面暴露。
- [ ] 运行定向测试通过。

### Task 2: D-27 入口统一

**Files:**
- Modify: `src/components/room/settings-tabs/AdvancedTab.vue`
- Modify: `src/composables/chat/useMessage.ts`
- Modify: `src/stores/domains/chat/group/lifecycle.ts`
- Modify: `src/mobile/views/chat-room/ChatSetting.vue`
- Test: `src/components/room/settings-tabs/__tests__/AdvancedTab-dissolve.test.ts` 等

- [ ] 桌面 AdvancedTab 群主分支改调 `dissolveRoom`，普通成员仍 `leaveRoom`。
- [ ] 会话菜单 `DISSOLUTION_GROUP` 改调 `dissolveRoom`。
- [ ] 移动端群主退出改调 `groupStore.dissolveGroup`（内部 `dissolveRoom`）。
- [ ] 更新/补充定向测试并通过。

### Task 3: D-26 服务端 Sliding Sync 唤醒

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/room/membership/moderation.rs`

- [ ] 在 `apply_moderation_transition` 事务 commit 后调用 `self.event_writer.on_event_committed(&event).await`。
- [ ] 运行 `cargo check -p synapse-services`（或定向测试）验证编译。

### Task 4: D-26 客户端自身离开处理

**Files:**
- Modify: `src/services/matrix/room/RealtimeService.ts`
- Modify: `src/stores/domains/chat/room/sync.ts`
- Modify: `src/mobile/components/MobileLayout.vue`（如需移动端路由回退）
- Test: 相关 store/service 测试

- [ ] `onRoomMemberChange` 检测自身 leave/ban：`room.updateMyMembership(membership)`、`client.store.removeRoom(roomId)`、移除 rooms/session/消息并切换当前会话。
- [ ] `getAllRoomInfos` 过滤自身 leave/ban 房间。
- [ ] 移动端监听删除会话/当前会话失效，路由退出 `/mobile/chatRoom/**` 回 `/mobile/message`。
- [ ] 写/更新单元测试并通过。

### Task 5: 守门与文档

- [ ] 运行 `pnpm exec vue-tsc --noEmit`、`pnpm test:run`、`pnpm check`、`pnpm check:ratchet`、`pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch`、`pnpm check:sdk-types`、`pnpm check:integration-map-freshness`、`pnpm audit:mobile-bundle`。
- [ ] 更新执行记录、问题清单 D-26/D-27 状态及证据校验。
- [ ] 清理临时数据与运行时。
