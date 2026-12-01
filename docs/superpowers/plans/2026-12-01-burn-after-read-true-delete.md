# 真正的阅后即焚（1:1 私密好友）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让阅后即焚消息在唯一收件人阅读满 TTL 后，由服务端以原作者身份 redact，并在桌面端/移动端把消息从 UI、SQLite、搜索索引、媒体缓存、通知与会话预览中彻底删除。

**Architecture:** 服务端新增“消息级焚毁注册表 + 到期 redaction 执行器”，把现有 per-user 计时从“只记账”升级为“到点真删”；客户端新增按用户隔离的到期账本与统一清理管线，本地按服务端 `delete_ts` 即时清除，收到 `m.room.redaction` 时幂等再清一次。仅允许 1:1 房间，因此全局删除点唯一：唯一收件人的已读时刻 + TTL。

**Tech Stack:** Rust / axum / sqlx(PostgreSQL) / synapse-rust；Vue 3 + TypeScript + Pinia + Tauri v2 + Vitest；matrix-js-sdk（vendored fork）。

## Global Constraints

- 阅后即焚**仅允许「好友私密聊天」（friend private DM）**：准入必须同时满足 `is_direct`、`joined_member_count == 2`、房间状态 `com.hula.privacy.is_private == true`、双方互为好友、房间已加密。完整判定与实现位置见下方「事实基线（v2 修订）」§2。多人房间、普通 DM、普通房间、未加密房间的 enable/track/mark/send 一律拒绝（403 或 400）。
- 服务端 redaction 的 sender 恒为**原消息作者**；不得使用系统用户或管理员身份代替。
- 首期必须支持 **E2EE**：服务端不得依赖解密消息内容获取 TTL，TTL 由客户端在发送成功后通过 vendor `track` 接口登记。
- “已读”定义：消息在收件人视口内可见比例 ≥ 50% 即算已读，沿用现有 `IntersectionObserver`。
- 客户端本地删除以服务端返回的 `delete_ts` 为准，不信任本地时钟；本地删除即使离线也必须执行。
- 所有 Matrix 调用必须经过 `src/services/matrix/**`，禁止组件/store 直接调用 SDK 或裸 `fetch`（R1）。
- 移动端不得引入 admin/AI 代码（R2）。
- 颜色只用 `--tjg-*` token；`.vue` 不得超过 800 行。
- 后端 feature flag：`burn-after-read` Cargo feature；新增 `burn_redaction_enabled`、`burn_redaction_dry_run`、`burn_media_grace_ms` 运行时配置，默认 dry-run 关闭真删，灰度后再开。
- 验收命令：前端 `pnpm vue-tsc --noEmit`、`pnpm test:run`、`pnpm check`、`pnpm check:ratchet`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch`；后端 `cargo test -p synapse-services -p synapse-storage` 与 burn 集成测试。

## 语义与边界（必须先读）

- 共享事件模型下，1:1 房间只有一个收件人，因此“收件人阅读后 TTL 到期”就是唯一全局删除点；作者自己的消息副本同时被 redact。
- 收件人从未阅读 → 永不自动焚毁。这是“阅后即焚”的固有语义，不做发送后固定 TTL。
- 联邦限制：焚毁注册表位于消息作者所在 homeserver；只有该服务器能以作者身份签署 redaction。跨服收件人的 `m.read` 回执会联邦到作者服务器，因此仍可调度；但**收件人关闭已读回执**时，联邦场景无法可靠触发，首期以“焚毁消息强制发送回执”解决，并在产品文案中声明。
- 不可防：截图/拍照、改过的客户端、系统通知历史、服务端备份与 WAL、已解密并外传的副本。这些不列入验收。

## 事实基线（v2 修订：好友 / 私聊 / 私密聊天）

> 2026-12-01 修订。原计划「服务端以 `joined_member_count == 2` 判定 1:1 私密房间」不成立，本节结论优先于后文；原 Task 2 由本节的 B2 替换。

### 1. 三层模型（代码事实）

| 概念 | 服务端权威存储 | 判定入口 | 是否要求好友 |
| :--- | :--- | :--- | :--- |
| 好友 | 每个用户一个好友列表房间（`m.room.create.content.type = "m.friends"`），好友条目含 `dm_room_id` | `synapse-storage/src/friend_room/repository.rs:330` 的 `is_friend(room_id, friend_id)`；前端 `src/services/matrix/friends/MatrixFriendService.ts` 的 `isFriend(userId)` | - |
| 私聊 DM | `m.direct` 账号数据 / `m.room.create.is_direct` / `room_summaries.is_direct` | 前端 `src/services/matrix/room/roomTypeUtils.ts:33` 的 `isDirectMessageRoom`；后端 `synapse-web/src/routes/dm.rs:659` 的 `check_room_dm` | 否。`src/components/dm/CreateDmDialog.vue:157` 可对任意用户建 DM |
| 私密聊天 | 创建路径写房间状态 `com.hula.privacy { action, is_private }` + `history_visibility=invited` + E2EE；会话内「设为私密」当前只写账号数据 `com.hula.private_rooms` + 开加密 | 前端 `src/services/matrix/privateChat/privateRoomRegistry.ts` 的 `isPrivateRoom`；`src/composables/chat/useRoomAntiScreenshot.ts` 读 `com.hula.privacy` | 由好友入口创建，但好友关系可后解除 |

由此得到三个必须承认的事实：

1. 2 人房间不等于私聊：2 人私密群、2 人普通群同样满足 `joined_member_count == 2`。
2. 私聊不等于好友：任意用户可建 DM；后端 `ensure_direct_room` 只查拉黑，不查好友关系。
3. 私密聊天有两套标记，且只有创建路径（`createFriendDm({ isPrivate: true })`）写服务端可见的 `com.hula.privacy`；会话内「设为私密」只写客户端可改的账号数据，不能作为服务端删除决策依据。

### 2. 修正后的准入判定（服务端权威，唯一实现）

`burn_allowed(room_id, user_id)` 必须同时满足：

1. `room_summaries.is_direct == true`（排除 2 人普通群与私密群）；
2. `joined_member_count == 2`（复用 `synapse-storage/src/membership/mod.rs:220` 的 `get_room_member_count`）；
3. 房间状态 `com.hula.privacy` 的 `content.is_private == true`（服务端可验证）；
4. 通过 `FriendRoomService::get_dm_partner_for_room(user_id, room_id)` 得到唯一对方 `peer`，且双方互为好友（`friend_storage.get_friend_list_room_id(user_id)` + `is_friend(room_id, peer)`）；
5. 房间存在 `m.room.encryption` 状态（阅后即焚必须走 E2EE，否则服务端或其他端可留存明文）。

判定在以下四个入口强制执行，任一不满足返回 403：开启（`PUT /rooms/{room_id}/burn`）、登记（`POST /rooms/{room_id}/burn/track`）、已读（`POST /rooms/{room_id}/burn/{event_id}`）、发送焚毁消息的服务端校验挂点。

已存在的焚毁任务不因后续取消私密或解除好友而撤销：删除承诺一旦生效必须完成。

### 3. 必须先补齐的前置改造（否则准入无法成立）

| 编号 | 层 | 改造 | 文件锚点 |
| :--- | :--- | :--- | :--- |
| B0-1 | 后端 | `set_anti_screenshot` 改为**读旧内容合并写**，保留 `is_private`；新增写 `is_private` 的端点（可与防截屏共用 `com.hula.privacy`，同样合并）。新增路由必须同步三处生成物/守护：`derived_route_table_always.inc.rs`（跑 `python3 scripts/contract/gen_derived_routes.py`）、`synapse-services/src/worker/write_streams.rs:498` 增加 `["rooms", _room_id, "private"] => Some(WriteStream::Events)`、`write_streams/tests.rs:205` 补用例 | `synapse-web/src/routes/room.rs:249-286`；`synapse-services/src/worker/write_streams.rs:493-499` |
| B0-2 | 后端 | `FriendRoomService` 新增 `is_mutual_friend(user_id, peer)`，内部复用 `get_friend_list_room_id` + `is_friend`；`get_dm_partner_for_room` 已可用于取对方 | `synapse-services/src/friend_room_service/direct_rooms.rs:214`、`synapse-storage/src/friend_room/repository.rs:330` |
| B0-3 | 后端 | 新增 `burn_after_read_service/eligibility.rs`，实现 §2 判定，供四个入口复用 | 新建 |
| F0-1 | 前端 | 会话内「设为私密」成功后同步写房间状态 `is_private`（经服务层，R1），使服务端可见 | `src/composables/secretChat/usePrivateRoomActions.ts:142-160` |
| F0-2 | 前端 | 新增统一准入 `useBurnEligibility(roomId)`：`isDirectMessageRoom && isPrivateRoom && isFriend(peer) && memberCount == 2 && encrypted` | 新建 composable，复用 `roomTypeUtils`、`privateRoomRegistry`、`MatrixFriendService`、`matrixCryptoService` |
| S0-1 | SDK | 好友管理器补充按房间反查好友 DM 与 `is_private` | `matrix-js-sdk/src/friend/sub-managers/friend-list-manager.ts` |

> 若产品决定「历史遗留的 toggle 私密房间不写入服务端标记」，则这些房间不允许开启阅后即焚，UI 必须明确提示。默认按上表写入。

### 4. 任务增补（后端 / SDK / 前端）

#### 4.1 后端增补

| 编号 | 任务 | 改动文件 | 验收 |
| :--- | :--- | :--- | :--- |
| B0-1 | 隐私状态合并写 | `synapse-web/src/routes/room.rs`、`synapse-services/src/worker/write_streams.rs`、`synapse-web/src/routes/derived_route_table_always.inc.rs`（生成物） | 开/关防截屏后 `is_private` 不丢失；单测覆盖合并；`python3 scripts/contract/gen_derived_routes.py` 已执行且路由账本测试通过；新路由已映射到 `WriteStream::Events` |
| B0-2 | 互为好友判定 | `synapse-services/src/friend_room_service/mod.rs` 或 `direct_rooms.rs` | 单测：好友、非好友、单向好友 |
| B2 | 准入判定（替换原 Task 2） | `synapse-services/src/burn_after_read_service/eligibility.rs`、`settings.rs`、`synapse-web/src/routes/burn_after_read.rs` | 五组用例：私密好友 DM 通过；普通 DM、2 人群、非好友 DM、未加密房间均 403 |
| B3 | `track` 接口（原 Task 3 补充） | `synapse-web/src/routes/burn_after_read.rs`、`burn_after_read_service/track.rs` | E2EE 消息无明文也可登记；重复 track 幂等；非作者 403 |
| B4 | 回执改查注册表（原 Task 4 补充） | `synapse-web/src/routes/handlers/room/receipts.rs` | 加密消息（服务端看不到 `m.burn_after_read`）仅凭注册表 + event_id 也能计时 |
| B5 | 到期转 redaction（原 Task 5） | `burn_after_read_service/sweep.rs`、`redact.rs` | 到期生成 job，重复执行幂等；以原作者身份 redact |
| B6 | 媒体宽限清理（原 Task 6） | `burn_after_read_service/`、`synapse-services/src/media_service.rs` | 无引用才删除 blob |
| B7 | 配置与灰度（原 Task 7） | `burn_after_read_service/`、`synapse-web/src/container.rs` | dry-run 默认开启，可观测 |

#### 4.2 SDK 侧增补（原 Task 8 已覆盖 track 与重打包，本节只列缺口）

| 编号 | 任务 | 改动文件 | 验收 |
| :--- | :--- | :--- | :--- |
| S1 | 好友 DM 按房间反查与私密标记 | `matrix-js-sdk/src/friend/sub-managers/friend-list-manager.ts`、manager-extensions 类型 | 新增 `isFriendDmRoom(roomId)` 返回 `{ isFriendDm, peer, isPrivate }`；类型测试通过 |
| S2 | `markBurnRead` 响应改 `delete_ts` | `matrix-js-sdk/src/burn-after-read/index.ts`、`types.ts`、契约生成产物 | 后端返回 `delete_ts` 后 SDK 不再依赖 `will_delete_at`；旧字段可兼容一期 |
| S3 | 删除死接口 `sendMessage` | `matrix-js-sdk/src/burn-after-read/index.ts` | 全仓无调用；删除后 SDK 单测与 `pnpm check:sdk-types` 通过 |
| S4 | 契约生成与重打包 | `docs/api-contract/**`、`scripts/pack-sdk-tarball.mjs`、`meta/sdk-pin.json` | `contract:codegen`、`pnpm build`、`pack-sdk-tarball --apply`、`pnpm check:sdk-types` 全通过 |

#### 4.3 前端增补

| 编号 | 任务 | 改动文件 | 验收 |
| :--- | :--- | :--- | :--- |
| F0-1 | 设为私密写服务端标记 | `src/composables/secretChat/usePrivateRoomActions.ts`、`src/services/matrix/room/RoomFacade.ts` | 设为私密后其它端可见 `com.hula.privacy.is_private=true` |
| F0-2 | 统一准入 | 新建 `src/composables/useBurnEligibility.ts`（只调用服务层） | 单测覆盖 5 种房间组合 |
| F1 | 桌面入口门禁 | `src/components/chat/ChatHeaderToolbar.vue:164-193`（当前仅权限校验）、`src/components/rightBox/SingleDetails.vue` | 非私密房间、群聊不显示入口 |
| F2 | 移动入口门禁 | `src/mobile/components/chat-room/HeaderBar.vue:47`、`src/mobile/views/chat-room/MobileChatMain.vue:115` | 群聊与普通 DM 不显示 |
| F3 | 发送门禁 | `src/composables/chat/useMsgInputDirectSend.ts:147-152`、`src/composables/chat/useMessageSender.ts` | 非准入房间无法附 `m.burn_after_read`；离线发送被拒绝 |
| F4 | 设置页过滤 | `src/components/chat/BurnAfterReadSettings.vue`、`src/mobile/views/my/BurnAfterReadSettings.vue` | 仅列出准入房间 |
| F5 | 移动端后台恢复清理 | `src/App.vue`、Tauri app resume / `visibilitychange` | 进程被杀后重启仍按账本删除；后台恢复立即补扫 |
| F6 | 彻底删除面 | 原 Task 10-14 覆盖 store/SQLite/搜索/媒体/通知/会话预览；补充线程与回复引用、置顶、表情回应、未读数 | 焚毁后各面均无残留引用 |

### 5. 对原计划任务的影响

- **原 Task 2 作废**，由 B2 替换；B0-1、B0-2、B0-3 是 B2 的前置。
- **原 Task 3** 的 `track` 请求体必须包含 `mediaUrls`（E2EE 下服务端看不到媒体），并强制 B2 准入。
- **原 Task 4** 的回执挂点必须改为查注册表（服务端看不到加密消息的 `m.burn_after_read`）。
- **原 Task 11** 的账本写入条件改为 `useBurnEligibility` 通过；前端不再只依赖 `markBurnRead`。
- **原 Task 13/14** 的 UI 收口按 F1-F4 补齐；移动端不得以 `isMobile()` 分支隐藏代替服务层门禁（R2）。
- **SDK 增补 S1-S3 与契约重生成 S4 必须先于前端 Task 9-15**；原 Task 8 完成后才能重打包 SDK，否则前端拿不到 `trackBurn`、`delete_ts` 与好友 DM 反查类型。
- **新增前置依赖**：上一节「专项审查」的 P0（单一事实源 + 历史补写）必须先于前端 Task 9-15；P1/P2 可与后端 Task 3-7 并行。前端所有准入/门禁只允许消费 `useRoomPrivacy`，不得各自组合判定。

### 6. 产品语义（2026-12-01 已确认，锁定）

1. 好友关系：**开启时校验一次**。开启后解除好友不影响已生效的焚毁任务。
2. 私密标记：**服务端必须可验证**。会话内「设为私密」必须写 `com.hula.privacy.is_private`；历史 toggle 私密房间补写后才允许开启。
3. 加密要求：**必须已加密**。未加密的历史私聊不允许开启，必须先完成 E2EE（加密不可逆）。

## 专项审查：DM 私聊与「私密聊天」功能重叠（2026-12-01）

> 审查前提（产品口径）：项目初始需求是通过 **DM 私聊能力**承载所有私密聊天场景。本节据此判定现状是否重复建设，并给出整改方向、合并方案、清理清单与统一交互规则。本节结论对后文任务有约束力。

### A. 结论（TL;DR）

现状**不是两套聊天实现，而是「一套 DM 房间 + 两层标签 + 三套门禁 + 四个入口」**：

1. **传输层无重复**：私密会话就是普通 DM 房间，消息、加密、同步、媒体全部复用 DM 与 E2EE，这是正确的。
2. **状态层确认重复（最高优先级）**：同一个「是否私密」由四处独立维护——账号数据 `com.hula.private_rooms`（registry）、房间状态 `com.hula.privacy.is_private`、会话 `session.hide`、本地 SQLite `im_contact.hide`。其中列表过滤读 registry（`src/composables/workbench/useMessageSessionFilters.ts:70-74`、`src/mobile/composables/useMobileSessionList.ts:122-124`），隐藏计数却读 `hide`（`src/views/homeWindow/message/index.vue:158`），口径已经漂移。
3. **门禁层部分过度开发**：秘密聊天密码（`secretChatCrypto.ts` 派生 verifier + dbKey）**只用于 UI 门禁与路由拦截**（`src/router/secretChatGuard.ts:66-104`、`src/composables/secretChat/useMobilePrivateRoomGate.ts:67-102`）；dbKey 全仓唯一消费点是判空（`src/components/secretChat/SecretChatUnlockDialog.vue:86-88`），并未参与任何本地落盘加密。真正加密本地存储的是另一套 `localUnlockKey`（`src/services/secure/localUnlockKey.ts:25-29` 明确注释「与私密聊天密码刻意隔离」）。两套密码机制并存造成认知与维护成本。
4. **入口层确认重复**：好友右键同时存在「发消息」与「私密聊天」两条创建路径（`src/components/friend/composables/useFriendContextMenu.ts:82,101`），走服务端写标记；而普通建 DM 走客户端（`MatrixDirectMessageService.getOrCreateDmRoom`），二者产出的房间属性不一致，且服务端失败回落路径**静默产出不带 `com.hula.privacy` 的「假私密房」**（`useFriendContextMenu.ts:108-111`）。
5. **存在无调用方的死代码**：`CreateDmDialog.vue` 仅出现在自动导入类型（`src/typings/components.d.ts:76`）与测试中，桌面无任何入口；`SecretChatModal.vue` 仅被残留路由引用（`src/router/routes/common.ts:81-85`）；`setDirectRoom` 仅经 `RoomFacade.ts:117` 导出、无生产调用；`secretChat.hideSessions` 只有写入与 getter（`settingGetters.ts:32`），无消费者。

**判定**：属于「一套能力被拆成两个子系统」的重复建设，而非两套并行功能。整改方向是**保留 DM 作为唯一容器，把「私密」收敛为房间级策略 + 单一事实源**，删除重复状态与死入口。

### B. 现状对比（DM vs 私密聊天）

| 维度 | 普通 DM | 私密聊天（现状） | 是否重复 |
| :--- | :--- | :--- | :--- |
| 房间载体 | DM 房间 | 同一个 DM 房间 | 否（正确复用） |
| 创建入口 | `getOrCreateDmRoom` / `startDirectRoom`；`CreateDmDialog` 未接线 | 好友右键 `createFriendDmRoom({isPrivate:true})` | **是**（两条路径） |
| 私密标记 | 无 | 建时写 `com.hula.privacy.is_private`；会话内 toggle 只写 `com.hula.private_rooms` | **是**（两套标记） |
| 列表可见性 | 普通会话列表 | registry 过滤出独立 `SecretChatPage` 列表 | **是**（同一数据两种视图） |
| 访问门禁 | 无 | 秘密聊天密码 + 路由守卫 + 自动锁 | 部分（见 D-3） |
| 加密 | 可选（偏好决定） | 强制开启 `m.room.encryption` | 否（同源 E2EE） |
| history_visibility | 默认 `shared` | 建时 `invited` | 否（但需统一） |
| 防截屏 | `com.hula.privacy.action` 全房可写 | 与私密无强绑定 | **是**（承诺脱钩） |
| 阅后即焚 | 计划中禁止 | 计划中仅此可用 | 否（但准入需统一） |

### C. 目标架构（单一事实源 + 策略分层）

- **容器层（DM）**：`m.direct` / `m.room.create.is_direct` 决定「这是不是私聊」；创建、复用、去重只保留一条链路。
- **策略层（私密）**：只用房间状态 `com.hula.privacy` 作为服务端可验证事实源，字段合并写：
  - `is_private: boolean`：唯一私密判定；
  - `action: "block_screenshot"`：防截屏偏好（与 `is_private` 正交，但私密房间默认开启）。
- **缓存层（registry）**：`com.hula.private_rooms` 降级为**可重建的离线索引**，只允许从 `com.hula.privacy` 投影写入，禁止反向成为事实源；服务端状态不可读时才回退缓存。
- **判定层**：前端新增 `useRoomPrivacy(roomId)`，返回 `{ isPrivate, antiScreenshot, isFriendDm, peer, memberCount, encrypted }`；后端 `burn_allowed` 与前端 `useBurnEligibility` 都消费同一组事实，禁止再出现第三处 `isPrivate` 判定。
- **视图层**：`SecretChatPage` 保留为**同一会话列表的过滤视图**（复用会话 store 与过滤器），不再单独维护会话装配逻辑；`session.hide` 与 SQLite `hide` 退出状态机。

### D. 重叠与重复判定（按等级）

**D-1 确认重复，必须合并**

1. 私密状态四写：`com.hula.private_rooms`（`privateRoomRegistry.ts:97-105`）、`com.hula.privacy.is_private`（仅建 DM 时写）、`session.hide`（`usePrivateRoomActions.ts:149`）、SQLite `hide`（`usePrivateRoomActions.ts:151-153` 调 `hide_contact_command`，而 `list_contact` 并不过滤）。
2. 两条建 DM 路径：服务端 `createFriendDmRoom` vs 客户端 `getOrCreateDmRoom` / `startDirectRoom`，加密与 `history_visibility` 行为不一致。
3. 两套列表装配：普通列表过滤 + `useSecretChatSessions.ts:25-97` 独立装配。
4. 两套解锁机制职责混淆：秘密聊天密码只做 UI 门禁，`localUnlockKey` 才加密本地存储。

**D-2 半重复，需要收敛**

5. 防截屏开关对任意房间可用（`AntiScreenshotSetting.vue:9`），与「私密」承诺无强绑定。
6. 建时 `is_private` 与会话内 toggle 两条写路径，后者不写服务端。
7. 阅后即焚准入若另起判定，将形成第三套私密判断。

**D-3 非重复，保留**

8. 秘密聊天密码若产品确实需要「入口隐藏 + 二次解锁」UX，可保留，但必须定位为**可选 UX 层**，不得作为安全边界，也不得再派生未被使用的 dbKey。
9. 好友关系校验（服务端 `is_mutual_friend`）与 DM 判定正交，不可合并。
10. 房间 E2EE 是协议能力，私密房间只是「要求必须已开启」，不是私密专属实现。

### E. 功能合并方案（分阶段，附具体任务）

**P0：单一事实源（阻塞阅后即焚 Task 9-15）**

- P0-1 后端：`com.hula.privacy` 合并写 + 新增写 `is_private` 端点（即 B0-1）；任何写入必须读旧内容后合并，禁止覆盖 `action`。
- P0-2 前端：新增 `src/composables/secretChat/useRoomPrivacy.ts`（或 `useRoomPrivacyState`），统一读服务端状态；`isPrivateRoom` 改为「服务端状态优先，registry 仅离线回退」。
- P0-3 前端：`togglePrivateRoom` 改为写服务端 `is_private`（复用 P0-1 端点），成功后更新 registry 投影；删除 `session.hide` 与 `hide_contact_command` 双写。
- P0-4 前端：列表过滤与隐藏计数统一读同一投影，删除 `message/index.vue:158` 的 `hide` 口径。
- P0-5 数据迁移：对「registry 有、服务端 `is_private` 无」的历史私密房执行一次性补写；补写完成前这些房间不允许开启阅后即焚，UI 明确提示「需先升级为服务端私密」。

**P1：入口与创建链路合并**

- P1-1 好友右键只保留一个「发消息」入口，私密作为创建前开关（勾选即 `isPrivate:true`），不新增第二个菜单项。
- P1-2 `CreateDmDialog` 二选一：接线为桌面唯一「新建私聊」入口（带加密 + 私密开关），或删除组件与自动导入类型；禁止保持「存在但无入口」。
- P1-3 客户端建 DM 统一补齐策略：加密按偏好、`history_visibility` 与私密状态一致、成功后才允许宣称私密；服务端不可用时**禁止静默降级**，直接失败并提示。
- P1-4 移动端补建 DM 入口，或明确「移动端仅支持好友私聊」并在文案说明；二者必须择一，不能靠 `isMobile()` 隐藏。

**实施状态（2026-12-01，P0 / P1 已落地）**

| 任务 | 状态 | 落点 |
| :--- | :--- | :--- |
| P0-1 | 已完成 | synapse-rust `synapse-web/src/routes/room.rs`：`com.hula.privacy` 读旧内容合并写，新增 `GET/PUT /rooms/{room_id}/private` |
| P0-2 | 已完成 | `src/composables/secretChat/useRoomPrivacy.ts`：服务端状态优先、registry 仅离线回退 |
| P0-3 | 已完成 | `usePrivateRoomActions.ts`：先写服务端成功再写 registry 投影，删除 `session.hide` 与 SQLite `hide` 双写 |
| P0-4 | 已完成 | `src/views/homeWindow/message/index.vue`：隐藏计数与列表过滤统一读 registry 投影 |
| P0-5 | 已完成 | `useRoomPrivacy.upgradeLegacyPrivateRoom` 懒补写；`BurnAfterReadBar` 在补写完成前只展示「需先升级为服务端私密」提示，不渲染开关 |
| P1-1 | 已完成 | `useFriendContextMenu.ts` 仅保留「发消息」，无现成 DM 时打开 `CreateDmDialog`，私密为创建前开关 |
| P1-2 | 已完成 | `CreateDmDialog` 接线为桌面唯一「新建私聊」入口（消息列表工具栏 + 好友列表右键） |
| P1-3 | 已完成 | `src/composables/chat/useCreateDirectChat.ts`：好友走服务端（加密与 `history_visibility` 由服务端统一写入），私密失败不回退、直接报错 |
| P1-4 | 已完成 | 移动端 `PersonalInfoActions.vue` 新增「私密聊天」入口，`PersonalInfo.vue` 复用 `useCreateDirectChat` 创建并跳转，与桌面共用服务层 |

验证：`pnpm vue-tsc --noEmit`、`pnpm check`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch` 通过；相关单测（好友右键、FriendListView、CreateDmDialog、ChatMain、移动端 FriendInfo）通过；后端 `cargo test -p synapse-web -p synapse-services` 迁移契约用例通过。

落地提交：前端 `4947cd259`（feat(chat): 统一私聊入口并收敛私密聊天事实源）；后端 `330357a2`（feat(rooms): 房间私密状态与防截屏合并写入并新增 private 路由）。


**P2：视图与历史包袱收敛**

- P2-1 `SecretChatPage` 改为纯过滤视图：删除 `useSecretChatSessions` 中重复的会话装配，直接复用会话 store + 过滤器。
- P2-2 密码门禁取舍：保留则删除未使用的 dbKey 派生与「本地加密」误导文案；删除则同步下线守卫、解锁弹窗、自动锁与相关 i18n。
- P2-3 删除死代码：`SecretChatModal.vue` + `router/routes/common.ts:81-85` 路由；`secretChat.hideSessions` 及其 getter；`setDirectRoom` 或接线或删除；`CreateDmDialog` 按 P1-2 处理。

**实施状态（2026-12-01，P2 已落地）**

| 任务 | 状态 | 落点 |
| :--- | :--- | :--- |
| P2-1 | 无需改动 | `useSecretChatSessions` 已复用会话 store + 过滤器，桌面/移动 `SecretChatPage` 均无重复会话装配 |
| P2-2 | 已完成（保留门禁，清理误导） | `secretChatCrypto.ts` 只派生 16B verifier，删除未消费的 dbKey；`secretChatSession.ts` 去掉 `dbKey`/`zeroize`，`unlockSecretChatSession()` 无参；`SecretChatUnlockDialog.vue`、`lockScreenCredential.ts`、`SessionLogoutService.ts`、`localUnlockKey.ts` 同步去掉 dbKey 与「本地加密」表述 |
| P2-3 | 已完成 | 删除 `secretChat.hideSessions`（store/getter/typings/设置项/i18n）；删除 `SecretChatModal.vue` + `/modal-secretChat` 路由 + 3 份 capability 窗口 label；删除无调用方的 `setDirectRoom`（Facade/实现/测试）；`CreateDmDialog` 按 P1-2 已接线 |

验证：`pnpm vue-tsc --noEmit` 通过；定向单测（settings/secretChat/privateChat/SecretChatPage/PrivateChatSection/mobile i18n/ActionFacade/SessionLogoutService/secure）33 文件 416 用例全绿；`pnpm biome check`、`check-i18n`、`check-i18n-refs`、`check-i18n-dead-keys`、`check:ratchet`、`check:sdk-boundary`、`quality:no-raw-fetch`、`check:tauri-window-coverage`、`check:window-registry`、`check-capabilities-sync` 通过。

### F. 冗余代码清理清单

| # | 对象 | 位置 | 判定 | 动作 | 风险 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `com.hula.private_rooms` 账号数据 | `privateRoomRegistry.ts:24,97-105` | 第二事实源 | 降级为离线投影缓存 | 多端历史数据需迁移 |
| 2 | `session.hide` | `usePrivateRoomActions.ts:149` | 与 registry 重复 | 删除写入，仅保留一版只读兼容 | 旧会话列表逻辑依赖 |
| 3 | SQLite `hide` | `hide_contact_command`（`contact_command.rs:54-69`） | 只写不读 | 停写；确认 Rust 侧无过滤后删除字段 | Rust 联系人列表 |
| 4 | `secretChat.hideSessions` | `secretChatActions.ts:120-123`、`settingGetters.ts:32` | 无消费者 | 删除设置项与 getter | 设置持久化残留 |
| 5 | `SecretChatModal.vue` + 路由 | `router/routes/common.ts:81-85` | 死路由 | 删除 | 无 |
| 6 | `CreateDmDialog.vue` | `src/components/dm/CreateDmDialog.vue` | 无生产入口 | 接线或删除（P1-2） | 自动导入类型 |
| 7 | `setDirectRoom` | `RoomOperationsStateMethods.ts:217`、`RoomFacade.ts:117` | 无调用方 | 接线或删除 | 手建 2 人房无法入 `m.direct` |
| 8 | `secretChatCrypto` 的 dbKey | `secretChatCrypto.ts:6,111` | 派生后未使用 | 接入本地加密或删除派生 | 旧 verifier 兼容 |
| 9 | `useSecretChatSessions` 会话装配 | `useSecretChatSessions.ts:25-97` | 与主列表重复 | 改为过滤视图 | 迁移 `session.hide` 逻辑 |
| 10 | 防截屏全房可写 | `AntiScreenshotSetting.vue:9` | 与私密承诺脱钩 | 非私密房隐藏或标注「仅水印」 | 用户预期 |
| 11 | 私密 DM 回落路径 | `useFriendContextMenu.ts:108-111` | 产生假私密房 | 禁止降级，改为失败提示 | 无网络时体验 |
| 12 | 移动端 DM 创建缺失 | `src/mobile/views/friends/FriendInfo.vue` | 能力缺口 | 补入口或明确不支持 | 功能预期 |

### G. 用户体验统一规则

1. **术语唯一**：对外只用「私密聊天」；「秘密聊天 / 私密房间 / 隐藏会话」三套文案收敛为一套 i18n key。
2. **入口唯一**：发起私聊只有一个动作，私密是创建前开关；会话内「设为私密」是同一状态的切换，不产生第二种私密房间。
3. **状态唯一**：锁形角标、列表分区、会话详情、防截屏水印全部读同一 `isPrivate` 投影；桌面与移动展示规则必须一致。
4. **承诺不降级**：任何一步失败（服务端状态写入失败、加密未生效、成员数不为 2）都必须明确失败并回滚，禁止创建「看起来私密」的房间。
5. **权限透明**：只有能写 `com.hula.privacy` 的成员可开启/关闭；关闭私密不撤销加密，文案需说明「加密不可逆」。
6. **可解释空态**：私密列表空态需说明「私密聊天仅支持 1:1 好友、且需双方已加密」；不满足条件的会话不出现入口。
7. **迁移提示**：历史 registry-only 私密房在升级前显示「待升级」标记，升级完成后自动消失。

### H. 对阅后即焚计划既有条目的约束

- 计划 §3 的 `F0-1`（设为私密写服务端标记）保留，但目标升级为本节 `P0-3`：写服务端 + registry 投影，不再把 registry 当事实源。
- 计划 §3 的 `F0-2` 与 §4.3 的 `F1/F2/F4` 门禁统一改为消费 `useRoomPrivacy`，禁止各自实现 `isPrivateRoom && isDirectMessageRoom && ...` 组合。
- 计划 §2 的 `burn_allowed` 五项判定不变，但其前端镜像必须只读同一事实源；服务端 `is_private` 缺失即判定不通过。
- 本节 P0 必须完成于前端 Task 9-15 之前；P1/P2 可与后端 Task 3-7 并行。
- 明确不做：不为私密聊天新建第二套房间存储或消息同步；不保留两套私密标记的长期共存。

### I. 验收标准

行为验收（缺一不可）：

1. 同一房间在桌面端、移动端、第三设备看到的 `is_private` 一致；会话内切换后其它端可见。
2. 普通列表的过滤结果与隐藏计数口径一致，不存在「列表已隐藏但计数仍显示」。
3. 服务端不可用或加密未生效时，不会产生任何「私密房间」记录。
4. 历史 registry-only 房间完成补写后，阅后即焚准入由拒绝变为允许。
5. 死代码清单第 4-7 项在 `Grep` 中不再有生产引用。
6. 阅后即焚准入对 5 种房间（私密好友 DM / 普通 DM / 2 人群 / 非好友 DM / 未加密房间）的判定结果与后端 `burn_allowed` 完全一致。

命令验收：`pnpm vue-tsc --noEmit`、`pnpm test:run`、`pnpm check`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch`；后端 `cargo test -p synapse-web -p synapse-services`。

### J. 风险与回滚

| 风险 | 影响 | 缓解 |
| :--- | :--- | :--- |
| 历史 registry-only 房间未补写 | 这些房间无法开启阅后即焚、私密角标消失 | 一次性迁移 + UI「待升级」提示；迁移完成前不删除 registry |
| 删除 `hide` 字段影响 Rust 联系人列表 | 联系人隐藏失效 | 先确认 `list_contact` 无过滤再停写，保留一版只读 |
| 密码门禁下线影响已有用户预期 | 私密入口不再二次解锁 | 分版本灰度，保留设置开关一版 |
| 两条建 DM 路径合并引发回归 | 好友/非好友建聊失败 | 先用特性开关切换，保留旧路径回退一版 |

## 文件结构

### 后端 `/Users/ljf/Desktop/hu_ts/synapse-rust`

- `migrations/00000000_unified_schema_v12.sql`：追加 `burn_events`、`burn_event_media`、`burn_redaction_jobs` 表与索引；`burn_after_read_pending` 增加 `delete_ts` 已有，无需改。
- `synapse-storage/src/burn_after_read.rs`：新增注册表/媒体/任务存储方法；保持现有 trait 兼容。
- `synapse-storage/src/burn_after_read/`（若拆分）：新增 `registry.rs`、`media.rs`、`jobs.rs`。
- `synapse-services/src/burn_after_read_service/`：新增 `track.rs`、`redact.rs`、`eligibility.rs`；修改 `consume.rs`（消息级 TTL、返回 delete_ts）、`settings.rs`（准入校验，见 B2）、`sweep.rs`（到期转入 redaction job）、`mod.rs`（新方法导出）。
- `synapse-services/src/event_redaction_service.rs`：新增 `redact_as_author`（或复用 `create_event` + `sign_and_broadcast_event`）。
- `synapse-services/src/media_service.rs`：新增“无引用才删除”的封装。
- `synapse-web/src/routes/burn_after_read.rs`：新增 `POST /rooms/{room_id}/burn/track`；修改 `GET .../pending` 响应、`POST .../burn/{event_id}` 响应、`PUT .../burn` 的 1:1 校验。
- `synapse-web/src/routes/handlers/room/receipts.rs`：改为查注册表。
- `synapse-web/src/container.rs`：构造并启动 redaction 执行器。
- `tests/integration/api_burn_after_read_redaction_tests.rs`：替换“without redacting”断言。

### 前端 `/Users/ljf/Desktop/hu_ts/Tjg`

- `src/utils/burnLedger.ts`（新建）：按用户隔离的到期账本（localStorage），记录 `eventId/roomId/ttlMs/deleteAt/state/mediaUrls`。
- `src/utils/burnMedia.ts`（新建）：从消息 body 递归收集可清理的媒体地址。
- `src/services/matrix/messaging/BurnScheduler.ts`（新建）：按最近 `deleteAt` 武装单次定时器，到期调用清理管线。
- `src/services/matrix/messaging/BurnPurgeService.ts`（新建）：统一清理管线（store → SQLite → 搜索 → 媒体 → 通知 → 会话预览）。
- `src/services/matrix/messaging/MatrixBurnAfterReadService.ts`：新增 `trackBurn`、`getPendingBurns` 透传 `deleteAt`；`markBurnRead` 返回 `{ success, deleteAt }`；删除死接口 `sendMessage`。
- `src/composables/useBurnAfterRead.ts`：`markMessageRead` 写入账本并触发调度；新增 `isBurnSupportedRoom`。
- `src/components/burn/BurnMessage.vue`：到期调用 `BurnPurgeService.purge`，倒计时基准取账本 deadline。
- `src/components/burn/__tests__/BurnMessage.test.ts`、`src/utils/__tests__/burnLedger.test.ts`、`src/utils/__tests__/burnMedia.test.ts`、`src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`、`src/services/matrix/messaging/__tests__/BurnScheduler.test.ts`（新建/修改）。
- `src/services/matrix/MatrixWsBridge.ts` / `src/composables/app/useWsEventHandler.ts`：redaction 到达时对焚毁目标走 purge；`BURN_MESSAGE_READ` 回写发送方 deadline。
- `src/services/matrix/messaging/MatrixMessageService.ts`：在线发送焚毁消息成功后 `trackBurn` + 写账本。
- `src/composables/chat/useMessageSender.ts`：离线时拒绝发送焚毁消息。
- `src/workers/matrixSdk.worker.ts`、`workerSearchHandlers.ts`、`src/services/matrix/MatrixWorkerHost.ts`：新增 `search.redactEvents` 批量删除。
- `src-tauri/src/command/message_command.rs`、`src-tauri/src/repository/im_message_repository.rs`：新增 `delete_messages` 批量删除命令。
- `src/enums/tauri.ts`、`src-tauri/src/lib.rs`：注册命令；`src/enums/mitt.ts` 新增 `BURN_PURGED`（Task 14）。
- `src/stores/domains/chat/chat/messageInsertMutations.ts`、`src/stores/domains/chat/chat/session.ts`：删除消息时同步会话预览/未读。
- `src/stores/domains/widget/thumbnailCache.ts`、`src/stores/domains/widget/fileDownload.ts`：新增按 URL 删除文件与元数据。
- `src/composables/useBurnAfterRead.ts`、`src/views/settingsWindow/tabs/BurnAfterReadSettings.vue`、`src/mobile/components/chat-room/HeaderBar.vue`、`src/mobile/views/my/BurnAfterReadSettings.vue`：多人房间隐藏/禁用开关与发送入口。
- `src/utils/MessageSelect.ts` 及调用点：焚毁消息禁止多选转发。
- `src/App.vue`：启动 `burnScheduler.start()` 与 `visibilitychange`/`focus` 补扫（覆盖移动端 resume）。
- `locales/zh-CN/**`、`locales/en/**`、`src/typings/i18n/chat.d.ts`：新增焚毁相关文案与类型 key。

## 状态机

```
SENT（已发送，未读）
  └─ recipient m.read ──► PENDING（pending.delete_ts = read_ts + ttl）
        ├─ 本地到期 ──► 客户端 purge（本地立即删）
        └─ sweep 到期 ──► REDACTING ──► REDACTED（m.room.redaction 已落库+广播）
                                   └─► MEDIA_PURGED（宽限期后删无引用 blob）
```

客户端账本状态：`pending`（有 deleteAt）→ `purged`（本地已清，等服务端 redaction）→ `redacted`（收到 redaction，可删账本）。

---

### Task 1: 后端注册表与存储方法

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/migrations/00000000_unified_schema_v12.sql`（文件末尾追加）
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-storage/src/burn_after_read.rs:110-181`
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-storage/src/burn_after_read/tests.rs`（新建，若模块已有测试则追加）

**Interfaces:**
- Consumes: 现有 `BurnAfterReadStoreApi`、`sqlx::PgPool`。
- Produces:
  - `BurnEventRegistryRow { event_id: String, room_id: String, sender: String, ttl_ms: i64, state: String, created_at: i64 }`
  - `trait BurnAfterReadStoreApi` 新增：
    - `register_burn_event(&self, event_id: &str, room_id: &str, sender: &str, ttl_ms: i64) -> Result<BurnEventRegistryRow, sqlx::Error>`
    - `get_burn_event(&self, event_id: &str) -> Result<Option<BurnEventRegistryRow>, sqlx::Error>`
    - `set_burn_event_state(&self, event_id: &str, state: &str) -> Result<(), sqlx::Error>`
    - `add_burn_media(&self, event_id: &str, url: &str, thumbnail_url: Option<&str>, uploader: &str) -> Result<(), sqlx::Error>`
    - `list_burn_media(&self, event_id: &str) -> Result<Vec<BurnMediaRow>, sqlx::Error>`
    - `count_burn_media_refs(&self, url: &str, exclude_event_id: &str) -> Result<i64, sqlx::Error>`

- [ ] **Step 1: 写失败测试**

```rust
#[tokio::test]
async fn register_burn_event_is_idempotent_and_keeps_first_ttl() {
    let pool = test_pool().await; // 复用本模块既有测试 helper
    let store = BurnAfterReadStore::new(&pool);
    store.register_burn_event("$e1", "!r1", "@a:test", 60_000).await.unwrap();
    store.register_burn_event("$e1", "!r1", "@a:test", 120_000).await.unwrap();
    let row = store.get_burn_event("$e1").await.unwrap().unwrap();
    assert_eq!(row.ttl_ms, 60_000);
    assert_eq!(row.state, "sent");
}

#[tokio::test]
async fn count_burn_media_refs_excludes_target_event() {
    let pool = test_pool().await;
    let store = BurnAfterReadStore::new(&pool);
    store.add_burn_media("$e1", "mxc://test/a", None, "@a:test").await.unwrap();
    store.add_burn_media("$e2", "mxc://test/a", None, "@a:test").await.unwrap();
    assert_eq!(store.count_burn_media_refs("mxc://test/a", "$e1").await.unwrap(), 1);
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cargo test -p synapse-storage burn_after_read -- --nocapture`
Expected: FAIL，`register_burn_event` / `add_burn_media` 不存在。

- [ ] **Step 3: 追加迁移 SQL**

```sql
CREATE TABLE IF NOT EXISTS burn_events (
    event_id    TEXT PRIMARY KEY,
    room_id     TEXT NOT NULL,
    sender      TEXT NOT NULL,
    ttl_ms      BIGINT NOT NULL,
    state       TEXT NOT NULL DEFAULT 'sent',
    created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_burn_events_state_created
    ON burn_events (state, created_at);

CREATE TABLE IF NOT EXISTS burn_event_media (
    event_id      TEXT NOT NULL,
    media_url     TEXT NOT NULL,
    thumbnail_url TEXT,
    uploader      TEXT NOT NULL,
    created_at    BIGINT NOT NULL,
    PRIMARY KEY (event_id, media_url)
);
CREATE INDEX IF NOT EXISTS idx_burn_media_url ON burn_event_media (media_url);

CREATE TABLE IF NOT EXISTS burn_redaction_jobs (
    id          BIGSERIAL PRIMARY KEY,
    event_id    TEXT NOT NULL UNIQUE,
    room_id     TEXT NOT NULL,
    sender      TEXT NOT NULL,
    due_ts      BIGINT NOT NULL,
    retry_count INT NOT NULL DEFAULT 0,
    last_error  TEXT,
    state       TEXT NOT NULL DEFAULT 'queued',
    created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_burn_redaction_jobs_due
    ON burn_redaction_jobs (state, due_ts);
```

- [ ] **Step 4: 实现存储方法与 trait**

在 `burn_after_read.rs` 内新增 row 结构与 trait 方法；`register_burn_event` 使用
`INSERT ... ON CONFLICT (event_id) DO NOTHING` 后再查询返回，保证幂等且保留首次 TTL。
`set_burn_event_state` 只允许 `sent|pending|redacting|redacted|media_purged` 白名单（非法值返回 `sqlx::Error::Protocol`）。

- [ ] **Step 5: 运行测试通过并格式化**

Run: `cargo test -p synapse-storage burn_after_read -- --nocapture && cargo fmt -p synapse-storage`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
cd /Users/ljf/Desktop/hu_ts/synapse-rust
git add migrations/00000000_unified_schema_v12.sql synapse-storage/src/burn_after_read.rs synapse-storage/src/burn_after_read/
git commit -m "feat(burn): add burn event registry storage"
```

---

### Task 2: 服务端 1:1 房间约束

> **v2 修订（优先于本节）**：本节只判 `joined_member_count == 2` 的 `ensure_private_room` 已作废。请按「事实基线（v2 修订）」§2 实现 `ensure_burn_eligible(room_id, user_id)`（is_direct + 2 人 + `com.hula.privacy.is_private` + 互为好友 + 已加密），并在 enable/track/mark/send 四个入口调用。下方示例代码仅保留「接入所有入口」的结构，判定实现不再使用。

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/settings.rs:7-43`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/mod.rs`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/routes/burn_after_read.rs`（enable/get/track/mark 前置校验）
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/tests/methods.rs`

**Interfaces:**
- Consumes: `BurnAfterReadService`、`RoomService`/membership 查询。
- Produces:
  - `BurnAfterReadService::ensure_private_room(&self, room_id: &str) -> ApiResult<()>`（非 2 人返回 `ApiError::forbidden("burn_after_read_requires_private_room")`）
  - 所有 enable/disable/get/track/mark 入口先调用该函数。

- [ ] **Step 1: 写失败测试**

```rust
#[tokio::test]
async fn enable_burn_rejects_room_with_three_members() {
    let ctx = test_service_with_room(3).await; // 现有 helper 建 3 人房
    let err = ctx.service.set_burn_enabled("@a:test", "!group:test", true, 60_000)
        .await
        .unwrap_err();
    assert_eq!(err.errcode, "M_FORBIDDEN");
}

#[tokio::test]
async fn enable_burn_accepts_two_member_room() {
    let ctx = test_service_with_room(2).await;
    ctx.service.set_burn_enabled("@a:test", "!dm:test", true, 60_000).await.unwrap();
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cargo test -p synapse-services burn_after_read::tests::methods -- --nocapture`
Expected: 3 人房用例 FAIL（当前未校验）。

- [ ] **Step 3: 实现校验并接入所有入口**

```rust
pub async fn ensure_private_room(&self, room_id: &str) -> ApiResult<()> {
    let count = self.room_service.membership().count_joined_members(room_id).await?;
    if count != 2 {
        return Err(ApiError::forbidden("burn_after_read_requires_private_room"));
    }
    Ok(())
}
```

在 `set_burn_enabled` 首行、`get_burn_settings` 首行、`mark_burn_read`/`track` handler 首行调用。
对已存在且成员数 > 2 的启用记录，在 `get_burn_settings` 返回 `enabled=false` 并异步把库中 `is_enabled` 置 false（灰度期只读降级）。

- [ ] **Step 4: 运行测试通过**

Run: `cargo test -p synapse-services burn_after_read -- --nocapture`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add synapse-services/src/burn_after_read_service synapse-web/src/routes/burn_after_read.rs
git commit -m "feat(burn): restrict burn-after-read to two-member rooms"
```

---

### Task 3: E2EE 消息级 TTL 登记接口（track）

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/mod.rs`
- Create: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/track.rs`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/routes/burn_after_read.rs:40-64`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-storage/src/burn_after_read.rs`（Task 1 已加方法）
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/tests/integration/api_burn_after_read_redaction_tests.rs`

**Interfaces:**
- Consumes: `MessagingService::get_event(room_id, event_id) -> ApiResult<serde_json::Value>`、`ensure_private_room`、`validate_burn_after_ms`、Task 1 存储方法。
- Produces:
  - HTTP `POST /_matrix/vendor/v1/rooms/{room_id}/burn/track`
  - 请求体：`{ event_id: String, ttl_ms: i64, media?: [{ url: String, thumbnail_url?: String }] }`
  - 响应：`{ event_id, ttl_ms, tracked: true }`
  - Service：`BurnAfterReadService::track_burn(&self, user_id, room_id, event_id, ttl_ms, media) -> ApiResult<()>`

- [ ] **Step 1: 写失败集成测试**

```rust
#[tokio::test]
async fn track_burn_registers_e2ee_event_without_reading_content() {
    let Some((app, pool, _)) = setup_fresh_test_app_with_pool().await else { return };
    let (token, user) = burn_register_user(&app, "track").await;
    let room = burn_create_room(&app, &token, &[&user]).await;
    let event_id = burn_send_encrypted_message(&app, &token, &room, "{}").await;

    let resp = burn_track(&app, &token, &room, &event_id, 60_000).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let row = burn_service(&pool).get_burn_event(&event_id).await.unwrap().unwrap();
    assert_eq!(row.ttl_ms, 60_000);
    assert_eq!(row.sender, user);
}

#[tokio::test]
async fn track_burn_rejects_unauthorized_event_and_group_room() {
    let Some((app, pool, _)) = setup_fresh_test_app_with_pool().await else { return };
    let (token, _user) = burn_register_user(&app, "track2").await;
    let group = burn_create_room(&app, &token, &["@b:test", "@c:test"]).await;
    assert_eq!(burn_track(&app, &token, &group, "$nope", 60_000).await.status(), StatusCode::FORBIDDEN);
}
```

- [ ] **Step 2: 运行确认失败（404）**

Run: `cargo test -p synapse-web --test integration api_burn_after_read_redaction_tests::track_burn -- --nocapture`
Expected: FAIL，路由不存在（404）。

- [ ] **Step 3: 实现 track 服务方法**

```rust
// track.rs
impl BurnAfterReadService {
    pub async fn track_burn(
        &self,
        user_id: &str,
        room_id: &str,
        event_id: &str,
        ttl_ms: i64,
        media: Vec<BurnMediaInput>,
    ) -> ApiResult<()> {
        validate_burn_after_ms(ttl_ms)?;
        self.ensure_private_room(room_id).await?;

        let event = self.messaging.get_event(room_id, event_id).await?;
        let sender = event.get("sender").and_then(|v| v.as_str()).unwrap_or_default();
        if sender != user_id {
            return Err(ApiError::forbidden("burn_track_only_by_sender"));
        }
        if self.get_burn_event(event_id).await?.is_some() {
            return Ok(()); // 幂等
        }
        self.store.register_burn_event(event_id, room_id, sender, ttl_ms).await?;
        for item in media {
            self.store.add_burn_media(event_id, &item.url, item.thumbnail_url.as_deref(), user_id).await?;
        }
        Ok(())
    }
}
```

注意：`get_event` 只用于拿 `sender`，不解析 `content`，因此 E2EE 房间同样可用。

- [ ] **Step 4: 注册路由**

```rust
.route(
    "/rooms/{room_id}/burn/track",
    post(track_burn),
)
```

Handler 使用 `AuthenticatedUser`、`MatrixPath<RoomId>`、`MatrixJson<TrackBurnRequest>`，成员校验 `ensure_room_member_ctx`，透传错误为 `ApiError`。

- [ ] **Step 5: 运行测试通过**

Run: `cargo test -p synapse-web --test integration api_burn_after_read_redaction_tests::track_burn -- --nocapture`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add synapse-services/src/burn_after_read_service synapse-web/src/routes/burn_after_read.rs tests/integration/api_burn_after_read_redaction_tests.rs
git commit -m "feat(burn): add vendor track endpoint for e2ee ttl registration"
```

---

### Task 4: 回执调度改为查注册表 + 消息级 TTL + 返回 delete_ts

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/routes/handlers/room/receipts.rs:151-188`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/consume.rs:76-95`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/routes/burn_after_read.rs:112-220`
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/tests/integration/api_burn_after_read_redaction_tests.rs`

**Interfaces:**
- Consumes: Task 1 `get_burn_event`、Task 2 `ensure_private_room`。
- Produces:
  - `schedule_burn` 新签名：`schedule_burn(&self, user_id, room_id, event_id, burn_after_ms) -> ApiResult<i64>` 返回值改为 `delete_ts`（已返回 i64，补语义）。
  - `POST .../burn/{event_id}` 响应 `{ success: true, delete_ts: i64 }`
  - `GET .../burn/pending` 每项含 `delete_ts`（现有字段 `delete_ts` 保持）。

- [ ] **Step 1: 写失败测试**

```rust
#[tokio::test]
async fn receipt_uses_registry_ttl_for_encrypted_event() {
    let Some((app, pool, _)) = setup_fresh_test_app_with_pool().await else { return };
    let (sender_token, sender) = burn_register_user(&app, "s").await;
    let (reader_token, _reader) = burn_register_user(&app, "r").await;
    let room = burn_create_room(&app, &sender_token, &[&_reader]).await;
    let event_id = burn_send_encrypted_message(&app, &sender_token, &room, "{}").await;
    burn_track(&app, &sender_token, &room, &event_id, 30_000).await;

    let before = now_ms();
    burn_send_receipt(&app, &reader_token, &room, &event_id).await;
    let pending = burn_pending(&app, &reader_token, &room).await;
    assert_eq!(pending.len(), 1);
    let delete_ts = pending[0]["delete_ts"].as_i64().unwrap();
    assert!(delete_ts >= before + 29_000 && delete_ts <= before + 31_000);
    assert_eq!(sender, sender);
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cargo test -p synapse-web --test integration receipt_uses_registry_ttl -- --nocapture`
Expected: FAIL，pending 为空（加密事件 content 无 `m.burn_after_read`）。

- [ ] **Step 3: 修改回执路径**

```rust
// receipts.rs，替换原 content 判定
let Some(burn) = burn_service.get_burn_event(&event_id).await? else { return Ok(()); };
if burn.state == "redacted" { return Ok(()); }
if burn.sender == receipt_user_id { return Ok(()); }
let delete_ts = burn_service
    .schedule_burn(receipt_user_id, &room_id, &event_id, burn.ttl_ms)
    .await?;
```

`schedule_burn` 内部 `LEAST(existing.delete_ts, now + ttl)` 保持不变；`delete_ts` 返回给调用方。
非加密房间保留兜底：注册表不存在时，若明文 content 含 `m.burn_after_read.expires_in`，先 `register_burn_event` 再调度。

- [ ] **Step 4: 修改 mark_read / pending 响应**

`mark_burn_read` 返回 `delete_ts`；`get_pending_burns` 映射已有 `delete_ts`；两项都加 openapi/类型注释。

- [ ] **Step 5: 运行测试通过**

Run: `cargo test -p synapse-web --test integration api_burn_after_read -- --nocapture`
Expected: PASS（原是否读发送者的用例保持通过）。

- [ ] **Step 6: 提交**

```bash
git add synapse-web/src/routes/handlers/room/receipts.rs synapse-services/src/burn_after_read_service/consume.rs synapse-web/src/routes/burn_after_read.rs tests/integration/api_burn_after_read_redaction_tests.rs
git commit -m "feat(burn): schedule from message-level ttl and return delete_ts"
```

---

### Task 5: 到期 redaction 执行器（以原作者身份）

**Files:**
- Create: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/redact.rs`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/sweep.rs:7-66`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/event_redaction_service.rs`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/container.rs`（启动执行器）
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/tests/integration/api_burn_after_read_redaction_tests.rs:112-160`

**Interfaces:**
- Consumes: `EventRedactionService`、`MessagingService::create_event`、`sign_and_broadcast_event(ctx, room_id, &event)`、Task 1 状态机与 job 表。
- Produces:
  - `EventRedactionService::redact_as_author(&self, room_id: &str, event_id: &str, author: &str, reason: &str) -> Result<String, ApiError>`（返回 redaction event_id）
  - `BurnAfterReadService::process_burn_redactions(&self) -> ApiResult<Vec<String>>`
  - `BurnAfterReadService::start_burn_redactor(self: Arc<Self>, shutdown) -> Option<JoinHandle<()>>`

- [ ] **Step 1: 写失败测试（替换旧断言）**

```rust
#[tokio::test]
async fn expired_burn_redacts_event_as_original_author() {
    let Some((app, pool, _)) = setup_fresh_test_app_with_pool().await else { return };
    let (sender_token, sender) = burn_register_user(&app, "rs").await;
    let (reader_token, reader) = burn_register_user(&app, "rr").await;
    let room = burn_create_room(&app, &sender_token, &[&reader]).await;
    let event_id = burn_send_message(&app, &sender_token, &room, "secret").await;
    burn_track(&app, &sender_token, &room, &event_id, 1_000).await;
    burn_send_receipt(&app, &reader_token, &room, &event_id).await;

    tokio::time::sleep(std::time::Duration::from_millis(1_200)).await;
    burn_service(&pool).process_expired_burns().await.unwrap();
    burn_service(&pool).process_burn_redactions().await.unwrap();

    let (is_redacted, redacted_by) = burn_redaction_state(&app, &room, &event_id).await;
    assert!(is_redacted);
    assert_eq!(redacted_by.as_deref(), Some(sender.as_str()));
    let state: String = sqlx::query_scalar("SELECT state FROM burn_events WHERE event_id=$1")
        .bind(&event_id).fetch_one(&*pool).await.unwrap();
    assert_eq!(state, "redacted");
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cargo test -p synapse-web --test integration expired_burn_redacts -- --nocapture`
Expected: FAIL，`is_redacted=false`。

- [ ] **Step 3: 实现 `redact_as_author`**

```rust
pub async fn redact_as_author(
    &self,
    room_id: &str,
    event_id: &str,
    author: &str,
    reason: &str,
) -> Result<String, ApiError> {
    let target = self.messaging.get_event(room_id, event_id).await?;
    if target.get("sender").and_then(|v| v.as_str()) != Some(author) {
        return Err(ApiError::forbidden("redact_as_author_sender_mismatch"));
    }
    if target.get("redacted_by").and_then(|v| v.as_str()).is_some() {
        return Ok(String::new()); // 已撤回，幂等
    }
    let content = serde_json::json!({ "redacts": event_id, "reason": reason });
    let event = self.messaging
        .create_event(room_id, author, "m.room.redaction", content, None)
        .await?;
    sign_and_broadcast_event(&self.ctx, room_id, &event).await?;
    Ok(event.event_id)
}
```

`create_event` 内部会做 `normalize_redaction_placement`，v11+ 写入 content、v1-v10 写入顶层，二者都覆盖。

- [ ] **Step 4: 改 sweep 为两段式**

```rust
pub async fn process_expired_burns(&self) -> ApiResult<Vec<BurnEvent>> {
    let expired = self.store.get_expired_burns(now_ms()).await?;
    if expired.is_empty() { return Ok(expired); }
    // 1:1 语义：收件人到期即全局删除
    for row in &expired {
        self.enqueue_redaction_job(&row.event_id, &row.room_id, /* sender from registry */).await?;
    }
    self.store.log_burned_event_batch(...).await?;
    self.store.mark_burn_processed_batch(&ids).await?;
    Ok(expired)
}

pub async fn process_burn_redactions(&self) -> ApiResult<Vec<String>> {
    let jobs = self.store.claim_due_redaction_jobs(now_ms(), 50).await?;
    let mut done = Vec::new();
    for job in jobs {
        if self.dry_run {
            tracing::info!(event_id = %job.event_id, "[burn] dry-run redaction skipped");
            self.store.set_burn_event_state(&job.event_id, "redacted").await?;
            continue;
        }
        match self.redaction.redact_as_author(&job.room_id, &job.event_id, &job.sender, "burn_after_read").await {
            Ok(_) => {
                self.store.set_burn_event_state(&job.event_id, "redacted").await?;
                self.store.finish_redaction_job(job.id).await?;
                self.schedule_media_purge(&job.event_id).await?;
                done.push(job.event_id);
            }
            Err(e) => self.store.fail_redaction_job(job.id, &e.to_string()).await?,
        }
    }
    Ok(done)
}
```

`enqueue_redaction_job` 使用 `INSERT ... ON CONFLICT (event_id) DO NOTHING`；job 的 `due_ts = now`（已到期，立即执行），`sender` 必须从 `burn_events` 读取，不得信任 pending 行。
`start_burn_redactor` 间隔 5s，与现有 `start_burn_processor` 同生命周期；在 `container.rs` 中仅当 `burn_redaction_enabled` 时启动。

- [ ] **Step 5: 改测试名与断言**

把 `burn_expired_sweep_logs_and_marks_without_redacting_the_event` 改名为
`burn_expired_sweep_redacts_event_as_author`，断言 `is_redacted == true`、`redacted_by == Some(sender)`。
保留一个 dry-run 用例断言“dry-run 时仍不 redact”，防止误开。

- [ ] **Step 6: 运行测试通过**

Run: `cargo test -p synapse-web --test integration api_burn_after_read -- --nocapture && cargo test -p synapse-services burn_after_read -- --nocapture`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add synapse-services/src/burn_after_read_service synapse-services/src/event_redaction_service.rs synapse-web/src/container.rs tests/integration
git commit -m "feat(burn): redact expired 1:1 burn messages as original author"
```

---

### Task 6: 媒体引用登记与无引用删除

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/redact.rs`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/media_service.rs:915-950`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/routes/burn_after_read.rs`（track 请求体 `media`）
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/tests/integration/burn_media_tests.rs`（新建）

**Interfaces:**
- Consumes: Task 1 `list_burn_media` / `count_burn_media_refs`；`MediaService::delete_media(server_name, media_id)`。
- Produces:
  - `MediaService::delete_media_if_unreferenced(&self, url: &str, uploader: &str) -> ApiResult<bool>`
  - `BurnAfterReadService::purge_burn_media(&self) -> ApiResult<u64>`

- [ ] **Step 1: 写失败测试**

```rust
#[tokio::test]
async fn burned_media_is_deleted_only_when_unreferenced() {
    let Some((app, pool, _)) = setup_fresh_test_app_with_pool().await else { return };
    let (token, user) = burn_register_user(&app, "m").await;
    let room = burn_create_room(&app, &token, &["@b:test"]).await;
    let (mxc, _file) = burn_upload_media(&app, &token, b"secret").await;
    let e1 = burn_send_message_with_media(&app, &token, &room, &mxc).await;
    let e2 = burn_send_message_with_media(&app, &token, &room, &mxc).await;
    burn_track_with_media(&app, &token, &room, &e1, 1_000, &[&mxc]).await;
    burn_track_with_media(&app, &token, &room, &e2, 60_000, &[&mxc]).await;

    let deleted = burn_service(&pool).purge_event_media(&e1).await.unwrap();
    assert!(!deleted); // e2 仍引用
    let deleted = burn_service(&pool).purge_event_media(&e2).await.unwrap();
    assert!(deleted);
    assert!(!burn_media_file_exists(&mxc).await);
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cargo test -p synapse-web --test integration burned_media_is_deleted -- --nocapture`
Expected: FAIL，方法不存在。

- [ ] **Step 3: 实现删除封装**

```rust
pub async fn delete_media_if_unreferenced(&self, url: &str, uploader: &str) -> ApiResult<bool> {
    let Some((server, media_id)) = parse_mxc(url) else { return Ok(false) };
    if server != self.server_name { return Ok(false); }
    let owner: Option<String> = sqlx::query_scalar(
        "SELECT user_id FROM media_metadata WHERE media_id = $1")
        .bind(&media_id).fetch_optional(&self.pool).await?;
    if owner.as_deref() != Some(uploader) { return Ok(false); }
    self.delete_media(&server, &media_id).await?;
    sqlx::query("DELETE FROM media_metadata WHERE media_id = $1")
        .bind(&media_id).execute(&self.pool).await?;
    Ok(true)
}
```

`purge_event_media(event_id)`：取 `list_burn_media`，逐个 `count_burn_media_refs(url, event_id)`，为 0 才调用上函数；成功后 `set_burn_event_state(event_id, "media_purged")`。
宽限期：`schedule_media_purge` 写 `due_ts = now + burn_media_grace_ms`，由同一 redactor 循环扫描。

- [ ] **Step 4: track 接收 media**

`TrackBurnRequest` 增加 `media: Option<Vec<BurnMediaInput>>`；服务端只接受 `mxc://` 且 `media_metadata.user_id == auth_user` 的 URL，否则跳过并记 warn，不阻断消息。

- [ ] **Step 5: 运行测试通过**

Run: `cargo test -p synapse-web --test integration burn_media -- --nocapture`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add synapse-services/src/burn_after_read_service synapse-services/src/media_service.rs synapse-web/src/routes/burn_after_read.rs tests/integration
git commit -m "feat(burn): purge unreferenced media after redaction"
```

---

### Task 7: 配置、可观测性与回滚开关

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-web/src/container.rs:663-690`
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/mod.rs:120-160`
- Test: `/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-services/src/burn_after_read_service/tests/methods.rs`

**Interfaces:**
- Consumes: `RuntimeConfig`、`ServiceContainer`。
- Produces: `BurnRedactionConfig { enabled: bool, dry_run: bool, media_grace_ms: i64 }`。

- [ ] **Step 1: 写失败测试**

```rust
#[tokio::test]
async fn dry_run_marks_state_without_redacting() {
    let ctx = test_service_with_expired_burn().await;
    ctx.service.set_dry_run(true);
    ctx.service.process_expired_burns().await.unwrap();
    ctx.service.process_burn_redactions().await.unwrap();
    assert!(!ctx.is_redacted("$e1").await);
    assert_eq!(ctx.burn_state("$e1").await, "redacted");
}
```

- [ ] **Step 2: 实现配置与灰度**

`RuntimeConfig` 新增 `burn_redaction_enabled`（默认 false）、`burn_redaction_dry_run`（默认 true）、`burn_media_grace_ms`（默认 86_400_000）。
`container.rs` 仅在 `enabled` 时启动 `start_burn_redactor`；`dry_run` 时只记审计与状态，不创建 redaction 事件。
审计日志只允许 `event_id/room_id/sender/delete_ts/result`，**禁止写入消息正文或媒体内容**。

- [ ] **Step 3: 运行测试通过**

Run: `cargo test -p synapse-services burn_after_read -- --nocapture`
Expected: PASS。

- [ ] **Step 4: 提交**

```bash
git add synapse-web/src/container.rs synapse-services/src/burn_after_read_service
git commit -m "feat(burn): add redaction config and dry-run switch"
```

---

## 前端（TJG）

前端目标：**在服务端 redaction 到达之前，本端也必须立即、持久、跨重启地删除**。服务端 redaction 是联邦与多端一致性的兜底，不是本端删除的前提。两条链路最终都收敛到同一个 `BurnPurgeService.purge(eventIds, reason)`。

---

### Task 8: SDK fork 增加 `trackBurnMessage`（E2EE TTL 登记）

> **v2 修订**：除本节内容外，还需把 `markBurnRead` 的响应字段从 `will_delete_at` 对齐到后端 Task 4 的 `delete_ts`（见「事实基线」§4.2 S2），并删除死接口 `sendMessage`（S3）；同时新增好友 DM 反查 `isFriendDmRoom(roomId)`（S1）。三者与本节一起重打包。

**Files:**
- Modify: `/Users/ljf/Desktop/hu_ts/matrix-js-sdk/docs/api-contract/generated/modules/burn_after_read.json`
- Modify: `/Users/ljf/Desktop/hu_ts/matrix-js-sdk/docs/api-contract/burn-after-read.md`
- Modify: `/Users/ljf/Desktop/hu_ts/matrix-js-sdk/src/burn-after-read/index.ts`
- Modify: `/Users/ljf/Desktop/hu_ts/Tjg/src/services/matrix/messaging/MatrixBurnAfterReadService.ts`
- Test: `/Users/ljf/Desktop/hu_ts/matrix-js-sdk/spec/unit/burn-after-read.spec.ts`

**Interfaces:**
- Consumes: 后端 Task 3 的 `POST /_matrix/vendor/v1/rooms/{room_id}/burn/track`
- Produces:
  - SDK：`BurnAfterReadManager.trackBurnMessage(roomId: string, input: ITrackBurnMessageRequest): Promise<ITrackBurnMessageResponse>`
  - 前端服务：`matrixBurnAfterReadService.trackBurn(roomId: string, input: TrackBurnInput): Promise<void>`
  - 类型：`{ event_id: string; ttl_ms: number; media?: { url: string; thumbnail_url?: string }[] }` → `{ event_id: string; ttl_ms: number; tracked: boolean }`

- [ ] **Step 1: 写失败测试**

在 `spec/unit/burn-after-read.spec.ts` 追加（沿用文件内既有的 mock client 构造方式）：

```typescript
it("trackBurnMessage posts event id, ttl and media to the vendor track route", async () => {
    const { manager, requestSpy } = makeManager();
    requestSpy.mockResolvedValue({ event_id: "$e1", ttl_ms: 60_000, tracked: true });

    const res = await manager.trackBurnMessage("!room:example.com", {
        event_id: "$e1",
        ttl_ms: 60_000,
        media: [{ url: "mxc://example.com/a", thumbnail_url: "mxc://example.com/a_t" }],
    });

    expect(requestSpy).toHaveBeenCalledWith(
        expect.objectContaining({
            method: Method.Post,
            path: expect.stringContaining("/rooms/!room%3Aexample.com/burn/track"),
            body: {
                event_id: "$e1",
                ttl_ms: 60_000,
                media: [{ url: "mxc://example.com/a", thumbnail_url: "mxc://example.com/a_t" }],
            },
        }),
    );
    expect(res.tracked).toBe(true);
});

it("trackBurnMessage rejects empty event id before any request", async () => {
    const { manager, requestSpy } = makeManager();
    await expect(
        manager.trackBurnMessage("!room:example.com", { event_id: "", ttl_ms: 60_000 }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(requestSpy).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --dir /Users/ljf/Desktop/hu_ts/matrix-js-sdk vitest run spec/unit/burn-after-read.spec.ts`
Expected: FAIL，`trackBurnMessage is not a function`。

- [ ] **Step 3: 更新契约并生成类型**

在 `burn_after_read.json` 的 `entries` 追加，并把 `entry_count` 改为 8：

```json
{
  "method": "POST",
  "path": "/_matrix/vendor/v1/rooms/{room_id}/burn/track",
  "registered_by": "burn_after_read",
  "path_params": ["room_id"],
  "query_params": []
}
```

在 `burn-after-read.md` 的“核心请求与响应形状”追加：

```typescript
interface TrackBurnMessageRequest {
    event_id: string;
    ttl_ms: number;
    media?: { url: string; thumbnail_url?: string }[];
}

interface TrackBurnMessageResponse {
    event_id: string;
    ttl_ms: number;
    tracked: boolean;
}
```

Run: `pnpm --dir /Users/ljf/Desktop/hu_ts/matrix-js-sdk contract:codegen`
Expected: `src/burn-after-read/__generated__/route-table.ts` 出现 `POST .../burn/track`，`dto.ts` 出现对应类型。

- [ ] **Step 4: 实现 manager 方法**

在 `src/burn-after-read/index.ts` 的 `BurnAfterReadManager` 内追加（与 `enableBurn` 同风格）：

```typescript
/**
 * 登记一条 E2EE 消息的焚毁期限。
 *
 * E2EE 下服务端看不到 `m.burn_after_read`，无法自行调度，必须由发送端在
 * 发送成功后把 event_id 与 TTL 交给服务端注册表。
 */
public async trackBurnMessage(
    roomId: string,
    input: ITrackBurnMessageRequest,
): Promise<ITrackBurnMessageResponse> {
    if (!roomId) {
        throw new ValidationError("BurnAfterReadManager.trackBurnMessage: roomId is required");
    }
    if (!input.event_id) {
        throw new ValidationError("BurnAfterReadManager.trackBurnMessage: event_id is required");
    }
    this.validateBurnTime(input.ttl_ms);

    const prefix = await this.resolveBurnPrefix();
    return this.withRetry(
        () =>
            this.request<ITrackBurnMessageResponse>({
                method: Method.Post,
                path: bp(`/rooms/${encodeURIComponent(roomId)}/burn/track`),
                body: {
                    event_id: input.event_id,
                    ttl_ms: input.ttl_ms,
                    ...(input.media && input.media.length > 0 ? { media: input.media } : {}),
                },
                prefix,
            }),
        "trackBurnMessage",
    );
}
```

`ITrackBurnMessageRequest` / `ITrackBurnMessageResponse` 从 `./types` 导出（codegen 若未生成则手工加到 types 文件，字段以上面契约为准）。

- [ ] **Step 5: 前端服务透传**

在 `MatrixBurnAfterReadService.ts` 追加（保持“只做转发、不含业务”的现状）：

```typescript
export interface TrackBurnInput {
  eventId: string
  ttlMs: number
  media?: { url: string; thumbnailUrl?: string }[]
}

async trackBurn(roomId: string, input: TrackBurnInput): Promise<void> {
  const manager = this.requireManager()
  await manager.trackBurnMessage(roomId, {
    event_id: input.eventId,
    ttl_ms: input.ttlMs,
    media: input.media?.map((m) => ({ url: m.url, thumbnail_url: m.thumbnailUrl }))
  })
}
```

- [ ] **Step 6: 测试通过并重打包 SDK**

Run: `pnpm --dir /Users/ljf/Desktop/hu_ts/matrix-js-sdk vitest run spec/unit/burn-after-read.spec.ts`
Expected: PASS。

```bash
cd /Users/ljf/Desktop/hu_ts/matrix-js-sdk && pnpm build
cd /Users/ljf/Desktop/hu_ts/Tjg
node scripts/pack-sdk-tarball.mjs --apply && pnpm install
pnpm check:sdk-types
```

- [ ] **Step 7: 提交**

```bash
git -C /Users/ljf/Desktop/hu_ts/matrix-js-sdk add src/burn-after-read docs/api-contract spec/unit/burn-after-read.spec.ts
git -C /Users/ljf/Desktop/hu_ts/matrix-js-sdk commit -m "feat(burn): add trackBurnMessage for E2EE TTL registration"

git add vendor/matrix-js-sdk.tgz meta/sdk-pin.json src/services/matrix/messaging/MatrixBurnAfterReadService.ts
git commit -m "feat(burn): wire E2EE burn tracking through SDK"
```

---

### Task 9: 按用户隔离的到期账本 `burnLedger`

**Files:**
- Modify: `src/utils/storageKeys.ts`
- Create: `src/utils/burnLedger.ts`
- Test: `src/utils/__tests__/burnLedger.test.ts`

**Interfaces:**
- Produces:
  - `type BurnLedgerState = 'pending' | 'purged'`
  - `interface BurnLedgerEntry { eventId: string; roomId: string; senderId: string; deleteAt: number; state: BurnLedgerState; mediaUrls: string[]; updatedAt: number }`
  - `loadBurnLedger(userId: string, storage?: StorageLike): Map<string, BurnLedgerEntry>`
  - `upsertBurnEntry(userId: string, entry: BurnLedgerEntry, storage?): void`
  - `markBurnPurged(userId: string, eventId: string, storage?): void`
  - `getDueBurns(userId: string, now: number, storage?): BurnLedgerEntry[]`
  - `getBurnEntry(userId: string, eventId: string, storage?): BurnLedgerEntry | undefined`
  - `removeBurnEntry(userId: string, eventId: string, storage?): void`
  - `resetBurnLedgerCache(): void`（仅测试）
- 存储键：`tjg:burn-ledger:<userId>`；旧 `tjg:burned-messages` 在首次加载时导入为 `state='purged'`（`deleteAt=0`）。

- [ ] **Step 1: 写失败测试**

```typescript
import { beforeEach, describe, expect, it } from 'vitest'
import {
  getDueBurns,
  loadBurnLedger,
  markBurnPurged,
  resetBurnLedgerCache,
  upsertBurnEntry
} from '../burnLedger'
import { BURNED_MESSAGES_STORAGE_KEY, BURN_LEDGER_STORAGE_PREFIX } from '../storageKeys'

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k)
  }
}

const baseEntry = (eventId: string, deleteAt: number) => ({
  eventId,
  roomId: '!r:test',
  senderId: '@me:test',
  deleteAt,
  state: 'pending' as const,
  mediaUrls: [],
  updatedAt: 1
})

describe('burnLedger', () => {
  beforeEach(() => resetBurnLedgerCache())

  it('按用户隔离存储，互不可见', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@a:test', baseEntry('$a', 100), storage)
    upsertBurnEntry('@b:test', baseEntry('$b', 100), storage)

    expect([...loadBurnLedger('@a:test', storage).keys()]).toEqual(['$a'])
    expect([...loadBurnLedger('@b:test', storage).keys()]).toEqual(['$b'])
    expect(storage.getItem(`${BURN_LEDGER_STORAGE_PREFIX}@a:test`)).toContain('$a')
  })

  it('只返回已到期且未清理的条目', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$due', 100), storage)
    upsertBurnEntry('@u:test', baseEntry('$future', 900), storage)
    upsertBurnEntry('@u:test', { ...baseEntry('$done', 100), state: 'purged' }, storage)

    expect(getDueBurns('@u:test', 500, storage).map((e) => e.eventId)).toEqual(['$due'])
  })

  it('首次加载把旧黑名单迁移为 purged，避免重装后复活', () => {
    const storage = memoryStorage({ [BURNED_MESSAGES_STORAGE_KEY]: JSON.stringify(['$old1', '$old2']) })
    const ledger = loadBurnLedger('@u:test', storage)

    expect(ledger.get('$old1')?.state).toBe('purged')
    expect(ledger.get('$old2')?.state).toBe('purged')
  })

  it('markBurnPurged 幂等且保留原始 deleteAt', () => {
    const storage = memoryStorage()
    upsertBurnEntry('@u:test', baseEntry('$e', 100), storage)
    markBurnPurged('@u:test', '$e', storage)
    markBurnPurged('@u:test', '$e', storage)

    const entry = loadBurnLedger('@u:test', storage).get('$e')
    expect(entry?.state).toBe('purged')
    expect(entry?.deleteAt).toBe(100)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run src/utils/__tests__/burnLedger.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 增加存储键**

在 `src/utils/storageKeys.ts` 追加并加入 `ALL_STORAGE_KEYS`：

```typescript
/** 阅后即焚到期账本的前缀，实际键为 `${前缀}<userId>`。 */
export const BURN_LEDGER_STORAGE_PREFIX = 'tjg:burn-ledger:'
/** 单用户账本条目上限；超出按 `updatedAt` 淘汰最旧。 */
export const BURN_LEDGER_LIMIT = 2000
```

- [ ] **Step 4: 实现账本**

```typescript
import { BURNED_MESSAGES_STORAGE_KEY, BURN_LEDGER_LIMIT, BURN_LEDGER_STORAGE_PREFIX } from '@/utils/storageKeys'

export type BurnLedgerState = 'pending' | 'purged'

export interface BurnLedgerEntry {
  eventId: string
  roomId: string
  senderId: string
  /** 焚毁 TTL（ms）。发送方在 track 时写入，收件方在 markBurnRead 时写入 */
  ttlMs: number
  /**
   * 绝对焚毁时间（ms）。
   * - 收件方：`markBurnRead` 返回的 `will_delete_at`，写入时即已知；
   * - 发送方：发送时写 0（尚无人阅读），收到 `BURN_MESSAGE_READ` 后改写为 `readAt + ttlMs`；
   * - 0 表示「尚无死亡时刻」，`getDueBurns` 会跳过，不会被误焚毁。
   */
  deleteAt: number
  state: BurnLedgerState
  mediaUrls: string[]
  updatedAt: number
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const cache = new Map<string, Map<string, BurnLedgerEntry>>()

export function resetBurnLedgerCache(): void {
  cache.clear()
}

function keyOf(userId: string): string {
  return `${BURN_LEDGER_STORAGE_PREFIX}${userId}`
}

function parse(raw: string | null): BurnLedgerEntry[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is BurnLedgerEntry =>
        !!e &&
        typeof e === 'object' &&
        typeof (e as BurnLedgerEntry).eventId === 'string' &&
        typeof (e as BurnLedgerEntry).deleteAt === 'number'
    )
  } catch {
    return []
  }
}

function ensureMigrated(userId: string, storage: StorageLike, ledger: Map<string, BurnLedgerEntry>): void {
  const raw = storage.getItem(BURNED_MESSAGES_STORAGE_KEY)
  if (!raw) return
  let ids: unknown
  try {
    ids = JSON.parse(raw)
  } catch {
    return
  }
  if (!Array.isArray(ids)) return
  for (const id of ids) {
    if (typeof id !== 'string' || !id || ledger.has(id)) continue
    ledger.set(id, {
      eventId: id,
      roomId: '',
      senderId: '',
      ttlMs: 0,
      deleteAt: 0,
      state: 'purged',
      mediaUrls: [],
      updatedAt: Date.now()
    })
  }
  persist(userId, storage, ledger)
  // 迁移后清空旧键，避免下次再导一遍；旧键本身也不再被任何代码读取。
  storage.removeItem(BURNED_MESSAGES_STORAGE_KEY)
}

function persist(userId: string, storage: StorageLike, ledger: Map<string, BurnLedgerEntry>): void {
  const entries = [...ledger.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, BURN_LEDGER_LIMIT)
  ledger.clear()
  for (const e of entries) ledger.set(e.eventId, e)
  try {
    storage.setItem(keyOf(userId), JSON.stringify(entries))
  } catch {
    // 配额满：内存仍生效，下次启动可能丢，但不阻断焚毁流程。
  }
}

export function loadBurnLedger(
  userId: string,
  storage: StorageLike = localStorage
): Map<string, BurnLedgerEntry> {
  const cached = cache.get(userId)
  if (cached) return cached
  const ledger = new Map(parse(storage.getItem(keyOf(userId))).map((e) => [e.eventId, e]))
  ensureMigrated(userId, storage, ledger)
  cache.set(userId, ledger)
  return ledger
}

export function upsertBurnEntry(
  userId: string,
  entry: BurnLedgerEntry,
  storage: StorageLike = localStorage
): void {
  const ledger = loadBurnLedger(userId, storage)
  ledger.set(entry.eventId, { ...entry, updatedAt: Date.now() })
  persist(userId, storage, ledger)
}

export function markBurnPurged(
  userId: string,
  eventId: string,
  storage: StorageLike = localStorage
): void {
  const ledger = loadBurnLedger(userId, storage)
  const entry = ledger.get(eventId)
  if (!entry || entry.state === 'purged') return
  ledger.set(eventId, { ...entry, state: 'purged', updatedAt: Date.now() })
  persist(userId, storage, ledger)
}

export function getBurnEntry(
  userId: string,
  eventId: string,
  storage: StorageLike = localStorage
): BurnLedgerEntry | undefined {
  return loadBurnLedger(userId, storage).get(eventId)
}

export function getDueBurns(
  userId: string,
  now: number,
  storage: StorageLike = localStorage
): BurnLedgerEntry[] {
  const due: BurnLedgerEntry[] = []
  for (const entry of loadBurnLedger(userId, storage).values()) {
    if (entry.state === 'pending' && entry.deleteAt > 0 && entry.deleteAt <= now) due.push(entry)
  }
  return due.sort((a, b) => a.deleteAt - b.deleteAt)
}

export function removeBurnEntry(
  userId: string,
  eventId: string,
  storage: StorageLike = localStorage
): void {
  const ledger = loadBurnLedger(userId, storage)
  if (!ledger.delete(eventId)) return
  persist(userId, storage, ledger)
}
```

- [ ] **Step 5: 测试通过并提交**

Run: `pnpm vitest run src/utils/__tests__/burnLedger.test.ts`
Expected: PASS。

```bash
git add src/utils/storageKeys.ts src/utils/burnLedger.ts src/utils/__tests__/burnLedger.test.ts
git commit -m "feat(burn): add per-user burn ledger with legacy migration"
```

**实施状态（2026-12-01，Task 9 已落地）**

| 步骤 | 状态 | 落点 |
| :--- | :--- | :--- |
| Step 1-2 | 已完成 | `src/utils/__tests__/burnLedger.test.ts`：先失败（模块不存在），4 用例覆盖用户隔离、到期筛选、旧黑名单迁移、purged 幂等 |
| Step 3 | 已完成 | `src/utils/storageKeys.ts` 新增 `BURN_LEDGER_STORAGE_PREFIX` / `BURN_LEDGER_LIMIT` 并加入 `ALL_STORAGE_KEYS` |
| Step 4-5 | 已完成 | `src/utils/burnLedger.ts` 实现（含 `ttlMs` 字段）；4 用例全绿；`scripts/settings-wiring-manifest.json` 登记 `tjg:burn-ledger:*`（顺带补登既有 `tjg:burn-pending-reads`） |

验证：`pnpm vitest run src/utils/__tests__/burnLedger.test.ts` 4/4 通过；`pnpm vue-tsc --noEmit` 通过；`pnpm check:settings-wiring` 无未登记 key。

---

### Task 10: 统一清理管线 `BurnPurgeService` + 批量 SQLite 删除

**Files:**
- Create: `src/services/matrix/messaging/BurnPurgeService.ts`
- Modify: `src/enums/tauri.ts:16`
- Modify: `src-tauri/src/command/message_command.rs:427`（在其后追加）
- Modify: `src-tauri/src/repository/im_message_repository.rs:570`（在其后追加）
- Modify: `src-tauri/src/lib.rs:134`
- Modify: `src/stores/domains/widget/thumbnailCache.ts`（在 `return { ... }` 前追加 `purgeMediaUrls`）
- Test: `src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`

**Interfaces:**
- Consumes: `BurnLedgerEntry`（Task 9）、`TauriCommand.DELETE_MESSAGE`、`matrixWorkerHost.redactSearchEvent`、`useThumbnailCacheStore`
- Produces:
  - `type BurnPurgeReason = 'local-deadline' | 'server-redaction' | 'manual'`
  - `interface BurnPurgePorts { removeFromMemory(ids: string[]): void; deleteLocalRows(ids: string[], roomId: string): Promise<void>; redactSearch(ids: string[]): Promise<void>; purgeMedia(urls: string[]): Promise<void>; removeNotifications(ids: string[]): void; markPurged(userId: string, eventId: string): void }`
  - `class BurnPurgeService { constructor(ports?: BurnPurgePorts); purge(userId: string, entries: BurnLedgerEntry[], reason: BurnPurgeReason): Promise<void> }`
  - `const burnPurgeService: BurnPurgeService`
  - Tauri 命令 `delete_messages(messageIds: string[], roomId: string)`
  - `useThumbnailCacheStore().purgeMediaUrls(urls: string[])`

- [ ] **Step 1: 写失败测试**

```typescript
import { describe, expect, it, vi } from 'vitest'
import { BurnPurgeService, type BurnPurgePorts } from '../BurnPurgeService'
import type { BurnLedgerEntry } from '@/utils/burnLedger'

const entry = (eventId: string, roomId = '!r:test', mediaUrls: string[] = []): BurnLedgerEntry => ({
  eventId,
  roomId,
  senderId: '@peer:test',
  deleteAt: 1,
  state: 'pending',
  mediaUrls,
  updatedAt: 1
})

function makePorts(overrides: Partial<BurnPurgePorts> = {}) {
  const order: string[] = []
  const ports: BurnPurgePorts = {
    removeFromMemory: vi.fn(() => void order.push('memory')),
    deleteLocalRows: vi.fn(async () => void order.push('db')),
    redactSearch: vi.fn(async () => void order.push('search')),
    purgeMedia: vi.fn(async () => void order.push('media')),
    removeNotifications: vi.fn(() => void order.push('notify')),
    markPurged: vi.fn(() => void order.push('mark')),
    ...overrides
  }
  return { ports, order }
}

describe('BurnPurgeService', () => {
  it('按固定顺序清理并标记账本', async () => {
    const { ports, order } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [entry('$1'), entry('$2')], 'local-deadline')

    expect(order).toEqual(['memory', 'db', 'search', 'media', 'notify', 'mark', 'mark'])
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$1', '$2'], '!r:test')
    expect(ports.markPurged).toHaveBeenCalledWith('@me:test', '$1')
  })

  it('去重并忽略空输入', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge('@me:test', [], 'manual')
    expect(ports.removeFromMemory).not.toHaveBeenCalled()

    await service.purge('@me:test', [entry('$1'), entry('$1')], 'manual')
    expect(ports.removeFromMemory).toHaveBeenCalledWith(['$1'])
  })

  it('SQLite 删除失败不阻断后续清理与账本标记', async () => {
    const { ports } = makePorts({ deleteLocalRows: vi.fn(async () => Promise.reject(new Error('db down'))) })
    const service = new BurnPurgeService(ports)

    await expect(service.purge('@me:test', [entry('$1')], 'local-deadline')).resolves.toBeUndefined()
    expect(ports.redactSearch).toHaveBeenCalledWith(['$1'])
    expect(ports.markPurged).toHaveBeenCalledWith('@me:test', '$1')
  })

  it('按房间分组删除，媒体 URL 去重后一次提交', async () => {
    const { ports } = makePorts()
    const service = new BurnPurgeService(ports)

    await service.purge(
      '@me:test',
      [entry('$1', '!a:test', ['mxc://x/1', 'mxc://x/2']), entry('$2', '!b:test', ['mxc://x/2'])],
      'local-deadline'
    )

    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$1'], '!a:test')
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$2'], '!b:test')
    expect(ports.purgeMedia).toHaveBeenCalledWith(['mxc://x/1', 'mxc://x/2'])
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `BurnPurgeService`**

```typescript
import { TauriCommand } from '@/enums'
import { markBurnPurged, type BurnLedgerEntry } from '@/utils/burnLedger'
import { invokeSilently } from '@/utils/TauriInvokeHandler'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useThumbnailCacheStore } from '@/stores/domains/widget/thumbnailCache'
import { matrixWorkerHost } from '@/services/matrix/MatrixWorkerHost'

export type BurnPurgeReason = 'local-deadline' | 'server-redaction' | 'manual'

export interface BurnPurgePorts {
  removeFromMemory: (eventIds: string[]) => void
  deleteLocalRows: (eventIds: string[], roomId: string) => Promise<void>
  redactSearch: (eventIds: string[]) => Promise<void>
  purgeMedia: (urls: string[]) => Promise<void>
  removeNotifications: (eventIds: string[]) => void
  markPurged: (userId: string, eventId: string) => void
}

async function settle(label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (err) {
    // 单步失败不能阻断焚毁：可见性优先于缓存一致性。
    console.warn(`[BurnPurge] ${label} failed`, err)
  }
}

export class BurnPurgeService {
  constructor(private readonly ports: BurnPurgePorts = createDefaultBurnPurgePorts()) {}

  async purge(userId: string, entries: BurnLedgerEntry[], _reason: BurnPurgeReason): Promise<void> {
    const unique = [...new Map(entries.map((e) => [e.eventId, e])).values()]
    if (unique.length === 0) return

    const eventIds = unique.map((e) => e.eventId)
    const urls = [...new Set(unique.flatMap((e) => e.mediaUrls))]

    // 1. 先断内存，保证 UI 立刻不渲染；后续步骤都是持久化清理。
    this.ports.removeFromMemory(eventIds)

    // 2. 按房间批量删 SQLite 并写 tombstone（防止下次 sync 复活）。
    const byRoom = new Map<string, string[]>()
    for (const e of unique) {
      if (!e.roomId) continue
      const list = byRoom.get(e.roomId) ?? []
      list.push(e.eventId)
      byRoom.set(e.roomId, list)
    }
    for (const [roomId, ids] of byRoom) {
      await settle(`deleteLocalRows:${roomId}`, () => this.ports.deleteLocalRows(ids, roomId))
    }

    // 3. 搜索索引、4. 媒体缓存、5. 通知。
    await settle('redactSearch', () => this.ports.redactSearch(eventIds))
    await settle('purgeMedia', () => this.ports.purgeMedia(urls))
    this.ports.removeNotifications(eventIds)

    // 6. 账本落 purged，避免重启后重新调度。
    for (const e of unique) this.ports.markPurged(userId, e.eventId)
  }
}

function createDefaultBurnPurgePorts(): BurnPurgePorts {
  return {
    removeFromMemory: (eventIds) => {
      const chatStore = useChatStore()
      for (const id of eventIds) chatStore.deleteMsg(id)
    },
    deleteLocalRows: async (eventIds, roomId) => {
      await invokeSilently(TauriCommand.DELETE_MESSAGES, { messageIds: eventIds, roomId })
    },
    redactSearch: async (eventIds) => {
      for (const id of eventIds) await matrixWorkerHost.redactSearchEvent(id)
    },
    purgeMedia: async (urls) => {
      await useThumbnailCacheStore().purgeMediaUrls(urls)
    },
    removeNotifications: () => {
      // 平台通知清理在 Task 14 接入；此处保留空实现，避免服务层依赖 UI 层。
    },
    markPurged: (userId, eventId) => markBurnPurged(userId, eventId)
  }
}

export const burnPurgeService = new BurnPurgeService()
```

- [ ] **Step 4: 增加 Tauri 批量删除命令**

`im_message_repository.rs` 追加：

```rust
pub async fn delete_messages_by_ids(
    db: &DatabaseConnection,
    message_ids: &[String],
    login_uid: &str,
) -> Result<u64, CommonError> {
    if message_ids.is_empty() {
        return Ok(0);
    }
    let result = im_message::Entity::delete_many()
        .filter(im_message::Column::Id.is_in(message_ids.iter().cloned()))
        .filter(im_message::Column::LoginUid.eq(login_uid))
        .exec(db)
        .await?;

    Ok(result.rows_affected)
}
```

`message_command.rs` 在 `delete_message` 后追加：

```rust
#[tauri::command]
pub async fn delete_messages(
    message_ids: Vec<String>,
    room_id: String,
    state: State<'_, AppData>,
) -> Result<(), String> {
    if message_ids.is_empty() {
        return Ok(());
    }
    let login_uid = state.user_info.lock().await.uid.clone();
    let db = state.db_conn.read().await.clone();

    im_message_repository::delete_messages_by_ids(&db, &message_ids, &login_uid)
        .await
        .map_err(|e| {
            error!("Failed to batch delete {} messages: {}", message_ids.len(), e);
            e.to_string()
        })?;

    for message_id in &message_ids {
        im_message_repository::record_deleted_message(&db, message_id, &room_id, &login_uid)
            .await
            .map_err(|e| {
                error!("Failed to record deletion for message {}: {}", message_id, e);
                e.to_string()
            })?;
    }

    info!(
        "Batch deleted {} messages for user {} in room {}",
        message_ids.len(),
        login_uid,
        room_id
    );
    Ok(())
}
```

`src/enums/tauri.ts` 追加 `DELETE_MESSAGES = 'delete_messages',`；`src-tauri/src/lib.rs` 增加 `use crate::command::message_command::delete_messages;` 并把 `delete_messages` 加入 `tauri::generate_handler![...]`（紧邻 `delete_message`）。

- [ ] **Step 5: 增加按 URL 清理媒体缓存**

`thumbnailCache.ts` 的 store 内、`return { ... }` 之前追加并导出：

```typescript
/**
 * 按 URL 删除缩略图缓存与元数据。
 *
 * 焚毁消息后必须把已落盘的缩略图一并删掉，否则本地磁盘仍有可读副本。
 * 只处理缓存目录内的文件：绝对路径不在缓存根下时直接删除，不做递归。
 */
const purgeMediaUrls = async (urls: string[]) => {
  if (urls.length === 0) return
  const baseAbs = await getDownloadBaseDirPath()
  for (const url of new Set(urls)) {
    const task = statusMap.value[url]
    if (!task?.path) {
      delete statusMap.value[url]
      continue
    }
    const relPath = task.path.startsWith(baseAbs)
      ? task.path.slice(baseAbs.length).replace(/^[\\/]/, '')
      : null
    if (relPath) {
      janitor.forget(relPath)
      await deleteThumbnailFile(relPath)
    } else {
      await remove(task.path).catch(() => undefined)
    }
    delete statusMap.value[url]
  }
  triggerRef(statusMap)
}
```

并把 `purgeMediaUrls` 加入 `return { ... }`。

- [ ] **Step 6: 运行测试与 Rust 检查**

Run: `pnpm vitest run src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`
Expected: PASS。

Run: `cd src-tauri && cargo check`
Expected: 无错误。

- [ ] **Step 7: 提交**

```bash
git add src/services/matrix/messaging/BurnPurgeService.ts \
  src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts \
  src/enums/tauri.ts src/stores/domains/widget/thumbnailCache.ts \
  src-tauri/src/command/message_command.rs src-tauri/src/repository/im_message_repository.rs src-tauri/src/lib.rs
git commit -m "feat(burn): add unified purge pipeline with batch local deletion"
```

**实施状态（2026-12-01，Task 10 已落地）**

| 步骤 | 状态 | 落点 |
| :--- | :--- | :--- |
| Step 1-2 | 已完成 | `src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts` 4 用例，先失败 |
| Step 3 | 已完成 | `BurnPurgeService`（端口注入 + 固定顺序 + 单步失败不阻断 + 账本标记），日志走 `@tauri-apps/plugin-log` |
| Step 4 | 已完成 | `delete_messages_by_ids`（repo）、`delete_messages` 命令、`TauriCommand.DELETE_MESSAGES`、`lib.rs` 注册；`cargo check` 通过 |
| Step 5 | 已完成 | `thumbnailCache.purgeMediaUrls`（按 URL 删文件 + 元数据 + 状态，`janitor.forget`） |
| Step 6-7 | 已完成 | 4/4 单测通过；`vue-tsc` / `check:ratchet` / `check:doc-coverage` / `check:sdk-boundary` / `quality:no-raw-fetch` 通过 |

---

### Task 11: 定时调度器 `BurnScheduler` + 收发两侧账本写入

**Files**
- Create: `src/services/matrix/messaging/BurnScheduler.ts`
- Create: `src/services/matrix/messaging/__tests__/BurnScheduler.test.ts`
- Create: `src/utils/burnMedia.ts`
- Create: `src/utils/__tests__/burnMedia.test.ts`
- Modify: `src/services/matrix/messaging/MatrixBurnAfterReadService.ts`
- Modify: `src/services/matrix/messaging/MatrixMessageService.ts`
- Modify: `src/composables/useBurnAfterRead.ts`
- Modify: `src/composables/chat/useMessageSender.ts`
- Modify: `src/composables/app/useWsEventHandler.ts`
- Modify: `src/components/burn/BurnMessage.vue`
- Modify: `src/App.vue`

**Interfaces produced**
- `burnScheduler.start() / stop() / rescan()`
- `collectMediaUrls(body: unknown): string[]`
- `matrixBurnAfterReadService.markBurnRead(...)` 改为返回 `{ success: boolean; deleteAt: number }`

- [ ] **Step 1: 写 `burnMedia` 失败测试**

```typescript
// src/utils/__tests__/burnMedia.test.ts
import { describe, expect, it } from 'vitest'
import { collectMediaUrls } from '../burnMedia'

describe('collectMediaUrls', () => {
  it('收集 body 与 info 中的媒体地址并去重', () => {
    const body = {
      url: 'mxc://server/a',
      info: { thumbnail_url: 'mxc://server/b' },
      content: 'mxc://server/should-not-collect',
      extra: ['https://cdn.example.com/c.png', 'https://cdn.example.com/c.png']
    }
    expect(collectMediaUrls(body).sort()).toEqual(['https://cdn.example.com/c.png', 'mxc://server/a', 'mxc://server/b'])
  })

  it('忽略非媒体字符串与空值', () => {
    expect(collectMediaUrls({ body: 'hello', url: '' })).toEqual([])
    expect(collectMediaUrls(null)).toEqual([])
  })
})
```

- [ ] **Step 2: 实现 `collectMediaUrls`**

```typescript
// src/utils/burnMedia.ts
const MEDIA_KEY_PATTERN = /^(url|src|thumbnail_url|thumbnailUrl|thumb_url|thumbUrl|file_url|fileUrl|avatar_url|avatarUrl)$/
const URL_PATTERN = /^(mxc|https?):\/\//

/**
 * 从消息 body 中递归收集可清理的媒体地址。
 * 只认媒体字段名或数组元素，避免把正文里的 URL 文本误当成附件删掉。
 */
export function collectMediaUrls(body: unknown): string[] {
  const found = new Set<string>()
  const walk = (node: unknown, key?: string) => {
    if (typeof node === 'string') {
      if ((key === undefined || MEDIA_KEY_PATTERN.test(key)) && URL_PATTERN.test(node)) found.add(node)
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, k)
    }
  }
  walk(body)
  return [...found]
}
```

- [ ] **Step 3: 写 `BurnScheduler` 失败测试**

```typescript
// src/services/matrix/messaging/__tests__/BurnScheduler.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDueBurns, upsertBurnEntry, resetBurnLedgerCache } from '@/utils/burnLedger'
import { BurnScheduler } from '../BurnScheduler'

const baseEntry = (eventId: string, deleteAt: number) => ({
  eventId,
  roomId: '!r:test',
  senderId: '@peer:test',
  ttlMs: 60_000,
  deleteAt,
  state: 'pending' as const,
  mediaUrls: [],
  updatedAt: Date.now()
})

describe('BurnScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
    resetBurnLedgerCache()
    localStorage.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('到期时按用户调用一次 purge，并把账本置为 purged', async () => {
    const purge = vi.fn().mockResolvedValue(undefined)
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge })
    upsertBurnEntry('@a:test', baseEntry('$e1', Date.now() + 1_000))

    scheduler.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(purge).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2)
    expect(purge).toHaveBeenCalledTimes(1)
    expect(purge.mock.calls[0][0]).toBe('@a:test')
    expect(purge.mock.calls[0][1].map((e: { eventId: string }) => e.eventId)).toEqual(['$e1'])
    scheduler.stop()
  })

  it('没有用户或没有 pending 时不设置定时器', async () => {
    const purge = vi.fn()
    const scheduler = new BurnScheduler({ getUserId: () => null, purge })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(purge).not.toHaveBeenCalled()

    const userIdOnly = new BurnScheduler({ getUserId: () => '@a:test', purge })
    userIdOnly.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(purge).not.toHaveBeenCalled()
    expect(getDueBurns('@a:test', Date.now())).toEqual([])
  })

  it('rescan 后按最新 deadline 重新武装；stop 取消定时器', async () => {
    const purge = vi.fn().mockResolvedValue(undefined)
    const scheduler = new BurnScheduler({ getUserId: () => '@a:test', purge })
    scheduler.start()

    upsertBurnEntry('@a:test', baseEntry('$late', Date.now() + 5_000))
    scheduler.rescan()
    upsertBurnEntry('@a:test', baseEntry('$early', Date.now() + 1_000))
    scheduler.rescan()

    await vi.advanceTimersByTimeAsync(1_001)
    expect(purge).toHaveBeenCalledTimes(1)
    expect(purge.mock.calls[0][1][0].eventId).toBe('$early')

    scheduler.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(purge).toHaveBeenCalledTimes(1)
  })
})
```

- [ ] **Step 4: 实现 `BurnScheduler`**

```typescript
// src/services/matrix/messaging/BurnScheduler.ts
import { matrixClientService } from '../MatrixClientService'
import { burnPurgeService, type BurnPurgeReason } from './BurnPurgeService'
import { getDueBurns, type BurnLedgerEntry, loadBurnLedger } from '@/utils/burnLedger'

const MAX_TIMEOUT_MS = 2_147_483_647

export interface BurnSchedulerDeps {
  getUserId: () => string | null
  purge: (userId: string, entries: BurnLedgerEntry[], reason: BurnPurgeReason) => Promise<void>
  now?: () => number
}

/**
 * 客户端焚毁调度器。
 *
 * 账本（Task 9）记录每条焚毁消息的绝对 deadline；本调度器只负责「到点触发清理」，
 * 不参与服务端 redaction。启动、账本变化、系统唤醒/可见性恢复时调用 `rescan()`。
 * 单次 setTimeout 只等待最近的 deadline，避免长 TTL 超过 setTimeout 上限。
 */
export class BurnScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private started = false
  private draining = false

  constructor(private readonly deps: BurnSchedulerDeps) {}

  start(): void {
    if (this.started) return
    this.started = true
    void this.drain()
  }

  stop(): void {
    this.started = false
    this.clearTimer()
  }

  /** 账本写入/删除后调用：重新读取 deadline 并武装定时器 */
  rescan(): void {
    if (!this.started) return
    this.clearTimer()
    void this.drain()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async drain(): Promise<void> {
    if (this.draining || !this.started) return
    this.draining = true
    try {
      while (this.started) {
        const userId = this.deps.getUserId()
        if (!userId) return
        const now = this.deps.now?.() ?? Date.now()
        const due = getDueBurns(userId, now)
        if (due.length === 0) break
        await this.deps.purge(userId, due, 'local-deadline')
      }
      this.arm()
    } finally {
      this.draining = false
    }
  }

  private arm(): void {
    const userId = this.deps.getUserId()
    if (!this.started || !userId) return
    const now = this.deps.now?.() ?? Date.now()
    let next: number | null = null
    for (const entry of loadBurnLedger(userId).values()) {
      if (entry.state !== 'pending' || entry.deleteAt <= 0) continue
      if (next === null || entry.deleteAt < next) next = entry.deleteAt
    }
    if (next === null) return
    const delay = Math.min(Math.max(next - now, 0), MAX_TIMEOUT_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain()
    }, delay)
  }
}

export const burnScheduler = new BurnScheduler({
  getUserId: () => matrixClientService.getClient()?.getUserId() ?? null,
  purge: (userId, entries, reason) => burnPurgeService.purge(userId, entries, reason)
})
```

- [ ] **Step 5: `markBurnRead` 返回服务端 deadline**

```typescript
// src/services/matrix/messaging/MatrixBurnAfterReadService.ts
export interface BurnReadResult {
  success: boolean
  /** 服务端计算的绝对焚毁时间（ms）；0 表示服务端未给出 */
  deleteAt: number
}

async markBurnRead(roomId: string, eventId: string, throwOnError = false): Promise<BurnReadResult> {
  try {
    const manager = this.getManager()
    if (!manager) return { success: false, deleteAt: 0 }
    const result = await manager.markBurnRead(roomId, eventId)
    logger.info(`消息已标记已读，触发焚毁: eventId=${eventId}`)
    return { success: result.success, deleteAt: result.will_delete_at ?? 0 }
  } catch (error) {
    logger.error(`标记已读失败: ${error}`)
    if (throwOnError) throw error
    return { success: false, deleteAt: 0 }
  }
}
```

同时新增（Task 8 已定义 SDK 契约）：

```typescript
export interface TrackBurnMessageInput {
  eventId: string
  ttlMs: number
  media?: Array<{ url: string; thumbnailUrl?: string }>
}

async trackBurn(roomId: string, input: TrackBurnMessageInput): Promise<boolean> {
  try {
    const manager = this.getManager()
    if (!manager) return false
    const result = await manager.trackBurnMessage(roomId, {
      event_id: input.eventId,
      ttl_ms: input.ttlMs,
      media: input.media?.map((m) => ({ url: m.url, thumbnail_url: m.thumbnailUrl }))
    })
    return Boolean(result?.tracked)
  } catch (error) {
    logger.warn(`登记焚毁消息失败（不阻断发送）: ${error}`)
    return false
  }
}
```

- [ ] **Step 6: 收件方写账本（`useBurnAfterRead.markMessageRead`）**

```typescript
import { burnScheduler } from '@/services/matrix/messaging/BurnScheduler'
import { collectMediaUrls } from '@/utils/burnMedia'
import { upsertBurnEntry } from '@/utils/burnLedger'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useUserStore } from '@/stores/domains/user/user'

const markMessageRead = async (msgId: string, roomId?: string): Promise<boolean> => {
  const targetRoomId = roomId || currentRoomId.value
  if (!targetRoomId) return false
  if (burnSettingsCache.value[targetRoomId] === undefined) {
    await refreshBurnSettings(targetRoomId)
  }
  if (!burnSettingsCache.value[targetRoomId]) return false

  try {
    const result = await matrixBurnAfterReadService.markBurnRead(targetRoomId, msgId)
    if (!result.success) return false

    const userId = useUserStore().userInfo?.uid
    if (userId && result.deleteAt > 0) {
      const body = useChatStore().getMessage(msgId)?.message.body
      upsertBurnEntry(userId, {
        eventId: msgId,
        roomId: targetRoomId,
        senderId: '',
        ttlMs: Math.max(0, result.deleteAt - Date.now()),
        deleteAt: result.deleteAt,
        state: 'pending',
        mediaUrls: collectMediaUrls(body),
        updatedAt: Date.now()
      })
      burnScheduler.rescan()
    }

    if (isSendReadReceiptsEnabled()) {
      matrixReceiptService.sendReadReceiptByEventId(targetRoomId, msgId).catch(() => undefined)
    } else {
      matrixBurnAfterReadService.notifyBurnReadToSender(targetRoomId, msgId).catch(() => undefined)
    }
    return true
  } catch {
    return false
  }
}
```

- [ ] **Step 7: 发送方 track + 写账本（`MatrixMessageService.sendStructuredMessage`）**

```typescript
import { matrixBurnAfterReadService } from './MatrixBurnAfterReadService'
import { burnScheduler } from './BurnScheduler'
import { collectMediaUrls } from '@/utils/burnMedia'
import { upsertBurnEntry } from '@/utils/burnLedger'

// 在线发送成功分支（sendWithRetry 回调内，拿到 eventId 之后）
if (payload.burnAfterRead) {
  const senderId = this.getClient()?.getUserId()
  const ttlMs = payload.burnExpiresInMs ?? 0
  if (senderId) {
    const mediaUrls = collectMediaUrls(payload.body)
    upsertBurnEntry(senderId, {
      eventId,
      roomId: payload.roomId,
      senderId,
      ttlMs,
      // 发送时无人阅读，deadline 未知；收到 BURN_MESSAGE_READ 后由 Step 8 改写
      deleteAt: 0,
      state: 'pending',
      mediaUrls,
      updatedAt: Date.now()
    })
    burnScheduler.rescan()
  }
  if (ttlMs > 0) {
    void matrixBurnAfterReadService.trackBurn(payload.roomId, {
      eventId,
      ttlMs,
      media: collectMediaUrls(payload.body).map((url) => ({ url }))
    })
  }
}
```

- `track` 失败只记日志，不回滚已发送的消息；服务端收不到登记时将由 Task 7 的「已读回执兜底调度」在明文场景继续工作，E2EE 场景则退化为仅在收件人本地焚毁（已在文档「已知边界」声明）。

- [ ] **Step 8: 发送方收到阅读信号后补写 deadline（`useWsEventHandler`）**

在现有 `MittEnum.BURN_MESSAGE_READ` 处理器内追加：

```typescript
const ledgerUserId = useUserStore().userInfo?.uid
const entry = ledgerUserId ? getBurnEntry(ledgerUserId, payload.eventId) : undefined
if (ledgerUserId && entry && entry.deleteAt === 0 && entry.ttlMs > 0) {
  upsertBurnEntry(ledgerUserId, { ...entry, deleteAt: (payload.readAt || Date.now()) + entry.ttlMs })
  burnScheduler.rescan()
}
```

- [ ] **Step 9: 离线禁止发送焚毁消息（`useMessageSender.sendWithTracking`）**

在 `if (!canSend)` 分支最前面：

```typescript
if (payload.burnAfterRead) {
  showFeedback(t('chat.burn.offline_unsupported'), 'error')
  chatStore.updateMsg({ msgId: tempMsgId, status: MessageStatusEnum.FAILED })
  return
}
```

理由：离线队列 flush 时不经过 `sendStructuredMessage` 的在线分支，无法拿到 eventId 做 `track`，会造成「服务端没有登记、但消息已发出」的静默不一致。

- [ ] **Step 10: `BurnMessage.completeBurn` 接入统一清理管线**

```typescript
import { burnPurgeService } from '@/services/matrix/messaging/BurnPurgeService'
import { burnScheduler } from '@/services/matrix/messaging/BurnScheduler'
import { getBurnEntry } from '@/utils/burnLedger'
import { collectMediaUrls } from '@/utils/burnMedia'

function completeBurn() {
  const eventId = props.eventId || props.msgId
  const userId = userStore.userInfo?.uid
  clearPendingBurnRead(eventId)
  internalIsBurning.value = false
  internalIsBurned.value = true
  internalRemainingSeconds.value = 0

  if (!userId) {
    markEventBurned(eventId)
    chatStore.deleteMsg(props.msgId)
    return
  }

  const entry = getBurnEntry(userId, eventId) ?? {
    eventId,
    roomId: props.roomId ?? '',
    senderId: props.senderId ?? '',
    ttlMs: (props.burnDuration || 0) * 1000,
    deleteAt: Date.now(),
    state: 'pending' as const,
    mediaUrls: collectMediaUrls(chatStore.getMessage(props.msgId)?.message.body),
    updatedAt: Date.now()
  }
  void burnPurgeService.purge(userId, [entry], 'local-deadline').then(() => burnScheduler.rescan())
}
```

- [ ] **Step 11: App 启动与恢复补扫（`App.vue`）**

```typescript
import { burnScheduler } from '@/services/matrix/messaging/BurnScheduler'

const handleVisibilityRescan = () => {
  if (document.visibilityState === 'visible') burnScheduler.rescan()
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityRescan)
  window.addEventListener('focus', handleVisibilityRescan)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityRescan)
  window.removeEventListener('focus', handleVisibilityRescan)
  burnScheduler.stop()
})
```

并在 `initMatrixRuntimeAfterFirstPaint()` 末尾（`registerHandlers()` 之后）调用 `burnScheduler.start()`。`start()` 幂等；`getUserId()` 在会话恢复前返回 null，`arm()` 自然不设定时器，等 `visibilitychange/focus` 或下一次账本写入触发 `rescan()` 即可。

- [ ] **Step 12: 运行测试**

Run: `pnpm vitest run src/utils/__tests__/burnMedia.test.ts src/services/matrix/messaging/__tests__/BurnScheduler.test.ts src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`
Expected: PASS。

Run: `pnpm vue-tsc --noEmit`
Expected: 0 错误。

- [ ] **Step 13: 提交**

```bash
git add src/services/matrix/messaging/BurnScheduler.ts \
  src/services/matrix/messaging/__tests__/BurnScheduler.test.ts \
  src/utils/burnMedia.ts src/utils/__tests__/burnMedia.test.ts \
  src/services/matrix/messaging/MatrixBurnAfterReadService.ts \
  src/services/matrix/messaging/MatrixMessageService.ts \
  src/composables/useBurnAfterRead.ts src/composables/chat/useMessageSender.ts \
  src/composables/app/useWsEventHandler.ts src/components/burn/BurnMessage.vue src/App.vue
git commit -m "feat(burn): schedule local purge from ledger deadlines"
```

**实施状态（2026-12-01，Task 11 已落地）**

| 步骤 | 状态 | 落点 |
| :--- | :--- | :--- |
| Step 1-2 | 已完成 | `src/utils/burnMedia.ts` + 2 用例（字段白名单、mxc/http 过滤、去重） |
| Step 3-5 | 已完成 | `BurnScheduler`（单次 `setTimeout` 只等最近 deadline、超上限分段、过期退避 1s、`handled` 防重入）+ 3 用例；`start/stop/rescan` 均有 JSDoc |
| Step 6 | 已完成 | `markBurnRead` 返回 `{ success, deleteAt }`；单测断言改为读 `deleteAt` |
| Step 7 | 已完成 | `trackBurn` 以运行时能力探测调用 SDK `trackBurnMessage`（vendored SDK 暂无该方法时 `warn` + 返回 false，不阻断发送、不伪造登记成功） |
| Step 8 | 已完成 | 收件侧：`useBurnAfterRead` 成功后按 `deleteAt` 写账本并 `rescan()`；`useWsEventHandler` 的 `BURN_MESSAGE_READ` 写 deadline |
| Step 9 | 已完成 | 发送侧：`MatrixMessageService` 首次发送成功写账本（`deleteAt: 0` 待已读）+ `trackBurn`；离线发送直接抛错 |
| Step 10 | 已完成 | `useMessageSender` 离线且 `burnAfterRead` 时置 FAILED、不入离线队列；`BurnMessage.completeBurn` 标记账本 `purged` |
| Step 11 | 已完成 | `App.vue` 启动 `burnScheduler.start()`，`focus` / `visibilitychange` 触发 `rescan()`，卸载时 `stop()` |
| Step 12-13 | 已完成 | 6 个 burn 测试文件 41/41 通过；`vue-tsc`、`check`、`check:ratchet`、`check:doc-coverage`、`check:sdk-boundary`、`quality:no-raw-fetch`、`check:settings-wiring` 全部通过 |

补充：新增 `src/services/matrix/messaging/__tests__/burnIntegration.test.ts`（3 个静态接线断言：`manager.markBurnRead(` 只在服务层、发送端含账本/登记/离线拒绝、`App.vue` 含 start/rescan/stop）。

---

### Task 12: 服务端 redaction 到达 → 静默清理（不显示「已撤回」）

**Files**
- Modify: `src/services/matrix/messaging/BurnPurgeService.ts`
- Modify: `src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`
- Modify: `src/composables/app/useWsEventHandler.ts`

**背景**
服务端到期后以**原作者身份**发送真实 `m.room.redaction`（Task 4/5）。这条事件到达客户端时，SDK 会把它当作普通撤回，UI 会渲染「消息已撤回」占位。焚毁语义要求**整条消息彻底消失**，因此必须在撤回处理前拦截：账本命中 → 走 `burnPurgeService.purge` 并直接返回，不再渲染占位。

- [ ] **Step 1: 新增 `purgeIfBurnTarget` 并写失败测试**

在 `BurnPurgeService.ts` 增加导出函数（复用已实现的 `getBurnEntry` 与单例）：

```typescript
import { getBurnEntry } from '@/utils/burnLedger'

/**
 * 若 eventId 属于本用户的焚毁账本，则执行本地彻底清理并返回 true。
 * 调用方（撤回事件处理）据此跳过「已撤回」占位渲染。
 * 账本无记录返回 false，保持普通撤回 UI。
 */
export async function purgeIfBurnTarget(
  userId: string,
  eventId: string,
  roomId: string | undefined,
  reason: BurnPurgeReason
): Promise<boolean> {
  const entry = getBurnEntry(userId, eventId)
  if (!entry) return false
  await burnPurgeService.purge(userId, [{ ...entry, roomId: entry.roomId || roomId || '' }], reason)
  return true
}
```

测试追加到 `BurnPurgeService.test.ts`：

```typescript
import { purgeIfBurnTarget } from '../BurnPurgeService'
import { upsertBurnEntry, resetBurnLedgerCache } from '@/utils/burnLedger'

describe('purgeIfBurnTarget', () => {
  beforeEach(() => {
    resetBurnLedgerCache()
    localStorage.clear()
  })

  it('账本命中时清理并返回 true', async () => {
    const ports = createFakePorts()
    burnPurgeService.usePorts?.(ports) // 若单例未暴露注入点，改为在用例内 new BurnPurgeService(ports)
    upsertBurnEntry('@a:test', entry('$e1'))
    await expect(purgeIfBurnTarget('@a:test', '$e1', '!r:test', 'server-redaction')).resolves.toBe(true)
    expect(ports.deleteLocalRows).toHaveBeenCalledWith(['$e1'], '!r:test')
  })

  it('账本无记录时返回 false，不触碰本地数据', async () => {
    const ports = createFakePorts()
    await expect(purgeIfBurnTarget('@a:test', '$unknown', '!r:test', 'server-redaction')).resolves.toBe(false)
    expect(ports.deleteLocalRows).not.toHaveBeenCalled()
  })
})
```

- 若单例没有可注入端口，测试直接 `new BurnPurgeService(ports)` 并对该实例调用内部逻辑；`purgeIfBurnTarget` 需要可注入的实例参数，推荐签名改为 `purgeIfBurnTarget(userId, eventId, roomId, reason, service = burnPurgeService)`，测试传自己的实例。

- [ ] **Step 2: 撤回事件优先走焚毁清理（`useWsEventHandler`）**

在 `MittEnum.MSG_RECALL`（真实 redaction 到达）现有回调内，替换为：

```typescript
const userId = useUserStore().userInfo?.uid
if (userId && (await purgeIfBurnTarget(userId, payload.eventId ?? payload.msgId, payload.roomId, 'server-redaction'))) {
  burnScheduler.rescan()
  return
}
updateRecallMsg(payload)
```

要点：
- `purge` 内部会 `removeFromMemory` + 删 SQLite + 清搜索索引 + 删缩略图，UI 上消息直接消失，不出现「已撤回」。
- 若本端已因 deadline 先删过（账本 `state='purged'`），`purgeIfBurnTarget` 仍返回 true 并再次幂等删除，避免 sync 里残留的 redaction 触发占位渲染。

- [ ] **Step 3: `BURN_MESSAGE_BURNED` 扩展通知同样走账本**

现有处理器（`MittEnum.BURN_MESSAGE_BURNED`）目前是 `markEventBurned + deleteMsg`。改为：

```typescript
const userId = useUserStore().userInfo?.uid
if (userId && (await purgeIfBurnTarget(userId, payload.eventId, payload.roomId, 'server-redaction'))) {
  burnScheduler.rescan()
  return
}
// 兼容：老客户端发出、账本里没有登记的消息，退回黑名单 + 内存删除
markEventBurned(payload.eventId)
chatStore.deleteMsg(payload.eventId)
```

- [ ] **Step 4: 运行测试**

Run: `pnpm vitest run src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts`
Expected: 新增用例 PASS，原有用例不回归。

Run: `pnpm vue-tsc --noEmit`
Expected: 0 错误。

- [ ] **Step 5: 提交**

```bash
git add src/services/matrix/messaging/BurnPurgeService.ts \
  src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts \
  src/composables/app/useWsEventHandler.ts
git commit -m "feat(burn): silently purge burn targets when server redaction arrives"
```

**实施状态（2026-12-01，Task 12 已落地）**

| 步骤 | 状态 | 落点 |
| :--- | :--- | :--- |
| Step 1 | 已完成 | `purgeIfBurnTarget(userId, eventId, roomId, reason, service = burnPurgeService)`；账本无记录返回 false，`roomId` 缺失时回落入参；单测 +3（命中清理、未命中不触碰、roomId 回落），共 7/7 通过 |
| Step 2 | 已完成 | `MSG_RECALL` 改为 async：`purgeIfBurnTarget(...,'server-redaction')` 命中则 `burnScheduler.rescan()` 并 return，不渲染「已撤回」 |
| Step 3 | 已完成 | `BURN_MESSAGE_BURNED` 同样先走账本；未登记的旧消息退回 `markEventBurned + deleteMsg` |
| Step 4-5 | 已完成 | `vue-tsc` 0 错误；`check:ratchet` / `check:doc-coverage` / `check:sdk-boundary` / `quality:no-raw-fetch` 无回归 |

---

### Task 13: 1:1 能力门禁与倒计时基准统一

> **v2 修订（优先于本节）**：`isBurnSupportedRoom` 只判 DM 不足。改为调用「事实基线」§3 的 `useBurnEligibility`（is_direct + 2 人 + `com.hula.privacy.is_private` + 互为好友 + 已加密）。除本节列出的文件外，必须覆盖当前无门禁的 `src/components/chat/ChatHeaderToolbar.vue:164-193` 与 `src/composables/chat/useMsgInputDirectSend.ts:147-152`。

**Files**
- Modify: `src/composables/useBurnAfterRead.ts`
- Modify: `src/composables/chat/usePrivateMode.ts`
- Modify: `src/components/rightBox/chatBox/ChatFooter.vue`
- Modify: `src/components/room/RoomBurnSettings.vue`
- Modify: `src/mobile/components/chat-room/HeaderBar.vue`
- Modify: `src/mobile/views/my/BurnAfterReadSettings.vue`
- Modify: `src/utils/MessageSelect.ts` + 调用点 `src/components/rightBox/chatBox/ChatMsgMultiChoose.vue`
- Modify: `src/components/burn/BurnMessage.vue`
- Modify locale files（`locales/zh-CN/**`、`locales/en/**`）与 `src/typings/i18n/chat.d.ts`
- Modify: `src/components/room/__tests__/RoomBurnSettings.test.ts`、`src/composables/__tests__/useBurnAfterRead.test.ts`（如无则新建）

**目标**
1. 非 1:1 房间不得开启焚毁、不得发送焚毁消息、不得调 `markBurnRead`。
2. 倒计时与服务端 deadline 对齐，避免「本地先到点、服务端还没删」或反之。
3. 焚毁消息禁止被多选转发/引用。

- [ ] **Step 1: `useBurnAfterRead` 增加 DM 能力判定**

```typescript
import { matrixDirectMessageService } from '@/services/matrix/room/MatrixDirectMessageService'

const dmCache = new Map<string, boolean>()

/** 焚毁仅支持 1:1 私密房间：多人的共享事件无法按用户物理删除 */
async function isBurnSupportedRoom(roomId: string): Promise<boolean> {
  if (!roomId) return false
  const cached = dmCache.get(roomId)
  if (cached !== undefined) return cached
  try {
    const isDm = await matrixDirectMessageService.checkRoomIsDm(roomId)
    dmCache.set(roomId, isDm)
    return isDm
  } catch {
    return false
  }
}
```

在 `enableBurn` / `markMessageRead` / `toggleRoomBurn` 入口先 `if (!(await isBurnSupportedRoom(roomId))) return false`，并 `logger.warn('焚毁仅支持 1:1 房间', roomId)`。返回 `false` 时 UI 通过 toast 提示（文案见 Step 4）。

- [ ] **Step 2: 私密模式入口同样门禁**

`usePrivateMode.setRoomId` 从状态事件恢复私密模式前，先 `await burnAfterRead.isBurnSupportedRoom(roomId)`（需在 `useBurnAfterRead` 的返回对象里导出该方法）；非 1:1 直接不激活私密模式并 `logger.warn`，避免小组房间还能看到焚毁入口。

- [ ] **Step 3: 桌面/移动 UI 隐藏与禁用**

- `ChatFooter.vue`：`burnAfterReadEnabled` 之外增加 `burnSupported`（来自 `isBurnSupportedRoom(currentRoomId)` 的响应式缓存），工具栏焚毁按钮 `v-if="burnSupported"`。
- `RoomBurnSettings.vue`：非 1:1 时开关 `disabled`，下方说明文案用 `chat.burn.dm_only_hint`。
- 移动 `HeaderBar.vue`：`canUseBurnAfterRead` 追加 `&& burnSupported`。
- 移动 `BurnAfterReadSettings.vue`：顶部说明改为「仅 1:1 私聊生效」。
- 全部使用 `--tjg-*` token，不新增硬编码颜色。

- [ ] **Step 4: 新增 i18n 文案（`locales/zh-CN` / `locales/en` 同步，并更新 `src/typings/i18n/chat.d.ts`）**

```json
{
  "chat.burn.dm_only_hint": "阅后即焚仅支持 1:1 私聊；群聊消息无法按用户物理删除",
  "chat.burn.offline_unsupported": "离线状态下无法发送阅后即焚消息，请联网后重试",
  "chat.burn.purged_notice": "消息已焚毁"
}
```

英文（`locales/en`）：`"Burn after reading is only available in 1:1 private chats..."`、`"Burn-after-reading messages can't be sent offline..."`、`"Message burned"`。

- [ ] **Step 5: 多选转发排除焚毁消息**

```typescript
// src/utils/MessageSelect.ts
export const isMessageMultiSelectEnabled = (
  type: MsgEnum | number,
  options?: { burnAfterRead?: boolean }
): boolean => {
  if (options?.burnAfterRead) return false
  return !MULTI_SELECT_BLOCKED_TYPES.has(type as MsgEnum)
}
```

同步修改 `ChatMsgMultiChoose.vue` 两处调用为 `isMessageMultiSelectEnabled(msg.message.type, { burnAfterRead: msg.message.burnAfterRead })`。转发服务无需额外改动（不可选即不可转发）。

- [ ] **Step 6: 倒计时以服务端 deadline 为基准（`BurnMessage.vue`）**

```typescript
import { getBurnEntry } from '@/utils/burnLedger'
import { useUserStore } from '@/stores/domains/user/user'

const userStore = useUserStore()

const resolveCountdownBaseline = (): number => {
  const userId = userStore.userInfo?.uid
  const entry = userId ? getBurnEntry(userId, props.eventId) : undefined
  if (entry && entry.deleteAt > 0 && entry.ttlMs > 0) return entry.deleteAt - entry.ttlMs
  return readPendingReadBaseline()
}
```

把现有调用 `readPendingReadBaseline()` 的位置替换为 `resolveCountdownBaseline()`。这样发送方在收到 `BURN_MESSAGE_READ` 后、收件方在 `markBurnRead` 返回后，倒计时起点都来自服务端 `will_delete_at`，不会出现两端相差一个网络 RTT 的分歧。

- [ ] **Step 7: 运行测试**

Run: `pnpm vitest run src/components/room/__tests__/RoomBurnSettings.test.ts src/components/burn/__tests__/BurnMessage.test.ts src/utils/__tests__/MessageSelect.test.ts`
Expected: PASS（为 `isMessageMultiSelectEnabled` 新增焚毁断言；为 `isBurnSupportedRoom` 新增 DM / 非 DM 用例）。

Run: `pnpm vue-tsc --noEmit`
Expected: 0 错误。

- [ ] **Step 8: 提交**

```bash
git add src/composables/useBurnAfterRead.ts src/composables/chat/usePrivateMode.ts \
  src/components/rightBox/chatBox/ChatFooter.vue src/components/room/RoomBurnSettings.vue \
  src/mobile/components/chat-room/HeaderBar.vue src/mobile/views/my/BurnAfterReadSettings.vue \
  src/utils/MessageSelect.ts src/components/rightBox/chatBox/ChatMsgMultiChoose.vue \
  src/components/burn/BurnMessage.vue locales/zh-CN locales/en src/typings/i18n/chat.d.ts
git commit -m "feat(burn): restrict burn-after-read to 1:1 rooms and align countdown baseline"
```

**实施状态（2026-12-01，Task 13 已落地）**

| 步骤 | 状态 | 落点 |
| :--- | :--- | :--- |
| Step 1 | 已完成（v2 替换） | 未采用 `isBurnSupportedRoom`，按「事实基线」§3 新建 `src/composables/useBurnEligibility.ts`，消费 `useRoomPrivacy` 的 `loading/peer/memberCount/isFriendDm/isPrivate/needsUpgrade/encrypted`，输出 `eligible/reason/hintKey`；单测 8/8（ok、checking、not-1v1、member-count、not-friend、not-private、needs-upgrade、not-encrypted） |
| Step 2 | 已完成（同步兜底） | `usePrivateMode.setRoomId` 恢复前调用同步版 `canRestorePrivateMode`：成员 > 2 拒绝、≤ 1 放行、2 人要求 `isDirectMessageRoom`，房间未加载时放行；不做异步完整性校验，完整门禁由入口 `useBurnEligibility` 承担 |
| Step 3 | 已完成 | 桌面：`ChatHeader/ChatHeaderToolbar.vue` 入口 `v-if="burnEligible || privateModeActive"`（退出豁免）、`ChatMain.vue` 焚烧条 `burnEligible || burnEnabled`、`ChatFooter.vue`/`MsgInput.vue`/`FooterToolbar.vue` 贯通 `burnEligible`；移动：`HeaderBar.vue`、`FooterBar.vue`、`MobileChatMain.vue`。判定单点：桌面 `chatBox/index.vue`、移动 `MobileChatMain.vue`，通过 props 下发 |
| Step 4 | 已完成 | `locales/zh-CN/chat.json`、`locales/en/chat.json` 根级 `burn.eligibility.*`（checking / not_1v1 / not_friend / not_private / needs_upgrade / not_encrypted / blocked），并运行 `pnpm gen:i18n` 生成 `src/typings/i18n/chat.d.ts` |
| Step 5 | 已核对无需改动 | `src/utils/MessageSelect.ts` 的 `MULTI_SELECT_BLOCKED_TYPES` 与消息多选枚举均无 burn 选项，焚毁消息不进入多选流；不新增可选参数以免制造无用分支 |
| Step 6 | 已完成（改用服务端权威剩余秒） | `BurnMessage.vue` 的 `startCountdown` 优先取 `props.remainingSeconds`（服务端剩余秒，`Math.max(0, Math.min(duration, floor(serverRemaining)))`），缺省才按回执时间兜底；随后以 `deadline` 每秒 `ceil` 递减，归零即 `completeBurn()` |
| Step 7 | 已完成 | `pnpm vue-tsc --noEmit` 0 错误；`pnpm vitest run src/composables/__tests__/useBurnEligibility.test.ts src/services/matrix/messaging/__tests__/BurnPurgeService.test.ts src/components/burn/__tests__` 全部通过；`pnpm check`（gen:i18n + biome + i18n/token/aria/capabilities）通过 |
| Step 8 | 已完成 | 以 `feat(chat)` scope 提交（`feat(burn)` 不在项目提交 scope 白名单）；附加验证 `check:ratchet` / `check:doc-coverage` / `check:sdk-boundary` / `quality:no-raw-fetch` 无回归 |

补充说明：
- 发送链路门禁复用 `useMsgInput` 的 `isBurnEligible` 选项（`MsgInput.vue` 传入 `props.burnEligible`），`useMsgInputDirectSend` 共享同一 `isBurnAfterRead` computed，因此自动覆盖，无需单独改动。
- 退出路径全部豁免：已启用的焚烧/私密模式在隐私降级后仍可关闭，符合「删除承诺一旦生效必须完成」。
- `markMessageRead` 不拦截：服务端已有准入校验，客户端拦截会导致隐私降级后已存在的焚毁任务无法完成。

---

### Task 14: 通知清理、离线队列清理与平台安全边界

**Files**
- Modify: `src/enums/chat.ts`（`MittEnum.BURN_PURGED`）
- Modify: `src/enums/__tests__/enums.test.ts`
- Modify: `src/services/matrix/messaging/BurnPurgeService.ts`（清理完成后广播）
- Modify: `src/composables/mobile/usePushReceiver.ts`
- Modify: `src/services/offline/OfflineQueueService.ts`（启动时剔除历史焚毁 payload）
- Modify: `src/views/Notify.vue`（仅在需要时刷新分组，无新增删除逻辑）
- Modify: `docs/`（已知边界，若仓库已有 burn 文档则补充；否则写入本计划的「已知边界」即可，不新建文档）

**说明**
- 桌面通知面板（`src/views/Notify.vue`）按会话聚合，内容来自 chat store；消息被 purge 后预览与未读数由 `messageInsertMutations`/session store 同步刷新，不需要逐条删除通知。
- 移动端 `usePushReceiver` 持有独立的 `notifications` 列表，必须按 `eventId` 过滤。
- 系统级通知（Windows/macOS/Android 通知中心）发布后无法撤回，这是平台限制，不列为验收项，只在文档中声明。

- [ ] **Step 1: 新增 `MittEnum.BURN_PURGED`**

```typescript
// src/enums/chat.ts（MittEnum 内，紧跟 BURN_MESSAGE_BURNED）
BURN_PURGED = 'burnPurged',
```

同步在 `src/enums/__tests__/enums.test.ts` 增加断言：

```typescript
expect(MittEnum.BURN_PURGED).toBe('burnPurged')
```

- [ ] **Step 2: 清理完成后广播事件（`BurnPurgeService.purge` 末尾）**

```typescript
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'

// markPurged 循环结束后
useMitt.emit(MittEnum.BURN_PURGED, {
  eventIds: [...ids],
  roomId: entries[0]?.roomId ?? ''
})
```

- [ ] **Step 3: 移动端通知列表过滤（`usePushReceiver`）**

```typescript
import { onScopeDispose } from 'vue'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum } from '@/enums'

const handleBurnPurged = (payload: { eventIds: string[] }) => {
  const ids = new Set(payload.eventIds)
  notifications.value = notifications.value.filter((item) => {
    const eventId = String(item.data?.eventId ?? '')
    return !ids.has(eventId) && !ids.has(item.id)
  })
}

useMitt.on(MittEnum.BURN_PURGED, handleBurnPurged)
onScopeDispose(() => useMitt.off(MittEnum.BURN_PURGED, handleBurnPurged))
```

- [ ] **Step 4: 离线队列剔除历史焚毁消息**

`OfflineQueueService` 从 localStorage 恢复队列时过滤：

```typescript
const restored = raw.filter((item) => !(item.payload as { burnAfterRead?: boolean } | undefined)?.burnAfterRead)
if (restored.length !== raw.length) {
  logger.warn(`已丢弃 ${raw.length - restored.length} 条历史焚毁消息（离线不支持）`)
}
```

- [ ] **Step 5: 平台安全边界（不实现，只声明）**

在本计划「已知边界」章节已有的基础上确认三点，不做代码改动：
- Android `FLAG_SECURE` / iOS 截屏检测属于**防截屏**能力，与「焚毁」正交，首期不做；
- 系统通知历史、系统截图、已下载到 Downloads 的原始文件不可撤回；
- 被 root/越狱或改包客户端可绕过本地清理。

- [ ] **Step 6: 运行测试**

Run: `pnpm vitest run src/enums/__tests__/enums.test.ts src/services/offline/__tests__`
Expected: PASS。

Run: `pnpm vue-tsc --noEmit`
Expected: 0 错误。

- [ ] **Step 7: 提交**

```bash
git add src/enums/chat.ts src/enums/__tests__/enums.test.ts \
  src/services/matrix/messaging/BurnPurgeService.ts \
  src/composables/mobile/usePushReceiver.ts \
  src/services/offline/OfflineQueueService.ts src/views/Notify.vue
git commit -m "feat(burn): propagate purge to mobile notifications and drop legacy offline burn messages"
```

**实施状态（2026-12-01，Task 14 已落地）**

| 步骤 | 状态 | 落点 |
| :--- | :--- | :--- |
| Step 1 | 已完成 | `src/enums/chat.ts` 的 `MittEnum` 紧跟 `BURN_MESSAGE_BURNED` 新增 `BURN_PURGED = 'burnPurged'`；`src/enums/__tests__/enums.test.ts` 增加 `expect(MittEnum.BURN_PURGED).toBe('burnPurged')` |
| Step 2 | 已完成 | `BurnPurgeService.purge` 在 `markPurged` 循环后 `useMitt.emit(MittEnum.BURN_PURGED, { eventIds, roomId: unique[0]?.roomId ?? '' })`；用去重后的 `unique` 取房间，避免重复条目 |
| Step 3 | 已完成 | `usePushReceiver` 订阅 `BURN_PURGED`，按 `item.data?.eventId` 与 `item.id` 双匹配过滤；用 `useMitt.on` 返回的 cleanup + `getCurrentScope()` 守卫的 `onScopeDispose` 释放，测试环境（无 scope）不注册以便复用 |
| Step 4 | 已完成 | `OfflineQueueService.restoreQueue` 在 `map` 前过滤 `payload.burnAfterRead`，丢弃条数写 `logger.warn`；新增单测覆盖「恢复时丢弃、其余操作保留」 |
| Step 5 | 已核对无需代码改动 | 三点边界已在本计划「语义与边界」/Task 14 声明：`FLAG_SECURE`/截屏检测属防截屏正交能力、系统通知历史与已下载文件不可撤回、root/越狱/改包客户端可绕过本地清理；未新建文档 |
| Step 6 | 已完成 | `pnpm vitest run src/enums/__tests__/enums.test.ts src/services/offline/__tests__ src/composables/mobile/__tests__/usePushReceiver.test.ts` 92/92 通过；`pnpm vue-tsc --noEmit` 0 错误 |
| Step 7 | 已完成 | 以 `feat(chat)` scope 提交（`feat(burn)` 不在白名单）；`pnpm check` / `check:ratchet` / `check:doc-coverage` / `check:sdk-boundary` / `quality:no-raw-fetch` 全部无回归 |

补充说明：
- `src/views/Notify.vue` 经核对无需改动：桌面通知面板按会话聚合，消息 purge 后由 chat store 与 session store 同步刷新预览/未读数。
- 系统通知中心已发布的通知无法撤回属平台限制，不列入验收，仅在本文档声明。

---

### Task 15: 双账号 E2EE 端到端验收

**Files**
- Modify: `/Users/ljf/Desktop/hu_ts/synapse-rust/tests/integration/api_burn_after_read_redaction_tests.rs`（替换 `without redacting` 断言）
- Create: `e2e/burn-after-read.spec.ts`（Playwright，若现有 e2e 脚手架支持双账号；否则以手工清单执行并在 PR 中附证据）

**验收矩阵**

| # | 场景 | 预期 |
|---|------|------|
| 1 | A 在 1:1 房间开启焚毁，发送消息 | `track` 成功；消息带 `m.burn_after_read`；账本 `deleteAt = 0` |
| 2 | B 打开会话，消息进入视口 50% | B 调 `markBurnRead` 成功，返回 `will_delete_at`；B 账本写入 deadline |
| 3 | 到达 deadline（B 端本地） | B 消息**立即消失**；SQLite 行删除；搜索不到；缩略图文件删除 |
| 4 | sweep 周期（≤5s）后 | 服务端产生作者身份的 `m.room.redaction`；A 端收到后消息消失（不显示「已撤回」） |
| 5 | A 端收到 `BURN_MESSAGE_READ` | A 账本 deadline = readAt + ttl；到期后 A 端本地删除 |
| 6 | B 端离线跨过 deadline 后重连 | 启动补扫立即 purge；消息不复活 |
| 7 | B 端杀掉进程再启动（未到 deadline） | 账本仍在，倒计时按服务端 deadline 继续，不重置 |
| 8 | 重启后重新 sync | 已 redact 的消息不出现；历史消息无占位 |
| 9 | 群聊房间 | 焚毁开关不可用，工具栏入口不存在 |
| 10 | 离线状态尝试发送焚毁消息 | 提示失败，不进入离线队列 |
| 11 | 媒体消息焚毁 | 本地缩略图/缓存删除；服务端宽限期后删无引用 blob |
| 12 | B 关闭已读回执 | 退化为 `notifyBurnReadToSender` 私有回执；仍需保证服务端调度（Task 6 已实现兜底） |

- [ ] **Step 1: 后端测试改为断言真实 redaction**

把 `api_burn_after_read_redaction_tests.rs` 中「sweep 只写审计、不 redact」的断言改为：
- sweep 后 `burn_after_read_log` 记录 `redacted_event_id`；
- 房间 timeline 中出现 `type = m.room.redaction`，`sender = 原作者`；
- `burn_redaction_jobs` 状态从 `pending` → `done`；
- 媒体宽限期后 `burn_event_media` 引用计数为 0 时 blob 被删。

Run: `cargo test -p synapse-web --features burn-after-read burn_after_read`
Expected: PASS（含新增 redaction 用例）。

- [ ] **Step 2: 前端单测全量回归**

Run: `pnpm test:run`
Expected: 全部 PASS。

- [ ] **Step 3: E2EE 双账号手工验收**

前置：两个账号 A/B，均为 E2EE 设备，1:1 房间开启焚毁，TTL 设为 1 分钟。
按验收矩阵 1–12 逐项执行，记录：
- A/B 端截图（消息消失前后）；
- B 端 `sqlite3` 查询 `im_message` 无该 `event_id`；
- 服务端 `burn_after_read_log` / `m.room.redaction` 事件（synapse-rust 日志或 admin API）；
- 重启后消息不复活。

- [ ] **Step 4: 全量守门命令**

```bash
pnpm vue-tsc --noEmit
pnpm test:run
pnpm check:ratchet
pnpm check:doc-coverage
pnpm check:doc-paths
pnpm check:sdk-boundary
pnpm quality:no-raw-fetch
pnpm check
```

Expected: 全部通过；若 `check:doc-coverage` 因新增文件缺文档头而失败，按仓库既有格式补文档注释（不新建 md）。

- [ ] **Step 5: 提交**

```bash
# 前端
git add e2e/burn-after-read.spec.ts src/services/matrix/messaging src/utils src/composables src/components/burn
git commit -m "test(burn): add end-to-end burn-after-read verification"

# 后端（synapse-rust 仓库）
git add tests/integration/api_burn_after_read_redaction_tests.rs
git commit -m "test(burn): assert real author redaction on sweep"
```

---

## Self-Review

**1. Spec 覆盖**

| 原始诉求 | 对应任务 |
|---|---|
| 服务端真正删除（原作者身份 redaction + 广播 + 联邦） | Task 2–6 |
| 媒体清理（引用计数 + 宽限期） | Task 7 |
| E2EE 支持（服务端看不到明文） | Task 3（track 接口）、Task 8（SDK）、Task 11 Step 7（前端登记） |
| 消息级 TTL 生效 | Task 2（consume）、Task 4（调度） |
| 1:1 限制 | Task 2（校验）、Task 13（前端门禁） |
| 前端收到后真正删除（store/SQLite/搜索/媒体/通知） | Task 9–12、Task 14 |
| 桌面端 + 移动端 | Task 11 Step 11（启动/可见性/resume）、Task 14（通知） |
| 已读定义（视口 50%） | 复用现有 `BurnMessage.vue` IntersectionObserver，Task 11 Step 6 写账本 |
| 验收取证 | Task 15 |

**2. 占位符扫描**

- 无 `TODO` / `TBD` / 「稍后补充」。
- Task 12 Step 1 留了一个实现二选一（单例注入 vs 实例参数），已明确推荐签名 `purgeIfBurnTarget(..., service = burnPurgeService)`，实现时按推荐执行即可。
- Task 14 的 `src/views/Notify.vue` 仅在需要时改动；桌面通知面板按会话聚合，可能无需代码改动，属于「确认而非改动」。

**3. 类型一致性**

- `BurnLedgerEntry` 在 Task 9 定义，Task 11 使用 `ttlMs`/`deleteAt`，一致。
- `BurnPurgeService.purge(userId, entries, reason)` 在 Task 10 定义，Task 11/12/13 调用签名一致。
- `markBurnRead` 由 `Promise<boolean>` 改为 `Promise<{ success, deleteAt }>`，调用点仅 `useBurnAfterRead.markMessageRead`（Task 11 Step 6 已同步修改）。
- `DELETE_MESSAGES` 命令参数为 `{ messageIds: string[]; roomId: string; state?: string }`，与 `BurnPurgeService` 端口 `deleteLocalRows(eventIds, roomId)` 一致。
- `MittEnum.BURN_PURGED` 在 Task 14 新增，仅在 `BurnPurgeService` 与 `usePushReceiver` 使用。

**4. 已知缺口（需在实现时确认，不阻塞计划）**

- `usePushReceiver` 的 `NotificationItem.data.eventId` 是否由推送载荷写入：若现有推送不含 `eventId`，Step 3 的过滤只能按 `id` 生效，需在 `receivePush` 调用方补 `data.eventId`。
- 后端 `sweep` 的 5s 周期与本地 deadline 之间存在最多 5s 的「服务端未删、本地已删」窗口，属预期；验收以「本地立即删 + 服务端 ≤5s 内 redact」为准。

---

## 执行方式

计划已完成，实现需跨两个仓库（`Tjg` 前端 + `synapse-rust` 后端）。两种执行方式：

1. **Subagent-Driven（推荐）**：按 Task 1–15 顺序，每个 Task 派一个 subagent 实现并自测，主会话逐 Task 验收后继续；后端与前端可并行（Task 1–7 与 Task 8–14 无文件冲突）。
2. **Inline Execution**：在当前会话按 Task 顺序直接实现，适合你想边看边改。

请选择执行方式；未确认前不会修改任何源码。
