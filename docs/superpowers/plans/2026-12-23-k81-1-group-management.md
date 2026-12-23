# K-81-1 群管理入口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐桌面端与移动端群设置中的群管理入口：踢人、群头像、管理员、转让群主、解散群，并统一群主/管理员权限模型。

**Architecture:** 复用现有 `RoomOperations` / `MatrixRoomMemberFacade` / `groupStore` 能力，不修改 vendored SDK。将管理员权限标准为 Matrix 50（群主 100、成员 0），新增 `transferOwnership` 原子服务方法；桌面端在 `MembersTab` 聚合成员角色操作，在 `BasicTab` 增加群资料权限门禁，在 `AdvancedTab` 区分群主解散群与普通成员退群；移动端修复群头像保存并增加权限门禁，扩展 `ManageGroupMember` 支持角色管理与转让群主。

**Tech Stack:** Vue 3 Composition API, TypeScript, Pinia, Naive UI, Vant, vue-i18n, Vitest.

## Global Constraints

- 回复与代码注释使用简体中文；不使用 emoji。
- 不修改 `.rules`；不修改 `vendor/matrix-js-sdk.tgz`。
- 所有 Matrix 操作走 `src/services/matrix/**` 或 `groupStore`，组件不直接调用 SDK。
- 移动端不得引入 admin/AI 模块。
- 每个改动先写失败测试再实现。
- 完成后运行 `.rules` 重构验收守门命令。

---

### Task 1: 管理员权限等级与转让群主服务

**Files:**
- Modify: `src/services/matrix/room/RoomOperations.ts`
- Modify: `src/services/matrix/room/RoomFacade.ts`
- Modify: `src/stores/domains/chat/group/roles.ts`
- Test: `src/services/matrix/room/__tests__/RoomOperations.test.ts`
- Test: `src/stores/domains/chat/group/__tests__/roles.test.ts` (create)

**Interfaces:**
- Produces: `RoomOperations.transferOwnership(roomId: string, targetUserId: string): Promise<void>`
- Produces: `MatrixRoomMemberFacade.transferOwnership(roomId: string, targetUserId: string): Promise<void>`
- Produces: `groupStore.transferOwnership(uid: string): Promise<void>`
- Produces: `groupStore.updateAdminStatus(roomId, uids, isAdmin)` 同步更新 `powerLevel` / `isModerator` / `isCreator` / `roleId`

- [ ] **Step 1:** 在 `RoomOperations.test.ts` 更新管理员用例为权限 50，并新增转让群主成功、目标为自己拒绝、第二步失败回滚测试。
- [ ] **Step 2:** 运行 `pnpm vitest run src/services/matrix/room/__tests__/RoomOperations.test.ts` 确认失败。
- [ ] **Step 3:** 实现 `setMemberAsAdmin` 设 50、实现 `transferOwnership`（目标先设 100，再将自己降为 0，失败回滚目标为 50），在 `RoomFacade` 暴露。
- [ ] **Step 4:** 更新 `roles.ts`：`currentLordId` 优先取 `powerLevel >= 100` / `isCreator` 成员，回退 `currentRoomCreator`；`addAdmin` 设 50、`revokeAdmin` 设 0；新增 `transferOwnership`；更新 `updateAdminStatus` 同步所有角色字段。
- [ ] **Step 5:** 新增 `roles.test.ts` 覆盖管理员权限 50、转让后群主识别与字段更新。
- [ ] **Step 6:** 运行定向测试通过。

### Task 2: 桌面端群管理入口

**Files:**
- Modify: `src/components/room/settings-tabs/MembersTab.vue`
- Modify: `src/components/room/settings-tabs/BasicTab.vue`
- Modify: `src/components/room/settings-tabs/AdvancedTab.vue`
- Modify: `src/components/room/settings-tabs/__tests__/writeFailureInput.test.ts` / `MembersTab.test.ts`
- Test: `src/components/room/settings-tabs/__tests__/MembersTab-group-management.test.ts` (create)

**Interfaces:**
- Consumes: `matrixRoomMemberFacade.setMemberAsAdmin/removeMemberAsAdmin/transferOwnership`
- Produces: 成员行操作按钮 `members-set-admin-button` / `members-revoke-admin-button` / `members-transfer-owner-button`，受当前用户权限控制

- [ ] **Step 1:** 写失败测试：群主能看到设管理员/转让群主并调用 facade，普通成员看不到管理按钮；管理员可踢普通成员但不能踢管理员；非群主不显示转让群主。
- [ ] **Step 2:** `MembersTab` 计算当前成员权限（owner: creator/power>=100；admin: power>=50），按目标权限和目标角色渲染踢出/封禁/设管理员/撤管理员/转让群主；增加确认与成功/失败反馈，操作后刷新成员与群资料。
- [ ] **Step 3:** `BasicTab` 通过 `matrixRoomActionFacade.canWriteStateEvent(roomId, eventType)`（新增 facade 方法）判断 `m.room.name` / `m.room.topic` / `m.room.avatar` 权限，无权限禁用保存、上传、移除并显示提示；更新既有测试 mock。
- [ ] **Step 4:** `AdvancedTab` 加载群成员判断当前用户是否群主，群主显示“解散群聊”、其他成员显示“退出群聊”，确认文案与成功反馈区分；保持调用 `leaveRoom` 的现有产品语义（Matrix 普通群主无删除房间接口，解散以群主退出并移除本地会话实现）。
- [ ] **Step 5:** 运行桌面定向测试通过。

### Task 3: 移动端群头像与权限门禁

**Files:**
- Modify: `src/mobile/views/chat-room/ChatSetting.vue`
- Modify: `src/mobile/views/chat-room/components/ChatSettingRoomInfo.vue`
- Test: `src/mobile/views/chat-room/__tests__/ChatSetting-group-management.test.ts` (create)

- [ ] **Step 1:** 写失败测试：非管理员点击头像不打开选择器并提示无权限；管理员头像上传成功后立即调用 `groupStore.setRoomAvatar` 并更新会话头像；房间资料无权限时禁用编辑。
- [ ] **Step 2:** `ChatSetting` 的 `useAvatarUpload.onSuccess` 改为调用 `groupStore.setRoomAvatar(roomId, mxc)`，成功更新本地头像与会话、失败提示；头像点击按 `isGroup && groupStore.isAdminOrLord()` 门禁。
- [ ] **Step 3:** `ChatSettingRoomInfo` 新增 `canEdit` prop，控制群名称输入与保存按钮；`ChatSetting` 传 `isGroup && groupStore.isAdminOrLord()`。
- [ ] **Step 4:** 运行移动端定向测试通过。

### Task 4: 移动端成员角色管理与转让群主

**Files:**
- Modify: `src/mobile/views/chat-room/ManageGroupMember.vue`
- Modify: `src/mobile/views/chat-room/ChatSetting.vue`
- Modify: `src/mobile/views/chat-room/__tests__/ManageGroupMember.test.ts`
- Test: `src/mobile/views/chat-room/__tests__/ManageGroupMember-roles.test.ts` (create)

**Interfaces:**
- Consumes: `groupStore.isCurrentLord/isCurrentUserCreator/isAdmin/addAdmin/revokeAdmin/transferOwnership/getGroupUserList/loadRoomMembers`
- Produces: 成员行角色标签与操作按钮 `manage-member-actions`、`van-action-sheet` 动作：设为管理员、取消管理员、转让群主、移出群聊

- [ ] **Step 1:** 写失败测试：群主可见所有非本人成员并可对管理员/普通成员执行角色动作；管理员仅能移出普通成员；点击操作显示对应 action sheet；确认后调用对应 store/facade 并刷新。
- [ ] **Step 2:** 扩展 `ManageGroupMember` 成员筛选、角色标签、逐成员操作入口、确认弹窗与成功/失败反馈，保持原批量踢出与四态行为。
- [ ] **Step 3:** 在 `ChatSetting` 群管理区域确保群主/管理员能看到“管理群成员/群管理”入口；群主底部“解散群”与普通成员“退出群聊”区分并确认。
- [ ] **Step 4:** 运行移动端定向测试通过。

### Task 5: 文案与验收

**Files:**
- Modify: `locales/zh-CN/room.json`, `locales/en/room.json`
- Modify: `locales/zh-CN/home.json`, `locales/en/home.json`
- Modify: `locales/zh-CN/mobile_chat_setting.json`, `locales/en/mobile_chat_setting.json` (按现有键归属)
- Run: `pnpm gen:i18n`
- Modify: `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md`
- Modify: `docs/testing/Task15-双端验收执行记录-2026-12-22.md`

- [ ] **Step 1:** 补齐中英文文案并生成 i18n 类型。
- [ ] **Step 2:** 运行定向测试、`pnpm vue-tsc --noEmit`、`pnpm test:run` 与全部守门命令。
- [ ] **Step 3:** 更新问题清单 K-81-1 状态与验收记录，标明桌面/移动入口与自动化测试结果；未在真机执行的验收用例如实保留。
