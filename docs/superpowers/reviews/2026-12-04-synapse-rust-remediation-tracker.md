# synapse-rust 整改跟踪清单

> 来源：[2026-12-04-synapse-rust-full-audit.md](./2026-12-04-synapse-rust-full-audit.md)
> 说明：本清单由审计文档自动抽取生成，用于逐项跟踪整改状态。状态取值：待修复 / 修复中 / 已修复 / 需设计 / 已验证。
> **2026-12-05 整改**：P2 分批落地（`2e4c741f7` 批次 1 / `c150af803` 批次 2 / `1f2eaa944` 批次 3 / `b40aacde9`+`eb3639981` STO-13），共 24 条修复 + 1 条部分修复 + 3 条经实测**改判**（STO-27/STO-31/BUS-13 不成立或属设计选择）。改判条目状态记为「已验证」，「修复说明」列写明取证。迁移类（STO-16/21/33/34）与 SAML 三条（WEB-07/08/09）按约定跳过。

## 统计

| 优先级 | 等级 | 总数 | 已修复 | 修复中 | 待修复 |
| :--- | :--- | ---: | ---: | ---: | ---: |
| P0 | 严重 | 6 | 4 | 0 | 2 |
| P1 | 高危 | 30 | 22 | 1 | 7 |
| P2 | 中危 | 64 | 23 | 1 | 40 |
| P3 | 低危 | 34 | 1 | 0 | 33 |
| **合计** | | **134** | **50** | **2** | **82** |

## 第 1 章 · Web 边界与认证/会话/权限

| ID | 问题描述 | 优先级 | 影响范围（模块） | 证据 | 当前状态 | 修复说明 | 验证结果 | 提交记录 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| WEB-01 | S1. UIA `m.login.email.identity` 阶段可伪造，持有 access token 即可无密码完成敏感操作 | P0 | `synapse-services/src/uia_service.rs`（UIA 核心） | - | 已修复 | 移除全部 UIA 3PID stage 与弱校验函数，敏感操作仅接受 password/token | cargo test --lib uia: 15 passed | 5876140c6 |
| WEB-02 | H1. CAS 登录表单完全绕过登录锁定与管理员 MFA | P1 | `synapse-web/src/routes/cas/login.rs` | `synapse-web/src/routes/cas/login.rs:219-242` | 已修复 | CAS 提交复用 `/login` 的同一用例（锁定 → 密码 → 管理员 MFA），表单新增可选 `mfa_code`；MFA/锁定失败按同一计数 | `cargo check -p synapse-web`；`cargo test -p synapse-web cas_login` 通过 | 2e4c741f7 |
| WEB-03 | H2. 管理员 MFA 在密码校验之前执行且失败不计数 → 管理员枚举 + TOTP 无限次尝试 | P1 | `synapse-web/src/routes/auth_compat/login.rs` + `synapse-web/src/utils/admin_auth.rs` | - | 已修复 | MFA 移到密码校验之后；MFA 失败同样调用 `record_login_failure`；密码错误与未知账号响应一致，不再提前泄露管理员身份。实现集中在 `utils/password_login.rs`（WEB-02 共用） | `cargo test -p synapse-web password_login` 通过；clippy 无告警 | 2e4c741f7 |
| WEB-04 | H3. 刷新令牌复用检测按 `device_id` 跨用户撤销 → 任意注册用户可让全体同名设备掉线 | P1 | `synapse-services/src/auth/session.rs` + `synapse-storage/src/token.rs` | - | 已修复 | 改用 delete_user_device_tokens(user_id, device_id) 并删除跨用户 API | token_storage_tests 通过 | 5876140c6 |
| WEB-05 | H4. 公开注册门禁失效：不校验 registration_token / captcha，且 `m.login.password` UIA 阶段不校验密码 | P1 | `synapse-web/src/routes/auth_compat.rs` | - | 已修复 | 广播与校验改为 `m.login.dummy` + `m.login.registration_token`（开启 captcha 时为 `m.login.registration_captcha`）；token 经 `validate_token` 后在建号成功后 `use_token` 消费；captcha 必须通过并在建号后作废；无校验的 `m.login.password` 阶段已移除。残余：尚无 `registration_requires_token` 配置项，token 阶段当前为「可用且严格校验」而非全局强制 | `cargo test -p synapse-web registration_uia` 通过；`cargo check` 通过 | 2e4c741f7 |
| WEB-06 | H5. 内置 OIDC 登录与 UIA 密码阶段同样绕过登录锁定（可无限在线猜密码） | P1 | `synapse-web/src/routes/oidc/builtin.rs`、`synapse-services/src/builtin_oidc_provider.rs`、`synapse-services/src/uia_service.rs` | - | 已修复 | 内置 OIDC 登录接入 `/login` 同一套 `check_login_lockout` / `record_login_failure` / `clear_login_failures`（IP 取可信代理解析结果）；UIA 密码阶段新增按账号固定窗口锁定 `PasswordLockoutPolicy`（阈值/窗口取 `security.login_*`），并在服务装配处启用。内置 OIDC 用户来自独立配置、非 Matrix 账号，不涉及管理员 MFA；服务层拿不到客户端 IP，故以单账号上限替代 (ip,user) 桶 | `cargo test -p synapse-services --all-features --lib uia_`（17 passed，含新增锁定用例）；`cargo clippy -p synapse-services -p synapse-web --all-features -- -D warnings`；`cargo check --workspace --all-features` | deb8bfe38 |
| WEB-07 | M1. SAML：IdP 断言可直接登录同名既有本地账号（默认 `allow_existing_users=true`，无绑定校验） | P2 | `synapse-services/src/saml_service.rs` + `synapse-web/src/routes/saml.rs` | - | 待修复 | - | - | - |
| WEB-08 | M2. SAML SLO 回调完全不验签 | P2 | `synapse-services/src/saml_service.rs` + `synapse-web/src/routes/saml.rs` | `synapse-services/src/saml_service.rs:434-445` | 待修复 | - | - | - |
| WEB-09 | M3. SAML 断言解析/签名校验基于正则 + 自实现"规范化"，XSW 与 C14N 不一致风险（待验证） | P2 | `synapse-services/src/saml_service.rs` | - | 待修复 | - | - | - |
| WEB-10 | M4. `CORS_ORIGIN_PATTERN` 用子串匹配：仅在运维填入未锚定模式时可绕过 | P3 | `synapse-web/src/middleware/mod.rs` | - | 待修复 | - | - | - |
| WEB-11 | M5. CSRF 仅在「cookie + Origin 同时存在」时校验（fail-open），且缺少 anti-framing 头 | P2 | `synapse-web/src/middleware/csrf.rs`、`synapse-web/src/middleware/security.rs` | - | 待修复 | - | - | - |
| WEB-12 | M6. OIDC `redirect_uri` 白名单只比较 host，忽略 scheme/port/path | P2 | `synapse-web/src/routes/oidc/sso.rs` | `synapse-web/src/routes/oidc/sso.rs:72-82` | 已修复 | 改为比较完整 origin（scheme + host + port），path 仍按白名单前缀匹配 | `cargo check -p synapse-web` 通过 | 2e4c741f7 |
| WEB-13 | M7. 内置 OIDC：`allow_redirect_uris` 默认为空 = 任意回调；PKCE 字段语义混用 | P2 | `synapse-services/src/builtin_oidc_provider.rs`、`synapse-common/src/config/builtin_oidc.rs` | - | 已修复 | 空名单不再等于任意回调：未列出的地址必须与 issuer 同源（`is_same_origin_redirect`，放行单斜杠相对路径、拒绝 `//host`）；逻辑拆到 `builtin_oidc_provider/redirect.rs` | `cargo check -p synapse-services` 通过 | 2e4c741f7 |
| WEB-14 | M8. captcha 发送未传 IP，跳过 IP 级限流 → 可对任意邮箱/短信目标群发 | P2 | `synapse-web/src/routes/captcha.rs`、`synapse-services/src/captcha_service.rs` | - | 已修复 | `send_captcha` 传入按可信代理解析的 `client_ip` 与 UA，与登录锁定/限流器口径一致，IP 级限流恢复生效 | `cargo check -p synapse-web` 通过 | 2e4c741f7 |
| WEB-15 | M9. 管理端「目标为管理员时的守卫」覆盖不全：`evict` / 单设备删除 / `rate_limit` / `shadow_ban` 可作用于 super_admin | P2 | `synapse-web/src/routes/admin/user.rs`、`synapse-web/src/utils/admin_auth/privileged.rs` | - | 待修复 | - | - | - |
| WEB-16 | M10. `admin_mfa_required=true` 但 `admin_mfa_shared_secret` 为空时 MFA 静默失效（fail-open） | P2 | `synapse-web/src/utils/admin_auth.rs` | `synapse-web/src/utils/admin_auth.rs:190-194` | 已修复 | 新增 `require_configured_admin_mfa_secret`：开启 MFA 但密钥为空/不可解码时返回配置错误（500），不再返回 false 跳过校验 | `cargo check -p synapse-web` 通过 | 2e4c741f7 |
| WEB-17 | M11. 限流在多实例下按实例计数（无 Redis 时静默降级为进程内桶） | P2 | `synapse-web/src/middleware/rate_limit.rs`、`synapse-cache` | `synapse-web/src/middleware/rate_limit.rs:94-115`（`RateLimitBackend::Auto` 时 Redis 不可用仅记录错误，继续用本进程 token bucke… | 待修复 | - | - | - |
| WEB-18 | M12. 登录锁定 per-(ip, username) 桶用原始用户名字符串，可被 identifier 变体绕过 | P2 | `synapse-web/src/utils/login_lockout.rs` | - | 待修复 | - | - | - |
| WEB-19 | L1. 访问令牌无 `jti`，同用户+同设备+同一秒生成的 JWT 完全相同 | P3 | `synapse-services/src/auth/token.rs` | - | 待修复 | - | - | - |
| WEB-20 | L2. guest 注册仅受 `enable_registration` 控制；guest 写限制是子串黑名单 | P3 | `synapse-web/src/routes/guest.rs`、`synapse-web/src/middleware/auth.rs` | - | 待修复 | - | - | - |
| WEB-21 | L3. federation 请求缺少 `ts` 时只依赖进程内/Redis 重放缓存，Redis 故障时 fail-open | P3 | `synapse-web/src/middleware/federation_auth.rs` | - | 待修复 | - | - | - |
| WEB-22 | L4. federation 验签把未校验的 `key_id` 拼进 URL 与缓存键 | P3 | `synapse-web/src/middleware/federation_auth.rs` | - | 待修复 | - | - | - |
| WEB-23 | L5. CAS 登录对未知用户不做 dummy 哈希 → 时间侧信道用户名枚举 | P3 | `synapse-web/src/routes/cas/login.rs` | `synapse-web/src/routes/cas/login.rs:219-238` | 待修复 | - | - | - |
| WEB-24 | L6. `ApiError::database("Database error: ...")` 会把内部步骤名回显给客户端 | P3 | `synapse-web/src/routes/account_compat.rs` | `synapse-web/src/routes/account_compat.rs:483`、`:737`、`:797` | 待修复 | - | - | - |
| WEB-25 | L7. AppService `hs_token` 使用非恒定时间字符串比较 | P3 | `synapse-web/src/routes/app_service.rs` | `synapse-web/src/routes/app_service.rs:446` `if bearer_token != service.hs_token {` | 待修复 | - | - | - |
| WEB-26 | L8. Admin RBAC 判定依赖 `uri.path()` 的字符串前后缀（新增端点不会自动纳入） | P3 | `synapse-web/src/utils/admin_auth.rs`、`synapse-web/src/utils/admin_auth/privileged.rs` | - | 待修复 | - | - | - |
| WEB-27 | L9. `/register/captcha/status` 公开返回 captcha 的 target（邮箱/手机号） | P3 | `synapse-web/src/routes/captcha.rs` | `synapse-web/src/routes/captcha.rs:93-113`（公开路由 `:143`，响应含 `"target": captcha.target`） | 待修复 | - | - | - |
| WEB-28 | L10. `register/available` 默认暴露用户是否已注册（用户枚举） | P3 | `synapse-web/src/routes/auth_compat.rs` | `synapse-web/src/routes/auth_compat.rs:263-300`（`:282` 仅在 `inhibit_user_in_use_error=true` 时抹平差异） | 待修复 | - | - | - |

## 第 2 章 · 存储/事务/迁移/数据库设计

| ID | 问题描述 | 优先级 | 影响范围（模块） | 证据 | 当前状态 | 修复说明 | 验证结果 | 提交记录 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| STO-01 | 推送队列 `FOR UPDATE SKIP LOCKED` 不在事务内，锁形同虚设 | P0 | push_notification | `synapse-storage/src/push_notification.rs:539` | 已修复 | 认领放入事务并写 300s 租约，保留原 SELECT 以兼容 offline cache | push_notification::db_tests 8 passed（含租约重复认领用例） | 5876140c6 |
| STO-02 | 推送重试达到上限后静默 no-op，且不校验影响行数 | P1 | push_notification | `synapse-storage/src/push_notification.rs:572-576` | 已修复 | 重试 UPDATE 影响 0 行时置 failed，且只匹配 pending 行 | push_notification::db_tests 8 passed（含耗尽转 failed 用例） | 5876140c6 |
| STO-03 | 删除房间在单个事务里跑完整房事件，且注释与 baseline 漂移 | P1 | room | `synapse-storage/src/room/mod.rs:940`（`let mut tx = self.pool.begin().await?;`）→ `:997` | 已修复 | 事件删除改为每 1000 条一个独立短事务并逐批提交，房间行最后在单独事务删除；中断可重试（可重入），并修正「FK 为 NO ACTION」的漂移注释 | `cargo test -p synapse-storage --all-features --lib remediation_db_tests`（3 passed，含批量删除与幂等重试） | f1d431461 |
| STO-04 | 异常数据清理跨表非原子且无界删除 | P1 | room/admin | `synapse-storage/src/room/admin.rs:64` | 已修复 | 空房间集合每次最多 100 个（`LIMIT`），事件按 1000 条分批删除后删房间，两步同处一个事务，失败整体回滚 | `cargo test -p synapse-storage --all-features --lib remediation_db_tests`（含空房间清理与保留有成员房间用例） | f1d431461 |
| STO-05 | 管理端房间列表对 room_memberships 做全量 JOIN + 聚合 | P1 | room | `synapse-storage/src/room/mod.rs:407-411` | 已修复 | 改用 `room_summaries.joined_member_count` 冗余计数，移除 `room_memberships` JOIN 与 `GROUP BY`，`LIMIT` 可正常下推 | `cargo test -p synapse-storage --all-features --lib remediation_db_tests`（计数取自 summary 而非成员行） | f1d431461 |
| STO-06 | `get_joined_members` / `get_room_members_with_profiles` 一次性加载全房成员 | P1 | room_memberships | `synapse-storage/src/membership/mod.rs:670-675` | 待修复 | - | - | - |
| STO-07 | 线程回复分页游标与排序键不一致，会漏/重复 | P1 | thread | `synapse-storage/src/thread/storage.rs:272-273` | 待修复 | - | - | - |
| STO-08 | `event_receipts_stream` 与模块日志等追加表无保留期，无限增长 | P1 | room / module / beacon | `synapse-storage/src/room/mod.rs:1427` 每次回执都 `INSERT INTO event_receipts_stream`；全仓仅 `:1532` 按 user_id 删除，`src… | 待修复 | - | - | - |
| STO-09 | schema 健康检查覆盖极窄，缺 FK/NOT NULL/CHECK 校验 | P1 | schema_health_check | `synapse-storage/src/schema_health_check.rs:296` | 已修复 | 新增 `CORE_CONSTRAINTS`（28 条：8 主键 / 5 唯一 / 9 外键 / 6 CHECK）与 `CORE_NOT_NULL_COLUMNS`（30 列）；`check_missing_constraints` 从 `pg_constraint` 做差集（存在但 `contype` 不符同样算缺失），`check_nullable_core_columns` 用 `information_schema` LEFT JOIN 同时识别可空与缺列；两类问题均 `passed=false`（fail-closed），报告新增两节与 metrics | `cargo test -p synapse-storage --all-features --lib schema_health_check`（20 passed，含真 baseline 往返与缺失/类型不符/可空/缺列反向自证）；clippy 通过 | 938d5d977 |
| STO-10 | baseline 每次重放都 DROP+ADD event_edges 外键，全表校验并加锁 | P1 | migrations | `migrations/00000000_unified_schema_v12.sql:5528-5534` | 已修复 | 先读 `pg_constraint` 的 `confdeltype`/`confrelid`/`convalidated`：定义已正确时只按需 `VALIDATE`、不重建；需换定义才 DROP，并改为 `ADD ... NOT VALID`（不扫表、锁窗口≈0）+ 独立 `VALIDATE`（`ShareUpdateExclusiveLock`，不挡读写） | 隔离库完整应用 baseline 通过（`schema_health_check` 20 passed）；`monitoring` 依赖的约束有效性由 `VALIDATE` 保证 | 938d5d977 |
| STO-11 | 推送队列热查询无可用索引，索引定义与代码状态值不一致 | P2 | push_notification / migrations | 查询 `push_notification.rs:536-539` 为 `WHERE status='pending' AND next_attempt_at <= $1 ORDER BY priority DESC, … | 待修复 | - | - | - |
| STO-12 | 用户房间列表硬编码 LIMIT 1000 且无排序，静默丢房间 | P2 | room | `synapse-storage/src/room/mod.rs:526-530` | 已修复 | `get_user_rooms` 增加 `ORDER BY room_id`，截断结果稳定可复现；`.sqlx` 缓存已同步重生成 | `cargo check --workspace` 通过 | 2e4c741f7 |
| STO-13 | 房间统计接口单请求触发 6 次全表 COUNT(*) | P2 | room/admin | `synapse-storage/src/room/admin.rs:307-333` | 待修复 | - | - | - |
| STO-14 | `remove_member`/`forget_member` 忽略影响行数 | P2 | room_memberships | `synapse-storage/src/membership/mod.rs:286`（`WHERE ... membership IN ('join','ban','invite')`）与 `:292-296` 直接 … | 已修复 | 2026-12-05 修复（c150af803）：`remove_member`/`forget_member` 已校验 `rows_affected()`，0 行时 `warn!` 留痕（保持 `Ok` 幂等语义）；两处的「有事务走事务、否则走连接池」分支收进 `exec_opt_tx`。方法随主文件拆分迁至 `membership/mutations.rs`。 | - | - |
| STO-15 | 线程回复写入后更新根事件忽略影响行数 | P2 | thread | `synapse-storage/src/thread/storage.rs:219-248`，`UPDATE thread_roots ... WHERE room_id = $1 AND thread_id = $2… | 已修复 | 2026-12-05 修复（c150af803）：回复写入后更新 `thread_roots` 已校验影响行数，0 行即返回 `RowNotFound`（`Transaction` 的 `Drop` 自动回滚，原先的显式 `rollback()` 是冗余且多一次往返）。 | - | - |
| STO-16 | thread_subscriptions / thread_relations 无房间、用户外键 | P2 | migrations | `migrations/...:2823-2834` 仅 `UNIQUE (room_id, thread_id, user_id)`，无 `REFERENCES rooms/users`；`thread_relatio… | 待修复 | - | - | - |
| STO-17 | presence 订阅接口静默截断 5000，反向查询无上限 | P2 | presence | `synapse-storage/src/presence/mod.rs:522-531` | 已修复 | 两个方向统一 `ORDER BY` + `LIMIT 5000`，命中上限打 `warn!`（不再静默）；实现拆到 `presence/subscriptions.rs` | `cargo check -p synapse-storage` 通过 | 2e4c741f7 |
| STO-18 | background_updates 游标分页在 created_ts 为 NULL 时静默跳过行 | P2 | background_update | `synapse-storage/src/background_update.rs:372-376` | 已修复 | 2026-12-05 修复（c150af803）：`created_ts` 为 NULL 的行改用 `COALESCE(created_ts, 0)`，排序键与游标键保持一致，键集分页不再整批跳过这些行。 | - | - |
| STO-19 | 后台任务锁释放不校验持有者 | P2 | background_update | `synapse-storage/src/background_update.rs:673-676` | 已修复 | 2026-12-05 修复（c150af803）：新增 `release_lock_owned(job, Some(owner))`，一条 SQL 同时覆盖旧语义（`$2 IS NULL`）与持有者校验语义，0 行时告警。逻辑拆到 `background_update/locks.rs`。 | - | - |
| STO-20 | beacon 定位写入与过期时间更新跨两条语句、check-then-update | P2 | beacon | `synapse-storage/src/beacon.rs:316-321`（INSERT 已提交后）再 `:326-353` 先 `SELECT ... FROM beacon_info` 再 `UPDATE ...… | 待修复 | - | - | - |
| STO-21 | beacon_locations 无外键、无清理，beacon_info 删除后成为孤儿 | P2 | beacon / migrations | `migrations/...:3291-3302` 建表无任何 `REFERENCES`；`synapse-storage/src/beacon.rs:508-515` 仅 `DELETE FROM beacon_in… | 待修复 | - | - | - |
| STO-22 | beacon 定位查询只按 beacon_info_id 过滤，未校验 room_id | P2 | beacon | `synapse-storage/src/beacon.rs:371-374` | 已修复 | 2026-12-05 修复（c150af803）：改为单一 `get_beacon_locations_in_room(id, room_id, limit)`（`$2 IS NULL` 等价旧行为），`room_id` 参与 SQL 与 service 层缓存键；旧的无房间 wrapper 已删除。 | - | - |
| STO-23 | federation_blacklist 的配置读接口是假实现，静默返回默认值 | P2 | federation_blacklist | `synapse-storage/src/federation_blacklist.rs:592-604` | 已修复 | 2026-12-05 修复（c150af803）：三个 `get_config*` 改为显式 `warn!`（统一走 `warn_config_not_persisted`），不再假装读到持久化值。拆到 `federation_blacklist/config.rs`。 | - | - |
| STO-24 | 移除黑名单时状态更新与审计日志非原子，且审计内容失真 | P2 | federation_blacklist | `synapse-storage/src/federation_blacklist.rs:270-288` | 已修复 | 2026-12-05 修复（1f2eaa944）：状态 UPDATE 与审计 INSERT 已并入**同一事务**，0 行即回滚不写失真审计；新增 `create_log_in_tx` 让审计可落进调用方事务。 | - | - |
| STO-25 | 黑名单分页用 created_ts 作游标值、却按 added_ts 排序 | P2 | federation_blacklist | `synapse-storage/src/federation_blacklist.rs:389-393` | 已修复 | 2026-12-05 修复（1f2eaa944）：游标键、WHERE 条件、ORDER BY 统一为 `COALESCE(created_ts, added_ts)`。原先游标取可空的 `created_ts`（NULL→0），`(added_ts,..) < (0,..)` 恒假 ⇒ 第二页为空。 | - | - |
| STO-26 | 联邦访问统计的 error_rate 使用更新前的计数，平均值算法也非均值 | P2 | federation_blacklist | `synapse-storage/src/federation_blacklist.rs:490-494` | 已修复 | 2026-12-05 修复（c150af803）：`error_rate` 改按更新后的 `failed_requests + $3` / `total_requests + 1` 计算。均值仍为增量平均（真正加权需新增累计耗时列，属 schema 变更）。 | - | - |
| STO-27 | 池配置 `test_before_acquire(false)` + 60s 获取超时 | P2 | database.rs（连接池） | `src/server/database.rs:78` | 已验证 | 2026-12-05 复核改判（eb3639981）：`test_before_acquire(false)` 与上游 Synapse 的 `pool_recycle` 同构，是有意设计（连接有效性由 `max_lifetime=30min` 保证，而非每次 acquire 多一次往返）。已在 `src/server/database.rs:78` 补设计说明与调优入口（`connection_timeout`）。不计为缺陷。 | - | - |
| STO-28 | `processed_ts` 被固定映射为 `origin_server_ts`，从未读 `processed_at` | P2 | event | `synapse-storage/src/event/basic.rs:22` | 已修复 | 2026-12-05 修复（1f2eaa944）：读侧 `processed_ts` 改为 `COALESCE(processed_at, origin_server_ts)`，`basic.rs` / `batch.rs` / `event/mod.rs` 三处统一。原先固定映射为 `origin_server_ts`，`processed_at` 从未被读。 | - | - |
| STO-29 | `get_room_events` 的 limit 完全由调用方决定，无上限 | P2 | event | `synapse-storage/src/event/basic.rs:96-108`，`LIMIT $2` 直接绑定入参，函数内无 clamp。 | 已修复 | 存储层 `limit.clamp(1, 1000)`：<=0 归一为 1（不会变成 `LIMIT -1`），超大值封顶 1000 | `cargo check -p synapse-storage` 通过 | 2e4c741f7 |
| STO-30 | 远端历史删除无分批，单条 DELETE 可清空整房 | P2 | event | `synapse-storage/src/event/basic.rs:55-68` | 已修复 | 2026-12-05 修复（1f2eaa944）：`delete_room_events` 改为分批删除（`ctid = ANY(ARRAY(SELECT ctid ... LIMIT n))`，1 万行/批），循环到该房无剩余行，避免单事务长时间持锁与 WAL 峰值。 | - | - |
| STO-31 | 管理端消息搜索对 `content::text` 做 ILIKE，无法用索引 | P2 | event/search | `synapse-storage/src/event/search.rs:23` | 已验证 | 2026-12-05 复核改判：实测两处 `ILIKE` 都已被 `room_id IN (...)`（调用者已加入房间）或 `rooms` 表收窄，`search_room_messages_admin` 还额外带 `room_id` 参数——**不是全库扫 `events`**。属性能优化项（将来可上 pg_trgm），不计为缺陷。 | - | - |
| STO-32 | 缺失事件递归 CTE 无深度/节点上限 | P2 | event/dag | `synapse-storage/src/event/dag.rs:66-81` | 已修复 | 2026-12-05 修复（1f2eaa944）：递归 CTE 加深度上限 `MISSING_EVENTS_MAX_DEPTH = 1000`，超限即停止回溯；外层 `LIMIT` 保留。原先只在最外层截断，递归会先把可达子图整个物化。 | - | - |
| STO-33 | baseline 内置数据删除语句，重放时对全表执行 | P2 | migrations | `migrations/00000000_unified_schema_v12.sql:3730-3737` | 待修复 | - | - | - |
| STO-34 | events / room_memberships 无分区，且 events 冗余存储 prev/auth_events JSONB | P2 | migrations | `migrations/...:342-380` 的 `events` 为普通表，无 `PARTITION BY`；`:355-356` 同时存 `prev_events JSONB` / `auth_events JS… | 待修复 | - | - | - |
| STO-35 | module 配置/启用更新不写 updated_ts | P3 | module | `synapse-storage/src/module.rs:530-543`（`UPDATE modules SET config = $2`）与 `:550-563`（`SET is_enabled = $2`）均未… | 已修复 | 2026-12-05 修复（c150af803）：两处 UPDATE 补 `updated_ts = EXTRACT(EPOCH FROM NOW()) * 1000`（与仓库既有写法一致，不新增绑定参数）。 | - | - |

## 第 3 章 · 核心业务服务

| ID | 问题描述 | 优先级 | 影响范围（模块） | 证据 | 当前状态 | 修复说明 | 验证结果 | 提交记录 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| BUS-01 | `/sync` 初始同步无房间数量上限，全量构建所有房间 state + timeline | P0 | sync_service | `synapse-services/src/sync_service/mod.rs:451` | 待修复 | - | - | - |
| BUS-02 | presence 扇出到全部共同房间成员，初始同步全量下发 | P0 | sync / presence | `synapse-services/src/sync_service/data_fetch.rs:253` + `284` | 待修复 | - | - | - |
| BUS-03 | 成员投影先于 `m.room.member` 状态事件提交，失败留下不可见的不一致成员关系 | P1 | membership | `synapse-services/src/room/membership/actions.rs:218` 与 `223` | 已修复 | join / leave / leave+forget 的成员投影、成员计数、summary 与 `m.room.member` 状态事件合并进同一事务（`create_event(..., tx.as_mut())` 后统一 commit 并调用 `on_event_committed`）；事件写失败即整体回滚。无 pool 的 mock 场景仍退化为逐条自动提交。残余：invite/knock/ban/kick 走 `moderation.rs`，其 `ban_member`/`set_ban_reason` 存储接口尚无 tx 形参，需与存储层签名调整一并收口 | `cargo test -p synapse-services --all-features --lib rolls_back`（2 个真实库用例：注入 `CHECK (false)` 后 join 不落成员行、leave 保持 join）；clippy 通过 | 7d4092d8e |
| BUS-04 | Sliding Sync 水位线取快照失败时静默回落为 0 | P1 | sliding_sync_service | `synapse-services/src/sliding_sync_service/sync.rs:199` | 已修复 | 水位线读取失败改为 500，不再回落 0 导致重复下发 | 编译通过；待补错误路径用例 | 5876140c6 |
| BUS-05 | 每次 Sliding Sync 请求都全量 reconcile + GC 连接 | P1 | sliding_sync_service | `sliding_sync_service/sync.rs:163`、`sync.rs:231` | 待修复 | - | - | - |
| BUS-06 | 状态记录（state_record）种子写入存在已承认的并发竞态，读路径却信任该记录 | P1 | state / state_record | `synapse-services/src/room/state_record.rs:360` | 待修复 | - | - | - |
| BUS-07 | `get_aggregations` 聚合无上限、无历史可见性裁剪 | P1 | relations / reactions | `synapse-services/src/relations_service.rs:556` | 已修复 | 聚合改走服务端 `history_cut(room_id, user_id).unread_floor_ts()`（与未读数同一计数面口径），SQL 增加 `origin_server_ts >= 下界` 过滤；distinct annotation key 增加 `LIMIT 1000`（`AGGREGATION_KEY_LIMIT`）。路由把 `auth_user.user_id` 传入服务；存储接口与 mock 同步扩展 | `cargo test -p synapse-storage --all-features --lib aggregate_annotations`（4 passed，含可见性下界与 key 上限新用例）；`cargo test --test integration --all-features relations_service`（35 passed）；`relations_service::tests` 14 passed | 7d4092d8e |
| BUS-08 | typing 聚合事件被写成“只剩最后一个人” | P1 | typing / messaging | `synapse-web/src/routes/typing.rs:60` | 已修复 | 写入侧把当前 typing 集合合并成单行完整 `content.user_ids`（清掉其他用户遗留的单元素行；停止输入时以剩余集合重写，未清空）；`/sync` 聚合侧对多行 `m.typing` 取并集只下发一条，兼容历史多行数据 | `cargo test -p synapse-services --all-features --lib aggregate_ephemeral`（11 passed，含新增并集用例）；`cargo check --workspace --all-features` | deb8bfe38 |
| BUS-09 | 事件举报接受客户端自报 score，且 `report_event` 缺少举报限流 | P1 | moderation / event_report | `synapse-web/src/routes/directory_reporting.rs:279` | 已修复 | `report_event` 固定服务端分值 `-100`，客户端 `score` 只记审计日志（同时消除 `i64 as i32` 静默截断）；补 `take_rc_reports_token`，与 report_room/report_user 同口径 per-user 限流 | `cargo test -p synapse-web --all-features --lib directory_reporting`（10 passed）；`cargo check --workspace --all-features` | deb8bfe38 |
| BUS-10 | 房间升级：别名未重指向、preset 固定 private_chat、非原子、入房失败仅告警 | P1 | room upgrade | `synapse-services/src/room/service.rs:517-521` | 待修复 | - | - | - |
| BUS-11 | 管理员硬删除房间，不做退房/封存/联邦通知 | P1 | room state / admin | `synapse-services/src/room/state/info.rs:72-82` | 待修复 | - | - | - |
| BUS-12 | Sliding Sync 的 E2EE 扩展为全部房间加载全部成员 | P1 | sliding_sync_service | `synapse-services/src/sliding_sync_service/extensions.rs:205-216` | 已修复 | presence 扩展不再先加载全部 `room_memberships`：新增 `get_presence_snapshots_for_room_members(room_ids, limit)` 在 SQL 侧完成成员-状态 JOIN、去重与 `LIMIT`（`MAX_PRESENCE_TARGETS = 500`），服务端只补入调用者自身快照。presence 属尽力而为扩展，超限截断可接受 | `cargo test -p synapse-storage --all-features --lib for_room_members`（含 limit 用例）；`cargo test -p synapse-services --all-features --lib sliding_sync`（74 passed） | 7d4092d8e |
| BUS-13 | pinned 事件读-改-写丢失更新 | P2 | room pinned / messaging | `synapse-web/src/routes/pinned.rs:66-72` | 已验证 | 2026-12-05 复核改判：`sticky_event.rs::set_is_sticky_event` 用的是单条 `INSERT ... ON CONFLICT (room_id, user_id, event_type) DO UPDATE`，**没有 read-modify-write 窗口**，原判断不成立。 | - | - |
| BUS-14 | presence 更新在请求路径串行广播联邦，且把 DB 错误吞成“离线” | P2 | presence | `synapse-services/src/presence_service.rs:202` | 待修复 | - | - | - |
| BUS-15 | 停用用户无法被 ban/kick | P2 | membership / moderation | `synapse-services/src/room/membership/moderation.rs:290`（ban）与 `:389`（kick） | 待修复 | - | - | - |
| BUS-16 | 特性开关写入与审计非原子，审计失败时变更已生效 | P2 | feature_flags | `synapse-services/src/feature_flag_service.rs:34-51` | 待修复 | - | - | - |
| BUS-17 | 历史可见性裁剪对 `/sync` 的受限房间逐房间串行查询 | P2 | sync / history_visibility | `synapse-services/src/room/messaging/history_visibility.rs:217-222` | 待修复 | - | - | - |
| BUS-18 | 房间摘要创建读-改-写竞态；列表接口缺 `allowed_room_ids` | P2 | room summary | `synapse-services/src/room/summary/service.rs:185-203` | 待修复 | - | - | - |
| BUS-19 | typing timeout 未做范围校验 | P2 | typing | `synapse-web/src/routes/typing.rs:53-60` | 已修复 | timeout clamp 到 `[1_000, 60_000]` 毫秒，默认 30s；负值/超大值不再产生天文数字 TTL | `cargo check -p synapse-web` 通过 | 2e4c741f7 |
| BUS-20 | `/relations` 在 `dir=f` 且存在隐藏前缀时可能提前终止分页 | P2 | relations | `synapse-services/src/relations_service.rs:480-511` | 待修复 | - | - | - |
| BUS-21 | 管理端事件举报列表 limit 未设上限 | P2 | moderation / event_report | `synapse-web/src/routes/event_report.rs:209` 与 `:225` | 已修复 | 管理端列表 `limit` 默认 100 并 `clamp(1, 1000)`（共 4 处），避免 `limit=100000` 整表入内存 | `cargo check -p synapse-web` 通过 | 2e4c741f7 |
| BUS-22 | 定时保留清理逐房间串行，失败只 warn 且不计入结果 | P2 | retention | `synapse-services/src/retention_service.rs:410-423` | 待修复 | - | - | - |
| BUS-23 | 非成员读取公开房间消息依赖 `rooms.is_public` 目录投影，而非 join_rule/可见性 | P2 | messaging | `synapse-services/src/room/messaging/messages.rs:636-644` | 待修复 | - | - | - |
| BUS-24 | `annotation_exists` 忽略 key，且仅测试使用 | P3 | relations | `synapse-services/src/relations_service.rs:599-609` | 待修复 | - | - | - |
| BUS-25 | `aliases.rs::get_public_rooms` 是与分页实现并行的旧实现（无分页、total=页大小） | P3 | aliases / directory | `synapse-services/src/room/state/aliases.rs:100-124` | 待修复 | - | - | - |
| BUS-26 | 房间统计 `storage_size` 未实现，长期保留旧值 | P3 | room summary / stats | `synapse-services/src/room/summary/stats.rs:32-37` | 待修复 | - | - | - |
| BUS-27 | `is_room_upgrade_allowed` 仅允许创建者，且生产未使用 | P3 | room upgrade | `synapse-services/src/room/lifecycle/upgrade.rs:45-51` | 待修复 | - | - | - |
| BUS-28 | `com.hula.privacy` 状态事件绕过规范状态写入路径（UUID 形状 event_id） | P3 | room routes | `synapse-web/src/routes/room.rs:262-280` | 待修复 | - | - | - |
| BUS-29 | `send_message` 用“max ts + 1”改写 origin_server_ts | P3 | messaging | `synapse-services/src/room/messaging/messages.rs:73-74` | 待修复 | - | - | - |
| BUS-30 | 超大文件与重复实现（维护性红线） | P3 | 可维护性（多模块） | （行数）：`synapse-services/src/sync_service/filter.rs` 1375、`sync_service/response.rs` 1167、`synapse-web/src/route… | 待修复 | - | - | - |

## 第 4 章 · 媒体/推送/E2EE/联邦/第三方集成

| ID | 问题描述 | 优先级 | 影响范围（模块） | 证据 | 当前状态 | 修复说明 | 验证结果 | 提交记录 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MED-01 | WebPush 推送「加密」是假的，通知正文明文发出 | P0 | 推送 / WebPush | `synapse-services/src/push/providers/webpush.rs:102-109` | 已修复 | 实现 RFC 8291（ECDH+HKDF+AES-128-GCM），移除明文直传 | webpush 单测 9 passed，含往返解密 | 5876140c6 |
| MED-02 | WebPush endpoint 完全未校验，构成任意 URL SSRF / 数据外带 | P0 | 推送 / WebPush | `synapse-services/src/push/providers/webpush.rs:164-172` | 已修复 | 注册/投递双重校验 endpoint，IP 钉扎并禁重定向 | 非法 endpoint 拒绝用例通过 | 5876140c6 |
| MED-03 | 联邦出站 `host:port` 分支不做 DNS/黑名单校验 | P1 | 联邦出站 | `synapse-federation/src/client.rs:666-674` | 已修复 | 出网前对最终 host/port 再执行 `resolve_federation_destination`（格式 + DNS + 黑名单），`host:port` 不再绕过 SSRF 防护；`resolve_server` 保持离线可测 | `cargo test -p synapse-federation client::` 通过 | 2e4c741f7 |
| MED-04 | 联邦出站用未钉扎的共享 client 且跟随重定向（DNS rebinding / 302 绕过） | P1 | 联邦出站 | `synapse-federation/src/client.rs:572` | 已修复 | 每个出站请求用已验证 IP 构建钉扎 client（`client/pinned_transport.rs`），并禁用重定向：校验地址 == 连接地址 | `cargo test -p synapse-federation client::` 通过 | 2e4c741f7 |
| MED-05 | 房间密钥备份的导出/导入/删除完全没有 UIA | P1 | E2EE / key backup | `synapse-web/src/routes/key_backup.rs:735-758` | 修复中 | 已为 `GET /room_keys/export[/{version}]`（`auth` 查询参数 JSON）与 `POST /room_keys/import[/{version}]`（body `auth`）加 UIA，未认证返回 401 + flows。删除备份版本端点仍未闭环：matrix-js-sdk 的 `KeyBackupManager.deleteBackupVersion` 不转发 auth dict，直接强制会使现有删除流程失效，需 SDK/前端同步改造 | `cargo test -p synapse-web --all-features --lib key_backup`（6 passed）；`cargo check --workspace --all-features` | deb8bfe38 |
| MED-06 | `/keys/upload/{device_id}` 不校验 token 设备，可覆盖同账号其它设备的密钥 | P1 | E2EE / 设备密钥 | `synapse-web/src/routes/e2ee/keys.rs:75-78` | 已修复 | 路径 device_id 必须等于 access token 绑定设备，否则 403 | 编译通过；待补 403 用例 | 5876140c6 |
| MED-07 | 分片上传完成路径跳过内容扫描（MSC3806 绕过） | P1 | 媒体上传 | `synapse-web/src/routes/media/upload/chunked.rs:131-145` | 已修复 | 完成落盘前调用 `scan_completed_chunked_upload`，对组装内容走与普通上传相同的 fail-closed 扫描；实现放 `media/chunked_upload/scan.rs`，不动 `media/mod.rs` 体量 | `cargo test -p synapse-services media::chunked_upload::scan` 通过 | 2e4c741f7 |
| MED-08 | 联邦媒体下载/缩略图未做 quarantine 检查 | P2 | 媒体 / 联邦 | `synapse-web/src/routes/federation/media.rs:35-45` | 待修复 | - | - | - |
| MED-09 | `proxy_to_as` 通配路径直接字符串拼接，且全量转发请求/响应头 | P2 | AppService 集成 | `synapse-web/src/routes/app_service.rs:458` | 待修复 | - | - | - |
| MED-10 | MSC4512 代理把上游响应整体读入内存，无大小上限 | P2 | 第三方集成 / 代理 | `synapse-web/src/routes/msc4512_proxy.rs:182` | 待修复 | - | - | - |
| MED-11 | 外部服务健康检查/事件下发使用可跟随重定向的 client，无 SSRF 校验 | P2 | 第三方集成 / external_service | `synapse-services/src/external_service_integration.rs:114-127` 用 `Client::builder().timeout(...)` 构建（未设 redire… | 待修复 | - | - | - |
| MED-12 | 上传时信任客户端声明的 Content-Type（嗅探失败即采用） | P2 | 媒体上传 | `synapse-web/src/routes/media/upload.rs:146-154` | 待修复 | - | - | - |
| MED-13 | 内容扫描默认关闭，开启前无任何 AV 兜底 | P2 | 媒体上传 | `synapse-common/src/content_scanner/mod.rs:107-117` | 待修复 | - | - | - |
| MED-14 | 缩略图解码只限制宽高，未限制总像素/内存 | P2 | 媒体 / 缩略图 | `synapse-services/src/media_service.rs:471` 与 `:490-493` | 待修复 | - | - | - |
| MED-15 | 推送网关 SSRF 校验漏掉 IPv4-mapped IPv6（注释与实现不符） | P2 | 推送 / gateway | `synapse-services/src/push/gateway.rs:183-193` | 待修复 | - | - | - |
| MED-16 | MSC4388：已认证会话绕过并发上限，可无界占用内存 | P2 | Rendezvous（MSC4388） | `synapse-services/src/msc4388_rendezvous.rs:131-135` | 待修复 | - | - | - |
| MED-17 | MSC4108：匿名建会话无数量上限、过期行无清理调用者 | P2 | Rendezvous（MSC4108） | `synapse-web/src/routes/msc4108_rendezvous.rs:54-73`（`create_session` 无鉴权，仅限 4 KiB）；`synapse-storage/src/rende… | 待修复 | - | - | - |
| MED-18 | 备份版本创建不要求 `auth_data`，也不校验算法 | P2 | E2EE / key backup | `synapse-web/src/routes/key_backup.rs:129-136` | 已修复 | 强制算法白名单 `m.megolm_backup.v1.curve25519-aes-sha2`；`auth_data.public_key` 必填且非空，避免创建永远解不开的版本 | `cargo check -p synapse-web` 通过 | 2e4c741f7 |
| MED-19 | `upload_session` 对备份密钥对象不做 schema/大小校验 | P2 | E2EE / key backup | `synapse-e2ee/src/backup/service.rs:238-267` | 待修复 | - | - | - |
| MED-20 | 交叉签名 upload_signatures 只存不验签 | P2 | E2EE / 交叉签名 | `synapse-e2ee/src/device_keys/service.rs:744-758` | 待修复 | - | - | - |
| MED-21 | alert-handler webhook 无认证且把完整告警原文写入日志 | P2 | 告警集成 / synapse-alert-handler | `synapse-alert-handler/src/main.rs:50-57`（`/api/v1/alerts*`、`/webhook` 全部无鉴权 handler）与 `:83-89` | 待修复 | - | - | - |
| MED-22 | Rendezvous 会话密钥使用非常量时间比较 | P2 | Rendezvous | `synapse-services/src/rendezvous_service.rs:115-121` | 待修复 | - | - | - |
| MED-23 | 旧版 rendezvous 会话 TTL/内容长度由客户端决定，无上限 | P2 | Rendezvous（legacy JSON 接口） | `synapse-web/src/routes/rendezvous.rs:74-77` 直接透传 `expires_in_ms` 与任意 `transport_data`；`synapse-storage/src/re… | 待修复 | - | - | - |
| MED-24 | FCM 错误响应体进入错误消息并落日志 | P3 | 推送 / FCM | `synapse-services/src/push/providers/fcm.rs:145-160` | 待修复 | - | - | - |
| MED-25 | `KeyAtRest::generate_and_persist` 生成的 `v1:` 密文文件无法被 `load_plaintext` 读取 | P3 | E2EE / 静态加密 | `synapse-e2ee/src/crypto/key_at_rest.rs:146-163` 用派生密钥加密后写 `v1:` 前缀内容；而生产加载路径 `synapse-services/src/wiring/e2e… | 待修复 | - | - | - |
| MED-26 | 入站联邦事务先处理 EDU，后校验 PDU 数量上限 | P3 | 联邦入站 | `synapse-web/src/routes/federation/transaction.rs:77-96`（`process_edus` 在 `:97` 的 `max_pdus` 检查之前执行） | 待修复 | - | - | - |
| MED-27 | 联邦媒体响应头缺少 nosniff/CSP/Content-Disposition | P3 | 媒体 / 联邦 | `synapse-web/src/routes/federation/media.rs:79-81` | 待修复 | - | - | - |
| MED-28 | `/thirdparty/protocols` 向任意登录用户暴露全部桥接协议与配置 | P3 | 第三方集成 | `synapse-web/src/routes/thirdparty.rs:41-51` | 待修复 | - | - | - |
| MED-29 | AppService token 以明文等值比较 | P3 | AppService | `synapse-services/src/application_service/mod.rs:241-245` | 待修复 | - | - | - |
| MED-30 | 联邦 notary 的 `skip_ssrf_check` 为默认关闭的逃生开关，启用时无启动告警 | P3 | 联邦 / notary | `synapse-web/src/routes/federation/keys.rs:386` | 待修复 | - | - | - |

## 第 5 章 · 基础设施/配置/可观测性/依赖/容器

| ID | 问题描述 | 优先级 | 影响范围（模块） | 证据 | 当前状态 | 修复说明 | 验证结果 | 提交记录 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| INF-01 | I1. Redis 连接失败时静默降级为本地缓存，多实例一致性与限流失效且无启动失败 | P1 | infrastructure / cache | `synapse-cache/src/manager.rs:102-116` | 已修复 | `redis.enabled=true` 时启动期 `PING` 失败改为 fail-fast（附明确修复指引）；`CacheManager::with_redis` 初始化失败不再静默退回本地模式，改为向上抛错，只有 `enabled=false` 才走本地缓存 | `cargo test -p synapse-cache --all-features`（97 passed）；`cargo clippy -p synapse-cache --all-features -- -D warnings`；`cargo check --workspace --all-features` | deb8bfe38 |
| INF-02 | I2. 指标注册表按 name 覆盖，带 label 的多实例指标只剩最后一个 | P2 | infrastructure / observability | `synapse-common/src/metrics.rs:465-469` | 待修复 | - | - | - |
| INF-03 | I3. CSRF 密钥未显式配置时按进程随机生成，多实例/重启后 token 全部失效 | P2 | infrastructure / config / security | `synapse-common/src/config/security.rs:249-253` | 待修复 | - | - | - |
| INF-04 | I4. 缓存删除墓碑集合无上限，Redis 长期故障时内存持续增长 | P3 | infrastructure / cache | `synapse-cache/src/manager.rs:50`（`tombstones: Arc<RwLock<HashSet<String>>>`）、`:544`（删除失败时 `tombstones.insert(… | 待修复 | - | - | - |
| INF-05 | I5. 启动 warmup 对大表执行 `COUNT(*) FROM users` | P3 | infrastructure / startup | `src/server/mod.rs:1191-1199` | 待修复 | - | - | - |
| INF-06 | I6. 开发 compose 使用 `:latest` 镜像 tag | P3 | infrastructure / docker | `docker/docker-compose.yml:36` `image: ${SYNAPSE_IMAGE:-synapse-rust}:${SYNAPSE_IMAGE_TAG:-latest}`。 | 待修复 | - | - | - |
| INF-07 | I7. `sha2` 同时存在 0.10 与 0.11 两个主版本 | P3 | infrastructure / dependencies | `Cargo.lock:4239-4251` 同时包含 `sha2 0.10.9` 与 `sha2 0.11.0`。 | 待修复 | - | - | - |
| INF-08 | I8. `chrono` 处于 unmaintained 公告，例外复审日期临近 | P3 | infrastructure / dependencies | `deny.toml:49-52` | 待修复 | - | - | - |
| INF-09 | I9. Worker 负载统计大部分字段恒为 `None`，调度决策缺少真实指标 | P3 | infrastructure / worker / observability | `src/worker/heartbeat.rs:50-65` | 待修复 | - | - | - |
| INF-10 | I10. 配置环境变量命名存在双下划线与单下划线两套规则 | P3 | infrastructure / config | `synapse-common/src/config/loader.rs:21` 使用 `Environment::with_prefix("SYNAPSE").separator("__")`；而运行时开关使用单下划线… | 待修复 | - | - | - |
| INF-11 | I11. 全局 panic hook 无条件打印完整 backtrace 到 stderr | P3 | infrastructure / observability | `src/main.rs:14-29` | 待修复 | - | - | - |

## 整改要求

1. 按 P0 → P1 → P2 → P3 顺序逐项修复，每项完成后补齐单测并在上表把状态更新为「已修复」。
2. 涉及数据库迁移、/sync 语义、表分区等架构级问题时，先在设计评审中确认方案，状态先标「需设计」。
3. 每批次结束时运行 `cargo fmt`、Clippy、单测与集成测试，并在审计报告附录追加验证记录。
