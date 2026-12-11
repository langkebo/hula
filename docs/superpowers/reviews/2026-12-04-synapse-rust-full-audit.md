# synapse-rust 后端全量审计报告（2026-12-11 独立重审）

> 审计对象：`synapse-rust` 后端代码库（Cargo workspace，9 个成员 crate）
> 代码基线：`HEAD = 8f781720e`（`docs(migration): 回填 STO-34b 阶段 2 等规模演练记录`）
> 审计方式：只读静态审查 + 全量门禁复跑 + 逐条 `file:line` 取证
> 结论强度：仅在本轮实测基线上成立；**不继承**任何历史版本报告的结论、编号与分级

---

## 0. 重审说明

### 0.1 取证边界

本轮为**独立重审**，不沿用同名文件的任何历史论断。具体约束：

1. **证据优先于文档。** 所有结论必须能由当前 `HEAD` 的源码行号、SQL 行号或可复跑的门禁命令直接支持；历史报告中的"已修复 / 已关闭 / 不存在"一律视为待验证的假设。
2. **只读审查。** 除复跑既有门禁脚本外，未修改被审代码；未连接生产库、未执行破坏性 SQL。分区结构结论来自基线 SQL 与只读验收脚本 `scripts/migration/verify_events_partitioning.sql`。
3. **否定结论同样需要证据。** 明确列出"核验为正确、不构成缺陷"的实现（附录 B），用于防止后续复审重复误报。
4. **口径以实测为准。** 项目规则文档（`.trae/rules/project_rules.md` §1.1）自称"~100,000 行 / ~400 源文件"，与本轮实测的 561,546 行 / 1,679 文件相差 5.6 倍，本报告一律采用**实测值**，不引用文档自述。

### 0.2 与历史版本的关系

本轮**重新分配**全部条目的编号与严重度：使用 `SEC/PRF/ARC/ERR/DEP/BIZ/RED` 七个前缀，不复用历史报告中的任何条目号。历史版本给出的"未发现严重（P0）或高危（P1）未闭环缺陷"这一总体判断**在本轮不成立**——见 §2.1 与 §7 的 `BIZ-01`、§6 的 `ERR-01`、§4 的 `PRF-01~04`。

### 0.3 严重度定义

| 级别 | 判据 |
|---|---|
| **P0 阻断** | 数据丢失、远程可利用的权限提升、服务不可用；发布前必须修复 |
| **P1 高危** | 可导致数据不一致 / 事件永久丢失 / 认证授权在特定部署下失效 / 随数据量线性退化的核心路径 |
| **P2 中危** | 特定条件下行为错误、结构性性能风险、架构分层破坏、依赖治理缺口 |
| **P3 低危** | 规范偏离、可观测性 / 健壮性瑕疵、可控冗余 |
| **观察** | 提示性判断，不构成缺陷；或经核查后**不成立**的候选问题 |

### 0.4 结论分布

| 级别 | 数量 | 说明 |
|---|---|---|
| P0 | **0** | 未发现可直接阻断发布的缺陷 |
| P1 | **6** | `BIZ-01`、`ERR-01`、`PRF-01`、`PRF-02`、`PRF-03`、`PRF-04` |
| P2 | **21** | 见 §2.2 |
| P3 | **19** | 见 §2.2 |
| 观察 | **3** | `RED-04`、`RED-05`、`RED-06` |
| 否定结论 | **2** | `DEP-05`（供应链通过）、`RED-07`（MSC 开关未接线**不成立**） |

合计登记 51 项，其中**缺陷 46 项**。

---

## 1. 项目画像（量化基线）

### 1.1 代码规模（实测）

| 组成部分 | `.rs` 文件 | 行数 | 职责 |
|---|---:|---:|---|
| `synapse-storage/` | 418 | 129,937 | 持久化（sqlx），按域拆分 |
| `synapse-services/` | 381 | 126,697 | 业务逻辑 + `container.rs` 装配 |
| `synapse-web/` | 236 | 80,809 | HTTP 边界（Axum 路由 / 中间件 / 提取器） |
| `synapse-common/` | 120 | 37,156 | 配置、错误、事件模型、加密与校验 |
| `synapse-e2ee/` | 76 | 20,958 | olm/megolm、backup、cross-signing、to-device |
| `synapse-federation/` | 39 | 13,224 | 联邦 client、签名、server ACL、EDU |
| `synapse-cache/` | 25 | 6,078 | 本地 / Redis 缓存、失效、熔断 |
| `synapse-test-utils/` | 16 | 3,406 | 测试环境隔离与夹具 |
| `synapse-alert-handler/` | 4 | 794 | Alertmanager webhook 接收器（`publish = false`） |
| 根 crate `src/` | 32 | 5,601 | 二进制入口与装配（薄） |
| `tests/` | 321 | 132,286 | 单元 / 集成 / E2E / 性能测试 |
| 其余（`benches/`、`examples/`、`scripts/`、`vendor/pastey`） | 11 | 4,600 | 基准、示例、vendored 补丁 |
| **合计** | **1,679** | **561,546** | 实现 429,260 行（76.4%）／测试 132,286 行（23.6%） |

> 计算口径：`find . -name '*.rs' -not -path './target/*'`；测试占比按 `tests/` 目录行数计，`#[cfg(test)]` 内联测试未单列（实际测试代码占比略高于 23.6%）。

### 1.2 版本与工具链

| 项 | 值 | 证据 |
|---|---|---|
| 产品版本 | `v6.3.0` | `[workspace.package].version`（单一版本源） |
| Edition | `2021` | 根 `Cargo.toml` |
| MSRV | `rust-version = "1.94.0"` | 根 `Cargo.toml` |
| 成员 crate | 9 | 根 `Cargo.toml` `[workspace] members` |
| Lint 基线 | `unwrap_used`/`expect_used`/`unused_async`/`redundant_clone`/`manual_ok_or`/`map_unwrap_or` 均 `deny` | 根 `Cargo.toml` `[lints.clippy]` |

### 1.3 数据库形态

| 项 | 实测值 | 说明 |
|---|---|---|
| 迁移文件 | **1** 个（`migrations/00000000_unified_schema_v12.sql`，6,354 行） | 单一基线 + 内容哈希回放（`docker/db_migrate.sh`） |
| 持久化基表 | **225** 张 | `CREATE TABLE IF NOT EXISTS` 去重后计数（含 `events`、`room_memberships` 两个分区父表） |
| HASH 子分区 | **32** 个 | `events` `HASH(event_id)` × 16、`room_memberships` `HASH(room_id)` × 16 |
| 物理关系总数 | **257** | 225 + 32 |
| 时间戳列规范 | `updated_ts` NOT NULL 87 / 可空 0 | `check_schema_timestamp_convention.py` |

> 计数说明：`grep 'CREATE TABLE'` 得 246 行，其中 3 行为注释、2 条为 DO 块内动态 DDL（分区子表）、3 条为 `CREATE TEMP TABLE` 校验探针。去重后的持久化业务表为 225 张。

### 1.4 门禁现状（全部通过）

| 门禁 | 脚本 | 当前实测 |
|---|---|---|
| 超大文件（>600 行） | `check_file_size_ratchet.py` | 145 个文件 |
| `#[allow]` 豁免 | `check_clippy_allow_ratchet.py` | 170 处，**0 处缺理由** |
| 重复依赖 | `check_duplicate_deps_ratchet.py` | 13 组 / 11 个多版本名 |
| 文本克隆 | `check_duplication_ratchet.py` | 5.30% / 2,183 克隆 / 22,463 行 |
| `sleep` 调用 | `check_sleep_ratchet.py` | PROD 25 / TEST_INLINE 26 / TEST_FILE 45 |
| 配置段接线 | `check_config_sections_wired.py` | 通过 |
| schema 时间戳 | `check_schema_timestamp_convention.py` | NOT NULL 87 / 可空 0 |
| 迁移一致性 | `check_migration_consistency.py` | warnings `[]` |
| 基线合并 | `check_baseline_consolidation.py` | 未吸收增量 0（单一基线豁免） |
| 供应链 | `scripts/ci/supply_chain_gate.sh` | 通过 |
| 格式棘轮 | `scripts/check_fmt_ratchet.sh` | baseline 0 = 实测 0 |

---

## 2. 执行摘要

### 2.1 总体结论

**工程化成熟度高，但核心数据路径存在 6 项 P1 级缺陷，历史版本"无高危"的判断不成立。**

三条独立线索支撑这一结论：

1. **联邦入站路径会静默丢事件。** `ERR-01`：PDU 持久化失败（含数据库 5xx）被降级为逐条 `results.error`，HTTP 仍返回 200，随后写入事务去重缓存——远端据此判定投递成功，事件在本节点永久缺失，且错误串把内部细节回传对端。
2. **受限房间的本地加入从不写授权字段。** `BIZ-01`：`join_authorised_via_users_server` 在全仓只有**读 / 校验 / 重删保护**，**零写入点**；经本地加入的成员在远端重放 state-res 时无法通过授权校验。
3. **同步与未读四条核心查询随数据量线性退化。** `PRF-02/03/04`：初始 `/sync` 单查询全历史 + 无分块、`get_sync_rooms` 无 `LIMIT` 且排序无索引、未读计数在全历史上做 `JOIN` 与相关子查询；叠加 `PRF-01`（邀请路径非事务）使数据一致性在故障时无法保证。

同时必须承认，**安全控制面、密码学实现、错误脱敏与门禁体系是本项目的强项**（§2.4、附录 B），P0 = 0 的判断是可靠的：未发现远程可利用的直接提权、硬编码密钥、SQL 注入或未脱敏的内部错误泄漏。

### 2.2 分级统计

| 维度 | P1 | P2 | P3 | 观察 |
|---|---:|---:|---:|---:|
| 一、代码安全性（`SEC`） | 0 | 2 | 6 | 0 |
| 二、性能表现（`PRF`） | 4 | 7 | 5 | 0 |
| 三、架构合理性（`ARC`） | 0 | 7 | 0 | 0 |
| 四、错误处理机制（`ERR`） | 1 | 2 | 2 | 0 |
| 五、依赖项状态（`DEP`） | 0 | 3 | 1 | 0（另有 1 项通过结论） |
| 六、业务逻辑正确性（`BIZ`） | 1 | 0 | 2 | 0 |
| 七、过度开发与冗余（`RED`） | 0 | 0 | 3 | 3（另有 1 项不成立） |
| **合计** | **6** | **21** | **19** | **3** |

### 2.3 最需优先处理（按修复顺序）

| 序 | 条目 | 一句话 | 影响面 |
|---:|---|---|---|
| 1 | `ERR-01` | 联邦 PDU 持久化失败仍回 200 并写去重缓存 | 事件永久丢失、静默 |
| 2 | `BIZ-01` | 本地加入不写 `join_authorised_via_users_server` | 受限房间跨节点状态分叉 |
| 3 | `PRF-01` | 邀请路径投影与事件写入非同一事务 | ghost invite / 投影与事件不一致 |
| 4 | `PRF-02` | 初始 `/sync` 单查询全历史、无房间分块 | 大账号首同步超时 |
| 5 | `PRF-03` | `get_sync_rooms` 无 `LIMIT`、排序无索引、分区全扫 | 每用户每同步 16 分区扫描 + 排序 |
| 6 | `PRF-04` | 未读计数全历史 `JOIN` + 相关子查询 | 活跃房间计数慢查询 |

### 2.4 值得肯定的设计（核验为正确，不应误报）

- **Web 层零 SQL**：`synapse-web/src/` 内 `sqlx::query*` 与 `PgPool` 命中数为 0，HTTP 边界未直连数据库（除 `ARC-02` 的类型泄漏例外）。
- **无反向依赖**：`storage/common/cache/e2ee` 不依赖 `services/web`，依赖图单向。
- **登录锁定共用实现**：`/login` 与 CAS 均走 `synapse-web/src/utils/password_login.rs:60-108`，不存在绕过锁定的第二条入口。
- **JWT 强制 `jti`**（`synapse-common/src/claims.rs:15`），支持重放检测。
- **WebPush 实现真实 RFC8291/8288**（`synapse-services/src/push/providers/webpush.rs`），非占位。
- **联邦出站 SSRF 防护**：pin 过的传输层 + `X-Matrix` 签名校验。
- **OTK claim 原子性**：`DELETE ... RETURNING` 单语句完成领取，无并发双发。
- **to-device 不做读后删除**，避免多设备竞态丢消息。
- **内部错误不回传客户端**（`synapse-common/src/error.rs:219-232`）。
- **推送队列** `FOR UPDATE SKIP LOCKED` + lease 在同一事务内完成（`synapse-storage/src/push_notification.rs:525-600`）。
- **密码哈希默认 Argon2id**，参数可配置；错误响应不区分"用户不存在 / 密码错误"。

---

## 3. 维度一：代码安全性

> 结论：**P0 = 0**。未发现硬编码凭据、SQL 注入、路径穿越、XXE 或未脱敏的堆栈泄漏。以下 8 项为条件性绕过、规范偏离与纵深防御缺口。

### SEC-01（P2）SAML 登录绕过管理员 MFA 与登录失败锁定

- **位置**：`synapse-web/src/routes/saml.rs:209,279,282`
- **现象**：SAML ACS 与账号绑定流程直接签发 access/refresh token（含 `is_admin` 身份的完整权限），但**不经过** `/login` 的失败计数与锁定逻辑，也**不触发**管理员 MFA（TOTP）校验。
- **影响**：启用 SAML 的部署中，若 IdP 侧账号被攻破或断言配置过宽，管理员可被直接登录，`SEC-02` 的 MFA 门槛在此路径上完全失效。
- **修复**：在签发 token 前复用 `password_login.rs` 的锁定判定与 `admin_mfa_shared_secret` 的 MFA 挑战；或将 MFA 校验下沉到统一的"会话签发"出口，使 `/login`、CAS、SAML 三条路径共用同一前置检查。

### SEC-02（P2）管理员 TOTP 使用单一全局共享密钥，且无已用码缓存

- **位置**：`synapse-web/src/utils/admin_auth.rs:266-300`；共享密钥取值见 `:206,271`
- **现象**：`admin_mfa_shared_secret` 是**全实例唯一**的 TOTP 密钥，而非按管理员（per-admin）派生；`verify_totp_code` 未维护已用码缓存，同一验证码在 drift 窗口内可重复使用。
- **影响**：任一管理员泄露密钥即等于全部管理员 MFA 失效；验证码具备短窗口重放能力。
- **修复**：改为按 `user_id` 存储独立 TOTP secret（`e2ee_secret_storage_keys` 类表或独立表）；加入 `(user_id, time_step)` 已用码去重（Redis `SETNX` + TTL 即可）。

### SEC-03（P3）改密 UIA 通告的 flow 与实现不一致

- **位置**：`synapse-web/src/routes/account_compat.rs:445-515`；`synapse-services/src/uia_service.rs:94-96,108-124`
- **现象**：改密端点只通告 `m.login.password` 单一 flow，但 handler 同时接受 `m.login.email.identity`（且做真实 token 校验，**不是**校验绕过）。
- **影响**：客户端按通告无法发现邮箱验证路径；规范一致性偏离，不构成安全绕过。
- **修复**：把 `m.login.email.identity` 加入通告的 `flows`，或从 handler 移除该分支。

### SEC-04（P3）登录校验缺少 dummy hash，存在理论时序枚举

- **位置**：`synapse-services/src/auth/login.rs`（`verify_user_credentials`）
- **现象**：用户不存在时直接返回，不执行等价的 Argon2 校验，响应时间与"用户存在但密码错误"存在可测差异。
- **影响**：理论上可用于用户名枚举；受网络抖动与速率限制制约，实际可利用性低。
- **修复**：对不存在的用户执行一次固定 dummy hash 校验，使两条分支耗时对齐。

### SEC-05（P3）`m.login.token` UIA stage 用 access token 校验

- **位置**：`synapse-services/src/uia_service.rs:431`
- **现象**：该 stage 用 access token 的有效性代替一次性 login token 校验。
- **影响**：当前无任何 flow 引用该 stage，实际不可达；若未来启用则语义错误。
- **修复**：改为校验 `login_tokens` 表的一次性 token，或直接删除该 stage（无消费者）。

### SEC-06（P3）客户端媒体下载允许未认证访问（MSC3916 偏离）

- **位置**：`synapse-web/src/routes/media/download.rs`
- **现象**：`/_matrix/client/v1|v3/media/download` 未要求认证即可下载。
- **影响**：依赖 `media_id` 不可猜测（高熵）作为唯一防线，不符合 MSC3916 的认证下载模型。
- **修复**：按 MSC3916 增加 `/_matrix/client/v1/media/download` 认证路由，保留旧路径时至少叠加 `media_id` + 房间成员校验。

### SEC-07（P3）`dev_mode` 绑定地址检查仅告警

- **位置**：`src/server/construct.rs:30-38`
- **现象**：生产模式监听 `0.0.0.0` 与 `dev_mode` 组合只打印 warning，不阻断启动（对比：CORS 通配符是 fatal）。
- **影响**：误配置可把开发态暴露到公网。
- **修复**：与 CORS 通配符同等处理——非 `dev_mode` 下绑定 `0.0.0.0` 应 fatal，或以显式 `allow_public_bind` 开关放行。

### SEC-08（P3）刷新令牌重用黑名单写入失败仅告警

- **位置**：`synapse-services/src/auth/session.rs:179-205`
- **现象**：检测到 refresh token 重用时，会尝试把该用户全部 access token 加入黑名单；黑名单**写入失败**只记 warning。
- **影响**：DB 层 refresh 已撤销，但既有 access token 可能存活到自然过期（默认时长内）。
- **修复**：黑名单写入失败应 fail-closed（返回 500 并告警），或把撤销标记写入同库事务，避免依赖外部缓存成功。

---

## 4. 维度二：性能表现

> 结论：**4 项 P1 全部集中在 `events` / `room_memberships` 的历史数据路径**。房间里只有几十条消息时无感知，随历史增长会退化为全表 / 全分区扫描。`PRF-01` 属数据一致性缺陷，因在本轮存储层核查中发现，归入本维度。

### PRF-01（P1）邀请路径非事务：投影已写、事件失败则产生 ghost invite

- **位置**：`synapse-services/src/room/membership/moderation.rs:79-120`（事件写入在 `:104`）
- **现象**：邀请流程先写 `room_memberships` 投影（`:79-83`）、再写 `room_summaries`（`:86-102`，失败仅 warn）、**最后**单独调用 `create_event`（`:104-120`）。三步不在同一事务。相比之下 join/leave/kick/ban 均为事务内完成。
- **影响**：`create_event` 失败时，用户在成员表中已是 `invite`、房间摘要已计数，但事件流里没有对应 `m.room.member` —— 远端与本地的成员视图分叉，且无补偿任务。
- **修复**：把 `add_member` + `create_event` + `project_member_state` 收敛到同一 DB 事务（与 join 路径同构）；`room_summaries` 更新可留在事务外但需可重放。

### PRF-02（P1）初始 `/sync` 单查询拉取全部历史，无房间分块、无时间下界

- **位置**：`synapse-storage/src/event/batch.rs:105-148`
- **现象**：`room_id = ANY($1)` 一次取全部目标房间的事件，无房间分批、无 `origin_server_ts` 下界，`ROW_NUMBER()` 在**外层 `LIMIT` 之前**对整个历史做窗口计算。
- **影响**：首次同步（`since` 为空）在大房间 / 多房间账号上会构造巨型中间结果并全量排序；`LIMIT` 只裁剪输出，不裁剪扫描与计算。
- **修复**：按房间分块查询并合并；在窗口函数前加 `origin_server_ts >= <下界>` 或 `stream_ordering` 下界；`ROW_NUMBER()` 移入按房间的子查询使分区裁剪生效。

### PRF-03（P1）`get_sync_rooms` 无 `LIMIT`、排序无索引、分区强制全扫

- **位置**：`synapse-storage/src/membership/mod.rs:580-611`
- **现象**：`WHERE user_id = $1 AND membership IN (...)` 后直接 `ORDER BY updated_ts DESC NULLS LAST, room_id ASC`，**无 `LIMIT`**；`ORDER BY` 的 `updated_ts` 无匹配索引；`room_memberships` 是 `HASH(room_id)` 分区，`user_id` 条件无法裁剪分区。
- **影响**：每次同步都要扫描该用户所在的全部分区（最多 16）× 其全部成员行，再做排序；重度用户（数千房间）是主要慢点。
- **修复**：补 `(user_id, updated_ts DESC)` 索引；加 `LIMIT`（配合游标分页）；评估把 `room_memberships` 的分区键改为 `HASH(user_id)` 以匹配该查询形态。

### PRF-04（P1）未读计数在全历史上做 `JOIN` + 相关子查询

- **位置**：`synapse-storage/src/event/unread.rs:88-101`
- **现象**：`JOIN events ... origin_server_ts > last_read_ts` 统计未读，并对每行执行相关 `EXISTS(room_memberships)` 与 `strpos(content::text, ...)` 过滤。
- **影响**：未读计数随房间历史线性增长；`strpos(content::text)` 使 `content` 无法走索引；每行相关子查询把代价再乘一层。
- **修复**：改为维护增量未读计数（在事件写入 / 已读回执时更新），或至少按 `stream_ordering` 下界 + 预计算 `notification_count` 列；避免在 `jsonb::text` 上做字符串匹配。

### PRF-05（P2）`sync_max_initial_rooms` 仅在物化阶段截断，无字节上限

- **位置**：`synapse-services/src/sync_service/response.rs:76-85`；`synapse-services/src/sync_service/mod.rs:234-253`
- **现象**：`sync_max_initial_rooms`（默认 1000）只裁剪最终输出的房间列表；此前列表、事件、状态已**全量取回**，且无响应字节上限。
- **影响**：截断只省带宽，不省数据库与内存；超大账号仍可在服务端被打爆。
- **修复**：把上限下沉到查询层（`LIMIT` + 游标），并对序列化后的字节数设硬上限（超限降级为 `limited` + 增量）。

### PRF-06（P2）`get_shared_room_users` 无 `LIMIT`；presence 扇出全量后才截断

- **位置**：`synapse-storage/src/membership/mod.rs:322-336`；`synapse-services/src/sync_service/data_fetch.rs:231,257`
- **现象**：共享房间成员用自连接 + `DISTINCT` 且无 `LIMIT`；presence 扇出上限 500 但在 **Rust 侧**对已全量物化的结果截断。
- **影响**：大房间成员的 presence 计算随共享房间数 × 成员数增长。
- **修复**：SQL 层加 `LIMIT`；presence 截断下沉到查询。

### PRF-07（P2）房间升级的本地邀请用 `join_all`，无并发上限

- **位置**：`synapse-services/src/room/service.rs:643`
- **现象**：`room upgrade` 迁移本地成员时对全部邀请并发 `join_all`；远端邀请有 16 并发上限，本地没有。
- **影响**：大房间升级瞬间打满连接池。
- **修复**：复用远端路径的信号量（16），或改为分批 + 背压。

### PRF-08（P2）房间升级跨步骤非单一事务

- **位置**：`synapse-services/src/room/service.rs:442-682`
- **现象**：`create → join → alias 迁移 → tombstone → invite` 分步执行，别名在 tombstone 之前已迁走。
- **影响**：中途失败会留下"别名已指向新房间、旧房间未 tombstone"的中间态。
- **修复**：至少把 create + alias 迁移 + tombstone 纳入同一事务；成员迁移作为可重放的后置步骤并记录进度。

### PRF-09（P2）`trg_sync_member_count` 在每次成员变更时更新 `room_summaries`

- **位置**：`migrations/00000000_unified_schema_v12.sql:5391`
- **现象**：成员计数触发器对 `room_summaries` 同一行做 `UPDATE`。
- **影响**：大房间的入群 / 退群风暴会在同一行上形成热锁串行化。
- **修复**：改为异步聚合（后台任务按 `room_id` 批量刷新），或把计数拆到独立表降低行争用。

### PRF-10（P2）清理任务的谓词列缺少索引，每批全表扫描

- **位置**：`synapse-storage/src/pruning.rs:468,508,166,217,243,347,426`；缺索引的表见 `migrations/00000000_unified_schema_v12.sql:3921-3924`（`event_receipts_stream`）、`:4009-4011`（`spam_check_results`）
- **现象**：清理谓词为 `created_ts < $1`，但上述两表**没有** `created_ts` 索引；清理周期 `86400s`（`src/server/tuning.rs:46`）。
- **影响**：每日清理对这两张表各做一次全表扫描，随留存数据增长恶化。
- **修复**：补 `created_ts` 索引（或部分索引 `WHERE created_ts < ...`）；同时核对其余 5 处谓词列的索引覆盖。

### PRF-11（P2）`events` 按 `event_id` HASH 分区，与按 `room_id` 的热查询不匹配

- **位置**：`migrations/00000000_unified_schema_v12.sql:404-460,3628+`
- **现象**：`events` 为 `HASH(event_id)` 16 分区，但绝大多数热查询（房间时间线、同步、未读）按 `room_id` 过滤。
- **影响**：`room_id` 条件只能做 16 路 `MergeAppend`（无法裁剪）；父表 21 个索引 × 16 分区 = 336 个索引，写入放大明显。
- **修复**：评估改为 `HASH(room_id)` 分区（需同步迁移方案），或对按房间的查询改用覆盖索引 + 分区键补充条件。**注意**：分区验收脚本 `verify_events_partitioning.sql` 已固化 `HASH(event_id)` 契约，改动需同步该脚本与 schema 契约测试。

### PRF-12~16（P3）历史遗留的低危性能点

| 编号 | 位置 | 现象 |
|---|---|---|
| `PRF-12` | `synapse-storage/`（`COALESCE(sender)` 谓词处） | 表达式索引不匹配，`COALESCE(sender)` 无法命中 `sender` 索引 |
| `PRF-13` | `get_room_events` 查询 | 缺少 `soft_failed = FALSE` 谓词，回捞已软失败事件后再过滤，浪费扫描 |
| `PRF-14` | `msc4108_rendezvous.rs` 相关表 | 会话表无过期清理任务、`expires_at` 无索引 |
| `PRF-15` | 联邦入站 JSON 处理 | 单个 txn 内嵌套结构无大小上限（已有 PDU/EDU 条数上限，缺字节上限） |
| `PRF-16` | `room_summary_members` 写入 | 全成员写放大；部分列表接口取 200 条后再内存过滤，未下沉 `WHERE` |

---

## 5. 维度三：架构合理性

> 结论：整体分层（route → service → storage）成立且依赖单向，但存在 **7 项分层破坏 / 结构债**，均不阻断功能。

### ARC-01（P2）联邦入站协议逻辑驻留在 HTTP 层

- **位置**：`synapse-web/src/routes/federation/transaction.rs`（1-1182 行）、`events.rs`（1,073 行）、`keys.rs`（1,248 行）、`synapse-web/src/federation/edu.rs:772-1096`
- **现象**：PDU 验签、事件 ID 推导、事务去重、EDU 分发等协议语义写在 `synapse-web` 路由层；对应 `synapse-services/src/wiring/federation.rs` 仅暴露 3 个字段。
- **影响**：协议逻辑无法被服务层复用或单测（依赖 HTTP 上下文）；`synapse-federation` 与 `synapse-web` 职责边界模糊。
- **修复**：把 PDU 入站管线抽成 `synapse-services`（或 `synapse-federation`）中的 `InboundTransactionService`，HTTP 层只做提取与响应映射。

### ARC-02（P2）`synapse-web` 持有 `OAuthClientStorage`，但未声明 `synapse-storage` 依赖

- **位置**：`synapse-web/src/routes/context.rs:803`（使用点 `synapse-web/src/routes/oidc/provider.rs:178`）；`synapse-web/Cargo.toml:41-46`
- **现象**：web 层结构体直接持有 `Arc<OAuthClientStorage>`，但 `Cargo.toml` 未声明 `synapse-storage`（类型经 `synapse-services` 的 re-export 间接可见）。
- **影响**：类型泄漏——web 层事实上依赖了存储类型却无显式声明；`ARC-06` 的门面 re-export 是其成因。
- **修复**：在 web 层改用服务层抽象（`OidcProviderService`），不暴露 storage 类型；删除该 `Arc` 字段。

### ARC-03（P2）服务层内联 SQL，绕过存储层

- **位置**：`synapse-services/src/burn_after_read_service/adapters.rs:274,310`；`graph_metadata/mod.rs:183`
- **现象**：业务服务内直接写 `sqlx` 查询。
- **影响**：违反 §7.1 存储层职责边界；SQL 无法被存储层统一治理（索引核对、静态化棘轮）。
- **修复**：下沉到对应 `synapse-storage` 域模块。

### ARC-04（P2）存在第二套迁移执行器

- **位置**：`synapse-services/src/database_initializer/mod.rs`（1,343 行）；入口 `src/server/database.rs:120`（`SYNAPSE_ENABLE_RUNTIME_DB_INIT`）
- **现象**：与"单一基线 + `docker/db_migrate.sh`"并存的第二套建库执行器。
- **影响**：违反"同一职责只允许一份实现"铁律；两条路径的 schema 可能分叉。当前生产路径不构造它（仅 `test_utils` / `template_schema` 使用），但代码仍在线。
- **修复**：删除该模块，测试模板改走 `db_migrate.sh` 同源基线（`synapse-test-utils` 已按内容哈希铸造模板）。

### ARC-05（P2）`initialize_database()` 为空实现却打印"完成"

- **位置**：`synapse-storage/src/lib.rs:334-338`
- **现象**：函数体为空（或无实际操作），仍输出 `Database initialization completed`。
- **影响**：误导运维——看到"完成"以为 schema 已就绪。
- **修复**：改为 `unimplemented!` 语义（返回错误）或直接删除，日志改由调用方按实际动作打印。

### ARC-06（P2）`synapse-services` 作为 5 个兄弟 crate 的门面 re-export

- **位置**：`synapse-services/src/lib.rs:22-26`
- **现象**：services 重新导出 `storage/common/cache/e2ee/federation` 的类型；`synapse-web` 通过该门面间接使用 7 个 crate。
- **影响**：这是 `ARC-02` 类型泄漏的结构性成因——web 可以"不声明依赖却使用存储类型"。
- **修复**：web 直接声明所需 crate，删除 services 的跨域 re-export（仅保留本域类型）。

### ARC-07（P2）`ServiceContainer` 分组不均，同步服务双栈并存

- **位置**：`synapse-services/src/container.rs`（781 行，8 组约 90 个字段）
- **现象**：分组粒度悬殊（`federation` 组 3 项、`rooms` 组 14 项、`core` 组 19 项）；`sync_service` 与 `sliding_sync_service` 各自独立成组。
- **影响**：容器可读性下降；项目规则 §7.3 提出的"sync 合并"未落地（详见 `RED-04`）。
- **修复**：按域均衡拆分子容器（如 `RoomServices` / `FederationServices` 保持各 5-15 项），或引入 `Arc<SubContainer>` 降低单文件规模。

---

## 6. 维度四：错误处理机制

> 结论：**1 项 P1（`ERR-01`）**，属"错误被降级为成功"的最严重形态。其余为静默吞错与语义偏差。

### ERR-01（P1）联邦 PDU 持久化失败降级为 per-PDU error + HTTP 200 + 写去重缓存

- **位置**：`synapse-web/src/routes/federation/transaction.rs:802-816,828-842,844`
- **现象**：逐 PDU 处理循环中，持久化失败（含数据库错误 / 内部 5xx）被收集为 `results.push(json!({"event_id": ..., "error": e.to_string()}))`（`:802-816`），循环结束后仍返回 `Ok(Json(json!({"results": results})))`（`:844`）；紧接着把该 `(origin, txn_id)` 写入去重缓存（`:828-842`）。
- **影响**：
  1. 远端把 HTTP 200 视为事务已接收，不再重投 —— **事件在本节点永久丢失**，且 `prev_events` 链出现缺口。
  2. `e.to_string()` 把内部错误细节回传对端，形成信息泄漏。
  3. 去重缓存与"未真正持久化"矛盾，后续同 txn 重放会被直接短路为空结果。
- **修复**：
  - 持久化类失败（非签名 / 非格式错误）应**中止事务并返回 5xx**，且**不得**写去重缓存；
  - 仅"该 PDU 本身不可接受"（验签失败、ID 不可推导、超限）才可逐条拒绝；
  - 对端可见的错误串改为固定文案，细节只进本地日志。

### ERR-02（P2）无效 / 过期的 `since` token 被静默忽略，降级为全量 200

- **位置**：`synapse-services/src/sync_service/mod.rs:218,308`
- **现象**：`since` 解析或校验失败时不报错，退化为初始同步。
- **影响**：客户端拿到超预期的大响应，且无法区分"token 过期"与"正常全量"；应返回 `400 M_UNKNOWN_POS` 让客户端重新初始化。
- **修复**：区分"首次同步（无 `since`）"与"非法 `since`"，后者返回 `M_UNKNOWN_POS`。

### ERR-03（P2）持久化后签名 / 广播失败仅 `warn!`，无补偿

- **位置**：`synapse-services/src/room/messaging/events/writes.rs:284-296`
- **现象**：事件已落库，随后 `sign_and_broadcast_event` 失败只记 warning。
- **影响**：本地可见、远端不可见，且无重试队列，长期不一致。
- **修复**：把广播失败写入持久化重试表（带退避），由后台任务补偿；或复用现有 federation 队列。

### ERR-04（P3）入站 PDU 缺失 `origin_server_ts` 时记为 0

- **位置**：`synapse-web/src/routes/federation/transaction.rs:245`
- **现象**：`unwrap_or(0)` 使缺失时间戳的 PDU 以 `origin_server_ts = 0` 入库。
- **影响**：时间线排序错乱、清理任务误删（`created_ts` 类谓词不涉及，但按事件的 ts 查询会异常）。
- **修复**：缺失该字段应拒绝该 PDU（返回 per-PDU error），而非赋默认值。

### ERR-05（P3）联邦 gap-fill / EDU 错误被 `unwrap_or_default()` 吞掉

- **位置**：`synapse-web/src/routes/federation/transaction.rs:127`
- **现象**：EDU 处理结果失败时取默认值（`dropped: 0`），与项目自身"EDU drop 路径必须返回 `dropped: 1`"的约定相悖。
- **影响**：指标统计失真，失败 EDU 被记为"未丢弃"。
- **修复**：失败分支显式返回 `{ dropped: 1, ..Default::default() }` 并记日志。

---

## 7. 维度五：依赖项状态

### DEP-01（P2）重复依赖 13 组 / 11 个多版本名（棘轮已冻结）

- **位置**：`scripts/ci/duplicate_deps_baseline`；复跑 `python3 scripts/ci/check_duplicate_deps_ratchet.py`
- **现象**：`cargo tree -d --workspace --locked --target x86_64-unknown-linux-gnu` 得 13 组同名多版本；棘轮只许下降。
- **影响**：二进制体积、编译时间、审计面扩大。
- **修复**：按 `docs/synapse-rust/DEPENDENCY_UPGRADE_TRACKER.md` 的族序推进，优先族 A / 族 B。

### DEP-02（P2）族 A：RustCrypto 新老两代并存

- **现象**：`digest` 0.10↔0.11、`cipher` 0.4↔0.5、`aead` 0.5↔0.6、`sha2` 0.10↔0.11、`ed25519-dalek` 2↔3 等（约 24 组来源），根因是 `vodozemac 0.11` 与项目直连旧一代并存。
- **影响**：同一算法两套实现同时进产物，安全补丁需修两遍。
- **修复**：升级本项目**直连**的旧一代（`aes`/`chacha20poly1305`/`sha2`/`hkdf`/`hmac`/`ed25519-dalek`），可一次消除族 A 的多数分支。

### DEP-03（P2）族 B：`rand` 三代（0.8 / 0.9 / 0.10）+ `getrandom` 三代

- **现象**：0.8 分支由 `sqlx` / `rsa` / `argon2` 锁定。
- **影响**：随机源实现分散，审计与 FIPS 类要求难统一。
- **修复**：待上游迁移；期间锁定新代码不引入第四个版本。

### DEP-04（P3）族 C/D/E/F/G：`hashbrown`/`hashlink`、`socket2`、`nom`、`base64`、`syn` 分裂

- **现象**：`socket2` 由 `redis 0.29` 锁 0.5；`nom` 由 `config` 锁 7；`base64` 0.22/0.23 并存；`syn` 2↔3；`itertools` 仅 dev-only。
- **影响**：可控，其中 `itertools` 不影响生产体积、`core-foundation` 仅 macOS。
- **修复**：随 `redis` 1.x 迁移与 `config` 升级逐步消除。

### DEP-05（通过）供应链门禁无未处置告警

- **证据**：`bash scripts/ci/supply_chain_gate.sh` 退出 0；`cargo audit` 无未登记 RUSTSEC（`ecdsa` yanked 与 6 条 RUSTSEC 已在前序批次处结）。
- **结论**：**不构成缺陷**。后续需防止新增依赖引入新的 advisory。

---

## 8. 维度六：业务逻辑正确性

### BIZ-01（P1）本地加入从不写 `join_authorised_via_users_server`

- **位置**：`synapse-services/src/room/membership/actions.rs:117-151`
- **现象**：受限房间（`join_rule = restricted`）本地用户加入时，`content` 中不写 `join_authorised_via_users_server`。
- **取证**：全仓 grep 该字段，命中全部为**读 / 校验 / 重删保护**——`synapse-federation/src/event_auth/state_map_auth.rs:171,193,217`（state-res 校验）、`synapse-common/src/redaction.rs:137,270`（重删保留）、`synapse-services/src/room/state/auth_events.rs:108,174`（鉴权链）——**写入点为 0**。
- **影响**：本地加入的成员在远端重放 / 状态解析时无法证明"经由授权用户批准"，`state_map_auth` 会判该 join 非法；与远程加入行为不一致，造成跨节点状态分叉。
- **修复**：在 `join` 构造 `content` 时，若房间 `join_rule = restricted` 且本地用户不在允许房间内，写入 `join_authorised_via_users_server`（值为本地 server_name）并签入事件；补齐对应集成测试（本地加入 + 远端 state-res 重放）。

### BIZ-02（P3）踢出非成员返回 400 而非 403 `M_FORBIDDEN`

- **位置**：`synapse-services/src/room/membership/moderation.rs:404`
- **现象**：对不在房间内的用户执行 kick 返回 `400`。
- **影响**：与 Synapse 行为不一致，客户端错误提示错误。
- **修复**：返回 `403 M_FORBIDDEN`。

### BIZ-03（P3）`/forget` 语义与 Synapse 不一致

- **位置**：`synapse-services/src/room/membership/actions.rs:482-497`
- **现象**：被 ban 时返回 `403`；无投影时返回 `404`。Synapse 允许对已离开 / 被 ban 的房间执行 forget。
- **影响**：客户端无法清理被 ban 的房间列表。
- **修复**：对齐 Synapse——允许 `leave` / `ban` 状态下 forget，仅当仍为 `join` 时拒绝。

### 核验为正确的业务逻辑（不应误报）

| 项 | 证据 |
|---|---|
| 成员状态机 | `synapse-common/src/membership_transition.rs` 覆盖全部合法迁移 |
| v12 房间创建者无限 PL | 基线 v12 auth rules |
| `m.room.member` 禁止经 `/state` 写入 | `synapse-web/src/routes/handlers/room/state/write.rs:51-57,145` |
| 重删按房间版本（含 v11 自删） | `synapse-common/src/redaction.rs` |
| OTK claim 原子性 | `DELETE ... RETURNING` 单语句 |
| to-device 不做读后删除 | 多设备竞态安全 |
| UIA 无 email/msisdn stage（不存在越权） | `synapse-services/src/uia_service.rs` 流程表 |

---

## 9. 维度七：过度开发与冗余

### RED-01（P3）根 crate `e2ee` 薄镜像与 4 个 re-export 零消费者

- **位置**：`src/e2ee/mod.rs`；`src/lib.rs:57-60`
- **现象**：转发模块与 re-export 在生产与测试中**均无消费者**（0 命中）。
- **影响**：违反"薄壳禁止"铁律（`AGENTS.md` 铁律 6）。
- **修复**：删除该镜像与 re-export。

### RED-02（P3）推送配置双源：字段为空的 struct 与 DB `push_config` 并存

- **位置**：`synapse-common/src/config/push.rs`
- **现象**：`ApnsConfig` / `FcmConfig` / `WebPushConfig` 均为无字段结构体，真实凭据存于 DB 表 `push_config`；配置文件里仍保留这三个段落。
- **影响**：配置面误导（填了也不生效），属有意的过渡设计但需显式标注。
- **修复**：在配置结构中移除这三段，或保留但从文档与校验器中标注"仅占位，凭据在 DB"。

### RED-03（P3）3 个单实现 trait 无替换价值

- **位置**：`synapse-services/src/sync_service/api_trait.rs:9`；`module_service/types.rs:78`；`invite_blocklist_service.rs:88`
- **现象**：每个 trait 仅一个实现，且无 mock 需求。
- **影响**：抽象层增加跳转成本。
- **修复**：直接使用具体类型，删除 trait（若保留，需说明测试替换场景）。

### RED-04（观察）同步双栈约 1.3 万行并存

- **位置**：`synapse-services/src/sync_service`、`sync`、`sliding_sync_service`
- **现象**：项目规则 §7.3 提出"s stick sync 合并为统一服务"，未落地。
- **判断**：**观察项**。MSC4186（简化 sliding sync）与 MSC3575 并存期，双栈是可辩护的；若长期只维护一条，则应合并。

### RED-05（观察）文本克隆率 5.30% 受控但偏高

- **证据**：`check_duplication_ratchet.py` → 5.30% / 2,183 克隆 / 22,463 行（棘轮只许下降）。
- **判断**：**观察项**。§18.6 已声明三类合法豁免（薄转发层、按域拆分的同形 SQL、`internal_with_cause`），当前重复主要落在测试夹具与同形 SQL，属结构性代价。

### RED-06（观察）MSC 登记与文档注释生成器瑕疵

- **现象**：
  1. `msc4108_rendezvous.rs`（290 行）与 `msc4512_proxy.rs`（391 行）已实现，但未登记在项目规则 §10.1 的 MSC 表中；
  2. `synapse-federation/src/edu.rs:17-21` 存在"累积式文档注释"（同一字段多行重复 `/// The x field`），属生成器缺陷。
- **判断**：**观察项**。前者是文档债，后者影响可读性但不影响 `missing_docs` 门禁。

### RED-07（不成立）`msc*_enabled` 配置开关"注册但未接线"

- **核查**：全仓 grep `msc.*_enabled` 得 58 处引用，每条开关均有读取点与行为分支。
- **结论**：**不成立**，不存在"僵尸开关"。

---

## 10. 测试与门禁现状

### 10.1 测试规模与结构

| 类型 | 文件数 | 行数 | 说明 |
|---|---:|---:|---|
| `tests/unit/` | ~137 | — | 单元测试 |
| `tests/integration/` | ~173 | — | API / DB 集成 |
| `tests/e2e/` | 3 | — | 完整用户流程 |
| `tests/performance/` | 5 | — | 性能基准 |
| `tests/` 合计 | 321 | 132,286 | 占全仓 23.6% |

### 10.2 门禁有效性

- 全部 11 道棘轮 / 门禁在 `HEAD 8f781720e` 复跑通过（§1.4）。
- `check_shape_only_tests.py`：通过（无"只断形状不断行为"的测试）。
- 覆盖率入口为 `cargo llvm-cov --workspace`（`scripts/ci/run_coverage.sh`），本轮未跑（耗时特性，非阻塞门禁）。

### 10.3 门禁缺口（建议新增，非缺陷）

| 缺口 | 风险 | 建议 |
|---|---|---|
| 无"联邦入站失败必返回非 2xx"的契约测试 | `ERR-01` 这类回归无法被门禁发现 | 新增 txn 级集成测试：注入持久化失败，断言 HTTP 5xx 且去重缓存未写入 |
| 无"本地 restricted join 必须写授权字段"的断言 | `BIZ-01` 回归无保护 | 新增集成测试：本地加入受限房间后断言 `content.join_authorised_via_users_server` |
| 无查询计划回归门禁 | `PRF-02/03/04` 退化不可见 | 对 3 条核心查询加 `EXPLAIN` 快照（断言无 `Seq Scan` / 无 16 路并行） |

---

## 11. 未完成任务清单

### P1（发布前必须处理，6 项）

| 编号 | 摘要 | 关键位置 |
|---|---|---|
| `ERR-01` | 联邦 PDU 持久化失败返回 200 + 写去重缓存 | `synapse-web/src/routes/federation/transaction.rs:802-846` |
| `BIZ-01` | 本地加入不写 `join_authorised_via_users_server` | `synapse-services/src/room/membership/actions.rs:117-151` |
| `PRF-01` | 邀请路径非事务 | `synapse-services/src/room/membership/moderation.rs:79-120` |
| `PRF-02` | 初始 `/sync` 全历史单查询 | `synapse-storage/src/event/batch.rs:105-148` |
| `PRF-03` | `get_sync_rooms` 无 `LIMIT` / 无索引 / 分区全扫 | `synapse-storage/src/membership/mod.rs:580-611` |
| `PRF-04` | 未读计数全历史 `JOIN` + 相关子查询 | `synapse-storage/src/event/unread.rs:88-101` |

### P2（21 项，按维度）

- 安全：`SEC-01`（SAML 绕过 MFA / 锁定）、`SEC-02`（全局 TOTP + 可重放）
- 性能：`PRF-05`~`PRF-11`
- 架构：`ARC-01`~`ARC-07`
- 错误处理：`ERR-02`、`ERR-03`
- 依赖：`DEP-01`~`DEP-03`

### P3（19 项）

- 安全：`SEC-03`~`SEC-08`
- 性能：`PRF-12`~`PRF-16`
- 错误处理：`ERR-04`、`ERR-05`
- 依赖：`DEP-04`
- 业务逻辑：`BIZ-02`、`BIZ-03`
- 冗余：`RED-01`~`RED-03`

### 观察（3 项，不阻塞）

`RED-04` 同步双栈、`RED-05` 重复率、`RED-06` MSC 登记与文档注释。

---

## 附录 A：可复现命令

```bash
# 代码规模
find . -name '*.rs' -not -path './target/*' | wc -l                  # 1679
find . -name '*.rs' -not -path './target/*' -print0 | xargs -0 cat | wc -l  # 561546

# schema 形态
python3 - <<'PY'
import re
s=open('migrations/00000000_unified_schema_v12.sql').read()
names=re.findall(r'CREATE TABLE IF NOT EXISTS\s+([A-Za-z_][A-Za-z0-9_%]*)', s)
print('distinct:', len(set(names)))   # 227（含 2 个分区占位符 ⇒ 225 张基表）
PY

# 门禁（全部应退出 0）
python3 scripts/ci/check_file_size_ratchet.py
python3 scripts/ci/check_clippy_allow_ratchet.py
python3 scripts/ci/check_duplicate_deps_ratchet.py
python3 scripts/ci/check_duplication_ratchet.py
python3 scripts/ci/check_sleep_ratchet.py
python3 scripts/ci/check_config_sections_wired.py
python3 scripts/ci/check_schema_timestamp_convention.py
python3 scripts/check_migration_consistency.py
python3 scripts/check_baseline_consolidation.py
bash scripts/ci/supply_chain_gate.sh

# 依赖重复明细
cargo tree -d --workspace --locked --target x86_64-unknown-linux-gnu

# 分区结构验收（只读，需已迁移库）
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f scripts/migration/verify_events_partitioning.sql
```

## 附录 B：核验为正确、不应误报的实现

| 领域 | 项 | 证据 |
|---|---|---|
| 分层 | Web 层零 SQL | `synapse-web/src/` 内 `sqlx::query*` / `PgPool` 命中 0 |
| 分层 | 依赖单向，无反向引用 | `storage/common/cache/e2ee` 不依赖 `services/web` |
| 分层 | 不存在 `src/storage/` 转发层 | 已删除，仅 `src/{common,e2ee,cache,storage}` 薄转发 |
| 安全 | `/login` 与 CAS 共用锁定实现 | `synapse-web/src/utils/password_login.rs:60-108` |
| 安全 | JWT 强制 `jti` | `synapse-common/src/claims.rs:15` |
| 安全 | 内部错误不泄漏 | `synapse-common/src/error.rs:219-232` |
| 安全 | 联邦出站 SSRF 防护 + `X-Matrix` 校验 | `synapse-federation/src/` 出站传输层 |
| 安全 | CSRF / CORS 中间件 | `synapse-web/src/middleware/csrf.rs`、`middleware/cors.rs`（装配于 `routes/assembly.rs`） |
| 安全 | `/keys/upload/{device_id}` 不匹配返回 403 | 对应 handler |
| 安全 | 分块上传病毒扫描 | `synapse-services/src/media/` |
| 加密 | WebPush 真实 RFC8291/8288 | `synapse-services/src/push/providers/webpush.rs` |
| 加密 | 默认 Argon2id | `synapse-common/src/` 密码模块 |
| E2EE | OTK claim 原子 | `DELETE ... RETURNING` 单语句 |
| E2EE | to-device 不读后删 | `synapse-e2ee/` to_device 模块 |
| 数据 | 推送队列 `FOR UPDATE SKIP LOCKED` + lease 同事务 | `synapse-storage/src/push_notification.rs:525-600` |
| 数据 | feature-flag / 黑名单审计同事务 | 对应 storage 模块 |
| 数据 | join/leave/kick/ban 投影事务化 | `synapse-services/src/room/membership/` |
| 数据 | presence 订阅有 `LIMIT` | `synapse-storage/src/` presence 模块 |
| 数据 | DAG / relations CTE 有界 | `synapse-storage/src/event/` |
| 数据 | `access_tokens` 以 `token_hash` 唯一 | 基线 SQL |
| 架构 | `synapse-web/src/federation/mod.rs:1-18` 为纯 re-export 门面 | 无逻辑 |
| 架构 | `notifying_event_writer` 的两个实现均有用途 | 生产 / 测试各一 |
| 依赖 | `cargo machete` 无未使用直接依赖 | 通过 |
| 依赖 | 无新增未登记 advisory | `supply_chain_gate.sh` |

## 附录 C：取证范围与限制

| 项 | 说明 |
|---|---|
| 覆盖 | 9 个成员 crate 全量源码、单一基线 SQL、11 道门禁脚本、迁移一致性脚本 |
| 未覆盖 | 运行时压测（`tests/performance/` 未执行）；覆盖率全量跑（`run_coverage.sh`，耗时）；真实多节点联邦联调 |
| 数据库结论来源 | 静态 SQL 审读 + 基线结构 + 只读验收脚本；未在真实数据量上执行 `EXPLAIN ANALYZE`，`PRF` 项的"退化"判断基于查询形态与分区键推理，非实测执行计划 |
| 安全结论强度 | 静态审读 + 控制流追踪；未做渗透测试与运行时 fuzz |
| 基线漂移 | 本报告结论绑定 `HEAD 8f781720e`；后续提交需按附录 A 复跑门禁并复核 P1 条目 |
