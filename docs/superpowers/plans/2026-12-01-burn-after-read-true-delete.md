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

已存在的焚毁任务在房间失格后不再执行焚毁：sweep 到期扫描与 redaction 执行前均复核准入（`burn_room_still_eligible`），不满足则把 `burn_events.state` 置为 `cancelled` 并结束任务，不入队、不 redact、不清理媒体；仅「确定失格」（403）触发取消，DB/装配等瞬时错误保留原状态并下轮重试。语义为「失格即取消」，房间重新合格后既有任务不恢复。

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

1. 好友关系：**开启时与执行时都校验**。开启后解除好友会使已生效任务在下次 sweep/redact 时被取消（不焚毁）；重新加回好友不恢复已取消的任务。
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
- 退出路径全部豁免：已启用的焚烧/私密模式在隐私降级后仍可关闭；服务端在 sweep/redact 前复核准入并自动取消失格任务，不再要求把删除承诺执行完。
- `markMessageRead` 不拦截：服务端已有准入校验，且 sweep/redact 执行前会复核，房间失格时自动取消焚毁任务；客户端拦截只会让任务状态提前 403，不改变最终结果。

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

## 实现审查：后端与 SDK 现存问题（2026-12-03 复审）

> 状态说明：本节审查结论与代码证据即当前依据。原跟踪清单《TJG-项目问题清单-2026-12-02》已于 2026-12-04 文档清理移除，历史内容可经 git 历史检索；条目状态与关闭条件以本节及各任务复核表为准。
> 本节已按 2026-12-03 基线重写：后端 B1-B11 全部关闭，新增 B12-B17 六项 burn 后端不足；此前「B11 fail-open」「B10 7 项均为历史遗留」的结论作废。

审查基线：

- 后端 `synapse-rust`：HEAD `4446df36c chore(deps): 升级被 yank 的 pin-project-lite 并移除 deny.toml 失效例外`；工作区仅 `docs/audit/BACKEND_REMAINING_ISSUES_2026-12-02.md` 一处未提交改动。自 `63797097` 起 burn 相关链路：`cb61ab8bc`（任务管道/配置/准入收敛）→ `5dd97a6cf`（任务管道与批量登记读取）→ `75f1f4d77`（失败撤回任务重放路由与重试退避）→ `1cdbe2f01`（补登 burn 路由 query 注解并重生成契约）；其余为文档、依赖与棘轮收口。
- SDK `matrix-js-sdk`：HEAD `1398c073d docs(api-contract): 阶段 1 契约纠偏（admin 186/189、e2ee DTO 对齐）`；工作区有 207 项未提交改动（`docs/api-contract/**`、`artifacts/**`、`AGENTS.md`、`CLAUDE.md` 等，均非 burn 源码）。
- `meta/sdk-pin.json`：`sdk_version=40.2.0-langkebo.9`、`sdk_commit=b9a460e9b`、`synapse_rust_commit=bef540be`、`pinned_at=2026-12-02T01:40:48.281Z`；tarball 与 fingerprint 自洽，但已落后 SDK HEAD 11 个提交、落后后端 HEAD 多个提交（见 Q7）。
- 结论：**后端 B1-B11 全部关闭，SDK Task 8 与 S1-S4 已完成。** 在册问题收敛为 B10（守门失败 7 项，其中 4 项真实缺陷）、B12-B19（burn 后端设计/运维不足；B18/B19 为联邦回执专项新增）与 Q1-Q7；「到期真删」主链路可用，但 dry-run 语义、联邦回执、跨服准入、保留清理与可观测性仍需收口。

> **2026-12-04 三端复核更新**：本节的状态矩阵与 B/Q 系列已部分过时（B12-B19、Q1-Q4、Q6 多数已关闭或降级）。最新结论见文末「复核结论（2026-12-04）：后端 / SDK / 前端仍存问题」，两处冲突时以该节为准。

### 1. 任务状态矩阵

> 行号为 `4446df36c` 复核结果；超限文件已按棘轮拆分，判定以函数/符号名为准。

| 任务 | 端 | 状态 | 判定依据（`4446df36c`） |
| :--- | :--- | :--- | :--- |
| Task 1 / 存储注册表 | 后端 | 已完成 | `synapse-storage/src/burn_after_read/{registry,pending,logging,settings}.rs` 提供 `burn_events` / `burn_event_media` / `burn_redaction_jobs` / `burn_after_read_pending` / `burn_after_read_log` 全套读写 |
| Task 2 / B2 准入五条件 | 后端 | 已完成 | 纯函数判定在 `burn_after_read_service/ports.rs::evaluate_eligibility`；入口统一调用 `ensure_burn_eligible`（`settings.rs`、`track.rs`、`consume.rs` 的 `get_pending_burns` / `cancel_burn` / `delete_burned_message` / `schedule_burn`、`write_access.rs`） |
| Task 3 / B3 `track` 接口 | 后端 | 已完成 | `POST /_matrix/vendor/v1/rooms/{room_id}/burn/track` 落库；作者校验在 `track.rs`，媒体/缩略图归属校验在 `adapters.rs` |
| Task 4 / B4 回执查注册表 | 后端 | 已完成 | `routes/handlers/room/receipts.rs` 的 `maybe_schedule_burn_on_read` 覆盖 `m.read` / `m.read.private`；`set_read_markers` 对两个字段均触发（联邦路径缺口见 B13） |
| Task 5 / B5 到期 redaction | 后端 | 已完成 | `sweep.rs::process_expired_burns` 入队；`adapters.rs` + `redact.rs` 以原作者身份 redact；`burn_events.state` 迁移到 `redacted` |
| Task 6 / B6 媒体宽限清理 | 后端 | 已完成 | `media.rs` 引用计数清理 + `registry.rs` 扫描 `burn_event_media` 与 `events` 内容引用；`media_grace_ms` 生效 |
| Task 7 / B7 配置与灰度 | 后端 | 已完成 | `ports.rs` 的 `BurnRolloutConfig`、`wiring/extensions.rs` 注入、`container.rs` 以 `owns_events_dispatch` + `processor_enabled` 门控 |
| Task 8 / `trackBurnMessage` | SDK | 已完成 | `matrix-js-sdk/src/burn-after-read/index.ts`；请求体 `event_id` / `ttl_ms` / `media` 与后端一致；`spec/unit/burn-after-read.spec.ts` 覆盖 |
| S1 好友 DM 反查 | SDK | 已完成 | `friend/sub-managers/friend-list-manager.ts` 的 `isFriendDmRoom`，返回 `{ isFriendDm, peer, isPrivate }` |
| S2 `markBurnRead` 返回 `delete_ts` | SDK | 已完成 | `burn-after-read/index.ts` 归一化 `delete_ts ?? will_delete_at` 并双写；`__generated__/dto.ts` 含 `delete_ts`（契约文档的 `MarkBurnReadResponse` 未同步，见 Q2） |
| S3 删除死接口 `sendMessage` | SDK | 已完成 | `git show 55efe99ac` 删除 11 个方法；仅余注释 |
| S4 契约生成与重打包 | SDK | 已完成（产物待重新打包） | `docs/api-contract/burn-after-read.md`、`__generated__/route-table.ts` 已更新；pin 仍停在 `b9a460e9b`，vendor tarball 不含 `burn-pending.ts` / `burn-ttl.ts` 等新文件（Q7） |

### 2. 后端问题（当前在册）

#### 2.1 B1-B9 关闭复核（`4446df36c`）

| ID | 原问题 | 复核点（代码证据） | 状态 |
| :--- | :--- | :--- | :--- |
| B1 | `burn/track` 未映射写流 | `scripts/contract/write_stream_map.txt:252` 仍登记 `POST /_matrix/vendor/v1/rooms/{room_id}/burn/track`，写流列为 `-`（该路由不写房间 DAG） | 已关闭 |
| B2 | `GET /rooms/{room_id}/burn` 未做准入掩码 | `synapse-web/src/routes/burn_after_read.rs` 先 `ensure_burn_eligible`，`Err(_)` 时按 `enabled=false` 返回 | 已关闭 |
| B3 | 仅开 `burn-after-read` 时准入端口缺失即放行 | `wiring/extensions.rs` 开启 `friends` 时注入 `RoomEligibilitySource`，否则注入 `DenyAllEligibility`；端口缺失已由 B11 改为 fail-closed | 已关闭 |
| B4 | 私有回执与 `/read_markers` 不触发焚毁 | `receipts.rs` 的 `maybe_schedule_burn_on_read` 覆盖 `m.read` / `m.read.private`；`set_read_markers` 对两个字段均触发（联邦路径缺口见 B13） | 已关闭 |
| B5 | 媒体「无引用才删」只统计焚毁登记 | `registry.rs` 的媒体引用扫描（约 150-190 行）同时检查 `burn_event_media` 与 `events` 内容引用；引用查询已改为可命中 `idx_events_content_trgm` 的 `LIKE` | 已关闭 |
| B6 | `thumbnail_url` 只登记不校验、不清理 | 登记侧 `track.rs` 校验缩略图归属；清理侧 `media.rs` 与主媒体合并去重 | 已关闭 |
| B7 | redaction job claim 后无崩溃恢复 | `redact.rs:45` 调用 `reclaim_stale_redaction_jobs(now - BURN_REDACTING_STALE_MS)` | 已关闭（回收不计数，见 B17） |
| B8 | 关闭 redaction 期间到期任务被标记已处理 | `sweep.rs` 入队不受开关影响，关闭期 job 排队待补做 | 已关闭（dry-run 语义另见 B12） |
| B9 | redaction 循环跑在 global maintenance 属主 | `container.rs` 以 `owns_events_dispatch` + `processor_enabled` 门控 burn processor | 已关闭 |

#### 2.2 B10（P1）unit 守门 7 项失败（2026-12-03 实测）

`cargo test --test unit --features test-utils` → **1954 passed / 7 failed / 2 ignored**。7 项均不涉及 burn 代码：3 项为本地无 PostgreSQL 的环境性失败，4 项为真实提交缺陷。

| 测试 | 事实 | 性质 | 建议修法 |
| :--- | :--- | :--- | :--- |
| `migration_search_path_tests::heal_repoints_cross_schema_foreign_key_at_same_named_parent` | `pool timed out`（需本地 PostgreSQL） | 环境性 | 在具备 PG 的 CI/本地环境复跑；不得据此改代码 |
| `test_schema_housekeeping_tests::prune_drops_superseded_templates_and_keeps_the_current_one` | `schema housekeeping admin pool connect failed: pool timed out` | 环境性 | 同上 |
| `test_schema_housekeeping_tests::prune_refuses_when_replacement_template_is_missing` | 同上 | 环境性 | 同上 |
| `placeholder_scan_tests::committed_route_table_carries_the_ci_fixed_timestamp` | 已提交 route-table 时间戳 `2026-05-02` ≠ CI 固定值 `2026-09-16` | 真实缺陷（生成物漂移） | 用 CI 固定时间重生成并提交 |
| `test_ddl_guard_tests::allowlist_entries_all_still_match_something` | `scripts/ci/test_ddl_allowlist` 2 条失效：实际路径为 `synapse-federation/src/key_rotation/db_tests.rs` | 真实缺陷（白名单路径过期） | 修正白名单条目 |
| `test_ddl_guard_tests::no_unallowlisted_self_built_schema_in_test_regions` | `key_rotation/db_tests.rs:37,74` 的 `DROP TABLE` 未走 `test_isolation::isolated_test_pool()` | 真实缺陷 | 迁移到隔离池或补登记 |
| `test_pagination_limit_clamp_tests::pagination_limit_is_clamped_on_both_ends` | 5 处 handler 用 `.parse::<i64>()` 未 clamp，负 limit 可直达 PostgreSQL | 真实缺陷（稳定性/安全） | 统一 clamp 到 `[1, 上限]` |

#### 2.3 B11（P2）已关闭：准入端口缺失改为 fail-closed

`burn_after_read_service/mod.rs:233-241`：`eligibility` 为 `None` 时记录 `tracing::error!` 并返回 `ApiError::internal("burn_after_read_eligibility_not_wired")`，不再 `Ok(())` 放行。生产装配、单测与新增装配路径均无法绕过五条件；此前「单测/脚本可绕过」的风险消除。

#### 2.4 B12-B17（P1-P3）本轮新发现的 burn 后端不足

| ID | 级别 | 问题 | 代码证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B12 | P1 | dry-run 永久消费到期任务 | `redact.rs:61-73` dry-run 分支直接 `finish_redaction_job`（state=`done`），不推进 `burn_events.state`；`registry.rs:26-28,243-245` 入队均为 `ON CONFLICT (event_id) DO NOTHING`；sweep 收尾把 pending 行标记 processed。`ports.rs:107-110` 注释承诺「关闭 dry-run 后不会留下永久未删的消息」 | 关闭 dry-run 后这些消息不会重新入队，永不 redact、媒体永不清理，与注释承诺冲突；`registry.rs:207-209` 已承认 dry-run 的 job 也是 done，但未做回补 |
| B13 | P2 | 联邦回执不触发焚毁（含前端断链与跨服准入） | HEAD 的 `federation/edu.rs::handle_receipt_edu` 仅调 `process_federation_receipt`（只写 receipt 表 + 本地 ephemeral，不写 read_marker）；当前工作区草稿已在 `edu.rs:560-561` 挂 `schedule_burn_on_read`（未提交、无测试）。但仅挂上仍有三重阻塞：① 收件人服务器无 `burn_after_read_settings`/`burn_events`；② 前端 `useBurnAfterRead.ts:129-136` 以本地 `burnSettingsCache` 与 `markBurnRead` 成功为前置，联邦端两者皆不可得，`m.read` 根本不发；③ `adapters.rs:162-169` + `direct_rooms.rs:251-271` 的 `is_mutual_friend` 只读本服好友列表，作者服缺远程用户好友列表 → `Ok(false)`，`schedule_burn` 与 sweep 复核均 403/cancelled | 联邦 1:1 场景到期不焚毁；完整分析与方案见「联邦回执焚毁专项方案（B13，2026-12-03）」 |
| B14 | P2 | 登记表/任务表无保留清理 | `registry.rs` 全文仅 1 条 `DELETE FROM`（`burn_event_media`，约 195 行）；保留清理只覆盖 `burn_after_read_pending`（7 天）与 `burn_after_read_log`（30 天） | `burn_events` 与 `burn_redaction_jobs`（done/failed）无限增长，无归档/截断策略 |
| B15 | P2 | 准入收紧后客户端看不到/取消不了已生效任务 | 已修复（2026-12-03）：`mod.rs` 新增 `burn_room_still_eligible`；`sweep.rs` 到期扫描与 `redact.rs` 执行 redact 前均复核，失格置 `cancelled`（sweep 行进 `processed_ids` 不入队；redact 调 `finish_redaction_job` + 指标 `cancelled`），瞬时错误保留重试。`consume.rs:14,51,68,95` 的读/取消入口仍先 `ensure_burn_eligible` | 服务端不再在失格房间继续焚毁，客户端 403 不再对应远端删除；房间重新合格后既有任务不恢复。单测覆盖 `sweep::ineligible_room_cancels_burn_without_enqueueing`、`methods::ineligible_room_cancels_redaction_job_without_redacting` |
| B16 | P2 | 观测缺口 | `synapse-common/src/burn_metrics.rs` 只有 `redaction_total`（success/failure/dry_run）与 `sweep_expired_total` | 无媒体清理、job 队列深度/失败数、stale 回收、dry-run 静默消费指标；B12 类问题线上不可见 |
| B17 | P3 | 运行参数硬编码且 stale 回收不计数 | `redact.rs:14,17` 的 `BURN_REDACTION_BATCH=20`、`BURN_REDACTING_STALE_MS=10min`；`media.rs:10` 的 `BURN_MEDIA_PURGE_BATCH=50`；`BURN_REDACTION_MAX_RETRY` 为 `registry.rs` 常量；`reclaim_stale_redaction_jobs`（`registry.rs:294-308`）只把 state 置回 `queued`，不累加 `retry_count` | 无法按部署调参；进程反复在 redaction 中途崩溃时 job 可无限重试，`failed` 阈值形同虚设 |
| B18 | P1 | 跨服互加好友准入无法判定 | `direct_rooms.rs:251-271` 的 `is_mutual_friend` 只调用本地 `get_friend_list_room_id`；好友列表房间是各服私有的 `m.friends` 房间，联邦不复制用户→列表房间映射，作者服对远程 peer 返回 `None` → `Ok(false)`；`adapters.rs:162-169` 的准入与 `mod.rs::burn_room_still_eligible` 的 sweep 复核都依赖该值 | 联邦房间 `enable` / `track` / `schedule_burn` 直接 403；即便调度成功，sweep 复核也会把任务置 `cancelled`，联邦焚毁整体不可用 |
| B19 | P2 | 联邦回执缺成员校验且私密回执跨服广播 | `edu.rs:511-534` 仅做 `user_is_acceptable_from_origin`（域匹配），未校验回执 `user_id` 是否为房间 joined 成员；`receipts.rs:62-81` 的 `send_receipt` 无条件 `broadcast_edu_to_room`，`m.read.private` 也会联邦（不符合 MSC2285） | 远端可伪造非成员/他人回执提前触发焚毁；私密已读回执泄露给对端服务器 |

**链路现状（后端）**：五条件准入、`track`、`mark`（含 `delete_ts`）、sweep 入队、作者身份 redact、状态迁移、引用计数媒体清理、灰度配置、失败任务重放路由、离线补扫均已可用；剩余是 B10 的 4 项真实守门缺陷与 B12-B17 的语义/运维收口。

### 3. SDK 与消费侧问题（按严重度）

> Q1 / Q5 / Q6 属 Tjg 消费侧实现，但直接依赖 SDK 契约，一并列入。

| ID | 级别 | 问题 | 代码证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| Q1 | P1 | `trackBurn` 失败静默吞掉，无重试/补偿 | `src/services/matrix/messaging/MatrixMessageService.ts:171-175` 为 `void trackBurn(...)`；`MatrixBurnAfterReadService.ts:193-213` catch 后仅 `warn` 返回 false；注释所称「降级为本地焚毁」无兜底——发送侧 `deleteAt: 0` 会被 `burnLedger.ts:125` 跳过 | E2EE 消息一旦 track 请求失败（断网、5xx），服务端无注册表记录，该消息永久不焚毁，且用户无感知 |
| Q2 | P2 | 契约文档自相矛盾 | `matrix-js-sdk/docs/api-contract/burn-after-read.md:59-63` 的 `MarkBurnReadResponse` 只声明 `will_delete_at`，后端返回 `delete_ts`，SDK 靠 `delete_ts ?? will_delete_at` 兼容（`src/burn-after-read/index.ts:441`）；同文 `:102` 仍把已删除的 `sendMessage()` 列为客户端增强能力 | 文档误导接入方依赖旧字段或已删除接口 |
| Q3 | P2 | `burnLedger` 注释仍写 `will_delete_at` | `src/utils/burnLedger.ts:12-13` 注释与 `delete_ts` 实现不一致 | 维护者按注释理解字段含义，易写出依赖旧字段的代码 |
| Q4 | P2 | `BurnMessageResponse` 已成死类型 | `MatrixBurnAfterReadService.ts:33-37` 定义 `{ eventId, expiresIn, expiresAt }`，全仓无引用 | 保留相对时间 DTO 会诱导后续代码绕回本地时钟计算 |
| Q5 | P2 | 未接入 SDK `isFriendDmRoom` | `src/composables/secretChat/useRoomPrivacy.ts:106-116` 仍由前端自算 `isDirectMessageRoom && isFriend(peer)` | 与服务端五条件形成双源判定，SDK 已提供权威反查却未消费，存在漂移风险 |
| Q6 | P2 | 离线重放不补登记焚毁消息 | `src/composables/app/useOfflineQueueReplay.ts` 只处理 `send` / `burn_enable` / `burn_disable`，重放 `send` 后不调用 `trackBurn` | 离线期间写好的焚毁消息恢复网络后不会被登记，同样永不焚毁 |
| Q7 | P1 | `sdk-pin` 同时落后 SDK 与后端 HEAD | `meta/sdk-pin.json` 的 `sdk_commit=b9a460e9b`，SDK HEAD 为 `1398c073d`（差 11 个提交；burn 差异含 `src/burn-after-read/index.ts` +378/-163、新增 `burn-pending.ts` 58 行 / `burn-ttl.ts` 64 行、`__generated__/dto.ts` +3）；`synapse_rust_commit=bef540be` 落后后端 HEAD 多个提交 | vendor tarball 与当前 SDK 源码/后端契约可能不一致；release 分支合入前必须刷新并重跑 `verify:sdk-pin` |

> Q1-Q6 的行号基于 2026-12-02 复审；本轮未改动前端/SDK 源码，结论维持。

### 4. 契约与 pin 一致性

| 契约点 | 后端现状 | SDK 现状 | 结论 |
| :--- | :--- | :--- | :--- |
| burn 路由（含 `burn/track` 与 admin 重放） | 已生成并落到 `derived_route_table_always.inc.rs`；`1cdbe2f01` 补登 query 参数注解并重生成产物 | 契约文档与 `__generated__/route-table.ts` 一致 | 一致；`burn/track` 已在写流冻结台账登记为 `-`（B1 关闭） |
| `POST /rooms/{room_id}/burn/track` | 响应 `{ event_id, ttl_ms, tracked }`；媒体归属校验已补 | `trackBurnMessage` 已实现 | 一致 |
| `POST /rooms/{room_id}/burn/{event_id}` | 返回 `delete_ts` | 归一化 `delete_ts ?? will_delete_at` 并双写 | 行为一致；契约文档只声明 `will_delete_at`（Q2） |
| 好友 DM 反查 | 服务端五条件权威判定 | `isFriendDmRoom` 已导出 | SDK 已具备，Tjg 未消费（Q5） |
| SDK pin | `sdk_commit=b9a460e9b` 落后 SDK HEAD 11 个提交 | `synapse_rust_commit=bef540be` 落后后端 HEAD 多个提交 | 待刷新（Q7）；release 前必须重打包、重生成契约并 `verify:sdk-pin` |

### 5. 建议修复顺序

1. **B12（P1）**：先定 dry-run 语义并二选一——dry-run 不 `finish` job（推荐，保留关闭后重放能力）或增加「关闭 dry-run 时 admin 回补」；补测试锁死「dry-run 期间到期的消息在关闭后仍会被焚毁」。
2. **B10 的 4 项真实缺陷**：route-table 时间戳漂移、ddl allowlist 路径过期、`key_rotation/db_tests.rs` 未走隔离池、pagination limit clamp；3 项 PG 相关在具备 PostgreSQL 的环境复跑，不计代码缺陷。
3. **B13（P2，专项）**：工作区已有 EDU → `schedule_burn_on_read` 草稿挂点，需正式化并复用本地 helper、补 joined 成员校验（B19）、落地跨服友谊证明（B18）解除 `is_mutual_friend` 阻塞、前端焚毁消息强制 `m.read` 并解耦本地 settings/mark，最后补单测与联邦集成测试。完整方案见下方「联邦回执焚毁专项方案（B13，2026-12-03）」。
4. **B14 / B16 / B17**：登记表与任务表保留策略；补媒体清理、job 深度/失败数、stale 回收、dry-run 消费指标；运行参数进 `experimental` 配置；stale 回收累加 `retry_count`。
5. **B15**：已完成服务端自动取消（sweep / redaction 执行前复核准入，失格置 `cancelled`，瞬时错误保留重试）；剩余可选项为「读/取消入口是否放宽到按登记表授权」，待产品决策。
6. **Q7**：刷新 `sdk-pin` 的 SDK/后端提交，重打包 tarball，重跑契约生成与 `verify:sdk-pin`。
7. **Q1 / Q6**：`trackBurn` 失败落本地补偿队列，离线重放与重启后重试；移除「降级为本地焚毁」的错误注释或补齐本地兜底。
8. **Q5 / Q2-Q4**：Tjg 改消费 SDK `isFriendDmRoom`；修契约文档的 `will_delete_at` 与 `sendMessage` 残留、更新 `burnLedger` 注释、删除 `BurnMessageResponse` 死类型。

### 6. 复审验收命令

```bash
# 后端（工作区根目录执行）
cargo fmt --all --check
cargo check --all-targets
cargo test --test unit --features test-utils          # B10 判定：1954 passed / 7 failed（3 项需 PG）
cargo test --test integration --all-features burn     # burn 端到端
cargo test -p synapse-storage burn_after_read
bash scripts/contract/check_route_contract.sh         # 契约生成物一致性
python3 scripts/ci/check_doc_metrics.py               # 文档指标棘轮

# SDK
pnpm --dir ../matrix-js-sdk build
pnpm --dir ../matrix-js-sdk test -- burn-after-read
pnpm check:sdk-types
pnpm verify:sdk-pin                                   # pin 一致性（Q7 决策后）

# 前端
pnpm typecheck
pnpm check:e2e-types
pnpm test:run
pnpm check
pnpm check:ratchet
pnpm check:sdk-boundary
pnpm quality:no-raw-fetch
pnpm check:doc-coverage
pnpm check:doc-paths
```

---

## 联邦回执焚毁专项方案（B13，2026-12-03）

> 目标：跨 homeserver 的 1:1 私密好友房间与本地房间行为完全一致——收件人首次阅读满 TTL 后，由**作者所在服务器**以作者身份 redact，双方客户端彻底删除。本节是 B13 的分析、设计与验收依据，结论对 B18/B19 有约束力。

### 1. 现状链路与分支差异

#### 1.1 本地回执链路（收发双方同一 homeserver）

1. 客户端 `MatrixReceiptService.sendReadReceiptByEventId` → `PUT /rooms/{room_id}/receipt/m.read/{event_id}`。
2. `synapse-web/src/routes/handlers/room/receipts.rs::handle_receipt` → `MessagingService::send_receipt`：对 `m.read` / `m.fully_read` 先 `update_read_marker_monotonic`，再 `add_receipt`，再 `add_ephemeral_event`，最后 `broadcast_edu_to_room`。
3. 同文件 `set_read_markers` 对 `m.read` / `m.read.private` 各触发一次调度。
4. 两个入口都调用 `maybe_schedule_burn_on_read` → `BurnAfterReadService::schedule_burn_on_read`（`consume.rs:152`）。
5. 注册表命中（作者端 `track` 已登记）→ `schedule_burn` → `ensure_burn_eligible` 五条件 → 写 `burn_after_read_pending`，`delete_ts = now + ttl`。
6. sweep 到期 → `burn_redaction_jobs` → 以原作者身份 redact → 媒体清理。

#### 1.2 联邦回执链路（作者在 A 服、收件人在 B 服）

1. 收件人客户端向 **B 服**发 `PUT /receipt`；B 的 `send_receipt` 写 B 本地 receipt/ephemeral 后 `broadcast_edu_to_room` 发出 `m.receipt` EDU。
2. A 服 `synapse-web/src/federation/edu.rs::handle_receipt_edu`（511 行起）：`user_is_acceptable_from_origin`（534）→ `MessagingService::process_federation_receipt`（554）。
3. `process_federation_receipt`（`receipts.rs:100-124`）**只做** `add_receipt` + 本地 ephemeral 注入，**不更新 read_marker、不回播**。因此用户观察到的「仅更新本地 /receipt 与 /read_markers」并不准确：EDU 分支连 read_marker 都不更新，`/read_markers` 是另一个只存在于本服客户端的本地入口；两者在 HEAD 上都不触发焚毁。
4. 当前工作区草稿在 `edu.rs:560-561` 新增 `#[cfg(feature = "burn-after-read")] ctx.burn_after_read.schedule_burn_on_read(...)`，失败仅 `warn`。该改动**未提交、无测试**；HEAD 无此挂点。
5. 即便挂点生效，`schedule_burn_on_read` 仍会走到 `schedule_burn` → `ensure_burn_eligible`，在 A 服上因跨服好友判定失败。

#### 1.3 分支差异对照

| 维度 | 本地回执 | 联邦回执（EDU） | 后果 |
| :--- | :--- | :--- | :--- |
| 焚毁调度挂点 | `maybe_schedule_burn_on_read` | HEAD 无；工作区草稿有 | HEAD 联邦永久不焚毁 |
| 焚毁注册表 `burn_events` | 本服有 | 仅在作者服 A | 收件服 B 无法独立调度（正确，但需 A 侧挂点） |
| 房间设置 `burn_after_read_settings` | 本服有 | 仅 A 有，B 没有 | B 客户端 `getBurnSettings` 为空/未启用 |
| 好友关系 | 双方好友列表均在本服 | B 的好友列表不在 A | A 侧 `is_mutual_friend` 恒 false |
| read_marker | `send_receipt` 单调查询更新 | 不更新 | 已读位置不同步（与本功能无直接冲突） |
| ephemeral | 写库 + 广播 | 仅本地注入 | 客户端已读 UI 正常 |
| `m.read.private` | 本地处理 | 也会联邦广播 | 违反 MSC2285，私密回执泄露（B19） |

#### 1.4 根因分层

- **R1 服务端缺挂点（HEAD）**：`handle_receipt_edu` 未调用任何 burn 调度。工作区草稿修复了「有无」，但没有测试与合入保障。
- **R2 前端断链（主因）**：`src/composables/useBurnAfterRead.ts:122-167` 的 `markMessageRead` 先读本地 `burnSettingsCache`，未命中则 `refreshBurnSettings`；仍为空直接 `return false`。联邦收件人服务器没有该房间设置 → 永远返回 false，**连 `m.read` 都不会发出**。即使设置存在，`markBurnRead` 在 B 服也会因无登记表/未启用返回 400，同样提前返回。
- **R3 跨服准入不可判定**：`adapters.rs:162-169` 调用 `is_mutual_friend(user_id, peer)`；`direct_rooms.rs:251-271` 只查本服 `get_friend_list_room_id`。A 服没有 B 用户的映射 → `Ok(false)`。`schedule_burn`（`consume.rs:95`）与 `sweep`/`redact` 的 `burn_room_still_eligible` 复核都依赖它，分别导致「调度 403」与「任务被置 cancelled」。
- **R4 私密回执跨服（B19）**：`send_receipt` 无类型过滤地广播。
- **R5 伪造回执（B19）**：EDU 未校验回执用户是 joined 成员。

### 2. 目标不变量（实现与测试必须同时满足）

| 编号 | 不变量 |
| :--- | :--- |
| I1 | 焚毁任务只在**作者服务器**创建；收件服务器因无注册表而 no-op，不产生第二份 job。 |
| I2 | 首次已读即计时：重复/乱序回执取最早的 `delete_ts`（`ON CONFLICT ... delete_ts = LEAST(...)`），后到回执不得延后或重置。 |
| I3 | 幂等：registry `ON CONFLICT DO NOTHING`；pending `LEAST`；redaction job 按 event 幂等；重复 redaction 不报错。 |
| I4 | 触发者必须是房间 joined 成员、且不等于消息作者；否则丢弃。 |
| I5 | 联邦与本地共用同一个 `schedule_burn_on_read` / `maybe_schedule_burn_on_read`，禁止出现两套语义。 |
| I6 | 客户端本地账本不得覆盖服务端 `delete_ts`；服务端值缺失时才用本地估算兜底；收到 `m.room.redaction` 立即幂等清理。 |
| I7 | `m.read.private` 不跨服广播；`m.fully_read` 不触发焚毁。 |
| I8 | 关闭已读回执的收件人：焚毁消息仍强制发送 `m.read`（Global Constraints 已声明的唯一例外），且仅在 1:1 私密好友房生效。 |

### 3. 方案设计

#### 3.1 后端（synapse-rust）

**B13-1 正式化 EDU 挂点并复用公共 helper**

- 把本地 `routes/handlers/room/receipts.rs` 的 `maybe_schedule_burn_on_read` 抽到服务层（如 `BurnAfterReadService::schedule_burn_on_read` 保持不变，新增一个接收 `&[receipt_type]` 的薄封装），供 HTTP 与 federation 两个入口共用，避免逻辑漂移。
- `edu.rs` 在 `process_federation_receipt` 成功返回**之后**调用该 helper；`#[cfg(feature = "burn-after-read")]` 保留；错误只 `warn` 并计数，不影响 EDU 处理结果（与当前草稿一致）。
- 增加 `SKIP` 原因枚举（`not_member` / `self` / `no_registry` / `not_eligible` / `not_encrypted` / `disabled`），供指标与日志使用。

**B13-2 回执成员校验（B19）**

- 在 `handle_receipt_edu` 内、调用调度前，用 `RoomService::membership().get_room_membership(room_id, user_id)`（`synapse-services/src/room/membership/mod.rs:214`）确认返回 `Some("join")`；否则丢弃并计 `not_member`。
- 该校验只读 A 服本地 membership 表；联邦成员 state 已随房间同步，无需远程请求。
- 作者自身回执由 `schedule_burn_on_read` 现有 `record.sender == user_id` 分支跳过。

**B13-3 跨服友谊证明（B18，解除准入阻塞）**

- **存储**：在好友 DM 房间写**按用户分条**的 `com.hula.friendship` state event：`state_key = <本人 user_id>`，content 形如：

```json
{
  "peer": "@bob:server-b",
  "certified_at": 1764720000000,
  "source": "friend_dm"
}
```

- **写入时机**：任一用户把对方加为好友、或首次打开双方共有的好友 DM 时，由该用户所在服务器以其身份写入**本人那一条**；历史好友 DM 在首次 `enable` 时补写（迁移路径）。好友添加本身是双向动作，因此正常互加会自然产生两条证明。
- **判定**：`adapters.rs` 的 `gather` 先读房间内 `state_key = user_id` 与 `state_key = peer` 的两条事件；当两条都存在、`content.peer` 互指且 `sender == state_key`（防止 A 伪造 B 的证明）时，视为互好友；否则回退现有 `is_mutual_friend`，保证本地房间行为不回归。
- **为什么不用单条 `users` 数组**：单条事件只需一方写入即可伪造「双方是好友」；分条模型要求两个用户各自签署，与「互加好友」语义一致。
- **为什么不用联邦查询**：新增 A→B 好友查询端点会引入跨服同步依赖、缓存与超时降级，且 B 不在线时无法判定；state event 随房间复制，天然可用、离线一致。
- **安全边界**：只接受 `state_key` 为合法 user_id、`content.peer` 为另一名房间成员、`sender == state_key`；任一侧缺失或互指不一致均视为无证明。

**B13-4 调度口降噪**

- `consume.rs:157-164` 的 registry 分支除 `redacted` 外，新增跳过 `cancelled`（与 B15 语义对齐）。
- `receipts.rs:62-81` 的 `broadcast_edu_to_room` 过滤 `m.read.private`（仅本地处理），其余类型不变。
- `schedule_burn_on_read` 现有类型门（仅 `m.read` / `m.read.private`）保持不变；`m.fully_read` 不调度。

**B13-5 可观测（与 B16 合并）**

- `federation_receipt_burn_total{result=scheduled|skipped|failed,reason}`：至少覆盖 `not_member`、`no_registry`、`not_eligible`、`disabled`、`db_error`。

#### 3.2 SDK 侧（matrix-js-sdk）

| 编号 | 工作 | 说明 |
| :--- | :--- | :--- |
| S13-1 | 确认 `markBurnRead` 400 契约 | B 服返回 `400 M_BAD_JSON`（`Burn not enabled for this room`）时，`manager.markBurnRead` 应返回 `{ success: false, delete_ts: 0 }` 而非抛错；补回归测试，前端据此继续发回执。 |
| S13-2 | `sendReadReceiptByEventId` 支持联邦房间 | 标准 `m.read` 由 homeserver 联邦，无需新协议；确认事件不在 live timeline 时可回退为直接按 eventId 发送（避免联邦分页事件查不到）。 |
| S13-3 | 契约文档 | 补充「`m.read` 联邦可触发服务端焚毁」「焚毁消息即使关闭已读回执也发送 `m.read`」两条语义；顺手修 Q2 的 `will_delete_at` 残留。 |
| S13-4 | 重打包 | 若有 SDK 变更，按 Q7 流程 `pack-sdk-tarball --apply` + `pnpm verify:sdk-pin`。 |

> SDK 不改动 `m.read` 的发送方式，也不新增「焚毁专用回执类型」；复用标准回执是保证联邦兼容的关键。

#### 3.3 前端（Tjg）

**F13-1 解耦「发回执」与「本地设置/登记表」（核心）**

改造 `src/composables/useBurnAfterRead.ts` 的 `markMessageRead`：

```ts
// 伪代码，仅表达顺序
const msg = useChatStore().getMessageById(msgId)
const isBurn = msg?.message?.burnAfterRead === true

if (isBurn) {
  // 1) 先强制发 m.read（不受 shouldSendReadReceipts 与本地 settings 影响）
  await matrixReceiptService.sendBurnReadReceipt(roomId, eventId)
  // 2) 再 best-effort 登记；失败不回滚已发回执
  const res = await matrixBurnService.markBurnRead(roomId, eventId)
  // 3) 本地账本：服务端 delete_ts 优先，否则用解密后的 TTL 估算
  upsertBurnEntry(msgId, res.delete_ts > 0 ? res.delete_ts : estimateDeleteAt(msg))
  return true
}
// 非焚毁消息保持现有逻辑不变
```

- 焚毁判定来源：消息模型已有 `burnAfterRead` / `burnRemainingSeconds`（`src/types/message.ts:68-69`，由 `MatrixEventService.ts:337-340,410-414` 在解密后写入）。
- 保持非焚毁消息的 `burnSettingsCache` 门禁不动，避免影响既有本地流程。

**F13-2 新增强制回执路径**

- `src/services/matrix/messaging/MatrixReceiptService.ts` 增加 `sendBurnReadReceipt(roomId, eventId)`：
  - 绕过 `shouldSendReadReceipts()`，但复用同房间/同事件去重键与失败回滚；
  - 只调用方（`markMessageRead`）在「已判定为焚毁消息且房间为 1:1 私密好友房」时使用，服务层不再重复准入；
  - 离线时不静默丢弃，交给现有离线队列/重连补发（否则收件人离线阅读后永远不触发）。

**F13-3 本地账本兜底与防覆盖**

- `markBurnRead` 返回 `delete_ts = 0`（联邦常见）时，用解密的 `expires_in` 计算 `deleteAt = Date.now() + ttl`。
- `upsertBurnEntry` 规则：已有正数 `deleteAt` 时不覆盖；仅缺失或为 0 时补写，保证不覆盖服务端权威值。
- 收到 `m.room.redaction`：`useWsEventHandler.ts:104-112` → `BurnPurgeService` 清理 + `markBurnPurged`（已有），联邦 redaction 与本地 redaction 走同一路径；到达即清，不等本地估算时间。

**F13-4 防重复**

- `BurnMessage.vue` 的「可见比例 0.5 + 每条一次」保持；`markMessageRead` 增加幂等短路（同 event 已成功发过回执则直接返回）。
- `sendBurnReadReceipt` 与 `sendReadReceipt` 共用去重集合，避免可见性抖动导致多条回执。

**F13-5 产品文案**

- 焚毁房间对收件人明示：「阅读即开始计时；即使你关闭已读回执，本房间也会向对方发送已读信号（仅作者可见）」。
- 跨服房间首次开启时提示「由消息作者所在服务器执行删除」。

#### 3.4 代码修改要点

| 层 | 文件:行 | 改动 | 原因 |
| :--- | :--- | :--- | :--- |
| 后端 | `synapse-web/src/federation/edu.rs:511-575` | 挂点正式化、复用 helper；新增 joined 成员校验；`SKIP` 原因计数 | R1/R5 |
| 后端 | `synapse-web/src/routes/handlers/room/receipts.rs` | 抽出可复用的调度 helper（服务层或同模块 pub） | 避免 HTTP/联邦双实现 |
| 后端 | `synapse-services/src/burn_after_read_service/consume.rs:157-164` | registry 分支跳过 `cancelled` | 与 B15 对齐 |
| 后端 | `synapse-services/src/burn_after_read_service/adapters.rs:162-169` | 友谊证明 state event 优先，本地判定兜底 | R3 |
| 后端 | `synapse-services/src/friend_room_service/direct_rooms.rs:274+` | 好友添加/打开好友 DM 时写**本人** `com.hula.friendship` 证明（`state_key=本人`）；提供历史补写方法 | R3 |
| 后端 | `synapse-services/src/room/messaging/receipts.rs:62-81` | `m.read.private` 不联邦 | B19 |
| 后端 | `synapse-common/src/burn_metrics.rs` | 新增联邦回执调度指标 | B13-5 |
| SDK | `matrix-js-sdk/src/burn-after-read/index.ts` | 400 → `success:false` 回归测试 | F13-1 依赖 |
| SDK | `matrix-js-sdk/docs/api-contract/burn-after-read.md` | 补联邦语义 | Q2 |
| 前端 | `src/composables/useBurnAfterRead.ts:122-167` | 焚毁消息强制回执；解耦 settings/mark；账本防覆盖 | R2 |
| 前端 | `src/services/matrix/messaging/MatrixReceiptService.ts:165-246` | 新增 `sendBurnReadReceipt` | R2 |
| 前端 | `src/utils/burnLedger.ts` / `useBurnAfterRead.ts:139-152` | 正数 `deleteAt` 不覆盖 | I6 |
| 前端 | `src/composables/app/useWsEventHandler.ts:104-112` | 确认联邦 redaction 复用清理 | I6 |

### 4. 边界与一致性校验

| 场景 | 期望 | 保障机制 |
| :--- | :--- | :--- |
| 重复 `m.receipt` EDU | 只产生一个 pending，`delete_ts` 不后移 | pending `LEAST` + registry `DO NOTHING` |
| `m.read` 与 `m.read.private` 先后到达 | 取最早 | `LEAST` |
| 收件服本地 `/receipt` 也触发调度 | 收件服无 registry → no-op，不重复 | 注册表仅作者服；加密消息 B 读不到明文 TTL |
| 作者自己回执 | 不调度 | `record.sender == user_id` |
| 事件已 redact / 任务已 cancel | 不重复调度/不 redact | registry `state` 跳过 |
| 远端伪造非成员回执 | 丢弃 | B13-2 membership 校验 |
| 房间失格（退好友/关私密/解密失败） | 取消任务，不焚毁 | B15 `burn_room_still_eligible` |
| 客户端先收到估算到期、后收到服务端 redaction | 立即清理且不报错 | `markBurnPurged` 幂等 |
| 客户端账本已有服务端 `delete_ts`，后到本地估算 | 不覆盖 | F13-3 |
| 关闭已读回执的收件人 | 焚毁消息仍发 `m.read` | F13-1/F13-2；仅限准入房间 |

### 5. 验证测试用例

#### 5.1 后端单测（synapse-services）

`burn_after_read_service`（新增 `schedule_burn_on_read` 覆盖，当前为空）：

1. `m.read` + registry 命中 → `schedule_burn` 被调用，pending `delete_ts = now + ttl`。
2. `m.fully_read` → 不调度。
3. `sender == user_id` → 跳过。
4. `record.state == "redacted"` / `"cancelled"` → 跳过。
5. `record.room_id != room_id` → 跳过。
6. registry 未命中 + 明文 `m.burn_after_read.ttl_ms` + 本地 settings 启用 → 回填注册表并调度。
7. registry 未命中 + settings 未启用 → 不调度。
8. 加密消息（无明文）+ registry 未命中 → 不调度。
9. DB 瞬时错误 → 重试至 `BURN_SCHEDULE_MAX_ATTEMPTS`（3）后返回失败。
10. 同一事件两次回执 → `delete_ts` 取较早值。

`federation/edu.rs`（补 `handle_receipt_edu` 覆盖，现有仅 `parse_receipt_content`）：

11. 合法 `m.receipt` EDU（成员 `@b:server-b`）→ `process_federation_receipt` 调用 + 调度调用。
12. `user_id` 非 joined 成员 → 丢弃，不调度，计 `not_member`。
13. `user_id` 域与 `origin` 不符 → 丢弃。
14. content 缺 `m.read` / 结构异常 → 丢弃且不 panic。
15. 同一 EDU 重复投递 → 幂等，不产生第二个 pending。
16. feature `burn-after-read` 关闭 → 不引用调度、编译通过。

`adapters` / 好友准入（B18）：

17. 双向 `com.hula.friendship` 证明（各自 `state_key`=本人、`content.peer` 互指、`sender == state_key`）→ 准入通过，即使本地好友列表缺失。
18. 无证明 + 本地双向好友 → 通过（回归本地）。
19. 仅单向证明 / 两条 `peer` 不互指 / `sender != state_key` → 视为无证明；若本地也非好友 → 403（防单边伪造）。
20. 证明 `state_key` 非 user_id 或 peer 不是房间成员 → 视为无证明。

`receipts`（B19）：

21. `m.read.private` 不进入联邦 EDU 广播；`m.read` 仍广播。

#### 5.2 后端集成（tests/integration）

22. 模拟双服：A 服作者 `track` 加密焚毁消息 → 构造 B 用户 `m.receipt` EDU 调 `handle_receipt_edu` → 断言 A 服 `burn_after_read_pending` 有行且 `delete_ts ≈ now + ttl` → 推进时间执行 sweep → `burn_redaction_jobs` 生成 → redact 以作者身份成功。
23. 同用例但 B 用户非成员 → 无 pending。
24. 同用例但房间失格（解除好友/取消私密）→ sweep 置 `cancelled`，不 redact。
25. 既有本地回执集成用例（`api_burn_after_read_redaction_tests.rs:408,457,497`）全部保持通过。

#### 5.3 SDK

26. `markBurnRead` 对 400 返回 `{ success:false, delete_ts:0 }`，不抛错。
27. `pnpm --dir ../matrix-js-sdk test -- burn-after-read`、`pnpm check:sdk-types`、契约生成物一致。

#### 5.4 前端（Vitest）

28. 联邦焚毁消息 + 本地 settings 为空 + `markBurnRead` 400 → 仍调用 `sendBurnReadReceipt` 一次，返回 true。
29. 已读回执偏好关闭 + 焚毁消息 → 仍发 `m.read`；非焚毁消息 → 不发。
30. `markBurnRead` 成功返回 `delete_ts` → 账本写入该值。
31. `markBurnRead` 返回 0 → 账本用 TTL 估算；已有正数 `deleteAt` 不被覆盖。
32. 同一消息重复可见回调 → 只发一次回执。
33. 收到 `m.room.redaction` → 清理并 `markBurnPurged`，重复到达幂等。
34. 非焚毁消息在 settings 缺失时行为与现状一致（不回归）。

#### 5.5 手工 E2EE 双账号双服验收

35. A 服用户与 B 服用户互为好友、建立私密 DM 并加密；A 发送带 TTL 的焚毁消息，`track` 成功。
36. B 用户关闭已读回执设置后阅读该消息；A 服日志出现 `federation_receipt_burn_total{result="scheduled"}` 与 pending 行。
37. 等待 TTL 后：A 服 job 完成，双方客户端消息、媒体、搜索、会话预览均消失。
38. B 用户离线阅读后恢复网络：回执补发，计时开始，行为与在线一致。
39. 重复阅读/多端同时阅读：只焚毁一次，无异常覆盖。

### 6. 实施顺序与依赖

1. **后端 T1（B13-1/B13-2/B13-4）**：挂点正式化 + 成员校验 + 私密回执过滤 + 单测。可独立先合入。
2. **后端 T2（B18 友谊证明）**：state event 写入/读取 + 准入回退 + 单测；这是联邦真正可用的前置。
3. **后端 T3（B13-5）**：指标（可与 T1 同步）。
4. **前端 T4（F13-1/F13-2）**：强制回执与解耦，这是客户端侧主因修复；依赖 SDK S13-1 契约确认。
5. **前端 T5（F13-3/F13-4/F13-5）**：账本兜底、防重复、文案。
6. **联调 T6**：5.2 联邦集成 + 5.5 手工双服验收。
7. **SDK T7**：S13 契约文档与重打包（Q7 一并）。

### 7. 验收命令

```bash
# 后端（synapse-rust 根目录）
cargo test -p synapse-services --lib --features "test-utils core-private-chat" burn
cargo test -p synapse-services --lib --features "test-utils core-private-chat" federation
cargo test --test integration --all-features burn
bash scripts/contract/check_route_contract.sh

# SDK
pnpm --dir ../matrix-js-sdk test -- burn-after-read
pnpm check:sdk-types

# 前端（Tjg 根目录）
pnpm vue-tsc --noEmit
pnpm test:run
pnpm check
pnpm check:ratchet
pnpm check:sdk-boundary
pnpm quality:no-raw-fetch
pnpm check:doc-coverage
pnpm check:doc-paths
```

---

## 复核结论（2026-12-04）：后端 / SDK / 前端仍存问题

> 本节为 2026-12-04 三端只读复核结果，取代 2026-12-03 基线的结论。旧节保留以追溯历史，冲突以本节为准。
> 复核方式：后端逐条读实现并交叉核验；SDK 解包 `vendor/matrix-js-sdk.tgz` 与 SDK 仓库 HEAD 对照；前端按 `file:line` 逐处核验。未修改任何代码，仅更新本计划文档。

### 0. 审查基线

| 端 | 仓库 | HEAD | 说明 |
| :--- | :--- | :--- | :--- |
| 后端 | `synapse-rust` | `b1df6c6d7` | 已包含联邦回执焚毁专项（T1-T7） |
| SDK | `matrix-js-sdk` | `5b3da23dc` | 含 `burn-pending.ts` / `burn-ttl.ts` 等新文件，但未进 tarball |
| 前端 | `Tjg` | `e8d2e0c68` | 已含 `useBurnEligibility`、离线拒绝焚毁等改动 |
| SDK pin | `meta/sdk-pin.json` | `sdk_version=40.2.0-langkebo.9`、`sdk_commit=b9a460e9b`、`synapse_rust_commit=bef540be`、`pinned_at=2026-12-02T01:40:48.281Z` | 与三仓 HEAD 均不一致 |

### 1. 结论摘要

- 后端「到期真删」主链路（注册 → 回执调度 → 到期 sweep → 原作者 redaction → 媒体清理）已闭环，联邦回执、joined 校验、私有回执不联邦、dry-run 回补、保留清理均已落地。
- 仍有 1 项 P1：B20 好友证明不可撤销/无过期，导致「执行时校验好友关系」失效；其余 8 项为 P2（可观测性、重试退避、保留 TTL、注释一致性）。
- SDK 的 P1 集中在**产物不可复现**：pin 与 tarball 不一致、tarball 缺 SDK HEAD 新文件、三处 commit 口径不一；功能层面 Q2/Q4/Q6 已关闭。
- 前端的 P0 是**倒计时路径绕过持久化清理**：本地先置 `purged`，调度器随即跳过，`BurnPurgeService` 永不执行，SQLite/搜索/媒体/通知残留且账本无补偿。

### 2. 已关闭 / 状态变化（相对 2026-12-03）

| 复审项 | 2026-12-04 状态 | 证据 |
| :--- | :--- | :--- |
| 到期任务与审计日志同事务、一次收口 | 已关闭 | `burn_after_read_service/sweep.rs:128 finalize_expired_batch` |
| 联邦与本地回执共用调度实现 | 已关闭 | `burn_after_read_service/consume.rs:155-261`（跳过 sender/跨房/`redacted\|cancelled`） |
| 私有回执（`m.read.private`）不参与联邦 | 已关闭 | `synapse-services/src/room/messaging/receipts.rs:13-15 should_federate_receipt` |
| 联邦回执 joined 成员校验与指标 | 已关闭 | `synapse-web/src/routes/federation/edu.rs:69-73, 574-598, 629` |
| dry-run 到期任务回补 | 已关闭 | `synapse-storage/src/burn_after_read/registry.rs:386-417` |
| 保留清理（burn_events / redaction_jobs / pending / log） | 已关闭 | `registry.rs:422-445`、`registry.rs:447-475`、`pending.rs:112 purge_processed_burns`、`pending.rs:141 purge_burn_log` |
| Q2 `markBurnRead` 返回 `delete_ts` | 已关闭 | SDK HEAD `burn-after-read/__generated__/dto.ts` 与手写 `index.ts` 均含 `delete_ts` |
| Q4 死类型 `BurnMessageResponse` | 已关闭 | SDK 全仓与已安装包 0 命中 |
| Q6 离线焚毁 | 已关闭 | `MatrixMessageService.ts:133-135` 离线直接拒绝发送焚毁消息 |
| Q5 统一准入 | 部分 | `useBurnEligibility.ts` 已存在；`useRoomPrivacy.ts:106-116` 仍自行组合 `isDirectMessageRoom + matrixFriendService.isFriend`，未用 SDK `isFriendDmRoom` |
| Q7 pin / tarball 落后 | 仍存在且加重 | 见 S5/S6 |

### 3. 后端仍存问题

| ID | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B20 | P1 | 好友证明不可撤销、无过期，准入在「执行时」永不失格 | `synapse-services/src/friend_room_service/direct_rooms.rs:281-310` 只写 certify，全仓无撤销；`burn_after_read_service/adapters.rs:138-205` 的 `has_mutual_friendship_proofs` 仅判存在性、忽略 `certified_at`；`is_mutual_friend = has_mutual_proofs \|\| storage.is_mutual_friend` | 违反 §6.1「开启与执行都校验好友」；解除好友后任务仍会焚毁 |
| B21 | P2 | 审计日志 / `is_processed` 早于 redaction 落库，失败后无对账 | `sweep.rs:110` push 日志先于 `redact.rs`；`redact.rs:101 mark_redaction_job_dry_run` | 进程中断时出现「日志已记、消息未删」，且无重建任务的对账手段 |
| B22 | P2 | `fail_redaction_job` 只累加 `retry_count` 与状态，不推进 `due_ts` | `synapse-storage/src/burn_after_read/registry.rs:334-351` | 失败任务被立刻重新选中，形成热重试与数据库压力 |
| B23 | P2 | 媒体单文件删除失败仍返回成功，并错记 success 指标 | `burn_after_read_service/media.rs:36, 62, 69-70`（`failed=true` 仍 `Ok(deleted)`）；`media.rs:104` 无条件 `record_media_purge("success")` | 失败被掩盖，指标失真，blob 残留无人重试 |
| B24 | P2 | `burn_events.state='sent'` 无保留期，永久驻留 | `registry.rs:422-445 purge_burn_events` 仅删 `redacted\|media_purged\|cancelled` | 从未阅读的消息记录无限增长，违反最小留存 |
| B25 | P2 | redaction 以 `job.sender`（作者）为准入主体，作者退房即永久 cancelled | `burn_after_read_service/redact.rs:111 burn_room_still_eligible(&job.room_id, &job.sender)`；`:151 redact_as_author` | 作者退房/被踢导致收件人副本永不清理，与「收件人到期即删」语义冲突 |
| B26 | P2 | 批大小、阈值、最大重试仍为硬编码常量 | `sweep.rs` 批量常量；`consume.rs` 的 `BURN_SCHEDULE_MAX_ATTEMPTS` | 无法按部署调优，灰度期无法降载 |
| B27 | P2 | 服务层注释与实现矛盾 | `consume.rs:61-65` 称「server must not redact」，实际 `redact.rs:151` 执行真实 redaction | 误导后续维护者按错误前提改动 |
| B28 | P2 | 回执调度重试耗尽只写 error 日志，无指标 | `consume.rs:237-259`；`synapse-common/src/burn_metrics.rs` 无对应计数 | 生产环境无法告警「回执丢失导致永不焚毁」 |

### 4. SDK 仍存问题

| ID | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| S5 | P1 | pin 产物不可复现：tarball 缺 SDK HEAD 的新文件 | `vendor/matrix-js-sdk.tgz` 解包后 `package/lib/burn-after-read/` 无 `burn-pending` / `burn-ttl`；SDK HEAD 存在 `src/burn-after-read/{burn-pending,burn-ttl}.ts` | 前端拿到的 SDK 与源码不一致，无法依赖新能力 |
| S6 | P1 | 三处 commit 口径不一致且三仓 HEAD 已前移 | `meta/sdk-pin.json`：`sdk_commit=b9a460e9b`、`synapse_rust_commit=bef540be`；契约生成物 `burn-after-read.json` 另记 `1f57bfc`；实际 SDK `5b3da23dc`、后端 `b1df6c6d7`、Tjg `e8d2e0c68` | 无法判定「哪个 commit 对应哪份契约」，审计与回归不可追溯 |
| S7 | P2 | 契约文档未随包发布 | `node_modules/matrix-js-sdk/package.json` 的 `files` 白名单不含 `docs`；解包后 `package/docs/` 计数为 0 | 下游只能看源码仓库，与「契约权威路径」机制脱节 |
| S8 | P2 | 生成 DTO 与手写接口字段漂移 | tarball `__generated__/dto.d.ts` 的 `MarkBurnReadResponse` 仅 `will_delete_at`；手写 `index.d.ts` 的 `IMarkBurnReadResponse` 含 `delete_ts` | 类型来源两份，`pnpm check:sdk-types` 无法约束生成物 |
| S9 | P2 | 发布包混入测试产物 | tarball 含 245 个 `*.acceptance.spec.js` | 包体膨胀，且测试代码进入下游依赖 |
| S10 | P2 | 契约生成物时间戳陈旧且存在双日期源 | `burn-after-read.json` 的 `generated_at` 为 2026-05-02 | 无法判断契约新鲜度，与 `last_reviewed: 2026-12-03` 冲突 |

### 5. 前端仍存问题

| ID | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| F7 | P0 | 倒计时到点绕过持久化清理 | `BurnMessage.vue:197 markBurnPurged` + `:208 chatStore.deleteMsg`；`BurnScheduler.ts:63 getDueBurns`、`:80 entry.state !== 'pending' \|\| entry.deleteAt <= 0` 跳过；`burnLedger.ts:127-130 getDueBurns` 仅取 `pending` | 本地先置 `purged` 后调度器不再选中，`BurnPurgeService` 不执行，SQLite/搜索/媒体/通知残留且无补偿 |
| F8 | P1 | `track` 失败无补偿，成功也不回写本地 `deleteAt` | `MatrixBurnAfterReadService.ts:211-214` catch 后仅 warn；`MatrixMessageService.ts:171-175` `void trackBurn`；发送后 `upsertBurnEntry` 写 `deleteAt: 0` | 发送方账本长期无死亡时刻，到期清理不触发 |
| F9 | P1 | 冷启动不 arm 定时器、连接成功后不 rescan | `App.vue:483-487` 直接 `start()`；`BurnScheduler` 在无 `userId` 时 drain 后直接 return | 进程重启后已到期条目要等到下一次事件才被处理 |
| F10 | P1 | 收到 `BURN_MESSAGE_READ` 后未触发调度器重算 | `useWsEventHandler.ts:326` 仅写账本，未调用 `burnScheduler.rescan()` | 发送方看到回执后本地倒计时不启动 |
| F11 | P1 | 清理面缺口 | `BurnPurgeService.ts:98-99` `removeNotifications: () => {}` 空实现（注释「Task 14 接入」）；`:87 chatStore.deleteMsg` 只删当前会话 map；预览/未读/置顶/表情/线程摘要均未覆盖 | 存在残留引用与可检索痕迹 |
| F12 | P1 | 收到 redaction 但本地无账本时不落持久层 | `useWsEventHandler.ts:311-320`：有账本走 `purgeIfBurnTarget`，无账本仅 `markEventBurned + deleteMsg` | 多端/重装场景下 SQLite 与搜索索引残留 |
| F13 | P2 | 准入判定存在双份实现 | `useRoomPrivacy.ts:106 isDirectMessageRoom`、`:110 matrixFriendService.isFriend`；SDK 已提供 `isFriendDmRoom` | 判定漂移风险，违反「单一事实源」 |
| F14 | P2 | 账本注释字段过期 | `burnLedger.ts:13` 仍写 `will_delete_at` | 误导维护者，与 `delete_ts` 权威字段冲突 |
| F15 | P2 | 离线队列只查顶层 `burnAfterRead` | `OfflineQueueService.ts:369` 仅过滤 `op.payload.burnAfterRead` | 嵌套 payload 的焚毁消息可能被排队重放 |
| F16 | P2 | 测试以源码字符串断言为主 | burn 相关前端测试未覆盖调度器与持久层联动 | F7/F9/F10 这类回归无法被现有用例捕获 |
| F17 | P2 | 前端注释与后端实现矛盾 | `BurnMessage.vue:190` 称「服务端不会 redact 共享事件」，实际 `redact.rs:151` 会 | 与 B27 同源，需前后端同步纠正 |

### 6. 建议修复顺序

1. **F7**（P0）：改为「到期不先置 `purged`，由 `BurnPurgeService` 成功后统一置 `purged`」，并补持久层联动测试（F16）。
2. **F9 / F10 / F11 / F12**（P1）：冷启动 arm、连接后 `rescan`、回执触发 `rescan`、补齐通知/预览/未读等清理面、redaction 无账本兜底落库。
3. **F8 + B20**（P1）：track 成功后回写 `deleteAt`、失败入补偿队列；后端补好友证明撤销与 `certified_at` 过期校验。
4. **S5 / S6 / S7**（P1/P2）：先对齐三仓 HEAD，再重打包 tarball 并刷新 pin 与契约生成物。
5. **B21-B28 + F13-F17**（P2）：重试退避、保留 TTL、媒体失败指标、清理准入主体、可观测性、注释与测试补强。

### 6.1 修复进展（2026-12-04）

| ID | 状态 | 改动要点 | 关键文件 |
| :--- | :--- | :--- | :--- |
| F7 | 已修复 | 倒计时到点不再先 `markBurnPurged` + 只删内存，改为调用 `purgeLocalDeadline` 走完整清理管线（内存 → SQLite → 搜索 → 媒体 → 账本），`purged` 由管线末尾统一写入 | `src/components/burn/BurnMessage.vue`、`src/services/matrix/messaging/BurnPurgeService.ts` |
| F9 | 已修复 | 冷启动恢复会话后 `finally(() => burnScheduler.rescan())`，无需等待下一次事件 | `src/App.vue` |
| F10 | 已修复 | `BURN_MESSAGE_READ` 写账本后立即 `burnScheduler.rescan()`，发送方倒计时即时启动 | `src/composables/app/useWsEventHandler.ts` |
| F12 | 已修复 | 收到 redaction 且本地无账本时，解析 `roomId` 后调用 `purgeLocalDeadline`（账本缺失时合成条目走同一管线），仅缺 userId/roomId 时退化为内存删除 | `src/composables/app/useWsEventHandler.ts`、`BurnPurgeService.ts` |
| F11 | 部分修复 | 内存删除改为逐条携带 `roomId`（跨房间可删）；删除空实现的通知端口，通知由既有 `BURN_PURGED` 广播承接；新增逐房间 `UPDATE_SESSION_LAST_MSG` 刷新会话预览。未读数、置顶、表情回应、线程摘要仍依赖服务端 redact 后 SDK sync 重算，本地自行重算会违反 R1 | `BurnPurgeService.ts`、`src/stores/domains/chat/chat/{message.ts,messageInsertMutations.ts}`、`useWsEventHandler.ts` |
| F17 | 已修复 | 删除 `BurnMessage.vue` 中「服务端不会 redact 共享事件」的错误注释，改为描述统一清理管线 | `src/components/burn/BurnMessage.vue` |
| F8 | 已修复 | 发送后账本新增 `trackState` 补偿队列；`registerBurnTrack` 失败保留 pending，调度器每轮先 `flushBurnTrackRetries` 再取到期集合，成功后用 `pendingBurnReads` 回写 `deleteAt`；超过 5 次标记 failed | `src/services/matrix/messaging/burnTrackRetry.ts`、`BurnScheduler.ts`、`MatrixMessageService.ts`、`src/utils/burnLedger.ts` |
| F13 | 已修复 | `useRoomPrivacy` 的好友 DM 判定收敛到 SDK `FriendListManager.isFriendDmRoom`，移除前端「DM + isFriend」组合实现；失败沿用上次结果，不回退第二套判定 | `src/composables/secretChat/useRoomPrivacy.ts`、`MatrixFriendService.ts` |
| F14 | 已修复 | 账本注释 `will_delete_at` 更正为收件方 `markBurnRead` 返回的 `delete_ts` | `src/utils/burnLedger.ts` |
| F15 | 已修复 | 离线队列恢复时递归检查 payload 各层的 `burnAfterRead` / `m.burn_after_read`，剔除焚毁消息 | `src/services/offline/OfflineQueueService.ts` |
| F16 | 已修复 | 新增 `burnTrackRetry.test.ts` 覆盖登记成功/失败/重试耗尽；`BurnScheduler.test.ts` 增加「补偿先于清理」与「调度器 × `BurnPurgeService` 落账本 purged」联动用例；更新过期的源码字符串断言 | 对应 `__tests__` |

验证证据：

- `pnpm vue-tsc --noEmit`：0 错误。
- `pnpm test:run`：1144 个测试文件 / 12729 个用例全部通过。
- 新增/加强用例：`BurnPurgeService.test.ts`（跨房间删除携带各自 `roomId`、逐房间预览刷新）、`burnIntegration.test.ts`（F9 `recoverColdStartSession().finally(rescan)`、F10 回执后 `rescan`、F12 无账本走 `purgeLocalDeadline`）、`burnTrackRetry.test.ts`（F8 登记成功回写 `deleteAt`/失败保留 pending/重试耗尽）、`BurnScheduler.test.ts`（F8 补偿先于清理、F16 调度器 × `BurnPurgeService` 落账本 `purged`）、`OfflineQueueService.test.ts`（F15 content 内层 `m.burn_after_read` 剔除）、`burnLedger.test.ts`（F8/F14 track 补偿状态与注释字段）、`message.test.ts`（跨房间删除不切换当前会话）。
- `pnpm check`、`check:ratchet`、`check:sdk-boundary`、`quality:no-raw-fetch`、`check:doc-coverage`、`check:doc-paths` 全部通过。

### 7. 本轮验收命令与环境偏差

```bash
# 后端（synapse-rust）
cargo test -p synapse-services --lib --features "test-utils core-private-chat" burn
TEST_SCHEMA_LEAK_GUARD=warn cargo test --test integration --features "test-utils privacy-ext voice-extended voip-tracking beacons server-notifications" burn_

# SDK（matrix-js-sdk）
pnpm test -- burn-after-read
pnpm check:sdk-types

# 前端（Tjg）
pnpm vue-tsc --noEmit
pnpm test:run
pnpm check
pnpm check:ratchet
pnpm check:doc-coverage
pnpm check:doc-paths
pnpm check:sdk-boundary
pnpm quality:no-raw-fetch
```

环境偏差说明：

- 单元测试 schema 泄漏守卫检出 >200 个孤儿 schema，本轮以 `TEST_SCHEMA_LEAK_GUARD=warn` 运行；`cleanup_test_schemas.sh --apply` 曾因 `out of shared memory` 中断，需在低负载环境重跑。
- T7「SDK 契约文档与重打包」仍未完成：tarball 未刷新，S5/S6/S7/S8 需在重打包后复验。

## 二次复核（2026-12-04 晚）：仍存问题

> 本节是对后端、SDK、前端的再次只读复核，结论优先于上节 §6.1 的历史记录；与旧节冲突处以本节为准。本节未运行测试命令，所有结论来自源码与产物实测（tarball 解包核对）。

### 0. 新基线

| 仓库 / 产物 | 本次基线 | 与 §0 旧基线差异 |
| :--- | :--- | :--- |
| synapse-rust | `e77e7d077` + 42 个未提交改动 | 旧基线 `b1df6c6d7`；B20–B28 的修复大多仍在未提交改动中，尚未入库 |
| matrix-js-sdk | `2ea63d418` | 旧基线 `5b3da23dc`；源码层已改善，产物未重打包 |
| Tjg | `783220d6c`（工作区干净） | 旧基线 `e8d2e0c68` |
| SDK pin / tarball | `sdk_commit=b9a460e9b`、`synapse_rust_commit=bef540be`、SHA `sha256-c29a4a2a…` | 未变；前端实际消费的 tarball 仍是旧包 |

### 1. 结论摘要

- 后端：B20–B25、B27、B28 已在工作区修复；B26 仅部分关闭；新增 B29（待焚毁列表分页与 403 语义导致客户端漏清理）、B30（服务端「失格即取消」无下发通道，与前端账本语义分叉）。
- SDK：源码层 S2/S3/S8/S10 已关闭，但**前端消费的 tarball 与 pin 未刷新**，S5/S6/S7/S9/S11/S12 全部仍存在。其中 S6 已具功能性影响：后端自 `bef540be` 起 `get_pending_burns` 支持游标分页并新增 `replay_failed_burn_redactions`，旧 SDK 无法使用。
- 前端：F7/F8/F9/F10/F13/F14/F15 已关闭；F11/F12/F17 部分关闭；F16 仍存在；新增 F18/F19（P1）与 F20（P3）。前端修复与验收结果见 §8。

### 2. 对 §6.1 的更正

| 条目 | §6.1 结论 | 本次复核 | 证据 |
| :--- | :--- | :--- | :--- |
| F16 | 已修复 | **仍存在** | `src/services/matrix/messaging/__tests__/burnIntegration.test.ts:1-58` 仍用 `readFileSync` 读源码 + `toContain` 断言实现细节，未改为行为断言 |
| F17 | 已修复 | **部分关闭** | `src/composables/useBurnAfterRead.ts:205` 注释仍称「sweep 只标记 processed，不广播事件」，与后端实际以作者身份 redact 并广播 `m.room.redaction` 矛盾 |

> 上述两项已在 §8 处理完毕，本表保留复核当时的判断作为追溯。

### 3. 后端仍存问题（synapse-rust）

| ID | 优先级 | 状态 | 问题与证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B20 | P3 | 已关闭，留残留 | 解除好友时逐房间撤销 `dm_room_id` 证明（`synapse-services/src/friend_room_service/requests.rs:452-481`、`direct_rooms.rs:350-379`）；残留：DM 枚举失败返回空集、撤销写入失败仅 `warn` | 极端情况下旧证明最长 30 天仍可放行 |
| B21 | - | 已关闭 | 审计日志与 `is_processed` 改为 redaction 完成后落库（`sweep.rs` 的 `finalize_expired_batch`） | 无 |
| B22 | - | 已关闭 | `fail_redaction_job` 推进 `due_ts`（指数退避 + 上限），不再原地死循环 | 无 |
| B23 | P3 | 已关闭，留残留 | 媒体清理失败不再返回成功，累计失败提前返回并退避重试；残留：退避状态只在进程内存（`mod.rs` 的 `MediaRetryState`），重启丢失；永久失败无 dead-letter 且常驻内存 map | 重启后重试节奏重置；长期失败事件占用内存且无人工处置入口 |
| B24 | - | 已关闭 | `purge_burn_events` 覆盖 `sent`（30 天保留），`redacted` 仅在无媒体行时清理，并清理 `burn_event_media` | 无 |
| B25 | - | 已关闭 | `redact.rs` 以收件人（读者）为准复核 `burn_room_still_eligible`，不再因作者退房永久 cancelled | 无 |
| B26 | P2 | 部分关闭 | 批大小已配置化（`ports.rs:135-197`，来源 `experimental.burn_*`）；但 `mod.rs:53-82` 仍硬编码 `BURN_LOG_RETENTION_MS`/`BURN_EVENT_RETENTION_MS`/`BURN_REDACTION_JOB_RETENTION_MS`（均 30 天）、`BURN_PURGE_INTERVAL_SECS=3600`、`BURN_SWEEP_INTERVAL_SECS=5`、媒体重试基数/上限/指数上限；`sweep.rs` 每 tick 仅处理一批 | 保留期与扫描频率无法按部署调优；大批量到期时追赶能力受限 |
| B27 | - | 已关闭 | `consume.rs` 注释更正为「以作者身份 redaction」 | 无 |
| B28 | - | 已关闭 | `synapse-common/src/burn_metrics.rs` 新增调度失败、媒体清理、redaction、sweep 到期、job 存量、陈旧回收、dry-run 延迟等指标 | 无 |
| B29 | P2 | 新增 | `synapse-web/src/routes/burn_after_read.rs:301-367` 的 `get_pending_burns` 已游标分页（默认 200、上限 1000，`next_batch`），但兼容字段 `events` 同样被截断；服务层对失格房间直接 403 | 客户端只取首页会漏清理；房间失格后客户端无法通过该端点获知任务已取消 |
| B30 | P3 | 新增 | 服务端语义为「失格即取消」（`state=cancelled`），前端账本仍按 `deleteAt` 到期删除，且无取消事件下发 | 两端对同一任务给出不同终态，前端会保留消息直到到期 |

### 4. SDK 仍存问题（matrix-js-sdk 及其产物）

| ID | 优先级 | 状态 | 问题与证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| S2 | - | 已关闭（源码） | `src/burn-after-read/index.ts` 以 `__generated__/dto` 为唯一类型来源，含 `delete_ts` 并兼容 `will_delete_at` | 无 |
| S3 | - | 已关闭（源码） | 死接口 `sendMessage` 已删除 | 无 |
| S8 | - | 已关闭（源码） | 新增 `getPendingBurnsPage`，支持 `from` / `next_batch` | 需重打包才对前端生效 |
| S10 | - | 已关闭（源码） | `docs/api-contract/generated/index.json` 的 `generated_at` 改为后端 commit 日期，单一来源 | 无 |
| S5 | P1 | 仍存在 | 解包 `vendor/matrix-js-sdk.tgz` 实测：`lib/burn-after-read/` 只有 `index.*` 与 `__generated__/`，**缺** `burn-pending`、`burn-ttl` | 前端无法使用既有待焚毁解析与 TTL 工具，重复实现 |
| S6 | P1 | 仍存在 | pin 仍为 `sdk_commit=b9a460e9b` / `synapse_rust_commit=bef540be`；后端 burn 路由与契约已前进（`contract-version.yml` 的 backendCommit 为 `1f57bfc6`，且当前后端 HEAD 已更远） | 契约版本落后，分页与重放失败 redaction 等能力前端拿不到 |
| S7 | P2 | 仍存在 | tarball 内 `package/docs` 缺失/为空，尽管 `package.json` 的 `files` 已声明 `docs` | 消费方无 API 契约文档可查，只能读 `d.ts` |
| S9 | P2 | 仍存在 | tarball 的 `lib` 下仍有 51 个 `*.spec.js`（`files` 已加 `!src/**/*.spec.ts`，但未排除编译产物） | 包体膨胀，且测试代码进入发布产物 |
| S11 | P1 | 仍存在 | 解包后的 `lib/burn-after-read/index.d.ts` 中 `getPendingBurns(roomId, version?)` **无** `getPendingBurnsPage` / `next_batch` | 前端只能取首页，结合 B29 造成漏清理（见 F19） |
| S12 | P3 | 仍存在 | 包内无 `git-revision.txt`（`files` 已声明但未生成） | 线上问题无法定位到具体 SDK commit |

### 5. 前端仍存问题（Tjg）

| ID | 优先级 | 状态 | 问题与证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| F7 | - | 已关闭 | `BurnMessage.vue` 倒计时改调 `purgeLocalDeadline`，`purged` 由管线统一写入 | 无 |
| F8 | - | 已关闭 | `burnTrackRetry.ts` 补偿队列 + `pendingBurnReads` 回写 `deleteAt` + 5 次上限；`BurnScheduler` 每轮先 flush | 无 |
| F9 | - | 已关闭 | `App.vue` 冷启动在 `finally` 中 `rescan` | 无 |
| F10 | - | 已关闭 | `useWsEventHandler` 收到 `BURN_MESSAGE_READ` 后 `rescan` | 无 |
| F13 | - | 已关闭 | `useRoomPrivacy` 收敛到 SDK `isFriendDmRoom` | 无 |
| F14 | - | 已关闭 | `burnLedger` 注释改为 `delete_ts` | 无 |
| F15 | - | 已关闭 | `OfflineQueueService` 递归检查嵌套 `burnAfterRead` / `m.burn_after_read` | 无 |
| F11 | P2 | 部分关闭 | 已按房间携带 `roomId` 删除、逐房间刷新会话预览、以 `BURN_PURGED` 广播替代空端口；`usePinnedMessage.ts:155-162` 监听广播剔除焚毁置顶；残留：未读数（`newMsgCount` / 房间角标不回退）、线程摘要未清理 | 焚毁后未读计数偏大；线程摘要可能残留引用。按 R1 交由服务端 redact 后 sync 重算，不自建平行实现 |
| F12 | P2 | 已关闭 | `BurnMessage.vue` 新增 `mediaUrls` prop，父组件用 `collectMediaUrls(message.body)` 解析后传入；`purgeLocalDeadline` 账本缺失时把 `mediaUrls` 合成进账本条目 | 无 |
| F16 | P2 | 已关闭 | 删除 `burnIntegration.test.ts`（纯源码字符串断言）；行为由 `BurnScheduler.test.ts`、`burnTrackRetry.test.ts`、`BurnPurgeService.test.ts` 覆盖 | 无 |
| F17 | P3 | 已关闭 | `useBurnAfterRead.ts` 注释改为「服务端 sweep 到期以原作者身份 redact 并广播 `m.room.redaction`，但事件不携带阅读时刻」 | 无 |
| F18 | P1 | 已关闭 | `BurnPurgeService.purge` 改为返回 `boolean`，任一步失败不写 `purged`，改为 `markBurnPurgeAttempt` 累计 `purgeAttempts`；`BurnScheduler.arm` 按 `min(1000 * 2^attempts, 60s)` 退避重试 | 无 |
| F19 | P1 | 已关闭（后端 B29） | 后端 `get_pending_burns` 旧兼容路径已返回完整 `events`，前端只取首页不再漏清理；待 SDK 重打包后再切 `getPendingBurnsPage`（S11） | 无当前影响；SDK 分页能力仍待消费 |
| F20 | P3 | 已关闭 | `BURN_PURGED` 载荷改为 `{ eventIds, roomIds: string[] }`；`usePushReceiver` 只用 `eventIds`，兼容 | 无 |

### 6. 建议修复顺序

1. **P1 契约对齐**：在 SDK 源仓库重新生成契约产物并重打包（S5/S6/S7/S9/S11/S12），更新 `meta/sdk-pin.json` 与 tarball，随后前端切换 `getPendingBurnsPage` 修 F19。→ 前端侧不再阻塞：后端 B29 兼容路径已返回完整 `events`，F19 关闭；SDK 重打包仍待办。
2. **P1 清理可靠性**：F18 改为「失败不落 purged + 重试/补偿」，并补 tombstone 或明确依赖服务端 redaction 的幂等删除；核对 `DELETE_MESSAGES` 与 sync 复活的交互。→ 已按「失败不落 purged + 指数退避重试」实现，F18 关闭。
3. **P2 一致性**：B29（`events` 兼容字段截断 + 失格 403 语义）、B30（取消下发或前端接受 cancelled 终态）、F11（置顶/未读/线程摘要）、F12（无账本媒体）、F17（注释）、F16（测试改为行为断言）。→ 后端 B29/B30 已关闭；前端 F12/F16/F17 关闭，F11 置顶已关闭，未读数与线程摘要保留。
4. **P3 可运维性**：B26（保留期与间隔配置化、sweep 追赶）、B23（退避持久化与 dead-letter）、B20 残留、S12、F20。→ 后端 B26/B23/B20 已关闭或仅留 P3 残留；F20 已关闭；S12 待 SDK 重打包。

### 7. 本轮验收命令

后端与 SDK 命令本轮仍未执行（本次仅改前端）；前端命令已执行，结果见 §8。

```bash
# 后端
cargo test -p synapse-services --lib --features "test-utils core-private-chat" burn
TEST_SCHEMA_LEAK_GUARD=warn cargo test --test integration --features "test-utils privacy-ext voice-extended voip-tracking beacons server-notifications" burn_

# SDK
pnpm test -- burn-after-read
pnpm check:sdk-types
node scripts/pack-sdk-tarball.mjs --apply   # 在 Tjg 仓库执行，核对 pin 与 tarball

# 前端
pnpm vue-tsc --noEmit
pnpm test:run
pnpm check
pnpm check:ratchet
pnpm check:doc-coverage
pnpm check:doc-paths
pnpm check:sdk-boundary
pnpm quality:no-raw-fetch
```

### 8. 前端修复执行记录（2026-12-04）

本轮只改前端，未重打包 SDK、未改后端。

| 条目 | 处理 | 改动位置 |
| :--- | :--- | :--- |
| F11（置顶） | 监听 `BURN_PURGED`，从置顶横幅中剔除焚毁事件；未读数与线程摘要保留，交服务端 redact 后 sync 重算 | `src/composables/room/usePinnedMessage.ts` |
| F12 | `BurnMessage` 新增 `mediaUrls`，父组件用 `collectMediaUrls` 解析消息体后传入；`purgeLocalDeadline` 在账本缺失时把媒体 URL 合成进条目 | `BurnMessage.vue`、`renderMessage/index.vue`、`BurnPurgeService.ts`、`utils/burnMedia.ts` |
| F16 | 删除 `burnIntegration.test.ts`；行为覆盖由 `BurnScheduler.test.ts`、`burnTrackRetry.test.ts`、`BurnPurgeService.test.ts` 承担 | `src/services/matrix/messaging/__tests__/` |
| F17 | 注释更正为「sweep 以原作者身份 redact 并广播，但事件不携带阅读时刻」 | `src/composables/useBurnAfterRead.ts` |
| F18 | `purge` 返回 `boolean`；失败不写 `purged`，累计 `purgeAttempts`；`BurnScheduler` 按 `min(1000 * 2^attempts, 60s)` 退避重试 | `BurnPurgeService.ts`、`BurnScheduler.ts`、`utils/burnLedger.ts` |
| F19 | 判定为后端 B29 兼容路径已关闭，前端不改 | 无 |
| F20 | `BURN_PURGED` 载荷改为 `{ eventIds, roomIds }` | `BurnPurgeService.ts` |

验收结果：

- `pnpm vue-tsc --noEmit`：0 错误（修复 `Result.isErr()` 判断后复跑通过）。
- `pnpm test:run`：1143 个测试文件全部通过。删除 `burnIntegration.test.ts` 后同步更新了 `docs/Tjg-SDK-集成架构与能力图谱-2026-10-08.md` 的 `matrix_service_tests=282`。
- burn 定向用例：3 文件 25 用例通过，含新增「清理失败保留 pending 并按次数退避」用例。
- `pnpm check`、`pnpm check:ratchet`、`pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch` 全部通过。

保留残留：F11 未读数与线程摘要；S5–S12 需 SDK 重打包后消费。

## 三次复核（2026-12-04）：后端 / SDK / 前端仍存问题

本轮按要求重新审查后端代码（只读），并核对 SDK 产物与前端当前状态。只列**仍存在**的问题，已关闭项不再重复。

### 基线

| 对象 | 基线 |
| :--- | :--- |
| 后端 `synapse-rust` | `051814267`（`785a2b346` 取消终态补齐登记行；`051814267` 拆分 room events/state、收敛 MSC4140 调度参数） |
| SDK 源码 `matrix-js-sdk` | `224afe850`，含 `732e1faaa` 同步后端 `051814267` 契约镜像；分页 API 见 `src/burn-after-read/index.ts:389` |
| SDK 产物 | tarball 已重打包至 `224afe850`；`meta/sdk-pin.json` 记 `synapse_rust_commit=051814267`、`pinned_at=2026-12-04T09:11:03Z`；`pnpm verify:sdk-pin` 与 `pnpm check:sdk-lib` 均通过 |
| 前端 `Tjg` | `d8e22c54f`（含 `0eadcee75` 二次复核修复） |

说明：代码结论为静态复核；提交前已补跑 `pnpm verify:sdk-pin`、`pnpm check:sdk-lib`、`pnpm vue-tsc --noEmit`、`pnpm test:run`（除下述文档新鲜度差异外全绿，修正后单测复跑通过）、`pnpm check:doc-paths`、`pnpm check:doc-coverage`、`pnpm check`、`pnpm check:ratchet`、`pnpm check:sdk-boundary`、`pnpm quality:no-raw-fetch`。后端 `cargo test` 未运行。

### 结论摘要

- 后端：B20–B30 全部关闭，无 P0/P1；新增 5 项 P2/P3（B31–B35）。
- SDK：源码与产物均已对齐（tarball `224afe850`、契约 `051814267`），S5/S6/S7/S9/S11 已关闭；仍存 S12（包内无 `git-revision.txt`）与 S13（前端尚未切到分页 API）。
- 前端：F12/F16/F17/F18/F20 与 F11 置顶已关闭；新增 F21（待焚毁列表混入已处理行）与 F22（仍用旧分页签名）。

### 1. 后端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B31 | P2 | 瞬时事件库读取失败被当作「作者缺失」，行直接转 dead-letter，且死信不再参与扫描、无重放接口 | `burn_after_read_service/sweep.rs:200-206` 的 `Err(e) => None`；`sweep.rs:80` 把 `None` 加入 `dead_letter_ids`；`sweep.rs:213` 注释却称「只有作者缺失才走 dead-letter」；`synapse-storage/src/burn_after_read/pending.rs:200` 扫描条件含 `is_dead_letter = FALSE`；`pending.rs:277` 只有 `mark_dead_letter`，无重放路由 | 一次瞬时 DB 抖动即永久漏焚毁，只能人工改库 |
| B32 | P3 | `/burn/stats` 的 `total_pending` 把 dead-letter 行计入「待焚毁」 | `synapse-storage/src/burn_after_read/settings.rs:92` 仅过滤 `is_processed = FALSE` | 计数永不下降，误导用户与运营 |
| B33 | P3 | 媒体清理失败的重试状态只在进程内存，无最大次数、无 dead-letter | `burn_after_read_service/mod.rs:237` 的 `media_retry: Mutex<HashMap<...>>`；`media.rs` 只做指数退避不做放弃阈值 | 重启丢失退避；永久失败对象无限重试且无告警 |
| B34 | P3 | 禁用焚毁时撤销好友证明为 best-effort，失败仅告警 | `friend_room_service/direct_rooms.rs:370-378`、`friend_room_service/requests.rs:477` | 依赖证明有效期与好友表兜底，短暂窗口内仍可能按旧证明放行 |
| B35 | P3 | 取消已处理（已焚毁/已取消）行静默成功 | `synapse-storage/src/burn_after_read/pending.rs:38-53` 更新 0 行仍返回 `Ok(())` | 客户端误判取消成功，与 F21 叠加 |

### 2. SDK 仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| S12 | P3 | 包内无 `git-revision.txt` | 解包 `vendor/matrix-js-sdk.tgz` 后无该文件 | 线上问题无法从包内直接定位到 SDK commit |
| S13 | P2 | 前端尚未消费新产物能力 | 产物已含 `getPendingBurnsPage`（`lib/burn-after-read/index.d.ts:164`）与 `burn-pending`/`burn-ttl`；`MatrixBurnAfterReadService.ts:156` 仍调用旧签名（F22） | 分页能力闲置，后端收紧兼容路径后回归 F19 漏清理 |

已关闭项（重打包后复验）：S5（`burn-pending`/`burn-ttl` 已在包内）、S6（pin 与 tarball、契约均对齐 `224afe850` / `051814267`）、S7（`package/docs/` 已随包发布 167 个文件）、S9（`*.spec.js` 计数为 0）、S11（`getPendingBurnsPage` 已可用）。

### 3. 前端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| F11 残留 | P2 | 焚毁后未读数与线程摘要不回退（置顶已修） | `src/composables/room/usePinnedMessage.ts:153-162` 已剔除置顶；`newMsgCount` 与线程摘要无对应处理 | 未读角标偏大，线程摘要可能残留悬空引用 |
| F21 | P2 | 待焚毁列表把已焚毁/已取消/dead-letter 行当作「待焚毁」展示，并提供无效的取消按钮 | `MatrixBurnAfterReadService.ts:152-167` 只映射 `eventId/createdAt/deleteAt`，丢弃 `is_processed` 与 `state`；`PendingBurnMessages.vue:54` 直接渲染、`:61-63` 可取消；`RoomBurnSettings.vue:84-85` 计数同源；后端 processed 行保留 7 天（`burn_after_read_service/mod.rs:51`） | 最长 7 天展示幽灵条目；取消显示成功但服务端无效果（B35） |
| F22 | P2 | 仍调用旧签名，未使用分页 | `MatrixBurnAfterReadService.ts:156` 的 `manager.getPendingBurns(roomId)`；产物已提供 `getPendingBurnsPage`（S11 关闭） | 后端一旦收紧 B29 兼容路径即回归 F19 漏清理 |

### 4. 修复顺序建议

1. **P1**：SDK 重打包已完成（S5/S6/S7/S9/S11 关闭）；剩余前端改用 `getPendingBurnsPage` 循环拉全量（F22/S13），并补一条分页契约测试。
2. **P2**：B31 区分「瞬时读取失败」与「作者缺失」，并为 dead-letter 提供重放接口；F21 按 `is_processed`/`state` 过滤列表与计数、隐藏取消按钮；F11 未读数与线程摘要。
3. **P3**：B32 统计排除死信、B33 媒体重试上限与死信、B34 撤证失败补偿、B35 取消已处理行返回 409、S12 包内补 `git-revision.txt`。

---

## 四次复核（2026-12-04 晚）：B31–B35 关闭后仍存问题

本轮按新基线重新审查后端与 SDK，并复核前端当前状态。后端 B31–B35 已由 5 个提交修复：`58ebb86f4`（B31）、`9cb9a34b9`（B32）、`cf5026971`（B33）、`7c00185ac`（B34）、`01366846f`（B35）；其中 B31/B33/B35 附带测试，B32/B34 无测试。SDK 已重钉到 `bf1aeca41`，S5/S6/S7/S9/S11 保持关闭。

### 0. 复验基线

| 项 | 基线 |
| :--- | :--- |
| 后端 | `01366846f`（工作区干净） |
| SDK 源码 | HEAD `bd232bc9e`；pin/tarball `bf1aeca41`；契约镜像 `051814267` |
| 前端 | HEAD `1b5421bc7`；`meta/sdk-pin.json` 指向 `bf1aeca41` |

验证说明：`pnpm check:sdk-lib` 通过；`pnpm verify:sdk-pin` 通过但 commit 新鲜度/契约镜像检查因未设 `TJG_SDK_DIR` 输出 SKIP；解包核对 tarball：`burn-pending`/`burn-ttl` 存在、`*.spec.js` 为 0、`package/docs/` 为 167、仍无 `git-revision.txt`。后端未运行 `cargo test`，以下为静态复核。

### 1. 后端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B36 | P2 | dead-letter 与媒体死信缺少运维可观测/重放出口 | `total_pending` 排除死信（`synapse-storage/src/burn_after_read/settings.rs:88-95`）；到期扫描排除死信（`pending.rs:203`）；仅 warn 日志（`sweep.rs:206`）；`media_purge_failed` 只在 `registry.rs:455-468` 保留到清理；全仓无死信列表/重放 HTTP 路由（对照 redaction 失败有 `requeue_failed_redaction_jobs`，`redact.rs:358`） | 作者确实缺失时服务端永不 redact，客户端只能本地到期隐藏；换设备/重装后消息仍可见，且运维无法发现或补偿 |
| B37 | P2 | 准入复核/取消终态写入失败不计重试退避 | `sweep.rs:135-165` 三个失败分支（补登记失败、写 `cancelled` 失败、准入复核失败）均 `warn` + `continue`，未调用 `increment_retry_count`；到期扫描按 `next_retry_ts <= now` 过滤（`pending.rs:204`） | 状态库持续异常时同一批行每轮 sweep 重复扫描并刷日志，与 B31/批次失败已有的指数退避不一致 |
| B38 | P3 | B32、B34 修复无回归测试 | `git show --stat 9cb9a34b9` 仅改 `settings.rs`；`7c00185ac` 仅改 `requests.rs`；B31/B33/B35 均有 `tests/` 改动 | 统计语义与解友失败语义后续易被无意改回 |
| B39 | P3 | `mark_dead_letter` 注释与实现不符 | `pending.rs:278-280` 仍写「retry_count 达阈值时调用」，实际只在「找不到原作者」时死信（`sweep.rs:98-104`） | 排障时误判死信触发条件 |

### 2. SDK 仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| S15 | P2 | 弃用接口 `getPendingBurns` 语义从「全量」退化为「首页 200 条」且静默截断 | 实现改为 `getPendingBurnsPage(roomId, {})`（`src/burn-after-read/index.ts:432-435`），分页固定下发 `limit=200`（`:398-405`）；后端只有 `from` 与 `limit` 都缺省时才走 legacy 全量 `events`（`synapse-web/src/routes/burn_after_read/pending.rs:52-58`） | 调用方代码不变但结果变少；前端正调用该方法（F22），超过 200 行的房间会漏清理 |
| S13 | P2 | 前端尚未消费分页能力 | 产物已提供 `getPendingBurnsPage`，`MatrixBurnAfterReadService.ts:156` 仍用旧签名 | 分页能力闲置，与 F22 同一根因 |
| S14 | P2 | `verify:sdk-pin` 在未设 `TJG_SDK_DIR` 时跳过提交新鲜度与契约镜像校验，退出码仍为 0 | 本轮执行输出 `SKIP`；脚本未把「无法校验」判为失败 | CI/本地门禁可能长期绿灯但从未真正核对 SDK commit 与后端契约 |
| S12 | P3 | 包内无 `git-revision.txt` | 解包 `vendor/matrix-js-sdk.tgz` 无该文件 | 线上问题无法从依赖包直接定位 SDK commit；结合 S14 后溯源能力进一步减弱 |

### 3. 前端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| F22 | P1 | 仍用旧接口且未翻页，超过 200 条后静默漏清理 | `MatrixBurnAfterReadService.ts:152-167` 调用 `manager.getPendingBurns`；该接口现仅取首页（S15）；`RoomBurnSettings.vue:84-85` 用同一结果计数 | 忙房间中超出首页的已焚消息本地残留，与焚毁隐私预期冲突；计数偏小 |
| F21 | P2 | 待焚毁列表混入已焚毁/已取消/死信行，取消失败无提示 | 服务层丢弃 `is_processed`/`is_dead_letter`/`state`（`MatrixBurnAfterReadService.ts:152-167`）；列表直接渲染（`PendingBurnMessages.vue:54`）；取消失败仅不发请求回显（`:60-65`）；B35 后取消已处理行返回 404，服务层返回 false，UI 无任何提示 | 幽灵条目最长保留 7 天；用户以为取消成功但实际未生效 |
| F11 残留 | P2 | 焚毁后未读数与线程摘要不回退（置顶已修） | `BurnPurgeService.ts:92` 只广播 `BURN_PURGED`；仅 `usePinnedMessage.ts:155` 与 `usePushReceiver.ts:49` 订阅，`badge.ts` 与房间摘要无对应处理 | 未读角标偏大，线程摘要可能残留悬空引用 |

### 4. 修复顺序建议

1. **P1**：F22 改为 `getPendingBurnsPage` 循环拉全量并统一计数来源，补一条分页契约测试。
2. **P2**：B36 补死信/媒体死信的管理端列表与重放（与 redaction replay 对齐）、B37 失败分支写入重试退避；F21 按 `is_processed`/`is_dead_letter`/`state` 过滤并提示取消失败；F11 未读数与线程摘要；S14 让无法校验时直接失败；S15/S13 随 F22 一并关闭。
3. **P3**：B38 补 B32/B34 回归测试、B39 修正注释、S12 包内补 `git-revision.txt`。

---

## 五次复核（2026-12-04 深夜）：上轮问题关闭情况与本轮仍存问题

> 复核基线：后端 `e1555393f`、SDK 源码 `c17c86050`、SDK pin/tarball `bf1aeca41`（`pinned_at` 2026-12-04T09:41Z）、前端 `45d492802`。本轮为静态复核，未运行 `cargo test`，未重打包 SDK；旧节结论与本表冲突时以本节为准。

### 1. 已关闭

| 编号 | 关闭依据 |
| :--- | :--- |
| B36 | `e1555393f` 新增 `/_synapse/admin/v1/burn/pending/{dead-letters,replay}` 与 `media/{dead-letters,replay}` 四个端点（`synapse-web/src/routes/burn_after_read.rs:427-497`），存储层 `dead_letter.rs:16-55` 提供 list/requeue |
| B37 | 三个瞬时失败分支统一走 `backoff_failed_row`（`sweep.rs:143-175`、`:272-284`），`increment_retry_count` 只推后 `next_retry_ts`、不转死信（`pending.rs:273-298`） |
| B38 | 新增 `burn_after_read_service/tests/sweep.rs`（含退避不落死信用例）与 `burn_after_read/db_tests/pending.rs:360-460`；B32 由 `tests/integration/api_friend_routes_tests.rs` 覆盖 |
| B39 | `mark_dead_letter` 注释已改为「作者确认缺失、可由管理员重放」（`pending.rs:300-305`） |
| S14 | `verify-sdk-pin.mjs:355-365`（release 分支未设 `TJG_SDK_DIR` 时 `die(1)`）、`:389-399`（设置了 worktree 但 shipped 面有变更时 `die(1)`）；非 release 未设时仅打印显式 SKIP banner |
| S15 | SDK 源码 `getPendingBurns` 已沿 `next_batch` 自动翻页并对重复游标抛错（`src/burn-after-read/index.ts:431-450`）；注意该修复尚未进入 vendored tarball，见 S16 |
| F22 | `MatrixBurnAfterReadService.ts:168-197` 改为循环 `getPendingBurnsPage` 拉全量并映射状态；`b2164eec0` 附分页测试 |
| F21 | 同一处映射 `isProcessed`/`isDeadLetter`/`state` 并计算 `cancellable`（`MatrixBurnAfterReadService.ts:195`）；`PendingBurnMessages.vue:53` 只渲染可操作行，`:61-65` 取消失败弹错误提示；`RoomBurnSettings.vue:84-86` 计数同口径 |
| F11 | `82470052e`：`BurnPurgeService.ts:99` 广播 `UPDATE_SESSION_LAST_MSG`、`:125-133` 按收件人条数结算未读；`BurnPurgeService.test.ts:50-59`、`:81-90` 覆盖 |

### 2. 后端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B40 | P2 | 死信管理接口过粗：仅 `limit`（≤1000）、无游标与房间/用户/错误原因过滤；媒体死信只回 `event_id` | `dead_letter.rs:16-29`（只 SELECT `event_id`）、`burn_after_read.rs:439-497` | 死信超过 1000 条时运维只能「盲重放前 N 条」；媒体死信无法定位到会话与对应文件 |
| B41 | P3 | 重放动作无审计留痕 | `sweep.rs:300-338` 仅 `tracing::info`；`pending.rs:325-347` 只在 `last_error` 追加 `[manual replay]`，下次失败即被覆盖 | 管理员重放不可追溯，事故复盘缺少操作记录 |
| B42 | P3 | 媒体退避表是进程内存，重启即清零且无抖动 | `media.rs:12-15`（容量上限注释）、`:43-49`（`media_retry` 内存表） | 单机重启后所有失败事件同一轮立即重试，可能形成启动期重试风暴；退避进度不跨实例共享 |

### 3. SDK 仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| S16 | P2 | vendored tarball 落后于 SDK 源码：pin 仍是 `bf1aeca41`，未包含 `c17c86050` 的全量翻页修复 | `meta/sdk-pin.json`（`sdk_commit=bf1aeca41`、`pinned_at=09:41Z`）；SDK 源码 `src/burn-after-read/index.ts:431-450` 已修；解包 `vendor/matrix-js-sdk.tgz` 后 `getPendingBurns` 仍为「只取首页」旧实现。门禁实测：`TJG_SDK_DIR=../matrix-js-sdk pnpm verify:sdk-pin` 失败并列出 `src/burn-after-read/index.ts` 等 24 个 shipped 变更 | 任何直接消费 `getPendingBurns` 的调用方继续静默截断（前端已自行翻页规避）；重钉前 SDK 修复对外不可用，`verify:sdk-pin` 在设置了 worktree 时必然红 |
| S12 | P3 | 当前 tarball 内无 `git-revision.txt` | 解包 `vendor/matrix-js-sdk.tgz` 无该文件；源码侧 stamp 脚本为 `scripts/stamp-git-revision.mjs` | 线上包无法反查构建提交；需随 S16 重打包一并关闭 |
| S17 | P3 | 全量翻页无页数/条数上限，只防重复游标 | SDK 源码 `index.ts:431-450`、前端 `MatrixBurnAfterReadService.ts:173-183` 均为 `while (from !== null)` | 后端游标异常持续返回新值时内存无界增长；前端与 SDK 重复实现同一循环，重钉后可收敛为一次调用 |

### 4. 前端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| F23 | P3 | 待焚毁列表加载失败被当成空列表 | `MatrixBurnAfterReadService.ts:198-202` 默认 `throwOnError=false` 时 `return []`；`PendingBurnMessages.vue:12-16` 据此显示「暂无」 | 网络/鉴权失败时用户误以为没有待焚毁消息，`RoomBurnSettings.vue:84-86` 计数同样归零 |
| F24 | P3 | 剩余时间不刷新 | `PendingBurnMessages.vue:96-102` 的 `formatRemaining` 仅在渲染时求值，组件无定时器 | 列表打开后倒计时冻结，直到切换房间或重新挂载才更新 |

### 5. 修复顺序建议

1. **P2**：S16 重打包并重钉 `vendor/matrix-js-sdk.tgz` 与 `meta/sdk-pin.json`（同时关闭 S12）；B40 死信列表补 `room_id`/失败原因或游标，媒体死信至少带房间与登记时间。
2. **P3**：B41 为重放写审计记录；B42 退避表落库或加启动抖动；S17 给翻页加上限并让前端复用 SDK 全量接口；F23 区分「加载失败」与「空列表」；F24 加 1s 级定时刷新剩余时间。

---

## 六次复核（2026-12-05）：后端工作区修复复核

> 复核对象：后端 HEAD `e1555393f` + 未提交工作区。首轮为静态复核（`burn_after_read_service/{media,mod,sweep}.rs`、两个测试文件、`burn_after_read.rs`、CI/TESTING 文档）；随后按第 3 节命令完成 B43/B44 修复并验证。SDK 侧未复审，S12/S16/S17 结论保持五次复核不变。

### 1. 工作区已处理项

| 编号 | 处理情况 |
| :--- | :--- |
| B40（部分） | 媒体死信新增 `room_id`/`created_at`（`sweep.rs:328-357`、`mod.rs:177-188`），路由改为返回 `dead_letters` 对象数组（`burn_after_read.rs:516-533`） |
| B41 | 三个重放端点写 `admin_audit_service` 业务审计，含 `limit`/`replayed`（`burn_after_read.rs:404-428`、`:441-449`、`:475`、`:547-555`）；审计失败仅告警（注释已说明理由） |
| B42 | 媒体退避加入按 `event_id` 的 FNV-1a 确定性抖动（`media.rs:72`、`:239-252`），重启后不再同批齐撞 |
| B36/B37 | 保持上轮关闭状态 |
| B43（已关闭） | 两条启用入口统一清零持久化计数：`ApplicationServiceManager::update` 在 `is_enabled == Some(true)` 时调用 `reset_scheduler_failure_counter`（`application_service/mod.rs:38-45`、`:219-221`），外部服务更新入口同处理（`external_service_integration.rs:451-455`）。同时 `record_failure` 改为每次以持久化值为基数，内存镜像仅在读失败时兜底（`scheduler.rs:856-868`），避免同进程内存旧值让启用后首次失败直接再次禁用 |
| B44（已关闭） | 新增进程内兜底表 `locally_disabled: Mutex<HashMap<String, (u32, Option<i64>)>>`（`scheduler.rs:332`、`:422`）：`disable_service` 写库失败时登记 `(失败数, 当时 updated_ts)`（`scheduler.rs:929-938`）；`tick` 命中条目即跳过投递，仅在 recoverer 退避就绪时重试写库（`scheduler.rs:520-541`）；若行 `updated_ts` 变化（管理员启用/修正），移除本地条目、重置退避与计数后恢复正常投递（`:525-532`） |

### 2. 后端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B45 | P3 | 调度器 126 行重构无回归测试：现有 `mod tests` 只覆盖常量与 `backlog_state` 纯函数 | `scheduler.rs:917-1328`（无用例涉及持久化计数、重启恢复、重新启用） | B43/B44 这类状态机缺陷无法在 CI 暴露 |
| B46 | P3 | 媒体死信列表响应字段由 `event_ids` 改为 `dead_letters`，属破坏性变更，工作区未同步任何契约或变更说明 | `burn_after_read.rs:516-533`；`git diff` 中无 `docs/openapi/**`、`ROUTE_CONTRACT.md` 改动 | 依赖旧字段的管理端/脚本解析为空，且无迁移提示 |
| B40（残留） | P3 | 死信列表仍只有 `limit`（≤1000），无游标、无房间/用户/失败原因过滤；pending 与 media 两个列表一致 | `dead_letter.rs:16-29`、`burn_after_read.rs:485-533` | 死信超过 1000 条时仍只能逐批盲重放，无法按会话或错误类型排查 |

### 3. 本轮修复验证（2026-12-05）

| 命令 | 结果 |
| :--- | :--- |
| `cargo check -p synapse-services --all-features` | 通过（无错误） |
| `cargo check -p synapse-web --all-features` | 通过（无错误） |
| `cargo test -p synapse-services --all-features --lib application_service::scheduler` | 11 passed / 0 failed |
| `cargo fmt -p synapse-services -- --check` | 通过（退出码 0） |

说明：默认 feature 下 `cargo test` 会因 `test_mocks.rs` 的 E0282/E0432/E0433 编译失败，须加 `--all-features`；该失败与本轮改动无关。

### 4. 修复顺序建议

1. **P3（B43/B44 后续）**：补 DB 集成用例覆盖「重启后从持久化计数恢复」「管理员启用后首次失败不再立即禁用」「禁用写库失败进入本地兜底并在 `updated_ts` 变化后释放」（与 B45 合并推进）。
2. **P3（其余）**：媒体死信响应变更补契约说明或保留 `event_ids` 兼容字段（B46）；死信列表补游标与 `room_id` 过滤（B40 残留）。

---

## 七次复核（2026-12-05）：后端 / SDK 仍存问题

> 复核对象：后端 HEAD `5ac8ba911`（工作区另有未提交改动）；SDK 安装产物 `vendor/matrix-js-sdk.tgz`（pin `bf1aeca41`），SDK 源码 HEAD `c17c8605`。本轮为静态复核：未运行后端集成测试、未执行 SDK 重打包；引用运行结果的结论已在第 5 节注明来源。

### 1. 上轮问题关闭情况

| 编号 | 状态 | 依据 |
| :--- | :--- | :--- |
| B45 | 部分关闭 | 已补 3 个调度器集成用例：重启续接 `tests/integration/room_service_tests_migrated.rs:1910-1939`、启用后首次失败 `:2044-2085`；但 B44 本地兜底分支（`scheduler.rs:919-942`）仍无任何用例 |
| B46 | 兼容性已关闭，契约同步仍缺 | `burn_after_read_admin.rs:170` 同时返回 `dead_letters` 与 `event_ids`；但 `docs/openapi/route-table.json:6801-6830`、`route-table-sdk.json:7148`、`:7168`、`ROUTE_CONTRACT.md:1087-1088` 仍未记录响应字段 |
| B40 | 残留 | 工作区两个列表已加 `room_id`（`synapse-storage/src/burn_after_read/pending.rs:222-240`、`dead_letter.rs:17-36`），但 HEAD 未包含；游标、`user_id`、失败原因过滤仍缺 |
| S13/F22 | 已关闭 | 前端改为调用分页接口自写循环（`src/services/matrix/messaging/MatrixBurnAfterReadService.ts:172-183`），tarball 已导出 `getPendingBurnsPage`（`lib/burn-after-read/index.d.ts:164`） |

### 2. 后端仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| B47 | P2（已修复） | 管理端模块未做特性门控 | 原问题：`synapse-web/src/routes/mod.rs:154` 无条件 `pub mod burn_after_read_admin;`，而处理器访问的 `extensions.burn_after_read` 受 `#[cfg(feature = "burn-after-read")]` 门控（`synapse-services/src/wiring/extensions.rs:60-62`）。修复：模块声明补同名 cfg 门控（`routes/mod.rs:155-156`），admin 路由挂载处原有门控保持不变 | 已取证：`cargo check -p synapse-web --no-default-features` 通过（exit 0）、`cargo fmt -p synapse-web -- --check` 通过、`gen_route_handlers.py --check` 通过 |
| B45（残留） | P3 | B44 进程内兜底无测试 | `scheduler.rs:919-942`；现有用例只覆盖重启续接与启用后首次失败 | 兜底路径一旦回归无门禁感知 |
| B45（门禁） | P3 | 新增用例所在测试目标只在慢速车道执行 | 目标定义 `Cargo.toml:331-334`（`required-features` 含 `test-utils` 等），挂载 `tests/integration/mod.rs:170`；PR 车道只跑 4 个模块（`.github/workflows/ci.yml:1132`），全量在慢速车道 `ci.yml:1336` | 新用例无法在 PR 阶段拦截回归 |
| B48 | P3 | 本地禁用释放用毫秒时间戳相等比较 | `scheduler.rs:521` 记录 `service.updated_ts`，`:529` 以 `service.updated_ts != row_updated_ts` 判断管理员是否改动；不等才释放，相等则 `:538-539` 重试禁用 | 管理员与原写入落在同一毫秒时被误判为“未改动”，本地禁用继续生效并再次写库禁用，覆盖管理员的启用 |
| B49 | P3 | 失败计数读改写非原子 | `scheduler.rs:866-870`：先 `load_failure_counter`、再 `+1`、再写回 | 并发 tick 或多实例可互相覆盖，计数偏低，禁用被推迟 |
| B50 | P3 | 注销应用服务时不清理本地禁用表 | `application_service/mod.rs:227-237` 的 `unregister` 未触碰 `locally_disabled`（表定义 `scheduler.rs:332`、`:422`） | 已注销条目常驻内存；同一 `as_id` 重新注册时可能被旧条目立即压制，直到行时间戳变化 |
| B40（残留） | P3 | 死信列表仍只有 `limit` | `pending.rs`、`dead_letter.rs` 的列表接口；`burn_after_read_admin.rs:124`、`:156` 只传 `limit` 与 `room_id` | 死信超限后仍只能盲重放，无法按用户或错误原因排查 |

### 3. SDK 仍存问题

| 编号 | 级别 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| S16 | P2 | 安装产物落后 SDK 源码 6 个提交 | SDK 源码 HEAD `c17c8605`（“getPendingBurns 自动翻页，打包写入 git-revision.txt”）vs pin `bf1aeca41`；`git diff --stat bf1aeca41..HEAD -- src/burn-after-read` 显示 `index.ts` +29/-5、spec +40，并新增 `scripts/stamp-git-revision.mjs`；tarball 内容与 pin 源码一致，不含该修复 | 未重钉期间前端拿不到 SDK 自带翻页与版本戳，且需自写翻页（见 S13 残留） |
| S12 | P2 | tarball 缺 `git-revision.txt` | `tar -tzf vendor/matrix-js-sdk.tgz | grep git-revision` 无输出；SDK 仓 `package.json:385` 的 `files` 已声明该文件，但 pin 版无 `prepack` 生成脚本 | 运行期无法自证 SDK 构建来源，排障只能依赖 pin 文件 |
| S17 | P2 | 自动翻页无页数/条数上限 | SDK `src/burn-after-read/index.ts:433-451` 的 `do…while (from !== null)` 仅靠 `seenCursors`（`:442`）防重复游标；前端 `MatrixBurnAfterReadService.ts:175-183` 同样只防重复游标 | 后端游标异常或数据量巨大时可无限翻页、无限占用内存 |
| S13/F22（残留） | P3 | 前端自写翻页与 SDK 新版 `getPendingBurns` 重复 | 前端 `MatrixBurnAfterReadService.ts:172-183` vs SDK 源码 `src/burn-after-read/index.ts` 同名能力 | 违反 R1；重钉后应删掉前端实现、直接调用 SDK |
| S18 | P3 | 响应字段缺失时静默按成功处理 | SDK `src/burn-after-read/index.ts:494-500` 使用 `delete_ts ?? will_delete_at`、`success ?? true`，而 DTO 声明为必填（`lib/burn-after-read/dto.d.ts:28-34`） | 旧后端缺字段时前端误判焚毁成功，本地不删除，消息残留 |
| S19 | P3 | `trackBurn` 失败仅告警，无重试或离线队列 | 前端 `MatrixBurnAfterReadService.ts:247-250` 捕获后只 `logger.warn` 并返回 `false` | E2EE 消息首次登记失败后服务端不会焚毁，用户无感知且无补救 |

### 4. 修复顺序建议

1. **P2（已完成）**：`burn_after_read_admin` 模块声明已补 `#[cfg(feature = "burn-after-read")]`（B47），`cargo check -p synapse-web --no-default-features` 已通过；CI 特性矩阵保留该命令作为回归门禁。
2. **P2（SDK 一致性）**：在 SDK 仓完成打包版本戳后重打包重钉（S16/S12），同步更新 `meta/sdk-pin.json` 与 tarball。
3. **P2（健壮性）**：SDK 与前端翻页增加最大页数/最大条数上限（S17）。
4. **P3**：B44 兜底补测试并把该测试移入 PR 车道（B45 残留/门禁）；`updated_ts` 改用单调版本或直接以行内容判定（B48）；失败计数改为单条原子 SQL 自增（B49）；注销时清理 `locally_disabled`（B50）；死信列表补游标与过滤（B40 残留）；前端改用 SDK 翻页（S13 残留）；`trackBurn` 失败进离线重试队列（S19）。

### 5. 本轮验证方式与未验证项

| 项目 | 状态 |
| :--- | :--- |
| 行号、`git diff`、tarball 内容、feature 默认值静态核对 | 已完成（本轮命令输出为准） |
| `cargo check -p synapse-web --no-default-features` | 沿用上一轮实测结论（7 个错误，核心为 `burn_after_read_admin.rs:184` 的 E0609）；本轮未重跑 |
| 后端集成测试 | 未运行 |
| SDK 重打包与 `pnpm check:sdk-types` | 未运行 |

### 6. 工作区状态提示

复核时后端工作区不干净：`synapse-storage/src/burn_after_read/{pending,dead_letter}.rs`、`sweep.rs`、`.sqlx` 查询缓存与 `docs/synapse-rust/ROUTE_HANDLERS.json` 均有未提交改动。第 1 节中 B40 的 `room_id` 属工作区改动，HEAD `5ac8ba911` 不含；提交前应确认这些改动是否属于同一变更集。

---

## 八次复核（2026-12-06）：前端修复落地

> 目标：按七次复核 P3 清单修复前端可独立解决的问题；SDK 重钉（S16/S12）不在本轮范围。

### 1. 本轮修复

| 编号 | 级别 | 原问题 | 修复 | 验证 |
| :--- | :--- | :--- | :--- | :--- |
| F23 | P3 | 加载失败被当成空列表 | `useBurnAfterRead.getPendingBurns` 透传 `throwOnError`；`PendingBurnMessages.vue` 新增 `loadFailed` 错误块与「重试」按钮，优先于空态且保留旧列表；`RoomBurnSettings.vue` 失败时显示错误文案而非 0 条，并隐藏待焚毁列表 | 新增用例：失败显示 `pending-error`、点击 `pending-retry` 重载、`room-burn-pending-error` 替代计数 |
| F24 | P3 | 剩余时间不刷新 | `PendingBurnMessages.vue` 挂载时启动 1s ticker 更新 `now`，`formatRemaining` 读取响应式时间；`onUnmounted` 清理 | 组件挂载/卸载用例通过（测试用 `enableAutoUnmount` 清理定时器） |
| S17（前端侧） | P2 | 翻页无上限 | `MatrixBurnAfterReadService.ts` 新增 `MAX_PENDING_BURN_PAGES = 50`、`MAX_PENDING_BURN_EVENTS = 10_000`，超限抛错；重复游标已有保护 | 新增用例：持续新游标时在第 50 页抛「最大页数」；重复游标抛错 |
| S19 | P3 | 文档称 `trackBurn` 失败无补偿 | 描述过时：`src/services/matrix/messaging/burnTrackRetry.ts` 已实现账本 `pending` + `flushBurnTrackRetries`，由 `BurnScheduler` 每次 drain 前调用（`MAX_TRACK_ATTEMPTS = 5`），并有 `burnTrackRetry.test.ts` | 无需新增实现 |
| S13（残留） | P3 | 前端自写翻页与 SDK 重复 | 暂不处理：当前 pin `bf1aeca41` 的产物仍无自动翻页，需先完成 S16 重钉才能删除前端循环 | 保持现状，待重钉 |
| S18 | P3 | SDK 缺字段静默成功 | SDK 源码问题，不属前端修复范围 | 待 SDK 重钉时一并处理 |

### 2. 验证命令

- `pnpm vitest run src/services/matrix/messaging/__tests__/MatrixBurnAfterReadService.test.ts src/components/room/__tests__/PendingBurnMessages.test.ts src/components/room/__tests__/RoomBurnSettings.test.ts src/composables/__tests__/useBurnAfterRead.test.ts`：4 文件 94 用例通过
- `pnpm vue-tsc --noEmit`、`pnpm check`：通过（见本轮命令输出）

---

## 九次复核（2026-12-06）：SDK 重钉与前端收敛

> 执行范围：八次复核遗留的 SDK 一致性项；后端遗留项（B45/B48/B49/B50/B40）与 SDK 源码侧翻页上限不在本轮。

### 1. 本轮完成

| 编号 | 状态 | 依据 |
| :--- | :--- | :--- |
| S16 | 已关闭 | 用 SDK 源码 HEAD `c17c86050` 重新构建（`clean` + `build:compile` + `build:types`），执行 `node scripts/pack-sdk-tarball.mjs --allow-commit-drift --apply` 生成 `vendor/matrix-js-sdk.tgz`；pin 更新为 `sdk_commit=c17c8605080e5acf…`、`tarball_sha256=sha256-3ec727b6…`、`sdk_lib_fingerprint=sha256-cc43a297…` |
| S12 | 已关闭 | `tar -tzf vendor/matrix-js-sdk.tgz` 含 `package/git-revision.txt`，内容为 `c17c8605080e5acfc5942e8e1a5996cc310ed9b2` |
| S13 | 已关闭（前端） | `MatrixBurnAfterReadService.getPendingBurns` 直接调用 SDK 全量接口 `manager.getPendingBurns(roomId)`，删除自写翻页循环与 `MAX_PENDING_BURN_PAGES`；重复游标由 SDK 抛错 |
| S18 | 前端已收敛 | `markBurnRead` 增加运行时校验：`success=true` 但 `delete_ts` 缺失或非正数时返回 `{ success:false, deleteAt:0 }`，不再误判焚毁成功；SDK 内 `??` 归一化仍在，彻底修复需 SDK 源码变更 |
| S17 | 部分关闭 | 前端保留 `MAX_PENDING_BURN_EVENTS = 10_000` 条目上限；SDK `getPendingBurns` 仍无页数/条数上限（`src/burn-after-read/index.ts:433-451`），需在 SDK 仓加限后再次重钉 |

### 2. 验证

- 焚毁相关 5 个测试文件：99 用例通过
- `pnpm vue-tsc --noEmit`、`pnpm check`、`pnpm check:sdk-types`：通过
- `pnpm verify:sdk-pin`：**未通过（既有问题，非本轮引入）** —— SDK 契约镜像生成于 `051814267`，后端 ledger 已推进到 `d2d46d0f4`；脚本要求先在 SDK 仓执行 `pnpm contract:sync && pnpm contract:codegen`、提交后重新打包重钉。失败点与焚毁链路无关。

### 3. 后续

1. **P2**：在 SDK 仓为 `getPendingBurns` 增加最大页数/条数上限（S17 源码侧），重新构建、提交并重钉。
2. **P3**：后端遗留项 B45（B44 兜底测试）、B48、B49、B50、B40 游标与过滤。

---

## 十次复核（2026-12-06）：契约镜像追平

> 目标：修复九次复核遗留的 `pnpm verify:sdk-pin` 失败（契约镜像滞后后端）。

### 1. 本轮完成

| 项目 | 结果 |
| :--- | :--- |
| 契约同步 | SDK 仓执行 `contract:sync` + `contract:codegen`，镜像 stamp 更新为 `d2d46d0f4`；`default` 959 / `worker` 970 / `all` 978，route-table 字面量 942（admin 189 → 193） |
| SDK 提交 | `ce1b335d5 chore(contract): 同步后端 d2d46d0f4 契约镜像`（107 个文件，含模块文档 pin 与 CONTRACT_INDEX 计数） |
| 重新重钉 | 重建 `lib` 后重打包并刷新 pin：`sdk_commit=ce1b335d5…`、`tarball_sha256=sha256-27c46a25…`、`sdk_lib_fingerprint=sha256-3e160cd5…`、`synapse_rust_commit=d2d46d0f4…` |
| pin 校验 | `TJG_SDK_DIR=<sdk> pnpm verify:sdk-pin` 通过：`ledger content identity unchanged over d2d46d0f4..d2d46d0f4 — no re-pin needed`，最终输出 `— ok` |

### 2. 验证

- 焚毁相关 5 个测试文件：99 用例通过
- `pnpm check:sdk-types`、`pnpm check:sdk-lib`：通过（已安装 lib 指纹与 pin 一致）
- `pnpm vue-tsc --noEmit`、`pnpm check`：通过

### 3. 剩余

1. **P3**：后端遗留项 B45（B44 兜底测试）、B48、B49、B50、B40 游标与过滤。

---

## 十一次复核（2026-12-06）：S17 源码侧翻页上限

> 目标：补齐 SDK 侧 `getPendingBurns` 的页数与条目上限（S17 剩余部分）。

### 1. 本轮完成

| 项目 | 结果 |
| :--- | :--- |
| SDK 修复 | SDK 提交 `ff8490eaf fix(burn-after-read): getPendingBurns 增加页数与条目上限（S17）`：自动翻页最多 50 页、最多 10 000 条，超限抛 `SdkError`，不再无界循环或静默截断 |
| SDK 测试 | `spec/unit/burn-after-read.spec.ts` 新增 2 个用例（持续新游标 50 页中止、单页 10 001 条中止），该文件 82 用例通过 |
| 重新重钉 | 重建 `lib` 后重打包并刷新 pin：`sdk_commit=ff8490eaf…`、`tarball_sha256=sha256-ad1b71e6…`、`sdk_lib_fingerprint=sha256-41f1a0f9…`、`synapse_rust_commit=d2d46d0f4…` |
| pin 校验 | `TJG_SDK_DIR=<sdk> pnpm verify:sdk-pin` 通过（`— ok`） |

### 2. 验证

- 焚毁相关 5 个前端测试文件：99 用例通过
- `pnpm check:sdk-lib`：已安装 lib 指纹与 pin 一致；`pnpm check:sdk-types`：通过
- `pnpm vue-tsc --noEmit`、`pnpm check`：通过

### 3. 剩余

1. **P3**：后端遗留项 B45（B44 兜底测试）、B48、B49、B50、B40 游标与过滤（已由第十二次复核关闭，见下）。

---

## 十二次复核（2026-12-06）：后端优化复查

> 范围：`synapse-rust` 工作区未提交改动（相对 HEAD `d2d46d0f4`，37 项）。结论：**B40/B45/B48/B49/B50 均已达到文档预期**；剩余为交付流程与性能层面的 P2/P3 项。

### 1. 遗留项关闭情况

| 编号 | 结论 | 证据 |
| :--- | :--- | :--- |
| B40 | 已关闭 | 普通死信支持 `limit/room_id/user_id/error/after_id`，媒体死信支持 `limit/room_id/user_id/after_created_at/after_event_id`（`synapse-web/src/routes/burn_after_read_admin.rs:84-118`、`:144-223`）；SQL 用 `strpos` 做字面量子串、`id`/`(created_at,event_id)` keyset 游标（`synapse-storage/src/burn_after_read/pending.rs:226-256`、`dead_letter.rs:20-47`）；媒体死信补 `room_id/user_id/created_at` 并保留 `event_ids` 兼容字段（`burn_after_read_admin.rs:211-223`） |
| B45 | 已关闭 | 新增 `test_appservice_scheduler_falls_back_to_in_process_disable_when_persist_fails`（`tests/integration/room_service_tests_migrated.rs:1883`），覆盖 B44 写库失败本地兜底与管理员更新后释放；PR 车道过滤表达式已包含 `test(test_appservice_scheduler_)`（`.github/workflows/ci.yml:1132`），用例可在 PR 阶段执行 |
| B48 | 已关闭 | 释放判定改为「行 `updated_ts` 早于失败写入时间才继续压制」，同毫秒相等时释放（`synapse-services/src/application_service/scheduler.rs:974-983`、调用点 `:543-559`）；边界单测覆盖早/晚/相等/无时间戳（`:1325-1332`） |
| B49 | 已关闭 | 计数改为单条 upsert 内 `+1` 并 `RETURNING`（`synapse-storage/src/application_service/repository.rs:286-304`）；`record_failure` 以返回值更新镜像（`scheduler.rs:877-893`）；并发 8 任务回归用例（`db_tests.rs:574-593`） |
| B50 | 已关闭 | 每个 tick 调 `prune_inactive_service_state`，按活跃集合清理 `locally_disabled`/失败计数/在途表（`scheduler.rs:516`、`:992-1001`）；注销或 `is_enabled=false` 的服务不再常驻 |

### 2. 仍未达到预期的点（新增）

| 编号 | 优先级 | 问题 | 证据 | 影响 |
| :--- | :--- | :--- | :--- | :--- |
| R1 | P2（交付） | 后端优化已提交 `1fe5c7a67`（B40/B45/B48/B49/B50）；其后仍有第二轮工作区改动（`migrations/INDEXES.md`、`sweep.rs`、`burn_after_read_admin.rs` 等）未提交 | `git -C ../synapse-rust status --short` | 契约门禁以已提交 HEAD 为准；第二轮改动提交后仍需再次 `contract:sync` + 重钉，否则 `verify:sdk-pin` 会失败 |
| R2 | P3 | 死信列表按 `id` 游标 + `room_id/user_id/error` 过滤，但现有 dead-letter 部分索引是 `(delete_ts, id) WHERE is_dead_letter = TRUE`，无法服务 `ORDER BY id`；只能沿主键扫描并逐行过滤 | `migrations/00000000_unified_schema_v12.sql:3840-3842`、`pending.rs:240-246` | 死信占比很低的大表上，翻页会扫描大量非死信行；建议补 `(id) WHERE is_dead_letter = TRUE AND is_processed = FALSE` 或 `(room_id, user_id, id)` 索引 |
| R3 | P3 | 媒体死信只传 `after_event_id` 而不传 `after_created_at` 时，SQL 条件被整体短路，游标静默失效 | `dead_letter.rs:35`（`$4 IS NULL` 短路） | 调用方可能拿回第一页并误以为已继续翻页；建议 handler 校验两参数成对出现，或在文档中明确 |
| R4 | P3 | 媒体死信详情批量补全时，登记行被并发清理会静默跳过，返回条数可能少于 `limit` | `sweep.rs:353-369` | 运维可能误判已到末页；建议返回 `next` 游标或在响应中带 `skipped` 计数 |

### 3. SDK 侧问题（后端遗留项关闭后的复习）

| 编号 | 优先级 | 问题 | 证据 |
| :--- | :--- | :--- | :--- |
| S18 | 已关闭 | SDK `e08eb5c1b`：`markBurnRead` 两字段全缺时返回 `success:false`、`delete_ts:0`；`cancelBurn` 仅在显式 `success:true` 时上报成功并发 `BurnCancelled`（`matrix-js-sdk/src/burn-after-read/index.ts:519-527`、`:655-662`），前端防御保留 |
| S22 | 已关闭 | SDK `e08eb5c1b`：新增 `AdminBurnManager.listDeadLetterBurns` / `listDeadLetterMedia`，支持 `roomId/userId/error` 过滤与 `id` / `(createdAt,eventId)` keyset 游标（`matrix-js-sdk/src/admin/sub-managers/admin-burn-manager.ts`） |
| S23 | P2（流程） | 契约镜像与后端 HEAD 强绑定：后端提交本次改动后必须重新 `contract:sync` + `contract:codegen` + 重打包重钉，否则 `verify:sdk-pin` 失败 | `scripts/verify-sdk-pin.mjs`（range 检查）、本次十/十一次复核 |

> 已关闭的 SDK 项：S13（前端复用 SDK 全量接口）、S16/S12（重钉与 git-revision）、S17（50 页/10 000 条上限）、S19（track 失败补偿队列）。

### 4. 建议顺序

1. 提交后端优化（含 `.sqlx` 缓存与 fixtures），先跑 `cargo sqlx prepare --check`、相关集成测试与契约门禁。
2. 后端提交后立刻做 SDK 契约同步与重钉，恢复 `verify:sdk-pin`（S23）。
3. P3 收尾：R2 死信列表索引、R3 游标参数校验、R4 跳过计数。

> S18/S22 已于 2026-12-06 修复并重钉：SDK 提交 `e08eb5c1b`；`pnpm verify:sdk-pin` 通过；SDK 相关用例 87 通过，前端焚毁链路 99 用例通过。
>
> 契约二次追平：后端提交 `1fe5c7a67` 后，SDK 执行 `contract:sync` + `contract:codegen` 并提交 `1cba1e605`，重钉后 `synapse_rust_commit=1fe5c7a67`、`sdk_commit=1cba1e605`，`TJG_SDK_DIR=<sdk> pnpm verify:sdk-pin` 通过。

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
