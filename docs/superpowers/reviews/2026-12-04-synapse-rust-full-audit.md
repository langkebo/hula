# synapse-rust 后端全量深度审计报告

> 审计对象：`/Users/ljf/Desktop/hu_ts/synapse-rust`
> 代码基线：`ae6e31ce4`（审计时工作区无未提交改动）
> 章节复核快照：`9a8cfa4cf`；整改终态：`cf0d101e8`（2026-12-05，含终验补丁 `55e45bb32` / `b97d3b94a`）；**最新复核快照：`4aa8cd3a1`（2026-12-11 七次复核；`de13a253b..4aa8cd3a1` 共 90 个提交，工作区有 `client_push_service` 拆分 WIP）**
> 审计日期：2026-12-04；复核修订：2026-12-05、2026-12-06（两次）、2026-12-07（两次）、2026-12-11
> 审计方式：只读静态审计（逐文件读码 + 与迁移 DDL 比对），未修改仓库、未执行 git 写操作；复核阶段对照后续提交逐条验证修复状态
> 排除范围：阅后即焚（burn-after-read）模块及其 admin 死信路由、媒体清理与 sweep 逻辑（已在既有专项文档中审过）

## 修订说明与状态图例

本报告第 1–7 章保留 **2026-12-04 只读审计** 的原始编号与分级快照（共 134 项），以便与历史结论逐条对照；2026-12-05 复核时为每条补充了 **复核状态**，并修正了与基线代码不符的描述。状态图例：

| 状态 | 含义 |
| :--- | :--- |
| **仍存在** | 复核快照 `9a8cfa4cf` 中问题仍可复现 |
| **已修复** | 已有代码提交闭环，附提交号 |
| **部分修复** | 主路径已修，残余分支、配置或端点仍未覆盖 |
| **基线误报** | 原描述与基线代码不符，已改写或撤回 |
| **待验证** | 依赖外部环境或部署配置，静态审计无法定论 |

> 复核期间已落地的修复批次见附录 A–I。分级统计与第 6 章路线图已按复核结论同步：M4（第 1 章）与 I2（第 5 章）由原始快照的中危下调为低危（M4 因默认配置已全锚定、非默认可利用而下调；I2 因同名 gauge 覆盖在当前生产装配下无可观测影响而下调）。按条目实测，第 1 章中危 12→11、低危 10→11，第 5 章中危 2→1、低危 8→9，全仓中危 65→63、低危 33→35（总数仍为 134）。
>
> 复核期间工作区并行会话又提交了 `9a8cfa4cf`（鉴权与信息披露低危收口），本报告快照随之推进到该提交：第 1 章 M12（WEB-18，部分）、L6（WEB-24）、L7（WEB-25）、L9（WEB-27）已闭环；L1（WEB-19）经复核改判为**不成立**（`Claims` 已含必填 `jti` 且默认 UUID 生成，原证据漏看该字段）。
>
> **整改最终状态（2026-12-06 三次复核，快照 `570846d7c`）**：原 134 项中 **128 项已修复 + 5 项经复核改判为「已验证（不成立/设计选择）」+ 1 项（STO-34）已完成阶段 1（`room_memberships` HASH 分区，`35548ee27`）并保留阶段 2（`events` 分区）按容量门禁延期**；安全类问题 **0 项待修复/修复中**，严重（P0）与高危（P1）仍全部清零。2026-12-05 设计方案的 7 项「需设计」已有 6 项落地 —— WEB-09/WEB-08（`df29a0136`）、WEB-07（`2e2436175`）、STO-16/21/33（`703d079a4`）及约束回归测试（`d01b8a0da`）；STO-34a 以 `f54378fb3`、STO-34b 阶段 1 以 `35548ee27` 并入 main，本地全流程演练记录与 staging runbook 已补（`391caab0c`/`e89eae76e`/`906f6ae55`），容量/EXPLAIN 脚本已适配分区（`82b8a904e`）。收尾主体提交为 `cf0d101e8`，完整闭环明细见 **附录 J**，最新未完成任务清单见 **附录 L**，逐条跟踪见 [2026-12-04-synapse-rust-remediation-tracker.md](./2026-12-04-synapse-rust-remediation-tracker.md)。复核补充项 **4-R1/2-R1**（`32c8c5af7`）、**3-R1/3-R2/3-R3/3-R4**（`d55050ad2`）与 2026-12-05 后新增链路安全复审（`142d04060`/`4d6408674`/`ab0a88981`）均已闭环。**原 3 个工程阻塞已于 `5a94993d4` 全部清零**：文件体积棘轮 PASS（183/183）、clippy allow 棘轮 PASS（0 未说明）、`synapse-storage` lib 全量 **1964 run / 1964 passed / 2 skipped**（`--test-threads 4`，1910s）；分区计数漂移 16 已随 `570846d7c` 修复。本轮之前的状态记录见 L.3 第 1–4 行历史列。

**2026-12-07 五次复核（`d11575cd2`）增量**：`5a94993d4..d11575cd2` 共 5 个提交 —— `8ad14e1cf` 依赖升级使重复版本组 31→25（BE-21 部分改善）、`4f720316f` 将 `events` 落地为 HASH(event_id) 16 分区（STO-34b 阶段 2 完成，与原设计 §8.6/§8.7 的 RANGE 建议不一致，已在设计文档回填决策）、`322845f1f` 落地 FULL_REVIEW §7 跟进项、`05ef45558` 同步路由台账派生产物、`d11575cd2` 为 release 部署补 `security.csrf_secret`（INF-03）。门禁脚本 8 项复跑全绿，`cargo check --workspace --all-features`、`cargo clippy --workspace --all-targets --all-features -D warnings`、`cargo fmt --check` 通过；定向测试（BUS-01/06 9/9、storage 分区/健康/锁 23/23、`database_integrity_tests` 6/6）全绿；全量 workspace `nextest` 仍未复跑（附表 L.3 第 11 行）。

**六次复核（`ac68f194c`，2026-12-07）**：仅文档/注释增量（3 文件，+25/−14），无行为变更；门禁 8 项复跑全绿。当前仍存在的问题与未完成任务见 **L.5**（staging 分区演练、远端成员 device_list、workspace 全量 nextest、真实 E2E 未进 CI、25 组上游重复依赖等）；preflight 响应快照漂移已于 2026-12-07 修复。

## 执行摘要

### 总体结论

这是一套分层清晰、工程化程度较高的 Rust Matrix homeserver：`route → service → storage` 三层边界明确，CI 门禁覆盖格式、Clippy、SQLx 静态化、迁移一致性、路由账本、依赖审计、模糊测试容器安全扫描等，安全基线（CORS 生产通配符启动期 fatal、CSRF、限流、token 撤销语义、Argon2id 参数、联邦验签防重放）明显高于多数自研 homeserver。

但基线排查共记录 **134 项问题**（**6 项严重、30 项高危**）。截至复核快照 `9a8cfa4cf`，严重项主路径均已闭环（3-S1 尚余初始同步分页游标）、多数高危已修复；已复核条目的进展见各章「复核状态」，未标注状态者表示复核期未改动。基线风险并非集中在单点，而是呈现五个系统性模式（下图为基线画像）：

1. **认证旁路入口不一致**：`/login` 有锁定与管理员 MFA，但 CAS 登录、内置 OIDC 登录、UIA 密码阶段三个同样校验密码的入口未接入，形成一致的绕过路径。
2. **“校验存在但未生效”**：`registration_token`、`enable_registration_captcha`、`admin_mfa_shared_secret`、UIA 邮箱阶段的 `sid/token`、schema 健康检查的约束覆盖，都存在配置或代码但实际不产生约束。
3. **部分写入 / 非事务**：成员投影先提交后写成员事件、推送队列 `SKIP LOCKED` 脱离事务、特性开关与审计日志、联邦黑名单与审计日志、房间升级，均可能在失败时留下不可回滚的不一致。
4. **无界加载与放大**：`/sync` 初始同步、presence 扇出、全房成员加载、事件聚合、代理响应整体入内存、DAG 递归 CTE，均可被大房间/大账号放大为内存与 DB 压力。
5. **追加表无保留期、热表无分区**：`events`、`room_memberships`、`event_receipts_stream`、`module_execution_logs`、`spam_check_results`、`beacon_locations`、`rendezvous_session` 只写不清，长期运行后必然膨胀。

### 分级统计

| 章节 | 模块域 | 严重 | 高危 | 中危 | 低危 | 小计 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| 第 1 章 | Web 边界与认证/会话/权限 | 1 | 5 | 11 | 11 | 28 |
| 第 2 章 | 存储 / 事务 / 迁移 / 数据库设计 | 1 | 9 | 24 | 1 | 35 |
| 第 3 章 | 核心业务服务（房间/同步/消息/在线状态） | 2 | 10 | 11 | 7 | 30 |
| 第 4 章 | 媒体 / 推送 / E2EE / 联邦 / 第三方集成 | 2 | 5 | 16 | 7 | 30 |
| 第 5 章 | 基础设施 / 配置 / 可观测性 / 依赖 / 容器 | 0 | 1 | 1 | 9 | 11 |
| **合计** | | **6** | **30** | **63** | **35** | **134** |

### 最需要立即处理的 12 项（跨域）

| # | 问题 | 等级 | 位置 |
| :-- | :--- | :--- | :--- |
| 1 | UIA `m.login.email.identity` 不校验 `sid/token`，持任意 access token 即可无密码删设备/换 cross-signing 密钥/注销账号 | 严重 | `synapse-services/src/uia_service.rs:400-437` |
| 2 | WebPush “aes128gcm 加密”实为明文拷贝，通知正文交给第三方推送服务 | 严重 | `synapse-services/src/push/providers/webpush.rs:102-109` |
| 3 | WebPush endpoint 任意 URL，未校验且跟随重定向，构成可外带消息内容的 SSRF | 严重 | `synapse-services/src/push/providers/webpush.rs:164-172` |
| 4 | 推送队列 `FOR UPDATE SKIP LOCKED` 不在事务内，多 Pod 会取到同一批任务重复推送 | 严重 | `synapse-storage/src/push_notification.rs:539` |
| 5 | presence 扇出全部共同房间成员，**初始同步扇出目标集无上限**（增量侧已按规范化状态去重） | 严重 | `synapse-services/src/sync_service/data_fetch.rs:253,284,294` |
| 6 | `/sync` 初始同步无房间数量/字节上限，全量构建所有房间 state + timeline | 严重 | `synapse-services/src/sync_service/mod.rs:451` |
| 7 | CAS 登录完全绕过登录锁定与管理员 MFA | 高危 | `synapse-web/src/routes/cas/login.rs:219-242` |
| 8 | 管理员 MFA 在密码校验前执行且失败不计数，可枚举管理员并无限猜 TOTP | 高危 | `synapse-web/src/routes/auth_compat/login.rs:268-270`、`synapse-web/src/utils/admin_auth.rs:145-158` |
| 9 | 刷新令牌复用检测按 `device_id` 跨用户撤销，任意用户可让全站同名设备掉线 | 高危 | `synapse-services/src/auth/session.rs:197-200`、`synapse-storage/src/token.rs:255-262` |
| 10 | 联邦出站 `host:port` 分支不做 DNS/黑名单校验，且共享 client 跟随重定向，SSRF 可绕过 | 高危 | `synapse-federation/src/client.rs:666-674`、`:572` |
| 11 | 成员投影先提交、`m.room.member` 事件后写，失败留下“幽灵成员” | 高危 | `synapse-services/src/room/membership/actions.rs:218-223` |
| 12 | 分片上传完成路径完全跳过内容扫描，开启 ClamAV 也可被绕过 | 高危 | `synapse-web/src/routes/media/upload/chunked.rs:131-145` |

**12 项复核状态（2026-12-05 终态，快照 `cf0d101e8`）**：第 1–5、7–12 项均已修复；第 6 项（BUS-01）已修复并设首屏房间数上限，但静默截断且无分页游标，作为残余风险记录在附录 J.6；第 11 项（BUS-03）的 join/leave/forget 与 moderation（invite/knock/ban/kick）路径均已事务化，先写投影的窗口已消除。第 10 项由 `2e4c741f7`（MED-03/04）闭环：出网前 DNS + 黑名单校验并钉扎已验证 IP、禁止重定向；`resolve_server` 的 `host:port` 分支仍只做格式校验，但连接目标由 pinned client 重新校验。修复批次见附录 A–J。

### 值得肯定的设计（避免误报）

- **token 撤销链路自洽**：`is_revoked` + 黑名单 + 30s 短缓存，改密/删设备/登出/复用检测都会失效缓存。
- **CORS 生产通配符会在启动期直接 fatal**，不会静默放过。
- **CSRF token** 使用会话绑定 + `secure_compare` + TTL；尽管存在 fail-open 边界（见 1-M5），主体实现正确。
- **登录锁定 fail-closed**（Redis 不可用默认拒绝登录），退避窗口不随重试顺延。
- **密码哈希** 默认 Argon2id m=64MiB / t=3 / p=1。
- **IP 归属** 使用 `rightmost_untrusted_hop` + `trusted_proxies` + 默认不信任转发头，阻断 `X-Forwarded-For` 伪造。
- **联邦验签** 已覆盖 origin/destination 校验、canonical JSON、去重缓存键含签名、只缓存成功结果、server key 自签名校验与 SSRF IP 钉扎。
- **媒体本地路径穿越与 URL 预览 SSRF** 已按“解析 → IP 钉扎 → 禁重定向”实现正确。
- **Docker 运行时非 root（UID 1000）、HEALTHCHECK、基础镜像 digest 固定**。

# 第 1 章  Web 边界与认证安全

## synapse-rust — HTTP 边界层 + 认证/会话/权限 安全审计报告

- 审计对象：`/Users/ljf/Desktop/hu_ts/synapse-rust`（只读审计，未修改任何文件、未执行 git 操作）
- 范围：`synapse-web/src/routes/**`、`synapse-web/src/middleware/**`、`synapse-web/src/utils/{login_lockout,ip,admin_auth*}.rs`、`synapse-services/src/auth/**`、`synapse-services/src/{uia_service,saml_service,captcha_service,builtin_oidc_provider}.rs`、federation X-Matrix 验签
- 排除：burn_after_read / 阅后即焚相关代码
- 结论口径：每条均为实际读码后的判断；无法用静态读码确证可利用性的标注「待验证」并说明原因

### 总体判断

这套代码的安全基线明显高于一般自研 homeserver：CORS 生产模式通配符会在启动期 fatal、CSRF/限流/超时/体积限制齐全、token 撤销语义（`is_revoked` + 黑名单 + 30s 短缓存）自洽、federation 验签含 XSW 与重放保护、UIA 会话单次消费、OIDC 回调有「localpart 已被占用但未绑定」的账号接管防护。

真正的问题集中在三类：
1) **旁路入口的一致性缺失**：`/login` 做了锁定 + 管理员 MFA，但 CAS 登录、内置 OIDC 登录、UIA 密码阶段三个「同样校验用户名密码」的入口没有接入锁定/MFA，形成一致的旁路。
2) **UIA 邮箱阶段是"装饰性"校验**：`m.login.email.identity` 只校验「用户有任意一个已验证邮箱」，不校验 sid/client_secret/token，导致持有一个 access token 即可无密码完成删设备/加 3PID/换 cross-signing 密钥/签发 login token/注销账号。
3) **运维门禁存在「配置存在但未生效」**：`enable_registration_captcha`、`registration_token`、`allow_guest_access` 三处在注册路径上均未被消费。

---

### 问题清单

#### 【严重】S1. UIA `m.login.email.identity` 阶段可伪造，持有 access token 即可无密码完成敏感操作

- 模块：`synapse-services/src/uia_service.rs`（UIA 核心）
- 等级：严重
- 复核状态：**已修复**（`5876140c6`，2026-12-04）——`m.login.email.identity` 已从所有 UIA flow 移除，敏感操作只能走真实密码/SSO 阶段（附录 A）。
- 证据：
  - `synapse-services/src/uia_service.rs:400` `let threepid_creds = auth.get("threepidCreds").or_else(|| auth.get("threepid_creds"));`
  - `synapse-services/src/uia_service.rs:408-421` 仅检查 `sid` / `client_secret` 是「非空字符串」，不查库、不校验 token、不校验归属
  - `synapse-services/src/uia_service.rs:431` `let has_verified_email = user_threepids.iter().any(|t| t.medium == "email" && t.is_verified);`
  - `synapse-services/src/uia_service.rs:564-566` `"m.login.email.identity" => { self.verify_email_identity_stage(...) }`
- 问题描述：`verify_email_identity_stage` 的注释声称"validates the threepidCreds structure against the HS-managed validation session when available"，但实现只做了 JSON 结构与非空校验，随后判定"该账号有任意一个已验证邮箱"即 `Ok(())`。任何攻击者只要提交 `{"type":"m.login.email.identity","threepidCreds":[{"sid":"1","client_secret":"x"}]}` 就能通过该阶段。而该阶段被列为以下全部流程的**替代**流程（`uia_service.rs:63,71,79,87,98,110,118`）：改密 UIA、删除设备、注销账号、`login/get_token`、添加 3PID、上传 cross-signing 密钥。相比 `m.login.password` 阶段（真正调用 `verify_user_credentials`），邮箱阶段等于"零证明"。
- 潜在影响：攻击者只需窃取一个**低价值** access token（例如只读分享、短期会话、备份中的 token），无需知道密码即可：签发新的 login token（长期持久化）、删掉用户其它设备、添加新的邮箱/手机（后续可走邮件改密）、替换 cross-signing 主密钥（对后续 E2EE 会话做 MITM）、注销账号。这把"部分凭证泄露"升级为"完全账号接管"。
- 优化建议：`threepidCreds` 必须绑定到一次真实的 `m.login.email.identity` 会话：用 `sid`+`client_secret` 查 `threepid_validation_session`，要求其 `validated_at` 已置位、`next_link`/`medium` 属于该用户、且 `session_id` 与 UIA `session` 一致，并在消费后立即失效（单次使用）。在修复前，直接从所有 UIA flow 中移除 `m.login.email.identity`。

---

#### 【高危】H1. CAS 登录表单完全绕过登录锁定与管理员 MFA

- 模块：`synapse-web/src/routes/cas/login.rs`
- 等级：高危
- 复核状态：**已修复**（`2e4c741f7`，WEB-02）——`/login` 与 CAS 共用 `authenticate_local_password` 用例，CAS 表单支持 `mfa_code`（附录 C）。
- 证据：`synapse-web/src/routes/cas/login.rs:219-242`
  ```
  let user = match ctx.account_identity_service.get_user_by_identifier(form.username.trim()).await? { ... };
  if let Err(err) = ctx.credential_auth.verify_user_credentials(&user_id, &form.password).await {
  ```
  （对照 `/login` 的实现 `synapse-web/src/routes/auth_compat/login.rs:268-270`：`check_login_lockout(...)` + `enforce_admin_login_mfa_svc(...)`）
- 问题描述：`POST /_synapse/cas/login` 在 `route_auth_public.txt` 中被标为 `public`，其密码校验路径直接调用 `verify_user_credentials`，既没有 `check_login_lockout`，也没有 `record_login_failure`，更没有 `enforce_admin_login_mfa_svc`。验证成功后它签发 `login_token`（`cas/login.rs:144`），客户端再用 `m.login.token` 换取正式 access token。
- 潜在影响：(a) 暴力破解完全绕过 `security.login_failure_lockout_threshold` 与 IP 聚合桶，唯一限制是 HTTP 限流（默认每秒级）；(b) **管理员 MFA 被完全绕过**：只要 `admin_mfa_required=true` 的管理员账号密码被撞库命中，攻击者无需 TOTP 即可拿到该管理员的完整会话——而 `/login` 路径是需要 MFA 的。这使整条 MFA 控制形同虚设。
- 优化建议：CAS 提交路径复用 `/login` 的同一段前置逻辑（锁定检查 → 管理员 MFA → 校验 → 计数/清零），或抽成一个 `authenticate_local_password` 用例函数被两条路径共用；至少在 CAS 路径内加 `check_login_lockout` + `record_login_failure` + `enforce_admin_login_mfa_svc`，并让 CAS 表单支持 `mfa_code`。

---

#### 【高危】H2. 管理员 MFA 在密码校验之前执行且失败不计数 → 管理员枚举 + TOTP 无限次尝试

- 模块：`synapse-web/src/routes/auth_compat/login.rs` + `synapse-web/src/utils/admin_auth.rs`
- 等级：高危
- 复核状态：**已修复**（`2e4c741f7`，WEB-03）——顺序改为「锁定 → 密码 → 管理员 MFA」，MFA 失败计入锁定计数（附录 C）。
- 证据：
  - `synapse-web/src/routes/auth_compat/login.rs:268-270`
    ```
    check_login_lockout(&ctx.cache, &ctx.config, &client_ip, username).await?;
    enforce_admin_login_mfa_svc(&ctx.config.security, ctx.user_service.as_ref(), username, mfa_code).await?;
    ```
  - `synapse-web/src/utils/admin_auth.rs:145-158` 先 `get_user_by_identifier(username)`，命中 `is_admin` 就要求 `mfa_code`，**此时密码尚未校验**
  - `synapse-web/src/routes/auth_compat/login.rs:285-286` 只有 `credential_auth.login` 失败才 `record_login_failure`
- 问题描述：MFA 校验排在密码校验之前；MFA 失败直接 `return Err`，不会走到 `record_login_failure`。于是：(1) 对任意用户名提交登录（不带密码）即可根据「是否返回 MFA required」判定该用户名是否为管理员（用户枚举，且无需密码）；(2) 针对已知管理员用户名，可以无限次提交 6 位 TOTP（`admin_mfa_allowed_drift_steps` 还放大窗口），失败不进入任何锁定/退避计数，仅受 IP 级 HTTP 限流约束。
- 潜在影响：管理员账号清单泄露；TOTP 可被在线穷举（6 位 = 100 万组合，配合 ±drift 窗口继续放大），一旦 TOTP 被打穿，配合密码撞库即可绕过第二因子。
- 优化建议：调整顺序为「锁定检查 → 密码校验 → 管理员 MFA → 成功」；MFA 失败同样调用 `record_login_failure`（并单独按 (ip, user) 计数）；对管理员账号的 MFA 失败返回与普通密码失败**无差别**的错误；不要在密码校验前查询 `is_admin`。

---

#### 【高危】H3. 刷新令牌复用检测按 `device_id` 跨用户撤销 → 任意注册用户可让全体同名设备掉线

- 模块：`synapse-services/src/auth/session.rs` + `synapse-storage/src/token.rs`
- 等级：高危
- 复核状态：**已修复**（`5876140c6`）——改调 `delete_user_device_tokens(&t.user_id, device_id)`，SQL 同时按用户与设备过滤（附录 B）。
- 证据：
  - `synapse-services/src/auth/session.rs:152-156` 注释声明"按 device 过滤，**只作废同一会话的 access token**"
  - `synapse-services/src/auth/session.rs:197-200`
    ```
    let delete_result = match device_id {
        Some(device_id) => self.token_storage.delete_device_tokens(device_id).await,
        None => self.token_storage.delete_user_tokens(&t.user_id).await,
    };
    ```
  - `synapse-storage/src/token.rs:255-262`
    ```
    UPDATE access_tokens SET is_revoked = TRUE WHERE device_id = $1 AND is_revoked = FALSE
    ```
- 问题描述：同一函数上一行注释（`session.rs:125-127`）声明"复用检出只作废**这一条会话链**"，且 refresh token 撤销确实带了 `user_id`；但紧接着的 access token 撤销调用了 `delete_device_tokens(device_id)`，该 SQL **没有 `user_id` 过滤**，会把全库所有用户的同名设备 token 一起 `is_revoked = TRUE`。对比同一文件 `logout`（`session.rs:32-36`）专门注释"D20：device_id 只在用户内唯一，撤销必须带 user_id"，说明这是遗漏。
- 潜在影响：任何注册用户都可自助触发：用 `device_id="WEB"` 登录 → 登出（refresh token 被 revoke）→ 重放该 refresh token → 触发复用检测 → 所有把设备命名为 `WEB` 的用户的 access token 被集体撤销。这是跨用户可用性攻击（全站大面积掉线），且可重复执行。桌面/网页客户端默认 device_id 高度集中于 `WEB`/`MOBILE`，影响面大。
- 优化建议：改为 `delete_user_device_tokens(&t.user_id, device_id)`（同文件已有该函数），并为 `delete_device_tokens` 增加 `#[deprecated]` 或在签名上强制 `user_id`，避免再次误用。

---

#### 【高危】H4. 公开注册门禁失效：不校验 registration_token / captcha，且 `m.login.password` UIA 阶段不校验密码

- 模块：`synapse-web/src/routes/auth_compat.rs`
- 等级：高危
- 复核状态：**已修复**（`2e4c741f7`，WEB-05）——UIA flow 改为 dummy + registration_token（开启 captcha 时为 registration_captcha），token 校验后单次消费，密码阶段已移除；残余：尚无 `registration_requires_token` 全局强制开关（附录 C）。
- 证据：
  - `synapse-web/src/routes/auth_compat.rs:95-101` 只做阶段名校验后直接进入注册
  - `synapse-web/src/routes/auth_compat.rs:169-184` `check_registration_auth` 只判断 `auth.type` 是否在广播的 stage 列表里，**不验证密码/任何凭证**
  - `synapse-web/src/routes/auth_compat.rs:160-164` 函数注释自述："Registration has no account to authenticate against, so the only thing to enforce is that the client did not invent a stage"
  - `synapse-web/src/routes/auth_compat.rs:137-142` 广播的 flow 只有 `m.login.dummy` 与 `m.login.password`
  - `synapse-common/src/config/server.rs:183` 存在 `enable_registration_captcha` 配置项，但全仓（`synapse-web`/`synapse-services`）无任何消费点
- 问题描述：(1) 注册流程不是 UIA 状态机：没有 `session` 校验、没有服务端挑战，`auth:{"type":"m.login.password","password":"随便"}` 即通过；(2) 注册阶段未强制 captcha，`enable_registration_captcha=true` 是死配置；(3) 注册 token 体系（`/_synapse/admin/v1/registration_tokens*`）与注册端点完全脱节——`/register` 既不接受 token，也不涉及 `m.login.registration_token` stage。换言之，只要 `enable_registration=true`，注册就是完全开放的。
- 潜在影响：运营者以为"我开了 registration_token / captcha 就能控制注册"，实际任何人都可批量注册（配合 `register/email/requestToken`、`register/captcha/send` 可进一步放大资源消耗）；在需要审批/邀请制的部署中等于门禁失效。
- 优化建议：把 `POST /register` 接入 `UiaService` 会话状态机；新增 `m.login.registration_token` stage 并在此消费 `registration_tokens` 表（单次/限次）；在 `auth` 通过后按 `server.enable_registration_captcha` 强制校验 captcha 记录（captcha_id + code，且绑定本次 UIA session）；`m.login.password` stage 若保留，必须真正校验（或直接删除该 stage，避免误导）。

---

#### 【高危】H5. 内置 OIDC 登录与 UIA 密码阶段同样绕过登录锁定（可无限在线猜密码）

- 模块：`synapse-web/src/routes/oidc/builtin.rs`、`synapse-services/src/builtin_oidc_provider.rs`、`synapse-services/src/uia_service.rs`
- 等级：高危
- 复核状态：**已修复**（`deb8bfe38`，WEB-06）——内置 OIDC 与 `/login` 共用锁定/计数；UIA 密码阶段新增 `PasswordLockoutPolicy` 按账号固定窗口限次（附录 D）。
- 证据：
  - `synapse-web/src/routes/oidc/builtin.rs:53-93` `builtin_oidc_login` 为公开端点，直接把 `username/password` 交给 `provider.authorize(...)`
  - `synapse-services/src/builtin_oidc_provider.rs:541` `let user = self.verify_user(&request.username, &request.password)?;`（无锁定、无失败计数）
  - `synapse-services/src/uia_service.rs:525-570` `require_uia` → 密码阶段仅调用 `verify_user_credentials`，无锁定计数
- 问题描述：除 `/login` 外，至少还有两个"校验本地密码"的入口未接入 `login_lockout`：`POST /_matrix/client/v3/oidc/login`（启用内置 OIDC 时）和所有 `require_uia` 的密码阶段（删除设备、改密、加 3PID、deactivate、get_token 等）。后者虽然需要先有 access token，但对"已窃取只读 token"的攻击者而言，这是把 token 升级为账号密码的无限次在线爆破通道。
- 潜在影响：账号密码可在无退避、无锁定的情况下被穷举（弱口令场景几分钟内可破）；管理员 MFA 路径同样不覆盖这些入口。
- 优化建议：把"密码校验 + 失败计数 + 锁定"收敛为一个共享用例（`PasswordAuthGuard`），所有入口（`/login`、CAS、内置 OIDC、UIA 密码阶段）统一调用；UIA 失败也计入 `login_fail:{ip}:{user}` 与 IP 聚合桶。

---

#### 【中危】M1. SAML：IdP 断言可直接登录同名既有本地账号（默认 `allow_existing_users=true`，无绑定校验）

- 模块：`synapse-services/src/saml_service.rs` + `synapse-web/src/routes/saml.rs`
- 等级：中危
- 证据：
  - `synapse-services/src/saml_service.rs:341-353`
    ```
    let existing_mapping = self.storage.get_user_mapping_by_name_id(&name_id, &issuer).await?;
    let user_id = if let Some(mapping) = existing_mapping { ... } else {
        if self.config.block_unknown_users { ... }
        format!("@{}:{}", user.localpart, self.server_name)
    };
    ```
  - `synapse-web/src/routes/saml.rs:165-175` 回调直接 `get_user_by_id(&auth_result.user_id)` 后为该 ID 签发 token
- 问题描述：当断言里的 NameID（或 uid 属性）等于 `admin` 时，`user_id` 直接是 `@admin:server`；只要该本地账号存在，回调就为它签发 access token，**没有任何"该账号是否绑定过 SAML"的检查**，且在签发前就写入了 `create_user_mapping`（`saml_service.rs:370-377`）。OIDC 路径已专门修过同类 P0（`oidc/sso.rs:223-236` 的 localpart 冲突拒绝），SAML 未对齐。
- 潜在影响：IdP（或被诱导提交恶意断言的内部人员）可直接登录任意同名本地账号，包括管理员；对"用 SAML 做员工 SSO、同时保留本地管理员密码登录"的部署，等价于 SSO 侧全面越权。
- 优化建议：`else` 分支增加与 OIDC 相同的判定：若 `@localpart:server` 已存在且没有对应 SAML mapping，则拒绝（返回明确的 `M_FORBIDDEN`），除非显式开启 `allow_existing_users` 并打印安全审计日志；把 `allow_existing_users` 默认值改为 `false`。（待验证：`allow_existing_users` 的语义是否是有意对齐 Synapse 的"允许非映射的既有用户"。）

---

#### 【中危】M2. SAML SLO 回调完全不验签

- 模块：`synapse-services/src/saml_service.rs` + `synapse-web/src/routes/saml.rs`
- 等级：中危
- 证据：`synapse-services/src/saml_service.rs:434-445`
  ```
  pub async fn process_logout_response(&self, saml_response: &str) -> Result<(), ApiError> {
      let decoded = Self::decode_saml_response(saml_response)?;
      let request_id = Self::extract_in_response_to(&decoded)?;
      let logout_request = self.storage.get_logout_request(&request_id).await?...
      self.storage.process_logout_request(&request_id).await?;
  ```
- 问题描述：`GET/POST /_matrix/client/v3/logout/saml/callback` 是公开端点（`route_auth_public.txt`），处理流程只做 base64 解码 + 正则取 `InResponseTo`，**不验证 IdP 签名、不校验 Issuer、不校验 Destination**。唯一门槛是 `request_id` 必须存在（UUIDv4）。
- 潜在影响：一旦 `request_id` 通过日志/URL 泄露，任何人都可伪造"登出成功"，使用户 SAML 会话被强制失效（拒绝服务）；同时也违反 SAML WebSLO 规范，给后续依赖该会话状态的逻辑埋下不一致。
- 优化建议：对 LogoutResponse 执行与 AuthnResponse 相同的 `verify_saml_signature`；校验 `Issuer` ∈ 允许的 IdP entityID、`Destination` 等于本机 SLS URL；`InResponseTo` 命中后单次消费并记录审计。

---

#### 【中危】M3. SAML 断言解析/签名校验基于正则 + 自实现"规范化"，XSW 与 C14N 不一致风险（待验证）

- 模块：`synapse-services/src/saml_service.rs`
- 等级：中危
- 证据：
  - `synapse-services/src/saml_service.rs:688-697` 用 `extract_signature_value` / `extract_signed_info` / `extract_digest_value`（正则）从**整份文档**取第一个匹配
  - `synapse-services/src/saml_service.rs:722-745` 用 `extract_element_by_id`（正则）取被引用元素，用 `canonicalize_xml`（自实现空白规范化）计算摘要并验签
  - `synapse-services/src/saml_service.rs:778,798` `extract_element_by_id` / `canonicalize_xml`
- 问题描述：已实现"Reference URI → 元素 → 摘要比对"这一层 XSW 防护，优于多数自研实现；但整条链路是"正则找第一个元素"而非真正的 XML 树解析 + 独占规范化（C14N）。这带来两个后果：(a) 与真实 IdP 的 C14N 输出不一致时，合法登录会被拒（可用性问题）；(b) 对于精心构造的文档（同名 ID 重复、命名空间前缀变化、自闭合标签、实体引用），"正则第一次匹配"与"XML 解析器所选节点"可能不同，理论上仍存在 XSW 变体。
- 潜在影响：若存在可利用的 XSW 变体，攻击者可让签名覆盖一个良性断言、而业务逻辑解析另一个伪造断言（NameID 换成管理员）→ 账号接管。
- 优化建议：使用成熟的 XML 库（如 `xmlsec`/`samael` 或 `quick-xml` + 手写严格 C14N，建议直接依赖 `samael`）做 DOM 解析 + 独占规范化 + 严格 ID 唯一性校验（重复 ID 直接拒绝）；在修复前，用真实 IdP 响应 + 至少 3 类经典 XSW 样本做回归测试以确认可利用性。
- 备注：本条标注「待验证」，因为是否可构造成功依赖具体 IdP 输出与解析器差异，静态读码无法给出 PoC。

---

#### 【低危】M4. `CORS_ORIGIN_PATTERN` 用子串匹配：仅在运维填入未锚定模式时可绕过

- 模块：`synapse-web/src/middleware/mod.rs`
- 等级：低危（2026-12-05 复核降级：官方默认配置已带 `^…$`，非默认可利用，属「配置写法依赖」）
- 证据：
  - `synapse-web/src/middleware/mod.rs:39-41` `Regex::new(&pattern)`
  - `synapse-web/src/middleware/mod.rs:122-126` `if pattern.is_match(origin) { return true; }`
- 问题描述：`Regex::is_match` 是"包含匹配"。若运维按直觉把 `CORS_ORIGIN_PATTERN` 设为 `https://app.example.com`（无 `^...$`），则 `https://app.example.com.evil.tld`、`https://evil.tld/#https://app.example.com` 均命中，白名单被绕过。配置文件层面的 `allowed_origins` 是精确比较（`:117`），但正则这条旁路更宽松。
- 潜在影响：任意站点可跨域携带凭证读取 Matrix C-S API 响应（浏览器侧），结合 `Access-Control-Allow-Credentials: true` 时危害放大；也影响 CSRF 的 `is_origin_allowed` 判定。
- 优化建议：编译时自动包一层 `^(?:...)$`；或在 `validate_cors_config_for_production` 中拒绝不含 `^`/`$` 的模式；文档明确要求全锚定。
- **2026-12-05 复核新增反证**：`docker/deploy/.env.example:17` 与 `docker/deploy/docker-compose.yml:278` 的默认值均为 `^https?://…$`，因此本条不构成「默认绕过」，定为配置健壮性问题。

---

#### 【中危】M5. CSRF 仅在「cookie + Origin 同时存在」时校验（fail-open），且缺少 anti-framing 头

- 模块：`synapse-web/src/middleware/csrf.rs`、`synapse-web/src/middleware/security.rs`
- 等级：中危
- 证据：
  - `synapse-web/src/middleware/csrf.rs:103-107`
    ```
    let session_id = extract_cookie_session_id_for_csrf(&headers);
    let request_origin = extract_origin_candidate(&headers);
    let browser_authenticated_request = session_id.is_some() && request_origin.is_some();
    if !is_safe_http_method(&method) && browser_authenticated_request {
    ```
  - `synapse-web/src/middleware/security.rs:15-33` CSP 无 `frame-ancestors`，也未设置 `X-Frame-Options`
- 问题描述：CSRF 判定要求"有 sid cookie"且"有 Origin/Referer"两个条件同时成立，任一缺失即整体跳过校验——这是典型的 fail-open 写法（旧浏览器、隐私插件剥离 Referer、`<form>` 之外的少数场景都可能缺 Origin）。同时所有响应（包括 CAS/OIDC 的 HTML 登录页）都缺少 `frame-ancestors 'none'` / `X-Frame-Options: DENY`。
- 潜在影响：目前客户端认证主要走 `Authorization: Bearer`（cookie 认证不是主路径），因此 CSRF 实际风险有限；但一旦启用 cookie 会话、或依赖 HTML 登录页（`/_synapse/cas/login`、UIA fallback），缺少 anti-framing 会带来点击劫持/登录 CSRF。
- 优化建议：改为"**只要存在 sid cookie 就必须校验 CSRF**"（Origin 缺失时直接拒绝而非放行）；CSP 增加 `frame-ancestors 'none'` 并补 `X-Frame-Options: DENY`。

---

#### 【中危】M6. OIDC `redirect_uri` 白名单只比较 host，忽略 scheme/port/path

- 模块：`synapse-web/src/routes/oidc/sso.rs`
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，WEB-12）——`redirect_uri` 改为比较完整 origin（scheme + host + port），禁止 scheme 降级（附录 C）。
- 证据：`synapse-web/src/routes/oidc/sso.rs:72-82`
  ```
  let parsed_host = parsed.host_str().unwrap_or("");
  return allowlist.iter().any(|allowed| {
      if let Ok(allowed_url) = url::Url::parse(allowed) {
          if let Some(allowed_host) = allowed_url.host_str() {
              return parsed_host == allowed_host;
  ```
- 问题描述：只比较 host 字符串。若白名单是 `https://app.example.com/callback`，则 `http://app.example.com/anything`、`https://app.example.com:8443/xxx` 全部放行；授权码/令牌会被投递到明文 HTTP 或同 host 的任意路径（通常是某个开放重定向端点）。
- 潜在影响：授权码经明文 HTTP 传输可被网络中间人截获；同 host 任意路径等于把白名单退化为"整站可信"。
- 优化建议：按 scheme + host + port 精确匹配，并把 path 前缀匹配纳入白名单语义；不允许 scheme 降级。

---

#### 【中危】M7. 内置 OIDC：`allow_redirect_uris` 默认为空 = 任意回调；PKCE 字段语义混用

- 模块：`synapse-services/src/builtin_oidc_provider.rs`、`synapse-common/src/config/builtin_oidc.rs`
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，WEB-13）——空白名单改为同源校验，拆分 `builtin_oidc_provider/redirect.rs`（附录 C）。
- 证据：
  - `synapse-common/src/config/builtin_oidc.rs:89-90` `allow_redirect_uris: vec![]` / `allow_client_ids: vec![]`
  - `synapse-services/src/builtin_oidc_provider.rs:544-553` 仅当名单非空时才校验 client_id / redirect_uri
  - `synapse-services/src/builtin_oidc_provider.rs:566` `code_challenge: request.code_verifier`
  - `synapse-services/src/builtin_oidc_provider.rs:630-645` 令牌端点对"verifier"做 SHA256 后与存储值比较
- 问题描述：(1) 默认空名单 + 空即跳过校验 ⇒ 任何 `redirect_uri`/`client_id` 都被接受，攻击者可构造 `/_matrix/client/v3/oidc/authorize?client_id=x&redirect_uri=https://evil.tld/cb` 诱导受害者在该内置 IdP 登录，授权码投递到攻击者站点；(2) PKCE 语义混乱：授权阶段把客户端提交的（据注释应为 challenge 的）值存入 `code_challenge`，令牌阶段却又用 `sha256(verifier)` 与之比较，字段命名与 SSO-AUDIT 注释自相矛盾，实际上不是标准 S256 流程。
- 潜在影响：若受害者在内置 OIDC 登录页完成认证，攻击者可拿到授权码并（在公开客户端场景下）换取 token；PKCE 语义错位会让"防授权码拦截"失效，或直接让合规客户端无法通过。
- 优化建议：`allow_redirect_uris` / `allow_client_ids` 默认应拒绝全部（非空才放行），并在启动期要求非空；授权端点强制 `code_challenge_method=S256` 且存储 `challenge`，令牌端点比较 `sha256(verifier) == challenge`；统一字段命名为 `code_challenge`。

---

#### 【中危】M8. captcha 发送未传 IP，跳过 IP 级限流 → 可对任意邮箱/短信目标群发

- 模块：`synapse-web/src/routes/captcha.rs`、`synapse-services/src/captcha_service.rs`
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，WEB-14）——发送端回传客户端 IP/UA，恢复 IP 级限流（附录 C）。
- 证据：
  - `synapse-web/src/routes/captcha.rs:71` `ctx.captcha_service.send_captcha(request, None, None).await?`
  - `synapse-services/src/captcha_service.rs:130-135` `if let Some(ip) = ip_address { ... check_ip_rate_limit ... }`
- 问题描述：公开端点 `POST /_matrix/client/v3/register/captcha/send` 把 `ip_address` 传成 `None`，因此仅剩"按 target 每小时 N 次"的限制；攻击者轮换 target（任意邮箱/手机号）即可无上限触发验证码发送。短信通道会直接产生运营商费用。
- 潜在影响：短信费用滥用（toll fraud）、对任意邮箱/手机号的轰炸、被上游运营商封号。
- 优化建议：从 `ConnectInfo` / `effective_client_ip` 取真实 IP 传入；同时按 (ip, target) 与 ip 双桶限流；启发式检测同一 IP 的高目标多样性。

---

#### 【中危】M9. 管理端「目标为管理员时的守卫」覆盖不全：`evict` / 单设备删除 / `rate_limit` / `shadow_ban` 可作用于 super_admin

- 模块：`synapse-web/src/routes/admin/user.rs`、`synapse-web/src/utils/admin_auth/privileged.rs`
- 等级：中危
- 复核状态：**已修复**（`cf0d101e8`，WEB-15）——目标守卫统一收敛到 `utils/admin_auth/privileged.rs::assert_can_act_on_admin_target`，覆盖 `evict`、单设备删除、`rate_limit`、`shadow_ban`；`super_admin` 仅同级可操作。
- 证据：
  - `synapse-web/src/routes/admin/user.rs:119-126` `async fn evict_user(_admin: AdminUser, ...)` 直接 `evict_user_from_joined_rooms(&user.user_id)`，无目标管理员判定
  - `synapse-web/src/routes/admin/user.rs:597-604` `delete_user_device_admin` 同样无目标判定
  - `synapse-web/src/utils/admin_auth/privileged.rs:15-142` 超管专属黑名单未包含 `/evict`、`/rate_limit`、`/shadow_ban`、`/devices/{id}`
- 问题描述：同文件其它高危端点（`login_as_user`、`set_admin`、`update_account`、`deactivate`、`delete_user`、`logout`、`reset_password`）都调用了 `ensure_super_admin_when_target_is_admin`，但这几处遗漏。于是 `admin` / `user_admin` 角色可把 super_admin 从所有房间踢出（evict）、删掉其登录设备、把其 rate_limit 设为 0（令其无法发消息）、对其做 shadow ban（其发言全部静默丢弃），且 `evict`/`rate_limit`/`shadow_ban` 也未列入超管专属黑名单，RBAC 开启时同样放行。
- 潜在影响：内部权限较低的运维/审核角色可以对超级管理员发起定向拒绝服务与"静音"，属于权限边界失效（横向 DoS，非提权）。
- 优化建议：把 `ensure_super_admin_when_target_is_admin` 抽成 handler 层的强制前置（或在 `AdminUser` 上提供 `require_target_not_admin(&target)`），并把这些路径补进 `is_super_admin_only_endpoint`。

---

#### 【中危】M10. `admin_mfa_required=true` 但 `admin_mfa_shared_secret` 为空时 MFA 静默失效（fail-open）

- 模块：`synapse-web/src/utils/admin_auth.rs`
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，WEB-16）——`admin_mfa_required=true` 且密钥缺失/非法时 fail-closed，不再静默跳过 MFA（附录 C）。
- 证据：`synapse-web/src/utils/admin_auth.rs:190-194`
  ```
  pub(crate) fn should_require_admin_mfa(security: &SecurityConfig, method: &Method, path: &str) -> bool {
      security.admin_mfa_required
          && !security.admin_mfa_shared_secret.trim().is_empty()
          && is_sensitive_admin_request(method, path)
  }
  ```
- 问题描述：只要 `admin_mfa_required=true` 而 secret 为空/空白，所有敏感管理操作都不再要求 MFA，且没有任何启动期错误或一次性告警（`verify_totp_code` 的"未配置密钥"分支永远不会被走到）。这与登录路径（`admin_auth.rs:141-161` 只用 `admin_mfa_required` 判定，密钥非法会 403 fail-closed）行为不一致。
- 潜在影响：运维以为已开启管理员 MFA，实际全部管理写操作无第二因子；一旦管理员 access token 泄露即可直接做高危操作。
- 优化建议：启动期校验"`admin_mfa_required=true` ⇒ secret 必须为合法 Base32 且 ≥16 字符"，否则拒绝启动（与 `validate_cors_config_for_production` 同等处理）；运行期遇到该组合应 fail-closed 并告警。

---

#### 【中危】M11. 限流在多实例下按实例计数（无 Redis 时静默降级为进程内桶）

- 模块：`synapse-web/src/middleware/rate_limit.rs`、`synapse-cache`
- 等级：中危
- 复核状态：**已修复**（`deb8bfe38`，INF-01）——Redis 初始化失败改为启动期 fail-fast、`with_redis` 返回明确错误，不再静默 NopCache；多实例下限流按实例计数的口径由 WEB-17 显式告警 + 文档化收敛（附录 D）。
- 证据：`synapse-web/src/middleware/rate_limit.rs:94-115`（`RateLimitBackend::Auto` 时 Redis 不可用仅记录错误，继续用本进程 token bucket）
- 问题描述：`backend` 默认 `Auto`，Redis 不可用（或未部署）时每个实例维护独立桶，实际全站阈值 ≈ N × 配置值；配置变更（`homeserver.yaml` 的 `rate_limit`）在多实例间也不保证一致。`login_lockout` 则是 Redis 缺失即 fail-closed（拒绝登录），两条防护的失效模式不一致，容易被误读为"限流已生效"。
- 潜在影响：多实例部署下暴力破解/刷接口的速率被放大 N 倍；单实例与多实例的安全水位不一致。
- 优化建议：多实例必须显式配置 `backend: redis`（启动期校验），`Auto` 在检测到多实例（`instance_map` 非空或 `worker.enabled`）时应拒绝启动或强制 fail-closed；对 `fail_open_total` 指标建立告警。

---

#### 【中危】M12. 登录锁定 per-(ip, username) 桶用原始用户名字符串，可被 identifier 变体绕过

- 模块：`synapse-web/src/utils/login_lockout.rs`
- 等级：中危
- 复核状态：**已修复**（`9a8cfa4cf`，WEB-18）——三处桶键（检查/记录/清除）已统一经 `lockout_username()` 做 `trim()` + ASCII 小写，关闭 `Alice` / `ALICE` / ` alice ` 变体绕过；注册仅允许小写 localpart，`@alice:server` 等形式无法成为独立账号，归一化无残留绕过面。
- 证据：
  - `synapse-web/src/utils/login_lockout.rs:202` `let key = format!("login_fail:{ip}:{username}");`
  - `synapse-web/src/utils/login_lockout.rs:292` `let key = format!("login_fail:{ip}:{username}");`
  - 调用方 `synapse-web/src/routes/auth_compat/login.rs:268` 直接传入 body 里的原始 `username`
- 问题描述：锁定键使用请求体原样字符串。由于登录同时接受 `alice`、`@alice:server`、`alice:server` 等写法（`get_user_by_identifier` 会归一化），攻击者只要轮换写法即可获得全新计数桶，单账号桶永不触发。IP 聚合桶（`login_ip_fail:{ip}`）仍是兜底，因此不构成完全绕过。
- 潜在影响：单账号定向爆破只受 IP 聚合阈值约束（通常远高于单账号阈值），锁定策略的"精准打击"能力被削弱。
- 优化建议：对 username 做与认证层相同的归一化（或直接用 `get_user_by_identifier` 解析出的 `user_id`）后再构造键；解析失败时统一落到 `login_fail:{ip}:<unknown>` 以保持行为一致。

---

#### 【低危】L1. 访问令牌无 `jti`，同用户+同设备+同一秒生成的 JWT 完全相同

- 模块：`synapse-services/src/auth/token.rs`
- 等级：低危
- 复核状态：**复核改判：不成立（`9a8cfa4cf` 登记，WEB-19）**——`Claims` 定义在 `synapse-common/src/claims.rs`，`jti: String` 为必填字段；`ClaimsBuilder::build` 在调用方未显式设置时以 `Uuid::new_v4()` 填充。因此同一秒内的两次登录不会生成逐字节相同的 token，原「token_hash 冲突导致 500」的推断不成立。原证据仅查看了 builder 链上显式设置的字段，漏看默认注入的 `jti`。
- 证据（复核更正）：
  - `synapse-services/src/auth/token.rs:286-297` 显式设置 `sub/user_id/is_admin/exp/iat/device_id/iss/aud`；`jti` 由 `ClaimsBuilder::build` 自动生成
  - `synapse-common/src/claims.rs` `pub struct Claims { ... pub jti: String, ... }`；`build()` 中 `jti.filter(|s| !s.is_empty()).unwrap_or_else(|| Uuid::new_v4().to_string())`
  - `synapse-services/src/auth/token.rs:113-136` `INSERT INTO access_tokens (token_hash, ...)` 无 `ON CONFLICT`（保留观察：若未来移除默认 `jti` 将重新暴露此问题）
- 问题描述（基线记录，复核已推翻）：原判断认为 JWT 为确定性签名、同秒同用户同设备二次登录生成相同 token，触发 `token_hash` 唯一键冲突。复核确认 claims 必含随机 `jti`，该场景不会发生。
- 潜在影响：无（改判不成立）；保留 `INSERT ... ON CONFLICT` 缺失作为防御性观察。
- 优化建议：无需改动；若要进一步收紧，可为 `create_token` 增加唯一冲突重试，避免未来 claim 结构变化时回归。

---

#### 【低危】L2. guest 注册仅受 `enable_registration` 控制；guest 写限制是子串黑名单

- 模块：`synapse-web/src/routes/guest.rs`、`synapse-web/src/middleware/auth.rs`
- 等级：低危
- 证据：
  - `synapse-web/src/routes/guest.rs:35-37` `if !ctx.config.server.enable_registration { return Err(forbidden) }`（无独立 `allow_guest_access` 开关；全仓 grep `allow_guest_access` 无匹配）
  - `synapse-web/src/middleware/auth.rs:202-218` `guest_blocked_paths` + `path.contains(p)`
- 问题描述：(1) 开放正常注册即同时开放访客注册，无法只开其一（与 Synapse 的 `allow_guest_access` 语义不同）；(2) 访客写权限用"路径子串否定表"实现，未覆盖房间状态写入（`PUT /rooms/{id}/state/{type}/{key}`，例如 `m.room.power_levels`、`m.room.name`）、`/rooms/{id}/report/*` 等，也未覆盖未来新增路径——这是典型的脆弱控制。
- 潜在影响：运维无法精细控制访客；在有权限的公开房间里，访客可能改写房间状态；新增端点默认对访客开放。
- 优化建议：引入 `allow_guest_access` 配置并默认 false；把 guest 权限改为"仅允许白名单路径（同步、房间读、发送消息、typing/receipt）"，而不是黑名单。

---

#### 【低危】L3. federation 请求缺少 `ts` 时只依赖进程内/Redis 重放缓存，Redis 故障时 fail-open

- 模块：`synapse-web/src/middleware/federation_auth.rs`
- 等级：低危
- 证据：
  - `synapse-web/src/middleware/federation_auth.rs:259-269` `TimestampCheck::Absent` 仅告警后放行
  - `synapse-web/src/middleware/federation_auth.rs:293-313` `try_acquire_lock` 返回 `Err` 时只告警（"relying on the in-process replay cache"）
- 问题描述：`ts` 不在 Matrix SS 规范内，缺失即放行的裁决是合理的；但重放窗口完全依赖 `replay_protection_cache`（进程内）+ Redis SET NX。多实例 + Redis 故障时，捕获的合法签名请求可以在每个实例各重放一次；进程重启后内存缓存清空，窗口更长。
- 潜在影响：可重放的仅为有限时窗内的重复请求（send_join/invite 等幂等性较好的端点影响有限，但 `send/{txnId}` 之外的非幂等端点值得关注）。
- 优化建议：Redis 不可用时对"缺 ts"的请求 fail-closed（或降级为仅允许幂等端点）；把重放记录落库（TTL 索引）作为第三层兜底。

---

#### 【低危】L4. federation 验签把未校验的 `key_id` 拼进 URL 与缓存键

- 模块：`synapse-web/src/middleware/federation_auth.rs`
- 等级：低危
- 证据：
  - `synapse-web/src/middleware/federation_auth.rs:610` `let cache_key = format!("federation:verify_key:{origin}:{key_id}");`
  - `synapse-web/src/middleware/federation_auth.rs:767-770` `format!("{scheme}://{authority}/_matrix/key/v2/query/{origin}/{key_id}")`
- 问题描述：`key_id` 来自 `X-Matrix` 头原文，未按 `ed25519:<id>` 语法校验即参与缓存键拼接与 URL 路径拼接。`origin` 已由 `validate_origin` 约束（不含 `:`），因此缓存键碰撞风险较低；但 `key_id` 可包含 `/`、`?`、`#`、空白，能改变请求 URL 的路径/查询语义（虽仍受 `check_url_and_resolve` 的 SSRF 校验约束）。
- 潜在影响：可探测对端任意路径（受同 host 限制）、污染 `/key/v2/query` 的请求形态；缓存键存在极端构造下的串味可能。
- 优化建议：`key_id` 用 `^[A-Za-z0-9_:.\-]{1,64}$` 白名单校验，不匹配直接 401；URL 拼接使用 `Url::join` 并对 path segment 做 percent-encoding。

---

#### 【低危】L5. CAS 登录对未知用户不做 dummy 哈希 → 时间侧信道用户名枚举

- 模块：`synapse-web/src/routes/cas/login.rs`
- 等级：低危
- 复核状态：**已修复**（`2e4c741f7`，WEB-02）——CAS 改用共享 `authenticate_local_password`，未知账号走 `CredentialAuth::login` 的 dummy 哈希分支（`synapse-web/src/utils/password_login.rs:15-16`）。
- 证据：`synapse-web/src/routes/cas/login.rs:219-238`
  ```
  let user = match ctx.account_identity_service.get_user_by_identifier(form.username.trim()).await? {
      Some(user) => user,
      None => { return Ok(html_response(UNAUTHORIZED, ...)); }
  };
  if let Err(err) = ctx.credential_auth.verify_user_credentials(&user_id, &form.password).await {
  ```
- 问题描述：未知用户直接返回，不执行任何 Argon2 计算；已存在用户要跑一次 Argon2（数十毫秒）。尽管错误文案相同，响应时间差可达 1~2 个数量级，可用于批量枚举账号。
- 潜在影响：账号枚举（配合 H1/H2 的管理员枚举可精确定位高价值目标）。
- 优化建议：未知用户路径执行一次固定参数的 `verify_password` against a dummy PHC hash（`/login` 已这么做），并统一最小响应时间。

---

#### 【低危】L6. `ApiError::database("Database error: ...")` 会把内部步骤名回显给客户端

- 模块：`synapse-web/src/routes/account_compat.rs`
- 等级：低危
- 复核状态：**已修复（`9a8cfa4cf`，WEB-24）**——三处 `ApiError::database(...)` 均改为中性文案 `"Database error"`，内部步骤名只保留在服务端日志。
- 证据（修复前）：`synapse-web/src/routes/account_compat.rs:483`、`:737`、`:797`
  ```
  ApiError::database("Database error: Failed to claim verification token".to_string())
  ```
- 问题描述：`ApiError::database`（`synapse-common/src/error/constructors.rs:309-311`）把字符串原样作为 `error` 返回（500 / `M_UNKNOWN`）。这里泄露了"verify 流程里存在 claim 步骤"、"add threepid 步骤"等内部实现细节，可辅助攻击者推断后端状态机。
- 潜在影响：信息泄露（低）；便于构造探测性请求。
- 优化建议：改用 `database_with_cause("claim verification token", e)` 保留 cause 链供服务端诊断，对外统一返回中性文案或 `M_UNKNOWN`。

---

#### 【低危】L7. AppService `hs_token` 使用非恒定时间字符串比较

- 模块：`synapse-web/src/routes/app_service.rs`
- 等级：低危
- 复核状态：**已修复（`9a8cfa4cf`，WEB-25）**——改用 `synapse_common::crypto::constant_time_eq` 逐字节比较，不再短路。
- 证据（修复前）：`synapse-web/src/routes/app_service.rs:446` `if bearer_token != service.hs_token {`
- 问题描述：`String` 的 `!=` 是短路的字节比较，存在理论上的计时侧信道。项目里其它 secret（admin registration HMAC、TOTP、CSRF）都用了 `secure_compare`，此处不一致。
- 潜在影响：远程计时攻击逐字节恢复 `hs_token`（需要大量样本且受网络抖动影响，实际可行性低，但违反项目自身的常量时间约定）。
- 优化建议：已按此落地——统一使用 `synapse_common::crypto::constant_time_eq`，避免各处重复实现。

---

#### 【低危】L8. Admin RBAC 判定依赖 `uri.path()` 的字符串前后缀（新增端点不会自动纳入）

- 模块：`synapse-web/src/utils/admin_auth.rs`、`synapse-web/src/utils/admin_auth/privileged.rs`
- 等级：低危
- 证据：
  - ~~`synapse-web/src/utils/admin_auth.rs:197-199` `fn is_role_allowed(...)` 仅被测试引用~~ **（2026-12-05 复核撤回）**：`admin_auth.rs:64` 有生产调用 `let allowed = is_role_allowed(&role, method, path);`，它是 RBAC 实际入口，仅被 `is_admin_request_allowed` 包了一层
  - `synapse-web/src/utils/admin_auth/privileged.rs:35` `path.ends_with("/devices/delete") || (path.contains("/devices/") && path.ends_with("/delete"))`
  - `synapse-web/src/utils/admin_auth/privileged.rs:134-140` 用 `path.matches('/').count() == 5` 识别 `rooms/{room_id}`，并额外排除 `/search`
- 问题描述：超管专属判定是一组脆弱的字符串模式（`ends_with` / 斜杠计数 / 手写排除项），历史已出过两次漏网（`/delete_devices`、`rooms/search`）。新增管理端点（如 `/evict`、`/rate_limit`）不会被自动纳入，需人工维护，M9 即是遗漏结果。~~`is_role_allowed` 保留为死代码也增加了"看着有校验其实没走"的误读风险。~~（2026-12-05 复核：该判断有误，见证据栏。核心缺陷仅为字符串模式脆弱。）
- 潜在影响：RBAC 约束随路由演进持续漏检（M9 已实证）。
- 优化建议：改为"路由注册时声明所需角色/是否超管专属"的元数据（与 `route_ledger` 合并），由中间件按路由 ID 判定，而不是解析 URL；删除死代码 `is_role_allowed`。

---

#### 【低危】L9. `/register/captcha/status` 公开返回 captcha 的 target（邮箱/手机号）

- 模块：`synapse-web/src/routes/captcha.rs`
- 等级：低危
- 复核状态：**已修复（`9a8cfa4cf`，WEB-27）**——公开 status 响应改经 `mask_captcha_target()` 输出掩码（邮箱保留前两位 + 域名，手机号保留末四位），不再回显完整 target。
- 证据（修复前）：`synapse-web/src/routes/captcha.rs:93-113`（公开路由 `:143`，响应含 `"target": captcha.target`）
- 问题描述：无鉴权即可用 `captcha_id` 查询 captcha 状态，响应包含明文 `target`（邮箱/手机号）与 `attempt_count`。`captcha_id` 为 UUIDv4，不可枚举，因此实际泄露风险取决于 `captcha_id` 的传播面（短信/邮件里可能带链接）。
- 潜在影响：若 `captcha_id` 通过短信/邮件链接泄漏（例如被转发的验证链接），可反查绑定邮箱/手机号。
- 优化建议：该端点不需要公开：改为返回 `status/expires_at` 而不返回 `target`，或要求本次 UIA session 绑定。

---

#### 【低危】L10. `register/available` 默认暴露用户是否已注册（用户枚举）

- 模块：`synapse-web/src/routes/auth_compat.rs`
- 等级：低危
- 证据：`synapse-web/src/routes/auth_compat.rs:263-300`（`:282` 仅在 `inhibit_user_in_use_error=true` 时抹平差异）
- 问题描述：`GET /_matrix/client/v3/register/available` 对已占用用户名返回 `M_USER_IN_USE`，默认 `inhibit_user_in_use_error=false` ⇒ 精确的用户枚举接口。这是上游行为对齐，但与"登录接口已刻意用 dummy hash 抹平枚举"的整体取向不一致。
- 潜在影响：批量枚举存量账号（含管理员），为 H1/H2 的定向攻击提供目标清单。
- 优化建议：对匿名调用方默认返回"可用"或统一延时；把 `inhibit_user_in_use_error` 默认改为 true，仅在注册成功后由提交步骤报冲突。

---

### 已核验为「设计正确」的关键点（避免误报，供复核参考）

1. **Token 撤销链路自洽**：`delete_user_tokens` / `delete_device_tokens` / `delete_user_device_tokens` 均为 `UPDATE ... SET is_revoked = TRUE`（`synapse-storage/src/token.rs:240-290`），并非 DELETE 行；`validate_token` 的 `is_token_revoked` 因此能正确拒绝（`token.rs:315-322`）。改密、删设备、logout、logout_all、复用检测都同步调用 `invalidate_revocation_ok_for_user`（`account.rs:107,147,204,264`、`session.rs:28,85,195`），30s 短缓存不会造成长期撤销失效。
2. **CORS 生产通配符会在启动期 fatal**：`check_cors_security` 的错误集合在 `src/server/mod.rs:167-173` 被检查并拒绝启动（`validate_cors_config_for_production` 仅在测试中被调用，但启动期用的是同一 `CorsSecurityReport.errors`）。
3. **CSRF token**：`compute_hash(session_id:issued_at + secret)` + `secure_compare` + 24h TTL + 会话绑定（`csrf.rs:31-60`），未发现签名伪造或重放缺陷。
4. **登录锁定 fail-closed**：Redis 不可用且 `fail_open_on_redis_error=false`（默认）时直接 503（`login_lockout.rs:183-200`），退避窗口不随重试顺延（`:203-206`）。
5. **密码哈希**：Argon2id，默认 m=64MiB / t=3 / p=1（`synapse-common/src/config/security.rs` 的 `Argon2Config` 默认值），高于 OWASP 建议下限；校验使用 PHC 串内参数，兼容旧哈希。
6. **IP 归属**：`rightmost_untrusted_hop` + `trusted_proxies` 白名单 + `trust_forwarded` 默认 false（`synapse-web/src/utils/ip.rs`），有效阻断 `X-Forwarded-For` 伪造导致的锁定/限流绕过（历史 D8 已修）。
7. **admin 路由覆盖**：`create_admin_router` 的 `protected` 组统一挂 `admin_auth_middleware`（`synapse-web/src/routes/admin/mod.rs:110` 前后），`AdminUser` extractor 仅对实现了 `AdminAuthSource` 的 5 个 context 可用（`auth_source.rs:107-119`），编译期阻断"admin 抽取器落到无鉴权 context"。
8. **federation 验签**：已做 destination 校验、origin 语法校验、canonical JSON fail-closed、签名缓存键含 `signature`（防"同内容换签名命中缓存"）、只缓存成功结果、`/key/v2/server` 响应自签名校验 + `server_name` 过滤 + SSRF IP 钉扎（`federation_auth.rs:141-340,498-545,706-829`）。
9. **OIDC 回调账号接管 P0 已修**：issuer+subject 绑定查询 + localpart 冲突拒绝（`oidc/sso.rs:214-237`）；state 单次消费 + PKCE 绑定校验（`oidc/mod.rs` `validate_state_pkce_binding`）。
10. **请求体与超时**：全局 `RequestBodyLimitLayer(max_upload_size)` + `request_timeout_middleware` + 413 → `M_TOO_LARGE` 改写（`src/server/router.rs:100-137`）；JSON 解析错误统一 `M_NOT_JSON`，不泄露 serde 细节。

---

### 修复优先级建议

| 优先级 | 条目 | 理由 |
| :--- | :--- | :--- |
| P0（立即） | S1、H1、H2 | 无密码完成敏感操作 / MFA 与锁定被整体旁路 |
| P1（本周） | H3、H4、H5 | 跨用户 DoS、注册门禁失效、密码在线爆破 |
| P2（本月） | M1-M12 | 权限边界、SSO 回调、CORS/CSRF、限流一致性 |
| P3（排期） | L1-L10 | 加固项与信息泄露 |

### 复核方法与局限

- 本报告全部结论基于静态读码（`Read` / `Grep` 精确到行）；未运行服务、未发起请求、未修改仓库。
- 标注「待验证」的条目共 7 项，完整清单与验证方式见第 7 章 7.2；其中 M3（SAML XSW/C14N 可利用性）与 M1（`allow_existing_users` 语义）建议优先用真实 IdP 响应 + 经典 XSW 样本、以及一次“IdP 断言非映射用户”的端到端登录做实证。

# 第 2 章  存储 / 事务 / 迁移 / 数据库设计

## synapse-rust 持久化层审计报告（问题清单）

- 审计范围：`synapse-storage/src/**`（event/room/thread/presence/push_notification/beacon/federation_blacklist/background_update/module/schema_health_check）、`migrations/00000000_unified_schema_v12.sql`、`migrations/INDEXES.md`、`src/server/database.rs`
- 排除：burn_after_read / 阅后即焚文件与迁移段
- 方法：逐文件读代码 + 与 baseline DDL 逐条比对；行号均为实际读到的行
- 总计：35 条（严重 1 / 高危 9 / 中危 24 / 低危 1）

---

### 一、严重

#### 1. 推送队列 `FOR UPDATE SKIP LOCKED` 不在事务内，锁形同虚设
- 模块：push_notification
- 等级：严重
- 复核状态：**已修复**（`5876140c6`）——取任务与置 `processing` 收敛为单条 `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING *`，`mark_*` 增加 `status='processing'` 前置条件（附录 B）。
- 证据：`synapse-storage/src/push_notification.rs:539`
  ```sql
  LIMIT $2
  FOR UPDATE SKIP LOCKED
  ```
  调用方 `synapse-services/src/push/service.rs:333` 直接 `self.storage.get_pending_notifications(batch_size).await?`，未开任何事务。
- 问题：PG 在自动提交模式下，语句结束即释放行锁。`SKIP LOCKED` 只在这一条语句执行期间有效，返回结果集之后所有行已解锁。
- 影响：多 worker / 多 Pod 同时轮询时会取到同一批 `pending` 行，重复向 APNs/FCM 推送；`mark_notification_sent` 也无条件覆盖状态（`push_notification.rs:558`），重复发送方还会把已失败行改成 sent。属于用户可感知的重复推送 + 状态错乱。
- 建议：把「取任务 + 置为 processing」收敛成一个事务（或单条 `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING *`），并在 `mark_*` 上加 `WHERE status='processing'` 的状态前置条件。

---

### 二、高危

#### 2. 推送重试达到上限后静默 no-op，且不校验影响行数
- 模块：push_notification
- 等级：高危
- 复核状态：**已修复**（`5876140c6`）——重试改为单条 `UPDATE ... SET status = CASE WHEN attempts+1 >= max_attempts THEN 'failed' ELSE 'pending' END`，并校验影响行数（附录 B）。
- 证据：`synapse-storage/src/push_notification.rs:572-576`
  ```sql
  UPDATE push_notification_queue
  SET status = 'pending', attempts = attempts + 1, ...
  WHERE id = $3 AND attempts < max_attempts
  ```
- 问题：当 `attempts >= max_attempts` 时该 UPDATE 影响 0 行，函数仍返回 `Ok(())`；调用方以为已落库，行继续停留在 `pending`，`next_attempt_at` 不变，会被下一轮立即再次取出。
- 影响：毒消息（provider 永久拒绝）持续占用队列并被反复重投，堆叠失败日志；状态机无法收敛。
- 建议：按 `rows_affected()==0` 显式降级为 `status='failed'`，或改成单条 `UPDATE ... SET status = CASE WHEN attempts+1 >= max_attempts THEN 'failed' ELSE 'pending' END`。

#### 3. 删除房间在单个事务里跑完整房事件，且注释与 baseline 漂移
- 模块：room
- 等级：高危
- 复核状态：**已修复**（`f1d431461`，STO-03）——改为分批独立事务删除，并修正「FK 为 NO ACTION」的漂移注释（附录 F）。
- 证据：`synapse-storage/src/room/mod.rs:940`（`let mut tx = self.pool.begin().await?;`）→ `:997`
  ```rust
  let room_result = sqlx::query!(r"DELETE FROM rooms WHERE room_id = $1", room_id).execute(&mut *tx).await?;
  ```
  同一文件 `:995` 注释仍写「the FK is NO ACTION」，而 `migrations/00000000_unified_schema_v12.sql:379` 已是 `ON DELETE CASCADE`。
- 问题：百万级事件的房间会在**一个事务**内执行上千次批量 DELETE，事务长时间持锁并产生巨量 WAL/死元组；同时 CASCADE 已经能级联，Step 1 属于重复劳动。
- 影响：删除大房间期间 events 表膨胀、复制延迟、长事务阻塞 autovacuum；注释误导后续维护者认为 CASCADE 不存在。
- 建议：分批在独立事务中删除（每批 commit），或直接依赖 CASCADE 但用 `statement_timeout`/分批 `DELETE ... WHERE ctid IN (SELECT ... LIMIT n)`；同步修正注释与 INDEXES/审计文档。

#### 4. 异常数据清理跨表非原子且无界删除
- 模块：room/admin
- 等级：高危
- 复核状态：**已修复**（`f1d431461`，STO-04）——跨表删除收敛为单事务并分批处理（附录 F）。
- 证据：`synapse-storage/src/room/admin.rs:64`
  ```rust
  sqlx::query!(r"DELETE FROM events WHERE room_id = ANY($1)", &empty_room_ids[..]).execute(&*self.pool)
  ```
  随后 `:75` 单独 `DELETE FROM rooms WHERE room_id = ANY($1)`，两步不在同一事务。
- 问题：先删事件、再删房间；若第二步失败/超时，房间仍在但事件已永久丢失。`empty_room_ids` 无上限，`ANY($1)` 一次性删除全部事件。
- 影响：数据不可恢复的丢失；大实例上一次管理操作可产生超长 DELETE 与锁等待。
- 建议：单事务 + 分批删除；失败回滚；对空房间集合加分页上限。

#### 5. 管理端房间列表对 room_memberships 做全量 JOIN + 聚合
- 模块：room
- 等级：高危
- 复核状态：**已修复**（`f1d431461`，STO-05）——房间列表改用 `room_summaries.joined_member_count` 直接排序分页（附录 F）。
- 证据：`synapse-storage/src/room/mod.rs:407-411`
  ```sql
  r.created_ts, COUNT(rm.user_id) as joined_members
  FROM rooms r
  LEFT JOIN room_memberships rm ON r.room_id = rm.room_id AND rm.membership = 'join'
  ```
  配合 `:446` `GROUP BY r.room_id`、`:460` `LIMIT limit+1`。
- 问题：LIMIT 作用在聚合之后，无法下推；每翻一页都要扫描全部房间 × 全部 join 成员并分组。
- 影响：成员表百万级时管理后台房间列表接口接近超时/打满 IO；分页越深越慢。
- 建议：改用 `room_summaries.joined_member_count` 冗余列（已有）直接排序分页，或先按游标选出本页 room_id 再 `LATERAL` 取计数。

#### 6. `get_joined_members` / `get_room_members_with_profiles` 一次性加载全房成员
- 模块：room_memberships
- 等级：高危
- 证据：`synapse-storage/src/membership/mod.rs:670-675`
  ```sql
  FROM room_memberships WHERE room_id = $1 AND membership = 'join'
  ...
  .fetch_all(&*self.pool)
  ```
  同类 `:785-798` 带 `LEFT JOIN users` 也无 LIMIT。
- 问题：无分页上限，成员数 N 直接把 N 行（含 profile）加载进内存。
- 影响：万人级房间一次调用可分配数十 MB，多个并发请求触发 OOM/GC 抖动；与已有 paginated 版本并存，调用方容易选错。
- 建议：对无分页版本加硬上限并在超限时返回错误/游标；热路径统一走 `get_room_members_paginated`。

#### 7. 线程回复分页游标与排序键不一致，会漏/重复
- 模块：thread
- 等级：高危
- 证据：`synapse-storage/src/thread/storage.rs:272-273`
  ```sql
  WHERE room_id = $1 AND thread_id = $2 AND event_id > $3
  ORDER BY origin_server_ts ASC
  ```
- 问题：游标按 `event_id` 字典序过滤，排序按 `origin_server_ts`；两者无单调关系。
- 影响：翻页会跳过本应返回的回复、或重复返回已见回复（客户端出现重复消息/丢消息）。
- 建议：统一为 `(origin_server_ts, event_id)` 复合 keyset（同文件 `get_thread_replies_page` 已实现，直接复用）。
- 复核状态：**已修复**（`c62e31fae`，STO-07）——`get_thread_replies` 已复用复合键集分页，锚点缺失返回空页并翻译为 400；新增回归用例覆盖 event_id 字典序与时间戳相反的场景。

#### 8. `event_receipts_stream` 与模块日志等追加表无保留期，无限增长
- 模块：room / module / beacon
- 等级：高危
- 证据：`synapse-storage/src/room/mod.rs:1427` 每次回执都 `INSERT INTO event_receipts_stream`；全仓仅 `:1532` 按 user_id 删除，`src/server/mod.rs:979` 的 prune 列表无该表。同理 `module.rs:768`（module_execution_logs）、`module.rs:620`（spam_check_results）全仓无任何 DELETE。
- 问题：append-only 表只有写没有 TTL/分区/清理。
- 影响：长期运行后单表膨胀到亿级，备份/查询/DDL 全部变慢（尤其 `module_execution_logs` 与 `spam_check_results` 是每事件写一行）。
- 建议：为每张 append-only 表补 `prune_*`（按 created_ts/stream_id 分批），或改为按时间分区并 DROP PARTITION。
- 复核状态：**已修复**（`c62e31fae`，STO-08）——三张表均新增 30 天保留期 `prune_*`（`ctid` 分批），并接入 `src/server/mod.rs` 周期任务；`beacon_locations`、`rendezvous_session` 等其余追加表仍见第 4 章 4-M17/4-M23。

#### 9. schema 健康检查覆盖极窄，缺 FK/NOT NULL/CHECK 校验
- 模块：schema_health_check
- 等级：高危
- 证据：`synapse-storage/src/schema_health_check.rs:296`
  ```rust
  result.missing_columns = check_missing_columns(pool, CORE_COLUMNS).await?;
  ```
  `CORE_COLUMNS` 仅 88 个 (table, column) 对，覆盖约 200 张表；`REQUIRED_INDEXES` 仅 15 组（`:173-216`）。没有任何 `pg_constraint` 层面的 FK/UNIQUE/CHECK 校验，也未校验列可空性与序列。
- 问题：缺少外键、CHECK、NOT NULL 的半迁移库会被判为「PASSED」。
- 影响：启动门禁给出虚假安全感，唯一性/完整性缺失只有在运行期写脏数据后暴露。
- 建议：从 baseline 自动推导期望约束集（`pg_constraint` 差集），至少覆盖关键表（events、room_memberships、access_tokens）的 PK/UNIQUE/FK；把约束缺失纳入 fail-closed。

#### 10. baseline 每次重放都 DROP+ADD event_edges 外键，全表校验并加锁
- 模块：migrations
- 等级：高危
- 证据：`migrations/00000000_unified_schema_v12.sql:5528-5534`
  ```sql
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS fk_event_edges_prev', edges_tbl);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT fk_event_edges_prev FOREIGN KEY ...
  ```
- 问题：`ADD CONSTRAINT` 未带 `NOT VALID`，每次执行都会对 event_edges 全表扫描校验，并持 `SHARE ROW EXCLUSIVE` 锁；DROP 与 ADD 之间还存在无约束窗口。
- 影响：在事件边表（最大表之一）上重放迁移会阻塞写入数分钟，且并发写可在此期间写入违反 FK 的行。
- 建议：仅在约束不存在时添加，已存在则 `VALIDATE CONSTRAINT` 单独执行；或 `ADD ... NOT VALID` + 后台 `VALIDATE`。

---

### 三、中危

#### 11. 推送队列热查询无可用索引，索引定义与代码状态值不一致
- 模块：push_notification / migrations
- 等级：中危
- 证据：查询 `push_notification.rs:536-539` 为 `WHERE status='pending' AND next_attempt_at <= $1 ORDER BY priority DESC, created_ts ASC`；索引 `migrations/...:5694-5701`
  ```sql
  CREATE INDEX ... idx_push_queue_user_pending ON push_notification_queue(user_id, priority DESC, created_ts)
    WHERE is_processed = FALSE AND status = 'pending';
  ```
  另有 `:3712` `idx_push_queue_processed ON push_notification_queue(is_processed)`。
- 问题：部分索引前导列是 `user_id`（查询未用），规划器无法使用；`status='retry'` 的部分索引（`:5699`）对应的状态在代码里从未写入（失败一律回 `pending`）；`is_processed` 列在查询中根本不存在。
- 影响：worker 每次轮询退化为扫描/位图扫描，队列积压时 CPU 飙升；死索引增加写放大。
- 建议：建 `(priority DESC, created_ts ASC) WHERE status='pending'` 并含 `next_attempt_at` 过滤；删除 `is_processed`/`retry` 相关死索引或统一状态机。

#### 12. 用户房间列表硬编码 LIMIT 1000 且无排序，静默丢房间
- 模块：room
- 等级：中危
- 证据：`synapse-storage/src/room/mod.rs:526-530`
  ```sql
  SELECT room_id FROM room_memberships WHERE user_id = $1 AND membership = 'join'
  LIMIT 1000
  ```
- 问题：无 ORDER BY，超过 1000 个房间时返回任意子集且无告警。调用方 `synapse-services/src/search_service.rs:827` 用它限定搜索范围。
- 影响：大用户（bot/桥接）搜索、统计结果静默缺失房间，且每次调用集合可能不同。
- 建议：改为游标分页并显式返回是否截断；或按 `joined_ts` 排序并在文档中声明上限。

#### 13. 房间统计接口单请求触发 6 次全表 COUNT(*)
- 模块：room/admin
- 等级：中危
- 证据：`synapse-storage/src/room/admin.rs:307-333`
  ```sql
  SELECT COUNT(*) ... FROM rooms
  SELECT COUNT(DISTINCT room_id) ... FROM events WHERE event_type='m.room.encryption' ...
  SELECT COUNT(*) ... FROM events WHERE event_type='m.room.message'
  SELECT COUNT(*) ... FROM room_memberships
  ```
- 问题：多个全表聚合串行执行，无缓存；`COUNT(*) FROM events` 类查询在亿级表上不可接受。
- 影响：管理面板每次刷新都打满 IO；events 上的 `COUNT(*)` 还会触发全索引扫描。
- 建议：改为基于 `room_summaries` 冗余计数或定时物化的统计表；必要时加 `pg_class.reltuples` 估算。

#### 14. `remove_member`/`forget_member` 忽略影响行数
- 模块：room_memberships
- 等级：中危
- 证据：`synapse-storage/src/membership/mod.rs:286`（`WHERE ... membership IN ('join','ban','invite')`）与 `:292-296` 直接 `execute(...).await?;` 不读 `rows_affected`。
- 问题：目标用户不存在或状态不匹配时静默成功。
- 影响：调用方返回 200，但房间成员状态未变；MSC4267 leave+forget 原子路径也会「部分成功」而不报错。
- 建议：`rows_affected()==0` 返回 `RowNotFound`/业务错误。

#### 15. 线程回复写入后更新根事件忽略影响行数
- 模块：thread
- 等级：中危
- 证据：`synapse-storage/src/thread/storage.rs:219-248`，`UPDATE thread_roots ... WHERE room_id = $1 AND thread_id = $2` 后直接 `tx.commit()`。
- 问题：`thread_roots.thread_id` 可空、唯一约束是 `(room_id, root_event_id)`；`thread_id` 与回复不一致（或为 NULL）时 UPDATE 影响 0 行，事务仍提交。
- 影响：回复存在但根线程 `reply_count`/`last_reply_*`/participants 永远不更新，线程摘要错误。
- 建议：检查 `rows_affected()==0` 回滚；或改用 `root_event_id` 定位并加 `COALESCE(thread_id, root_event_id)` 规范化。

#### 16. thread_subscriptions 无房间/用户外键；thread_relations 无用户外键（已有 room FK）
- 模块：migrations
- 等级：中危
- 证据：`migrations/...:2823-2834` 仅 `UNIQUE (room_id, thread_id, user_id)`，无 `REFERENCES rooms/users`；`thread_relations`（`:2810-2821`）已有 `fk_thread_relations_room`，但缺 user FK。
- 问题：删除房间/用户后订阅残留（只有显式 `delete_all_subscriptions_for_user` 才清）。
- 影响：孤儿数据长期累积；`get_user_thread_subscriptions` 会返回已不存在房间的订阅。
- 建议：为 `thread_subscriptions` 补 room/user 的 `ON DELETE CASCADE` 外键、为 `thread_relations` 补 user 外键（可 `NOT VALID` 后验证），或把订阅并入统一的用户/房间清理事务。

#### 17. presence 订阅接口静默截断 5000，反向查询无上限
- 模块：presence
- 等级：中危
- 证据：`synapse-storage/src/presence/mod.rs:522-531`
  ```sql
  SELECT target_id FROM presence_subscriptions WHERE subscriber_id = $1 LIMIT 5000
  ```
  对比 `:537-548` `get_subscribers` 无 LIMIT。
- 问题：订阅超过 5000 的用户其后续订阅者永远收不到 presence；反向上一个热门用户可返回任意大结果集。
- 影响：presence 推送静默缺失（难排查）；热门目标一次查询内存尖峰。
- 建议：改为游标分页 + 显式截断标记；`get_subscribers` 加分页或按需流式。

#### 18. background_updates 游标分页在 created_ts 为 NULL 时静默跳过行
- 模块：background_update
- 等级：中危
- 证据：`synapse-storage/src/background_update.rs:372-376`
  ```sql
  WHERE ($2::BIGINT IS NULL AND $3::TEXT IS NULL)
     OR created_ts < $2
     OR (created_ts = $2 AND job_name < $3)
  ```
  列定义 `migrations/...:1924` 为 `created_ts BIGINT,`（可空、无默认）。
- 问题：NULL created_ts 行既不满足 `created_ts < $2` 也不满足首屏后的任何条件；`ORDER BY created_ts DESC` 时 NULL 排在最前，首屏返回后第二页永久跳过。此外游标编码 `job_name` 但过滤列是 `update_name`，历史行两者不同时会重复/漏行。
- 影响：管理端后台任务列表丢失记录；分页在边界处不稳定。
- 建议：`created_ts` 改 NOT NULL DEFAULT，回填历史 NULL；游标改用 `(created_ts, update_name)` 且与 SELECT 列同源。

#### 19. 后台任务锁释放不校验持有者
- 模块：background_update
- 等级：中危（并发正确性）
- 证据：`synapse-storage/src/background_update.rs:673-676`
  ```rust
  sqlx::query!("DELETE FROM background_update_locks WHERE lock_name = $1", job_name)
  ```
- 问题：锁有 `expires_at`，长任务超时后会被其他 worker 通过 `ON CONFLICT ... WHERE expires_at < now` 抢占；原 worker 结束时仍按名字删除，删掉的是新持有者的锁。
- 影响：两个 worker 同时跑同一后台任务（重复迁移/重复清理），可能产生重复写入或竞态删除。
- 建议：`DELETE ... WHERE lock_name=$1 AND owner=$2`，并返回是否真正释放；长任务定期续租。

#### 20. beacon 定位写入与过期时间更新跨两条语句、check-then-update
- 模块：beacon
- 等级：中危
- 证据：`synapse-storage/src/beacon.rs:316-321`（INSERT 已提交后）再 `:326-353` 先 `SELECT ... FROM beacon_info` 再 `UPDATE ... SET expires_at`。
- 问题：非事务；两次语句之间失败会留下「定位已写入、beacon 已过期」的不一致；SELECT+UPDATE 也存在并发覆盖（后写覆盖先写的 expires_at）。
- 影响：beacon 提前失效、客户端看不到最新位置；并发上报时 expires_at 回退。
- 建议：合并为单条 `UPDATE beacon_info SET expires_at = GREATEST(expires_at, $2 + timeout) WHERE event_id=$1`，并与定位 INSERT 同事务。

#### 21. beacon_locations 无外键、无清理，beacon_info 删除后成为孤儿
- 模块：beacon / migrations
- 等级：中危
- 证据：`migrations/...:3291-3302` 建表无任何 `REFERENCES`；`synapse-storage/src/beacon.rs:508-515` 仅 `DELETE FROM beacon_info`。全仓无 `DELETE FROM beacon_locations`。
- 问题：过期 beacon 被清掉后定位历史永久残留。
- 影响：位置数据（隐私敏感）无限累积，且与已删 beacon 无法关联；查询/备份变大。
- 建议：补 `beacon_info_id REFERENCES beacon_info ON DELETE CASCADE`（或按 event_id），并为定位表加保留期清理。

#### 22. beacon 定位查询只按 beacon_info_id 过滤，未校验 room_id
- 模块：beacon
- 等级：中危（待验证生产接线）
- 证据：`synapse-storage/src/beacon.rs:371-374`
  ```sql
  FROM beacon_locations WHERE beacon_info_id = $1
  ```
- 问题：storage/service 均未携带 room_id；若未来把该接口暴露为按 event_id 查询，跨房间读取无法在存储层拦截。
- 影响：潜在越权读取其他房间的位置轨迹（当前 web 层未接线 `create_beacon_location`，故标「待验证」）。
- 建议：签名增加 `room_id` 并在 WHERE 中强制；web 层接入时校验用户在该房间的成员资格。

#### 23. federation_blacklist 的配置读接口是假实现，静默返回默认值
- 模块：federation_blacklist
- 等级：中危
- 证据：`synapse-storage/src/federation_blacklist.rs:592-604`
  ```rust
  pub fn get_config(&self, _config_key: &str) -> Result<Option<String>, ApiError> { Ok(None) }
  pub fn get_config_as_bool(&self, _config_key: &str, default: bool) -> Result<bool, ApiError> { Ok(default) }
  ```
- 问题：忽略参数直接返回空/默认，不读库也不报「不支持」。
- 影响：管理端读到的联邦黑名单配置永远为默认值，运维以为配置生效；是典型「把错误当空结果」。
- 建议：实现真实读取或返回 `Unsupported` 错误，避免静默错误配置。

#### 24. 移除黑名单时状态更新与审计日志非原子，且审计内容失真
- 模块：federation_blacklist
- 等级：中危
- 证据：`synapse-storage/src/federation_blacklist.rs:270-288`
  ```sql
  UPDATE federation_blacklist SET is_enabled=false ... WHERE server_name=$2 AND is_enabled=true
  ```
  随后单独 `self.create_log(... old_status: Some("active") ...)`。
- 问题：两步无事务；日志不校验 UPDATE 影响行数，即使目标本就不在黑名单也写「active → inactive」。
- 影响：审计日志与实际状态不符（合规风险）；日志插入失败时黑名单已改但接口报错。
- 建议：单事务包裹，先取旧状态再更新，`rows_affected()==0` 时如实记录或返回 404。

#### 25. 黑名单分页用 created_ts 作游标值、却按 added_ts 排序
- 模块：federation_blacklist
- 等级：中危
- 证据：`synapse-storage/src/federation_blacklist.rs:389-393`
  ```sql
  WHERE (added_ts, server_name) < ($1, $2) AND is_enabled = true
  ORDER BY added_ts DESC, server_name DESC
  ```
  绑定值是 `cursor.created_ts`，而 `:429-431` 编码游标用 `last.created_ts`（SELECT 里是 `COALESCE(created_ts, added_ts)`）。
- 问题：排序键与游标值不同源；upsert 后 created_ts ≠ added_ts 时边界漂移。
- 影响：分页重复/漏项，管理端黑名单翻页不稳定。
- 建议：SELECT 与游标统一使用 `added_ts`（排序键），或统一用同一表达式并加 `COALESCE`。

#### 26. 联邦访问统计的 error_rate 使用更新前的计数，平均值算法也非均值
- 模块：federation_blacklist
- 等级：中危
- 证据：`synapse-storage/src/federation_blacklist.rs:490-494`
  ```sql
  average_response_time_ms = CASE WHEN $7 IS NOT NULL
      THEN (federation_access_stats.average_response_time_ms + $7) / 2 ...
  error_rate = CAST(federation_access_stats.failed_requests AS FLOAT) / NULLIF(...total_requests, 0)
  ```
- 问题：`ON CONFLICT DO UPDATE` 中的旧值参与计算，error_rate 永远滞后一次请求（代码注释 `:1283` 亦承认）；`(old_avg+new)/2` 不是累计平均。
- 影响：监控告警基于错误的错误率/延迟，可能漏报或误报。
- 建议：`error_rate` 用 `(failed+$3)/(total+1)`；平均值改为累计和/累计次数（或存 sum+count 两列）。

#### 27. 池配置 `test_before_acquire(false)` + 60s 获取超时
- 模块：database.rs（连接池）
- 等级：中危
- 证据：`src/server/database.rs:78`
  ```rust
  .test_before_acquire(false);
  ```
  默认 `acquire_timeout` 为 60s（`synapse-common/src/config/database.rs:57-59`），`:67` 直接使用。
- 问题：不探测连接存活，PG 重启/网络闪断后池内死连接会被直接取出使用，首条查询报 `connection closed`；获取连接最多阻塞 60s 才失败。
- 影响：故障切换后出现一批「随机 500」；池耗尽时请求线程长时间挂起，放大雪崩。
- 建议：开启 `test_before_acquire(true)` 或配置 `after_release` 探活；`acquire_timeout` 收到 5-10s，并在服务层对连接类错误做一次重试。

#### 28. `processed_ts` 被固定映射为 `origin_server_ts`，从未读 `processed_at`
- 模块：event
- 等级：中危
- 证据：`synapse-storage/src/event/basic.rs:22`
  ```rust
  origin_server_ts AS "processed_ts",
  ```
  `RoomEvent.processed_ts` 明确映射列 `processed_at`（`synapse-storage/src/event/models.rs:49`），baseline 也有 `processed_at BIGINT`（`migrations/...:360`）。`event/create.rs:31` 同样。
- 问题：所有读路径返回的「处理时间」实际上是发送方时间戳。
- 影响：基于 processed_ts 的审计、延迟统计、保留期逻辑全部失真。
- 建议：改为 `COALESCE(processed_at, origin_server_ts) AS "processed_ts"`，写入路径补齐 `processed_at`。

#### 29. `get_room_events` 的 limit 完全由调用方决定，无上限
- 模块：event
- 等级：中危
- 证据：`synapse-storage/src/event/basic.rs:96-108`，`LIMIT $2` 直接绑定入参，函数内无 clamp。
- 问题：调用方传入巨大 limit（或负数）时一次性返回整个房间历史；负 LIMIT 在 PG 中是错误（返回 2201W），会把用户输入变 500。
- 影响：内存/网络尖峰；参数校验遗漏处直接报错。
- 建议：在 storage 层 clamp（如 `limit.clamp(1, 1000)`），并在 web 层做参数校验。

#### 30. 远端历史删除无分批，单条 DELETE 可清空整房
- 模块：event
- 等级：中危
- 证据：`synapse-storage/src/event/basic.rs:55-68`
  ```sql
  DELETE FROM events WHERE room_id = $1 AND origin_server_ts < $2 AND ...
  ```
- 问题：没有 LIMIT/分批/事务边界，`delete_remote_events_before` 一次可能删除百万行。
- 影响：长事务、锁等待、WAL 暴涨、复制延迟；`statement_timeout` 触发时整条回滚（做了无用功）。
- 建议：`DELETE ... WHERE ctid IN (SELECT ctid ... LIMIT n)` 循环分批，并在外层记录进度。

#### 31. 管理端消息搜索对 `content::text` 做 ILIKE，无法用索引
- 模块：event/search
- 等级：中危
- 证据：`synapse-storage/src/event/search.rs:23`
  ```sql
  WHERE room_id = $1 AND event_type = 'm.room.message' AND content::text ILIKE $2
  ```
- 问题：`jsonb::text` 上的 ILIKE 不可 sargable，也没有对应 trigram 索引（`event_search` 的 GIN 索引不覆盖此路径）。
- 影响：每个搜索请求都对该房间全部消息做表达式过滤；大房间直接超时。
- 建议：走 `event_search.vector` 全文检索路径；若必须子串匹配，为 `(content->>'body')` 建 `gin_trgm_ops` 索引并改查询谓词。

#### 32. 缺失事件递归 CTE 无深度/节点上限
- 模块：event/dag
- 等级：中危
- 证据：`synapse-storage/src/event/dag.rs:66-81`
  ```sql
  WITH RECURSIVE dag_walk AS (... UNION SELECT ee.prev_event_id FROM event_edges ee
  INNER JOIN dag_walk dw ON ee.event_id = dw.event_id ...)
  SELECT DISTINCT event_id ... LIMIT $3
  ```
- 问题：LIMIT 在最外层，递归会先完整展开可达祖先子图（`UNION` 还要去重）才截断。
- 影响：深 DAG / 恶意 `latest_events` 可让单条联邦请求消耗大量 CPU 与 temp 文件，构成放大攻击面。
- 建议：递归项内加 `depth < N` 限制（如 100），或分批回溯；对入参事件数量设上限。

#### 33. baseline 内置数据删除语句，重放时对全表执行
- 模块：migrations
- 等级：中危
- 证据：`migrations/00000000_unified_schema_v12.sql:3730-3737`
  ```sql
  DELETE FROM notifications a USING notifications b
  WHERE a.id > b.id AND a.user_id = b.user_id AND a.event_id = b.event_id ...
  ```
- 问题：迁移文件本应是纯 DDL，但包含自连接全表 DELETE。同一版本、同一 checksum 的重放会被 `docker/db_migrate.sh:551` 跳过；仅当 baseline 内容变更（checksum 变化）触发重放时才会扫全表并持锁。
- 影响：baseline 变更后的重放会在 `notifications` 大表上长时间持锁并阻塞写入；删除操作不可逆（虽然目标是去重）。
- 建议：把去重移到一次性数据迁移脚本/运维任务，baseline 只保留唯一索引创建。

#### 34. events / room_memberships 无分区，且 events 冗余存储 prev/auth_events JSONB
- 模块：migrations
- 等级：中危
- 证据：`migrations/...:342-380` 的 `events` 为普通表，无 `PARTITION BY`；`:355-356` 同时存 `prev_events JSONB` / `auth_events JSONB`，而 `event_edges`（`:1813-1817`）已存同一关系。
- 问题：事件表随实例增长无限膨胀，保留期删除只能逐行；DAG 关系存两份（JSONB + 边表），写入放大且可能不一致。
- 影响：VACUUM/索引重建/备份窗口不可控；`prev_events` 与 `event_edges` 漂移会导致图遍历与 PDU 校验结果不一致。
- 建议：按 `stream_ordering` 或时间对 events 做声明式分区，历史分区直接 DROP；明确 JSONB 与边表的唯一权威来源（或写入时断言一致）。

---

### 四、低危

#### 35. module 配置/启用更新不写 updated_ts
- 模块：module
- 等级：低危
- 证据：`synapse-storage/src/module.rs:530-543`（`UPDATE modules SET config = $2`）与 `:550-563`（`SET is_enabled = $2`）均未更新 `updated_ts`。
- 问题：表有 `updated_ts NOT NULL`，但变更后时间戳不变。
- 影响：审计/缓存失效/增量同步依赖 updated_ts 时漏更新。
- 建议：补 `updated_ts = $n`（与 `register_module` 一致）。

---

### 五、复核补充风险（2026-12-05，不计入原 134 项统计）

#### R1（中危）. `event_receipts` / `event_receipts_stream` / `notifications` 缺少房间或用户外键，删房后成孤儿
- 模块：migrations + `synapse-storage/src/room/mod.rs`
- 证据：上述三张表在 baseline 中均无 `REFERENCES rooms/users`；`delete_room`（`synapse-storage/src/room/mod.rs:997` 附近）只删 `events` 与 `rooms`。
- 问题：房间删除后回执流与通知行不会被级联清理，也没有对应的显式 DELETE；仅 `event_receipts_stream` 存在按 `user_id` 的局部删除。
- 影响：长期运行后孤儿行持续累积，回执/通知查询会命中已删除房间；与第 8 条（追加表无保留期）叠加放大存储与扫描成本。
- 建议：补 `room_id` 外键 `ON DELETE CASCADE`（`NOT VALID` 后验证），或在 `delete_room` 的分批删除列表中显式清理；同时为 `event_receipts_stream` 增加保留期任务。

### 六、结论摘要

- 最需要立即处理：推送队列的 `SKIP LOCKED` 失效（重复推送）、重试状态机无法收敛、delete_room/清理路径的长事务与非原子删除、追加表无保留期。
- 迁移侧最大风险：baseline 在热表上 DROP+ADD 外键并全表校验（每次重放阻塞写入），以及内置全表 DELETE。
- 表设计侧最大缺口：append-only 表无 TTL、events/room_memberships 无分区、thread_subscriptions 等无外键、schema 健康检查不校验约束。
- 索引侧：push_notification_queue 热查询无可用索引、`is_processed`/`retry` 死索引、`content::text ILIKE` 无 trigram 支撑。

# 第 3 章  核心业务服务

## synapse-rust 核心业务服务层审计问题清单

审计范围：`synapse-services/src/room/**`（messaging / membership / state / moderation / aliases / upgrade）、`sync/`、`sync_service/`、`sliding_sync_service/`、`presence`、`push`、`search_service`、`retention`、`feature_flags`、`capability_governance`、`container.rs`，以及 `synapse-web/src/routes` 对应业务路由。已排除 burn_after_read / 阅后即焚相关文件。

说明：仓库大量注释记录了既往修复，本次只登记**当前代码仍存在**的问题；无法在本次静态证据下确认运行时行为的条目标注「待验证」。

---

### 一、严重

#### 1. `/sync` 初始同步无房间数量上限，全量构建所有房间 state + timeline
- 模块：sync_service
- 等级：严重
- 复核状态：**已修复**（`c62e31fae`，BUS-01）——初始同步按 `sync_max_initial_rooms`（默认 1000）截断首屏房间数，内存/DB 放大面收敛。残余已由 `4e2dadc78` + `e71493147` 收口：初始同步保留存储层 `updated_ts DESC, room_id ASC` 顺序，截断时响应写入 `org.synapse_rust.sync.initial_rooms_omitted`（仅 >0），省略可观测；未新增协议分页。
- 证据：`synapse-services/src/sync_service/mod.rs:451`
  ```rust
  if !is_incremental {
      return room_ids.to_vec();
  }
  ```
  以及 `mod.rs:225` `self.member_storage.get_sync_rooms(user_id, include_leave).await?`；`response.rs:110-134` 对所有 `rooms_to_include` 一次性并发取 state / ephemeral / account data / unread / presence。
- 问题：首次同步（`since=None`）把用户所有 join（以及 `include_leave=true` 时的全部 left）房间原样放入响应，每个房间再加载最多 `sync_event_limit` 条 timeline 与完整 state，无全局房间数/字节数上限。
- 影响：账号加入数千房间（尤其含万人房间）时，单个 `/sync` 请求产生超大 JSON，内存与 DB 压力随房间数线性放大，可被批量拉群场景放大成 OOM / 请求超时（DoS 面）。
- 建议：引入初始同步分页/截断（如按 `stream_ordering` 分窗、限制首屏房间数与 state 字节），或强制 lazy_load + 只返回摘要，剩余房间由客户端后续增量拉取；对 `include_leave` 默认收紧。

#### 2. presence 扇出到全部共同房间成员，初始同步全量下发
- 模块：sync / presence
- 等级：严重
- 证据：`synapse-services/src/sync_service/data_fetch.rs:253` + `284`
  ```rust
  let targets = self.presence_fanout_targets(user_id).await?;
  // 冷缓存（首次增量 / 缓存过期）：全量扇出
  None => canonical.keys().cloned().collect(),
  ```
  以及 `data_fetch.rs:294-299`（初始 sync 全量下发并播种缓存）、`data_fetch.rs:202-235`（目标为 `get_shared_room_users` 的全部成员 + 订阅者）。
- 问题：presence 目标 = 用户所有 join 房间的全部成员；初始同步（或缓存冷/过期时）对这些目标全部生成 `m.presence` 事件。
- 影响：一个加入 5000 人公开房的用户，初始 `/sync` 会附带约 5000 条 presence；多个大房间叠加可达数十万条，直接顶爆响应体与 DB IN 查询。目标列表缓存 TTL 为 60s（`data_fetch.rs:251`），已发送去重缓存 TTL 为 1800s（`data_fetch.rs:304,313`）；目标列表过期或去重缓存未命中时，增量 sync 会重新全量扇出。
- 建议：presence 只下发显式订阅 + 最近活跃的少量成员（或按需分页）；对共同成员数设阈值，超阈值时退化为“仅订阅者”；冷缓存时不要全量重放。
- 复核状态：**已修复**（`c62e31fae`，BUS-02）——`data_fetch.rs` 的 `PRESENCE_FANOUT_LIMIT = 500` 已提交，冷缓存/缓存过期时最多扇出 500 个目标；目标缓存 60s、去重缓存 1800s 的 TTL 语义未调整，但已不再构成无界放大面。

---

### 二、高危

#### 3. 成员投影先于 `m.room.member` 状态事件提交，失败留下不可见的不一致成员关系
- 模块：membership
- 等级：高危
- 复核状态：**已修复**（`7d4092d8e` + `cf0d101e8`，BUS-03）——`join`/`leave`/`forget` 的成员行、成员计数、summary 与 `m.room.member` 事件已并入同一事务；invite/knock/ban/kick 路径的 `ban_member`/`set_ban_reason`/`kick` 也已改 tx 形参并纳入同一事务，事件写失败即整体回滚（附录 E / J）。
- 证据：`synapse-services/src/room/membership/actions.rs:218` 与 `223`
  ```rust
  tx.commit().await.map_err(|e| ApiError::internal_with_cause("Failed to commit join transaction", e))?;
  ...
  .create_event(
  ```
  （`add_member` 在事务内 `:182`；`leave_room` 同型 `:340/:345`）
  同型：`synapse-services/src/room/membership/moderation.rs:443-476` 先 `ban_member/remove_member`、`decrement_member_count`、`remove_summary_member_projection`，最后才 `create_event`。
- 问题：先把 `room_memberships`（join/leave/invite）提交，再单独 `create_event` 写成员状态事件；两者不在同一事务。若第二步失败，成员关系已变更但房间里没有对应成员事件。
- 影响：部分写入（partial write）。`join_room` 对“已是成员”直接返回 Ok，重试会被幂等短路，于是用户永久处于“成员表是 join、房间无 join 事件”的幽灵状态：能读消息、其他成员/联邦看不到、状态解析与权限判定分裂。
- 建议：成员行与成员事件写入放入同一事务（或事件先落库、投影后提交）；成员事件失败必须回滚/补偿，不能仅靠重试幂等掩盖。

#### 4. Sliding Sync 水位线取快照失败时静默回落为 0
- 模块：sliding_sync_service
- 等级：高危
- 复核状态：**已修复**（`5876140c6`）——改为 `?` 上抛 DB 错误，不再 `unwrap_or(0)` 参与 token 计算（附录 B）。
- 证据：`synapse-services/src/sliding_sync_service/sync.rs:199`
  ```rust
  let stream_snapshot: i64 = self.event_reader.get_max_stream_ordering().await.unwrap_or(0);
  ```
- 问题：读取 max stream ordering 的 DB 错误被吞掉并替换成 0，随后作为本轮 token 的水位线写回。
- 影响：一次瞬时 DB 错误会让 token 水位线变成 0，下一轮增量同步把“0 之后”的所有事件重新下发（大规模重复事件，客户端去重压力/带宽暴涨）；同时掩盖真实故障，与本文件 B-10 “surface DB errors” 的约定相矛盾。
- 建议：返回错误或至少保留上一个有效水位线；禁止 `unwrap_or(0)` 参与 token 计算，并补指标/日志。

#### 5. 每次 Sliding Sync 请求都全量 reconcile + GC 连接
- 模块：sliding_sync_service
- 等级：高危
- 证据：`sliding_sync_service/sync.rs:168-171`、`sync.rs:253-255`（基线行号 `:163`、`:231`）
  ```rust
  self.gc_expired_connections(user_id, device_id).await;
  ...
  let newly_materialized = self.reconcile_materialized_rooms(user_id, device_id, conn_id).await;
  ```
  实现见 `sliding_sync_service/connections.rs:40`（`get_membership_room_ids` + `get_materialized_room_ids`）与 `connections.rs:266`（`get_lists` 拉取该设备全部连接）。
- 问题：每次（含长轮询的空轮询）同步都读全部成员房间、全部已物化房间并做 O(N) 差集，再做一次 `delete_departed_rooms`；GC 还要列出该设备所有连接。服务端长轮询默认 10s、上限 30s（`sliding_sync_service/mod.rs:54,57`）；`sync.rs` 注释中的 250ms 指客户端在空响应后的重发间隔，不是服务端空轮询周期。
- 影响：大账号（上万房间）下每个 sync 请求固定 4 次以上全量查询，DB QPS 与延迟随房间数增长，热点明显；长轮询高频时尤甚。
- 建议：reconcile 改为按变更事件驱动（成员变更时增量物化），GC 改为低频定时任务（如 30s/5min 一次、按 user/device 抽样），并把结果缓存。
- 复核状态：**已修复**（`c62e31fae`，BUS-05）——`maintenance_due` 节流已落地：GC 30s、reconcile 5s（`sliding_sync_service/sync.rs:168-171,253-255`）。

#### 6. 状态记录（state_record）种子写入存在已承认的并发竞态，读路径却信任该记录
- 模块：state / state_record
- 等级：高危
- 复核状态：**已修复**（`c62e31fae`，BUS-06）——`state_record.rs:167-193` 增加按房间的进程内弱引用锁表（`room_maintenance_lock`），`seed_from_current_state` 与维护写入已串行化。跨进程部分由 `9e67209bf` + `64a8e4592` 收口：`StateGroupStorage::lock_room_maintenance` 持有事务级 `pg_advisory_xact_lock`，两个写缝在进程内 Mutex 之后获取。
- 证据：`synapse-services/src/room/state_record.rs:360`
  ```rust
  // **已知竞态（与 copy-forward 同类，不新增类别）**：两个并发的首个状态写都看不到记录
  ```
  以及 `state_record.rs:49` “Maintenance is **best-effort**: it runs after the event is committed”。
- 问题：同一房间两个并发的“首个状态写”都会走 `seed_from_current_state`，后写者覆盖先写者快照，先并发的那条状态事件可能永久缺失于状态记录；且维护是提交后 best-effort，失败只 warn 不回滚。
- 影响：状态记录缺失会让 `/state`、联邦授权选取的 auth 事件、后续 copy-forward 基于不完整快照，出现“事件已存在但状态视图不含它”的长期不一致（权限类状态尤甚）。
- 建议：按房间串行化状态记录写入（per-room 锁 / advisory lock），或在读写时校验记录与最新事件组的差异并修复；维护失败需可重试的持久化任务，而非 warn 丢弃。

#### 7. `get_aggregations` 聚合无上限、无历史可见性裁剪
- 模块：relations / reactions
- 等级：高危
- 复核状态：**已修复**（`7d4092d8e`，BUS-07）——聚合查询已加分组上限并接入历史可见性裁剪（附录 E）。
- 证据：`synapse-services/src/relations_service.rs:556`
  ```rust
  let aggregations = self
      .storage
      .aggregate_annotations(room_id, relates_to_event_id)
  ```
  整个函数（`:545-574`）无 `limit`、无 `history_cut`。
- 问题：一次请求返回该事件的全部聚合分组，且包含调用者加入前（`invited`/`joined` 可见性）的隐藏 reaction。
- 影响：热门消息可产生上万分组 → 大响应/内存尖峰；同时通过计数泄露不可见历史的活动量（与 `/relations` 已做裁剪的行为不一致）。
- 建议：为空聚合加分页/上限（按 count 排序取前 N），并复用 `history_cut` 过滤或对计数应用 `unread_floor_ts` 同类下限。

#### 8. typing 聚合事件被写成“只剩最后一个人”
- 模块：typing / messaging
- 等级：高危
- 复核状态：**已修复**（`deb8bfe38`，BUS-08）——写入改为合并当前 typing 集合并整行写回，`/sync` 单条完整集合（附录 D）。
- 证据：`synapse-web/src/routes/typing.rs:60`
  ```rust
  .set_typing_ephemeral_event(&room_id, &user_id, std::slice::from_ref(&user_id), timeout as i64)
  ```
  与 `:66-68` 写出的 `content.user_ids` 仅 `[user_id]`；`/sync` 直接读该表：`sync_service/data_fetch.rs:553-557` `get_ephemeral_events_batch`。
- 问题：`m.typing` 本应是“当前所有正在输入的用户集合”。存储按 `(room_id, event_type, user_id)` 分行（`synapse-storage/src/event/ephemeral.rs:39-41`），因此每个用户各写一行、content 只含自己；`/sync` 会把这些行作为多条 `m.typing` 事件下发。
- 影响：客户端按规范把每次 `m.typing` 视为“完整集合替换”，多条单元素事件最终只保留最后一个 PUT 者，输入提示实质失效；而 `GET /typing` 走内存 map 又显示多人，两处数据源不一致。
- 建议：写入时在服务层合并当前所有 typing 用户（读旧集合 + 增删当前用户）后整行写回，或 `/sync` 改从 `typing_service` 内存集合生成事件；统一单一数据源。

#### 9. 事件举报接受客户端自报 score，且 `report_event` 缺少举报限流
- 模块：moderation / event_report
- 等级：高危
- 复核状态：**已修复**（`deb8bfe38`，BUS-09）——score 改为服务端计算并忽略客户端值，`report_event` 补 `take_rc_reports_token`（附录 D）。
- 证据：`synapse-web/src/routes/directory_reporting.rs:279`
  ```rust
  let score = body.score.unwrap_or(-100) as i32;
  ```
  同函数（`:260-299`）没有 `take_rc_reports_token`；而 `report_room`（`:348`）与 `report_user`（`:413`）都调用了限流。
- 问题：风险分（score）本应由服务端规则计算，却被客户端任意指定（并且 `i64 as i32` 截断）；举报接口还缺 per-user 限流。
- 影响：恶意客户端可把高危内容举报成低分（`score=100`）绕过自动处置阈值，或反向刷高分陷害他人；无限制流可被脚本刷爆举报表/通知。
- 建议：score 一律服务端计算，忽略客户端值；`report_event` 补 `take_rc_reports_token`；对 score 做范围校验并记录原始输入供审计。

#### 10. 房间升级：别名未重指向、preset 固定 private_chat、非原子、入房失败仅告警
- 模块：room upgrade
- 等级：高危
- 复核状态：**已修复**（`c62e31fae`，BUS-10）——①别名重指向、②preset 由旧房 join_rule 推导、④自动加入失败返回错误均已修复；升级者自动入房失败改为返回错误，不再留下墓碑半完成状态；⑤父 space 的 `m.space.child` 未重指已作为残余风险记录在附录 J.6。
- 证据：`synapse-services/src/room/service.rs:517-521`
  ```rust
  room_alias_name: None,
  ...
  preset: Some("private_chat".to_string()),
  ```
  `:546` 先建替换房间、`:553` 再写 tombstone；`:582-590` 自动加入失败只 `warn`。
- 问题：升级只迁移部分状态（`UPGRADE_MIGRATED_STATE_TYPES`）并新建房间，但：① `room_aliases` 映射仍指向旧房间，`#alias` 解析到已 tombstone 的房间；② 公开房间也以 `private_chat` preset 创建，可能与迁移的 join_rules 产生双重初始状态；③ 新房间创建成功但 tombstone 写入失败会留孤儿房间/旧房未封；④ 升级者自动加入失败只告警，可能“旧房已死、新房进不去”；⑤ 父 space 的 `m.space.child` 未更新，子房间仍指向旧房。
- 影响：用户通过别名/space 入口进入已废弃房间；升级中途失败产生不可回滚的半成品房间与联邦不一致。
- 建议：升级流程事务化/可补偿（失败删除新房间或重试 tombstone）；显式迁移别名并在成功后切换；preset 由旧房 join_rule 推导；自动加入失败要回滚或返回错误；同步更新父 space 的 child 事件。

#### 11. 管理员硬删除房间，不做退房/封存/联邦通知
- 模块：room state / admin
- 等级：高危
- 复核状态：**已修复**（`c62e31fae`，BUS-11）——删除前写入 `m.room.tombstone`（best-effort，失败不阻断删除），并补 requester/is_admin/is_creator 审计日志；不逐个下发成员 leave、无二次确认 UI 属产品增强项，不影响安全闭环。
- 证据：`synapse-services/src/room/state/info.rs:72-82`
  ```rust
  let is_creator = room.creator_user_id.as_deref() == Some(requester_id);
  let is_admin = requester.is_admin;
  if !is_creator && !is_admin { ... }
  self.room_storage.delete_room(room_id).await
  ```
  路由：`synapse-web/src/routes/admin/room/mod.rs:372-377`。
- 问题：直接删除 `rooms` 行（“batched event cleanup”），没有向成员发 leave、没有 tombstone、不通知联邦对端。
- 影响：本地留下指向不存在房间的成员/关系/客户端状态；联邦服务器仍认为房间存活；若清理不完整会出现幽灵房间与孤儿事件，且不可恢复。
- 建议：改为“封存/停用”语义：先踢出全部成员（发 leave 事件）、写 tombstone 或标记 blocked，再异步 purge；至少限制为 super-admin 并要求二次确认。

#### 12. Sliding Sync 的 presence 扩展为全部房间加载全部成员（E2EE 扩展已增量）
- 模块：sliding_sync_service
- 等级：高危
- 复核状态：**已修复**（`7d4092d8e`，BUS-12）——目标成员集已加 `MAX_PRESENCE_TARGETS=500` 上限（附录 E）。
- 证据：`synapse-services/src/sliding_sync_service/extensions.rs:205-216`（presence 扩展）；同文件 `:442` 的 E2EE 分支已按 `changed_members_by_room` 增量计算，不属于本条。
  ```rust
  let mut all_members = std::collections::HashSet::new();
  all_members.insert(user_id.to_string());
  if let Ok(batch) = self.member_storage.get_members_batch(&room_ids, "join").await {
  ```
- 问题：presence 扩展每轮 sync 为响应中的**每个房间**取全部 join 成员，汇总成一个巨大的 HashSet。
- 影响：含大房间的账号每轮 sync 都要拉取数万成员行并做集合去重，DB 与内存开销随“房间数 × 成员数”增长；长轮询期间热点显著。
- 建议：presence 目标按显式订阅 + 最近活跃成员生成，或对大房间设阈值；E2EE 的增量做法可直接复用。

---

### 三、中危

#### 13. pinned 事件读-改-写丢失更新
- 模块：room pinned / messaging
- 等级：中危
- 证据：`synapse-web/src/routes/pinned.rs:66-72`
  ```rust
  let mut pinned_list: Vec<String> = ctx.room_service.messaging().get_pinned_event_ids(room_id_str).await?;
  if !pinned_list.contains(&body.event_id) {
      pinned_list.push(body.event_id.clone());
  }
  ctx.room_service.messaging().set_pinned_event_ids(room_id_str, &auth_user.user_id, &pinned_list).await?;
  ```
  unpin 同型 `:93-97`。
- 问题：先读当前 pin 列表再整体覆盖写，无事务/版本/乐观锁。
- 影响：两个管理员并发 pin/unpin 时后者覆盖前者，产生丢失更新（pin 丢失或 unpin 被回滚），且列表无长度上限。
- 建议：在存储层做条件更新（比较旧列表/版本号）或使用 SQL 原子 append/remove；对 pin 数量设上限。

#### 14. presence 更新在请求路径串行广播联邦，且把 DB 错误吞成“离线”
- 模块：presence
- 等级：中危
- 证据：`synapse-services/src/presence_service.rs:202`
  ```rust
  let current_presence = self.storage.get_presence_with_meta(user_id).await.ok().flatten();
  ```
  `:224-225`
  ```rust
  for destination in remote_servers {
      if let Err(e) = broadcaster.broadcast_edu(&destination, &presence_edu, &server_name).await {
  ```
- 问题：一次 presence 变更对所有目标服务器逐个 `await`，任一慢对端阻塞后续；读取自身 presence 失败时以 `None` 继续，可能广播“offline/空状态”。
- 影响：`PUT /presence` 延迟被最慢对端拖长；DB 瞬时错误导致向全体订阅者广播错误在线状态，且难以排查。
- 建议：改为有界并发（buffer_unordered）并后台化；读取失败直接跳过本轮广播而非发送空状态；补指标与结构化日志。
- 复核状态：**已修复**（`cf0d101e8`，BUS-14）——presence 联邦广播移出请求路径（`tokio::spawn` 后台执行）并保留有上限并发（`a054dfae1`）；DB 读取失败不再吞成 offline，返回错误并 `warn!` 保留诊断。

#### 15. 停用用户无法被 ban/kick
- 模块：membership / moderation
- 等级：中危
- 证据：`synapse-services/src/room/membership/moderation.rs:290`（ban）与 `:389`（kick）
  ```rust
  .active_user_exists(user_id)
  ...
  return Err(ApiError::not_found("User not found".to_string()));
  ```
- 问题：`active_user_exists` 对已停用账号返回 false，于是管理员无法封禁/踢出已停用账号。
- 影响：滥用账号在被停用后仍保留在房间成员列表/可被邀请语义绕过，治理流程断裂（上游 Synapse 允许对停用账号执行 ban）。
- 建议：moderation 路径改用“用户记录存在”而非“活跃”判定；停用只影响登录，不影响被处置。

#### 16. 特性开关写入与审计非原子，审计失败时变更已生效
- 模块：feature_flags
- 等级：中危
- 证据：`synapse-services/src/feature_flag_service.rs:34-51`
  ```rust
  let flag = self.storage.create_flag(&request, actor_id, created_ts).await.map_err(map_storage_error)?;
  self.audit_service
      ...
      .await?;
  ```
  update 同型 `:68-88`。
- 问题：先写 flag，再写审计，审计失败通过 `?` 返回错误，但 flag 已提交。
- 影响：调用方收到 500 会重试，重试可能撞唯一键/重复变更；审计缺失但配置已变，合规与排障都受影响（partial write）。
- 建议：flag 与审计放入同一事务；或审计失败只告警不回滚并显式标注“审计缺失”。

#### 17. 历史可见性裁剪对 `/sync` 的受限房间逐房间串行查询
- 模块：sync / history_visibility
- 等级：中危
- 证据：`synapse-services/src/room/messaging/history_visibility.rs:217-222`
  ```rust
  for (room_id, include_invites) in restrictive {
      let boundary = reader
          .get_membership_boundary(&room_id, user_id, include_invites)
          .await
  ```
- 问题：批量版本只把 `m.room.history_visibility` 批量化，`invited/joined` 房间仍逐个串行查边界。
- 影响：大量 `joined` 可见性房间的账号，每次 `/sync` 产生 N 次串行 DB 往返，直接抬高空轮询延迟。
- 建议：边界查询也批量化（一次 `WHERE room_id = ANY($1)` 取用户在各房的首个 join/invite 事件），或按房间缓存边界。

#### 18. 房间摘要创建读-改-写竞态；列表接口缺 `allowed_room_ids`
- 模块：room summary
- 等级：中危
- 证据：`synapse-services/src/room/summary/service.rs:185-203`
  ```rust
  let summary_exists_res = self.storage.get_summary(&room_id).await;
  ...
  if exists { update_summary } else { create_summary }
  ```
  对比 `get_summary` 带 `allowed_room_ids`（`:43-46`），而 `get_summaries_for_user`（`:69-75`）只 `to_response(heroes)`。
- 问题：并发 create 会同时判定“不存在”并插入，后到者撞唯一键返回 500；批量摘要路径丢失 restricted join rule 的 `allowed_room_ids`。
- 影响：并发建房/同步时随机 500；客户端在批量摘要中拿不到 `allowed_room_ids`，受限房间展示不一致。
- 建议：用 upsert（`ON CONFLICT DO UPDATE`）替代读后分支；批量摘要补齐 `resolve_allowed_room_ids_batch`。

#### 19. typing timeout 未做范围校验
- 模块：typing
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，BUS-19）——`timeout` 已 clamp 到规范区间并拒绝越界值（附录 C）。
- 证据：`synapse-web/src/routes/typing.rs:53-60`
  ```rust
  let is_typing = body.typing.unwrap_or(true);
  if is_typing {
      ctx.typing_service.set_typing(&room_id, &user_id, timeout).await?;
      ...
      .set_typing_ephemeral_event(&room_id, &user_id, std::slice::from_ref(&user_id), timeout as i64)
  ```
- 问题：`timeout` 直接透传并 `as i64`，未限制正负/上限。
- 影响：负数会被当作已过期；极大值在 `now + timeout` 处可能溢出（debug 构建 panic，release 回绕成过期），成为边界输入触发点（具体溢出点见 messaging 的 `set_typing_ephemeral_event`，待验证 schema/调用实现）。
- 建议：clamp 到规范建议区间（如 1..=60000ms），并拒绝超出范围的值。

#### 20. `/relations` 在 `dir=f` 且存在隐藏前缀时可能提前终止分页
- 模块：relations
- 等级：中危
- 证据：`synapse-services/src/relations_service.rs:480-511`
  ```rust
  let cut = self.messaging.history_cut(room_id, user_id).await?;
  let relations: Vec<_> =
      relations.into_iter().filter(|relation| cut.allows(Some(relation.stream_ordering))).collect();
  ...
  let next_batch = relations.last().filter(|_| relations.len() as i32 >= limit_val)
  ```
- 问题：先按 limit 取一页再裁剪，裁剪后 `len < limit` 就认为“没有更多”。`dir=f`（从旧到新）时第一页可能整页落在 join 边界之前被裁空。
- 影响：调用者拿到空 `chunk` 且无 `next_batch`，其后所有可见 relation 永远取不到（数据“可见但不可达”）。
- 建议：裁剪后若整页为空且底层仍有游标，应继续向后取（循环至出现可见项或到底），或把可见性条件下推到 SQL。

#### 21. 管理端事件举报列表 limit 未设上限
- 模块：moderation / event_report
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，BUS-21）——`limit` 统一走分页 clamp（附录 C）。
- 证据：`synapse-web/src/routes/event_report.rs:209` 与 `:225`
  ```rust
  let limit = query.limit.unwrap_or(100);
  ```
- 问题：管理 API 直接使用客户端 `limit`，无 clamp。
- 影响：管理员/被盗管理员 token 可请求超大 limit，一次拉全表造成内存与 DB 压力（管理面 DoS）。
- 建议：统一走 `clamp_page_limit`（如 1..=1000），并对分页游标做校验。

#### 22. 定时保留清理逐房间串行，失败只 warn 且不计入结果
- 模块：retention
- 等级：中危
- 证据：`synapse-services/src/retention_service.rs:410-423`
  ```rust
  for policy in policies {
      if policy.max_lifetime.is_some() {
          match self.run_cleanup(&policy.room_id).await {
              ...
              Err(e) => { warn!(error = %e, room_id = %policy.room_id, "Failed to run cleanup for room"); }
  ```
- 问题：所有房间串行清理，单房间失败只写日志，返回值仍是成功、`total_cleaned` 不含失败信息。
- 影响：房间多时清理任务超时/滞后，合规删除不达标的房间无人感知（无指标、无失败计数），数据保留超期。
- 建议：有界并发 + 失败计数/指标上报；对持续失败的房间告警并记录 cleanup log（表已存在但此处未写失败行）。

#### 23. 非成员读取公开房间消息依赖 `rooms.is_public` 目录投影，而非 join_rule/可见性
- 模块：messaging
- 等级：中危
- 证据：`synapse-services/src/room/messaging/messages.rs:636-644`
  ```rust
  let room = self.room_storage.get_room(room_id).await?;
  let is_public = room.as_ref().is_some_and(|r| r.is_public);
  if !is_public {
      return Err(ApiError::forbidden(...));
  }
  ```
- 问题：非成员访问用“是否在公开目录”判断，而非 `m.room.join_rules` / `m.room.history_visibility`。
- 影响：`join_rule=public` 但未加入目录的房间会被错误 403；目录里保留的 invite/knock 房间则返回 200（空页），行为与规范及 `world_readable` 语义不一致。
- 建议：非成员读取统一按 `history_visibility`（`world_readable` 放行，其余拒绝）+ `join_rule` 判定，复用 `history_cut`，不要依赖目录标志。

---

### 四、低危

#### 24. `annotation_exists` 忽略 key，且仅测试使用
- 模块：relations
- 等级：低危
- 证据：`synapse-services/src/relations_service.rs:614-621`
  ```rust
  pub async fn annotation_exists(&self, ..., sender: &str, _key: &str) -> Result<bool, ApiError> {
      self.storage.relation_exists(room_id, relates_to_event_id, "m.annotation", sender)
  ```
- 问题：参数 `_key` 被丢弃，判定只看 (room, target, type, sender)，语义上会误判“同一用户不同 emoji 的 reaction”。
- 影响：当前仅测试调用（死代码），一旦被生产路径复用会错误阻止用户添加第二种 reaction。
- 建议：删除该死代码，或下推 key 条件并在未来需要时再启用。

#### 25. `aliases.rs::get_public_rooms` 是与分页实现并行的旧实现（无分页、total=页大小）
- 模块：aliases / directory
- 等级：低危
- 证据：`synapse-services/src/room/state/aliases.rs:100-124`
  ```rust
  pub async fn get_public_rooms(&self, limit: i64) -> ApiResult<serde_json::Value> {
      ...
      "total_room_count_estimate": room_list.len() as i64
  ```
- 问题：生产路由已改用 `get_public_rooms_paginated`（`directory_reporting.rs:653`），此函数仅测试引用；它不支持 `since`，且把本页数量当总数。
- 影响：死代码/重复实现，容易被后来者误用导致目录不可分页、总数错误。
- 建议：删除，保留单一分页实现。

#### 26. 房间统计 `storage_size` 未实现，长期保留旧值
- 模块：room summary / stats
- 等级：低危
- 证据：`synapse-services/src/room/summary/stats.rs:32-37`
  ```rust
  // A.7：`storage_size` 尚未实现，保留既有值（而非每次重算都写入误导性的 0）。
  let storage_size = match self.storage.get_stats(room_id).await {
  ```
- 问题：统计中的存储占用字段无计算来源，始终沿用旧值/0。
- 影响：管理端房间统计长期失真，用户无法得知真实占用（幽灵字段）。
- 建议：实现按房间聚合 media/event 字节数，或在 API 层显式标注字段不可用并从响应中移除。

#### 27. `is_room_upgrade_allowed` 仅允许创建者，且生产未使用
- 模块：room upgrade
- 等级：低危
- 证据：`synapse-services/src/room/lifecycle/upgrade.rs:45-51`
  ```rust
  if !is_member { return Ok(false); }
  Ok(room.creator_user_id.as_deref() == Some(user_id))
  ```
  全仓仅测试引用（`room/lifecycle/tests.rs:237/253/268`）。
- 问题：判定用“创建者”而非“有权发送 m.room.tombstone 的 PL”，与真正升级入口（`ensure_room_state_write_access`）口径不一致。
- 影响：死代码，且语义错误；若被复用会让高 PL 管理员无法升级、创建者即便被降权仍可升级。
- 建议：删除，或在内部统一改为调用 auth/PL 校验。

#### 28. `com.hula.privacy` 状态事件绕过规范状态写入路径（UUID 形状 event_id）
- 模块：room routes
- 等级：低危（待验证）
- 证据：`synapse-web/src/routes/room.rs:262-280`
  ```rust
  let event_id: String = format!("${}:{}", uuid::Uuid::new_v4(), ctx.server_name);
  ...
  .create_event(synapse_services::event::CreateEventParams { event_id, ... }, None)
  ```
- 问题：直接构造非规范形状的 event_id 调 `create_event`，而非走 `send_state_event` 管道；v3+ 会被 graph writer 重算，但在 v1/v2 房间该 ID 形状不满足 `$<millis>$<opaque>:server`（仓库在 `messages.rs:79-85` 记录了该 CHECK 约束），且绕过规范状态端点的统一校验（大小、content 规整、审计）。
- 影响：旧版本房间可能写入失败（23514）或产生非规范 ID；新版本房间虽可用，但两条状态写路径行为不一致（待验证 v1/v2 是否仍允许）。
- 建议：改用统一的状态事件写入服务/端点（先生成合法占位 ID），保持单一写入路径。

#### 29. `send_message` 用“max ts + 1”改写 origin_server_ts
- 模块：messaging
- 等级：低危
- 证据：`synapse-services/src/room/messaging/messages.rs:73-74`
  ```rust
  let now = current_timestamp_millis();
  let now = next_event_ts(now, self.event_reader.get_max_origin_server_ts_for_room(room_id).await)?;
  ```
- 问题：为保单调性把事件时间抬到“房间最大 ts + 1”，并每条消息额外查一次 max。
- 影响：高频房间中事件时间会逐渐偏离真实时钟（可被用来推断/影响按时间排序与保留策略）；每条消息多一次 DB 往返。
- 建议：单调性交给 stream_ordering，origin_server_ts 保留真实时钟（仅在同毫秒内做极小偏移），并缓存 max ts。

#### 30. 超大文件与重复实现（维护性红线）
- 模块：可维护性（多模块）
- 等级：低危
- 证据（行数，复核快照 `9a8cfa4cf`）：`synapse-services/src/sync_service/filter.rs` 1371、`sync_service/response.rs` 1156、`synapse-web/src/routes/room_summary.rs` 922、`synapse-services/src/room/service.rs` 898、`sliding_sync_service/extensions.rs` 822、`room/lifecycle/create.rs` 800。
- 问题：均达到或超过仓库自定的 800 行拆分红线；`sync` 的房间响应构建、状态组装、过滤、扩展混在同一文件。
- 影响：理解与评审成本高、并发修改冲突多，容易在“同一逻辑的第二份实现”上继续分叉（如 public rooms 的两套实现）。
- 建议：按职责拆分（timeline/state/ephemeral/presence 各自的 builder），并把扩展按 extension 名拆文件。

---

### 五、复核补充风险（2026-12-05，不计入原 134 项统计）

- **R1（中危）presence 快照失败静默返回空集**：`sync_service/data_fetch.rs:274-279` 在快照读取失败时 `unwrap_or_default()`，本轮 presence 直接缺席且无错误/指标；客户端会把“读取失败”当成“所有人离线”。建议上抛错误或保留上一轮快照。
- **R2（中危）presence 目标查询失败后降级为“仅自己”并缓存 60s**：目标列表查询失败时退化为单用户集合并写入 60s 缓存，故障期间持续下发错误 presence；应短 TTL 或不缓存错误结果。
- **R3（中危）reconcile / GC 失败静默降级**：`sliding_sync_service/connections.rs:40-50` 成员房间读取失败返回空集，`sync.rs:163-175` GC 单连接失败仅 `continue`；一次 DB 抖动会被当成“无房间/无过期连接”，物化列表与真实成员关系漂移。
- **R4（低危）typing 写入仍是“读集合 → 改 → 整行写回”无锁**：`synapse-web/src/routes/typing.rs:66-75` 并发 typing 仍可能互相覆盖（BUS-08 只保证单条事件是完整集合，未做原子性）。建议存储层用 `INSERT ... ON CONFLICT` 或行锁合并。

### 六、附：核对过但不作为缺陷的点（避免误报）

- `/messages`、`/members`、`/notifications` 的 limit 已在路由层 clamp（`1..=1000` 等），未发现越界分页。
- `/search` 的 `filter.limit` 有 `MAX_SEARCH_LIMIT` 校验（`handlers/search/search.rs:139-143`），不构成无界查询。
- `/relations` 与 `/search` 均已接入 `history_cut`（`relations_service.rs:480`、`search_service.rs:834/933`）。
- `/sync` 的 timeline per-room limit 由 `timeline_limit_from_room_filter` 以 `default_limit` 封顶（`sync_service/filter.rs:70-76`），客户端不能放大单房间 timeline。
- `burn_after_read` 相关文件按要求未纳入本次审计。

（共 30 条：严重 2、高危 10、中危 11、低危 7）

# 第 4 章  媒体 / 推送 / E2EE / 联邦 / 第三方集成

## synapse-rust 媒体 / 推送 / E2EE / 联邦 / 第三方集成 安全审计问题清单

审计范围：`synapse-services/src/media/`、`synapse-web/src/routes/media/`、`synapse-services/src/push*`、`synapse-web/src/routes/push*`、`synapse-e2ee/`、`synapse-web/src/routes/e2ee/`、`key_backup.rs`、`synapse-federation/`、`synapse-web/src/{federation,routes/federation}/`、`thirdparty.rs`、`app_service.rs`、`external_service*.rs`、`msc4512_proxy.rs`、rendezvous、`synapse-alert-handler/`。
排除：burn_after_read / 阅后即焚及 admin 死信路由。
说明：所有行号来自实际读取的源码；无法通过静态阅读确认运行期行为的标注「待验证」。共 30 条。

---

### 问题清单

#### 1. WebPush 推送「加密」是假的，通知正文明文发出
- 模块：推送 / WebPush
- 等级：严重
- 证据：`synapse-services/src/push/providers/webpush.rs:102-109`
  ```rust
  fn encrypt_payload(&self, payload: &[u8], _subscription: &WebPushSubscription) -> EncryptedPayload {
      let mut content = Vec::new();
      content.extend_from_slice(payload);
  ```
  以及 `webpush.rs:155-162` 用 `Content-Encoding: aes128gcm` 发送上述明文，`server_public_key` 直接取 VAPID 公钥而非订阅端 `p256dh`。
- 问题：函数名/头部声明为 aes128gcm 加密，实际只做字节拷贝；没有 ECDH、HKDF、AES-GCM，也没有使用订阅的 p256dh/auth secret。
- 影响：所有 WebPush 通知（含房间名、消息 body、`data`）以明文提交给第三方推送服务/任意 endpoint，E2EE 的“服务端不可见内容”承诺被绕过；同时生成的载荷不符合 RFC8291，正规推送服务会拒收并报错。
- 建议：用 `p256dh`+`auth` 实现 RFC8291（或直接移除该 provider）；在单测中断言密文 ≠ 明文、解密可还原。

#### 2. WebPush endpoint 完全未校验，构成任意 URL SSRF / 数据外带
- 模块：推送 / WebPush
- 等级：严重
- 证据：`synapse-services/src/push/providers/webpush.rs:164-172`
  ```rust
  let response = self
      .client
      .post(&subscription.endpoint)
  ```
  client 来自 `webpush.rs:86` 的 `synapse_common::http_client::default_client()`（默认跟随最多 10 次重定向）；endpoint 来自用户在 `register_device` 中提交的 `push_token`（`synapse-services/src/push/service.rs:221-226` 只校验 push_type，不校验 token/endpoint），投递入口 `push/service.rs:410-411`。
- 问题：endpoint 无 scheme/主机/IP 白名单，未复用 `validate_push_gateway_url`，且跟随重定向。
- 影响：任意登录用户在 `/pushers`（或 `register_device`）登记 `{"endpoint":"http://169.254.169.254/latest/meta-data/"}` 后，只要有人给他发消息，homeserver 就会带着 VAPID JWT 与消息正文向内网/元数据服务发 POST；也可把消息内容外带到攻击者服务器。属于可外带数据的 SSRF，比纯探测更严重。
- 建议：对 endpoint 复用 `validate_push_gateway_url` + IP 钉扎 + 禁重定向；只允许 `https` 与已知推送域；注册时即校验。

#### 3. 联邦出站 `host:port` 分支不做 DNS/黑名单校验
- 模块：联邦出站
- 等级：高危
- 复核状态：**已修复**（`2e4c741f7`，MED-03）——出网入口 `send_signed_request_inner` 在构造请求前调用 `pinned_transport::pinned_client`，对最终 `host/port` 执行 `resolve_federation_destination` 的 DNS + 黑名单校验，并把验证过的 IP 钉扎进本次请求的 client（`synapse-federation/src/client.rs:783-786`、`client/pinned_transport.rs:17-26`）。`resolve_server` 的 `host:port` 分支本身仍只做格式校验，但已不再直接决定连接目标。
- 证据（修复前）：`synapse-federation/src/client.rs:666-674`
  ```rust
  let resolved = if server_name.starts_with('[') || server_name.rfind(':').is_some() {
      ...
      validate_federation_destination(&host, port)
      ...
      ResolvedServer { server_name: server_name.to_string(), host, port }
  ```
  `validate_federation_destination`（`client.rs:522-537`）只做格式/端口校验，其注释明示“纯同步的目标格式校验（不做 DNS）”；只有 `.well-known` 分支调用 `resolve_federation_destination`（`client.rs:544-547`）。
- 问题（基线）：`server_name = "attacker.example:8448"` 走 `host:port` 分支时，主机名从未解析、未比对 SSRF 黑名单；随后 `build_url` 直接用它拼 URL。
- 影响：攻击者只需让自己的 A 记录指向 `127.0.0.1` / `10.x` / `169.254.169.254`，即可让 homeserver 对任意内网主机发起带签名的联邦请求，形成 SSRF（端口限制在 443/8448）。
- 建议：保持“所有出网分支都经 DNS + 黑名单校验”的不变量；后续可把校验前移到 `resolve_server` 的 `host:port` 分支，使解析结果与连接目标在同一处产生。

#### 4. 联邦出站用未钉扎的共享 client 且跟随重定向（DNS rebinding / 302 绕过）
- 模块：联邦出站
- 等级：高危
- 复核状态：**已修复**（`2e4c741f7`，MED-04）——共享 `default_client()` 已替换为 `pinned_transport::pinned_client`，按本次解析到的 IP 钉扎并禁止重定向（`synapse-federation/src/client.rs:785-786`、`client/pinned_transport.rs:24`）。
- 证据（修复前）：`synapse-federation/src/client.rs:572`
  ```rust
  let http_client = http_client::default_client();
  ```
  `client.rs:786-787` 解析后仅取 `host/port`，`client.rs:797-805` 直接用 `http_client.get(&url)` 发送并手写 `Host` 头；该 client 未设置 redirect 策略（reqwest 默认跟随 10 次），也没有 `pinned_client_for_url`。
- 问题（基线）：校验时解析的 IP 与连接时 reqwest 再次解析的 IP 不是同一份结果（TOCTOU），可被 DNS rebinding 绕过；对端返回 `302 Location: http://169.254.169.254/...` 时也会被跟随。
- 影响：即使第 3 条修好，仍存在 DNS rebinding/重定向两条 SSRF 路径。需澄清：手写 `Host` 头只改变 HTTP Host，**不会**改变 TLS SNI（SNI 由 URL 主机名决定，见 `client.rs:797-799,805`），因此本条的实际风险是「校验 IP 与连接 IP 分离」+「跟随 302」，而非 TLS 与目标错配。
- 建议：继续保证所有联邦出站都经 `pinned_client`（IP 钉扎 + 禁重定向）；不要手写 `Host`；同一套逻辑与 `routes/federation/keys.rs` 的 notary 实现保持一致（`keys.rs:372-387` 已钉扎）。

#### 5. 房间密钥备份的导出/导入/删除 UIA 覆盖不完整（删除与更新版本仍无 UIA）
- 模块：E2EE / key backup
- 等级：高危
- 复核状态：**已修复**（`cf0d101e8`，MED-05）——`/room_keys/export`、`/room_keys/import`、`DELETE /room_keys/version/{v}` 均已接入 UIA；删除端点对转发 `auth` 的 SDK 走完整 UIA，对不传 auth 的旧客户端保留兼容提示路径，不破坏现有删除流程（附录 D / J）。
- 证据：`synapse-web/src/routes/key_backup.rs:735-758`
  ```rust
  async fn export_keys(
      State(ctx): State<E2eeRoomContext>,
      auth_user: AuthenticatedUser,
  ) -> Result<Json<Value>, ...> {
      let backup_keys = ctx.e2ee_backup_service.get_all_backup_keys(&auth_user.user_id).await?;
  ```
  同文件 `key_backup.rs:806`（import_keys）、`:216`（delete_backup_version）均只要求 `AuthenticatedUser`；全文件无任何 `uia`/`auth` 二次验证引用。
- 问题：Matrix 规范要求 `/room_keys/export`、`/room_keys/import`、删除备份版本需 UIA；此处仅凭访问令牌。
- 影响：一个被盗的 access token（或 XSS 窃取的 session）即可一次性导出用户全部 Megolm 房间密钥（转储即长期解密历史消息），也能删除/覆盖备份造成不可恢复的数据销毁。
- 建议：三个端点接入既有 UIA 门（参考 `routes/e2ee/devices.rs:265` 交叉签名上传的 UIA 用法），并加审计日志与速率限制。

#### 6. `/keys/upload/{device_id}` 不校验 token 设备，可覆盖同账号其它设备的密钥
- 模块：E2EE / 设备密钥
- 等级：高危
- 复核状态：**已修复**（`5876140c6`，E2EE-01）——路径 `device_id` 必须等于令牌设备，路由构造 `DeviceKeys` 时 `user_id` 强制取 `auth_user.user_id`，请求体中的 id 不再决定落库归属（附录 B）。
- 证据（基线 `ae6e31ce4`）：`synapse-web/src/routes/e2ee/keys.rs:75-78`
  ```rust
  let device_id: DeviceId = path_device_id
      .map(|MatrixPath(id)| id)
      .or(auth_user.device_id.as_ref().map(DeviceId::new_unchecked))
  ```
  `keys.rs:148` 把该 `device_id` 传给服务；服务 `synapse-e2ee/src/device_keys/service.rs:250-252` 使用请求体里的 `device_keys.user_id/device_id` 落库，`auth_device_id` 只用于 OTK 计数（`service.rs:318/435/541`）。复核快照中 `keys.rs:136-150` 已改为以 `auth_user.user_id` 构造 `DeviceKeys`，并在 `:148` 校验路径设备与令牌设备一致。
- 问题：路径中的 `device_id` 优先于令牌绑定设备，且服务层不校验二者一致。持有设备 A 令牌者可对同账号设备 B 上传新的 curve25519/ed25519 密钥。
- 影响：攻击者拿到低权限设备的访问令牌后，可“接管”账号下已验证/受信设备的密钥指纹，进而接收原本发给该设备的 to-device 房间密钥，解密 E2EE 会话；同时可让原设备密钥静默失效（客户端表现为密钥被替换）。
- 建议：`path_device_id` 必须与 `auth_user.device_id` 相等，否则 403；服务层以鉴权得到的 user/device 为准，忽略请求体中的 id（纵深防御）。

#### 7. 分片上传完成路径跳过内容扫描（MSC3806 绕过）
- 模块：媒体上传
- 等级：高危
- 复核状态：**已修复**（`2e4c741f7`，MED-07）——`chunked_upload_complete` 在落盘前先调用 `scan_completed_chunked_upload`，后者复用与普通上传相同的 `scan_when_enabled` fail-closed 路径（`synapse-web/src/routes/media/upload/chunked.rs:137-143`、`synapse-services/src/media/chunked_upload/scan.rs:23-33`）。
- 证据（修复前）：`synapse-web/src/routes/media/upload/chunked.rs:131-145`
  ```rust
  pub(crate) async fn chunked_upload_complete(...) {
      let response = ctx.media_domain_service.complete_chunked_upload(upload_id, &auth_user.user_id).await?;
  ```
  对比普通上传 `routes/media/upload.rs:185-199` 会调用 `scan_when_enabled(...)`；`synapse-services/src/media/chunked_upload.rs` 全文无 `scan`/`scanner`（grep 无匹配）。
- 问题（基线）：`POST /_matrix/media/v1/upload/chunk/complete` 直接把临时文件提交为媒体，未经过 ClamAV/Webhook 扫描，也未做 quarantine 判定。
- 影响（基线）：当运维开启内容扫描（MSC3806）以为可拦截恶意文件时，攻击者改用分片上传即可完全绕过，扫描能力形同虚设（fail-open 的旁路）。
- 建议：在 complete 时读取落盘文件并走同一 `scan_when_enabled` + hash 隔离判定，失败则 502 并清理分片。

#### 8. 联邦媒体下载/缩略图未做 quarantine 检查
- 模块：媒体 / 联邦
- 等级：中危
- 证据：`synapse-web/src/routes/federation/media.rs:35-45`
  ```rust
  let payload = ctx.media_domain_service.download_media_stream(&server_name, &media_id, None).await?;
  ```
  缩略图 `media.rs:49-72` 同理；而客户端下载路径 `routes/media/download.rs:482/509/531` 均先调用 `ctx.media_domain_service.ensure_media_not_quarantined(...)`。
- 问题：quarantine（人工/哈希隔离的恶意媒体）只在客户端下载链路生效，联邦下载入口没有判定。
- 影响：被隔离的恶意文件仍可被任意远端 homeserver 通过 `/_matrix/federation/v1/media/download/...` 拉取并在联盟内扩散，隔离策略可被绕过（且缩略图会重新解码恶意图片）。
- 建议：在 `download_media_stream`/`get_thumbnail` 内部统一做 quarantine 判定（服务层强制），任何入口不可绕过。

#### 9. `proxy_to_as` 通配路径直接字符串拼接，且全量转发请求/响应头
- 模块：AppService 集成
- 等级：中危
- 证据：`synapse-web/src/routes/app_service.rs:458`
  ```rust
  let target_url = format!("{}/_matrix/app/v1/{}", base_url.trim_end_matches('/'), path);
  ```
  `app_service.rs:468-471` 复制除 hop-by-hop 外的所有请求头（含 `Authorization`、`Cookie`）；`app_service.rs:486-499` 用 `response.text()` 读全量 body 并把上游响应头原样写回客户端。
- 问题：路径 `{*path}` 未做 `.`/`..` 段校验（同仓库 `msc4512_proxy.rs:276-278` 对 fed_proxy 做了该校验，说明规范已知），URL 解析会把 `../../../` 规范化，从而逃出 `/_matrix/app/v1` 前缀；同时响应头直接透传。
- 影响：持有 hs_token 的一方（或 hs_token 泄漏后）可借 HS 作为跳板访问 AS 上任意路径；AS 可通过 `Set-Cookie`/`Location` 在 HS 域上注入 Cookie 或做开放重定向。
- 建议：拒绝含 `.`/`..` 的 path、强制前缀匹配；只白名单透传必要的响应头（Content-Type），不转发 `Set-Cookie`/`Location`/CORS 头；不要把调用方 `Authorization` 再转给 AS（用独立 `Authorization: Bearer {hs_token}`）。

#### 10. MSC4512 代理把上游响应整体读入内存，无大小上限
- 模块：第三方集成 / 代理
- 等级：中危
- 证据：`synapse-web/src/routes/msc4512_proxy.rs:182`
  ```rust
  let response_body = match response.bytes().await {
  ```
  请求侧有 `body_limit`（`msc4512_proxy.rs:98-102`），响应侧无任何限制。
- 问题：上游 AS 返回超大响应时被一次性复制进内存，且同一 handler 还克隆全部响应头。
- 影响：恶意/被攻陷的 AS（或开放代理目标）可让 homeserver OOM；并发请求放大后可直接打挂进程。
- 建议：改用 `Body::from_stream(response.bytes_stream())` 流式转发，并设置最大响应字节数与总超时。

#### 11. 外部服务健康检查/事件下发使用可跟随重定向的 client，无 SSRF 校验
- 模块：第三方集成 / external_service
- 等级：中危
- 证据：`synapse-services/src/external_service_integration.rs:114-127` 用 `Client::builder().timeout(...)` 构建（未设 redirect 策略，reqwest 默认跟随）；`:401-403` 健康检查 `format!("{}/health", base_url)`；`:495-500` 事件下发 `post(base_url)` 无目标校验。
- 问题：`webhook_url` 由管理端配置，但之后完全信任；对 302 不设防，也不做私网/环回拦截。
- 影响：一个被攻陷或配置错误的 bridge 可将“健康检查/事件转发”变成对内网服务的带 Bearer(hs_token) 请求（`external_service_integration.rs:498`），形成 SSRF 与凭据外带。
- 建议：注册/更新时校验 URL（拒绝私网/IP 字面量、仅 https），请求使用 `pinned_client_for_url(..., true)` 禁重定向。

#### 12. 上传时信任客户端声明的 Content-Type（嗅探失败即采用）
- 模块：媒体上传
- 等级：中危
- 证据：`synapse-web/src/routes/media/upload.rs:146-154`
  ```rust
  let ct = infer::get(prefix).map_or(declared, |m| m.mime_type());
  ```
  声明值来自 `upload.rs:169-179`（query `content_type` → `Content-Type` 头），随后 `upload.rs:203` 原样落库。
- 问题：`infer` 对纯文本/HTML/SVG 等识别能力有限，识别失败时直接采信客户端声明；该值后续决定下载时的 `Content-Disposition`（`synapse-services/src/media/mod.rs:641-643`）。
- 影响：声明 `application/pdf`/`image/png` 可让任意字节以可内联展示的类型落库；结合浏览器对 PDF/图片解析器的历史漏洞，形成存储型攻击面，也绕过基于 content-type 的下游策略。
- 建议：只允许服务端嗅探结果（unrecognized → `application/octet-stream`）；如需保留声明值，必须与嗅探结果取交集白名单。

#### 13. 内容扫描默认关闭，开启前无任何 AV 兜底
- 模块：媒体上传
- 等级：中危
- 证据：`synapse-common/src/content_scanner/mod.rs:107-117`
  ```rust
  impl Default for ContentScannerConfig {
      fn default() -> Self {
          Self { enabled: false, scanner_type: ScannerType::ClamAv, ... }
  ```
- 问题：默认禁用；`ScannerType::Disabled` 也存在。仓库有完善的 fail-closed 扫描实现，但默认部署不启用。
- 影响：默认部署下用户上传的恶意附件会被原样存储并分发给所有客户端（含联邦），与“已提供 MSC3806”形成安全预期落差。
- 建议：至少在文档/启动日志中显式告警；对 `media` 相关生产配置做启动时校验（未启用扫描则 warn 并输出风险说明）。

#### 14. 缩略图解码只限制宽高，未限制总像素/内存
- 模块：媒体 / 缩略图
- 等级：中危
- 证据：`synapse-services/src/media_service.rs:471` 与 `:490-493`
  ```rust
  const MAX_IMAGE_DIMENSION: u32 = 8192;
  let mut limits = Limits::default();
  limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
  limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
  ```
- 问题：8192×8192 RGBA ≈ 256 MiB/张；`limits.max_alloc`/`max_image_pixels` 未收紧，且缩略图请求可并发、可对同一媒体反复请求（受缓存但有窗口）。
- 影响：攻击者上传/共享一张 8192² 的高压缩图片后，用少量并发请求即可让 homeserver 内存暴涨（图片解码炸弹的放大版）。
- 建议：设置 `max_image_pixels`（如 4096²）与 `max_alloc`；对同一媒体缩略图生成加单飞（single-flight）与并发上限。

#### 15. 推送网关 SSRF 校验漏掉 IPv4-mapped IPv6（注释与实现不符）
- 模块：推送 / gateway
- 等级：中危
- 证据：`synapse-services/src/push/gateway.rs:183-193`
  ```rust
  fn is_blocked_ipv6(ip: &Ipv6Addr) -> bool {
      ip.is_loopback()           // ::1
          || ip.is_unspecified() // ::
          // is_loopback() / is_unspecified() on Ipv6Addr already cover
          // IPv4-mapped forms (::ffff:127.0.0.1 / ::ffff:0.0.0.0) per stdlib.
  ```
- 问题：Rust std 的 `Ipv6Addr::is_loopback()` 只对 `::1` 为真，不覆盖 `::ffff:127.0.0.1`；也未像 `synapse-common/src/security.rs:249-252` 那样调用 `to_ipv4_mapped()`。注释所述“已被覆盖”不成立。复核另发现 `is_blocked_ipv4`（同文件 `:174-181`）漏掉 `100.64.0.0/10`（含 `100.100.100.200` 等云元数据地址）、`198.18.0.0/15`（基准测试网段）与 `0.0.0.0/8` 的非零段。
- 影响：攻击者控制 DNS 的 AAAA 记录为 `::ffff:169.254.169.254`/`::ffff:10.x`，或 A 记录落在上述保留段，解析结果通过 `is_blocked_ip` 检查后被钉扎并连接，绕过云元数据防护（第 1 步只拒绝 IP 字面量，不拦 DNS 解析出的地址）。
- 建议：删除这段本地实现，复用 `synapse_common::security::is_ip_in_blacklist` + `ssrf_blacklist()`；补充 `::ffff:`、`100.64/10`、`198.18/15`、`0.0.0.1` 用例单测。

#### 16. MSC4388：已认证会话绕过并发上限，可无界占用内存
- 模块：Rendezvous（MSC4388）
- 等级：中危
- 证据：`synapse-services/src/msc4388_rendezvous.rs:131-135`
  ```rust
  if !authenticated
      && self.sessions.values().filter(|session| !session.authenticated).count() >= MAX_UNAUTHENTICATED_SESSIONS
  {
  ```
- 问题：上限只约束匿名会话；任何登录用户（或被盗令牌）可无限创建 4 KiB 会话，2 分钟 TTL 内不清理即持续占用；每次 create 还做 O(n) 全量扫描。
- 影响：单账号即可让同步锁（`Mutex`）保护的 store 膨胀至 OOM，进而阻塞所有 rendezvous 请求（登录二维码通道）。
- 建议：对已认证会话同时设置总量上限（如 10k）与按用户配额；用计数器替代每次 O(n) 统计。

#### 17. MSC4108：匿名建会话无数量上限、过期行无清理调用者
- 模块：Rendezvous（MSC4108）
- 等级：中危
- 证据：`synapse-web/src/routes/msc4108_rendezvous.rs:54-73`（`create_session` 无鉴权，仅限 4 KiB）；`synapse-storage/src/rendezvous.rs:261`
  ```rust
  let expires_at = now + params.expires_in_ms.unwrap_or(5 * 60 * 1000);
  ```
  同文件 `:376` 有 `DELETE FROM rendezvous_session WHERE expires_at < $1`，但全仓库未找到定时调用者（待验证是否有外部 cron）。
- 问题：匿名者可无限 POST 创建 DB 行；`expires_at` 到期后读取时被过滤，但行本身可能长期保留；`Get/Put` 只需 128 位 session_id（设计如此），无速率限制。
- 影响：数据库表无界增长（每行含 4 KiB `transport_data`/`content`），可造成存储耗尽与查询变慢，属于匿名 DoS。
- 建议：加匿名创建速率限制与全局上限；把 `cleanup_expired` 挂到后台任务（参考 `src/server/mod.rs` 的周期任务）；对 `expires_in_ms` 做上限收敛（旧 JSON 接口同问题）。

#### 18. 备份版本创建不要求 `auth_data`，也不校验算法（创建路径已修，更新/删除仍无 UIA）
- 模块：E2EE / key backup
- 等级：中危
- 复核状态：**已修复**（`2e4c741f7`，MED-18）——创建时强制 `auth_data.public_key` 非空、算法白名单；`PUT/DELETE version` 仍无 UIA（见第 5 条残余，附录 C/D）。
- 证据（基线 `ae6e31ce4`）：`synapse-web/src/routes/key_backup.rs:129-136`
  ```rust
  let algorithm = body.get("algorithm").and_then(|v| v.as_str()).unwrap_or("m.megolm_backup.v1.curve25519-aes-sha2");
  let auth_data = body.get("auth_data").cloned();
  if let Some(ref data) = auth_data {
      if data.get("public_key").is_none() { ... }
  ```
  复核时确认，服务层 `synapse-e2ee/src/backup/service.rs:71-74` 是**无条件**要求 `public_key` 非空，而非原文所述“仅在有值时校验”；基线的问题在于路由层允许缺失 `auth_data`，并把兜底默认算法直接透传。
- 问题（基线）：`auth_data` 缺失时直接创建空 `auth_data` 的备份版本；`algorithm` 任意字符串都接受。
- 影响：可创建无公钥、算法任意的备份版本，客户端无法验证备份来源与完整性；导入/恢复路径会把这些版本当作合法目标，削弱备份的端到端可信性。
- 建议：`auth_data.public_key` 必填且算法白名单（仅 `m.megolm_backup.v1.curve25519-aes-sha2`）；创建/删除/更新 auth_data 统一要求 UIA。

#### 19. `upload_session` 对备份密钥对象不做 schema/大小校验
- 模块：E2EE / key backup
- 等级：中危
- 证据：`synapse-e2ee/src/backup/service.rs:238-267`
  ```rust
  pub async fn upload_session(&self, user_id: &str, version: &str, room_id: &str, session_id: &str,
                              key_backup_data: serde_json::Value) -> Result<(), ApiError> {
      ...
      backup_data: key_backup_data,
  ```
- 问题：`key_backup_data` 原样入库，未校验 `session_data` 必须为字符串、字段类型、单条大小与总条数；`room_id`/`session_id` 也未校验格式。
- 影响：可写入超大 JSON/异常结构，造成存储膨胀、导出接口把畸形对象再次分发给所有其他设备；客户端恢复时可能崩溃或拒绝整份备份。
- 建议：按规范定义强类型结构并校验 `session_data` 为非空字符串、`room_id`/`session_id` 长度上限，加每版本 key 数上限。

#### 20. 交叉签名 upload_signatures 只存不验签
- 模块：E2EE / 交叉签名
- 等级：中危
- 证据：`synapse-e2ee/src/device_keys/service.rs:744-758`
  ```rust
  for (signing_key_id, signature) in key_sigs {
      if let Err(e) = self.storage.store_signature(target_user_id, target_key_id,
          signing_user_id, signing_key_id, signature.as_str().unwrap_or("")).await
  ```
- 问题：仅校验 `signing_user_id == auth user`（`:720`），不验证该签名是否真由对应 ed25519/交叉签名私钥产生；存储失败也只 `tracing::error!` 后继续返回 200（`:757`）。
- 影响：服务端会保存伪造签名；任何信任服务端“已验证设备”结论的路径（如 `get_verified_devices_batch`）可能把伪造/无效签名当成有效交叉签名，破坏设备验证状态机的可信性（客户端若二次验签可缓解，待验证 `get_verified_devices_batch` 是否验签）。
- 建议：入库前用 `verify_signed_json` 对每条签名做真实验签；失败写入 `failures` 并返回；禁止静默吞错。

#### 21. alert-handler webhook 无认证且把完整告警原文写入日志
- 模块：告警集成 / synapse-alert-handler
- 等级：中危
- 证据：`synapse-alert-handler/src/main.rs:50-57`（`/api/v1/alerts*`、`/webhook` 全部无鉴权 handler）与 `:83-89`
  ```rust
  tracing::info!(severity, status = %status_text(payload.get("status")), count,
      payload = %payload, "alert received");
  ```
- 问题：任何能访问该端口的人都能注入任意告警并触发向 `forward_url` 的转发；完整 payload（可能含实例地址、主机名、告警注解、URL 中的凭据）以 info 级别落日志。
- 影响：告警被污染/轰炸下游（可诱导运维误操作）；日志成为敏感信息泄漏面。
- 建议：加共享密钥（`X-Alertmanager-Token`/HMAC）校验；日志只记录 severity/count/alertname，不打印原始 payload；限制 body 大小。

#### 22. Rendezvous 会话密钥使用非常量时间比较
- 模块：Rendezvous
- 等级：中危
- 证据：`synapse-services/src/rendezvous_service.rs:115-121`
  ```rust
  if let Some(session_key) = presented_key {
      if session.key.as_deref() == Some(session_key) {
  ```
- 问题：session key 是纯 bearer 凭据，却用 `==` 比较（短路径提前返回），可通过时序侧信道逐字节猜测。
- 影响：结合无速率限制的 `GET /rendezvous/{id}`，理论上可从网络时序恢复密钥并劫持 QR 登录会话（实际可利用性受网络抖动影响，但属明确缺陷；密钥为 32 字节 base64，攻击成本高，待验证）。
- 建议：改用 `synapse_common::crypto::secure_compare`；加请求速率限制与失败计数。

#### 23. 旧版 rendezvous 会话 TTL/内容长度由客户端决定，无上限
- 模块：Rendezvous（legacy JSON 接口）
- 等级：中危
- 证据：`synapse-web/src/routes/rendezvous.rs:74-77` 直接透传 `expires_in_ms` 与任意 `transport_data`；`synapse-storage/src/rendezvous.rs:261` 直接 `now + params.expires_in_ms`（无 clamp）。
- 问题：`expires_in_ms` 可设极大值/负值，`transport_data` 为任意 JSON 无大小限制；`create_session` 不要求鉴权。
- 影响：匿名创建永不过期的会话记录并写入任意大 JSON，形成持久化存储膨胀；负值则产生立即过期的死行。
- 建议：TTL 收敛到 [30s, 10min]；`transport_data` 限制 4 KiB 并限定对象类型；匿名创建加速率限制。

#### 24. FCM 错误响应体进入错误消息并落日志
- 模块：推送 / FCM
- 等级：低危
- 证据：`synapse-services/src/push/providers/fcm.rs:145-160`
  ```rust
  message: format!("FCM returned status {status}: {body}"),
  ...
  message: format!("Failed to parse FCM response: {e} - Body: {body}"),
  ```
  上层 `fcm.rs:213` 以 `error!(%e, ...)` 记录。
- 问题：FCM 错误体可能回显 `to`（设备 token）或项目信息；日志级别为 error、默认采集。
- 影响：设备推送 token 等标识落入集中日志，扩大泄漏面（token 本身不是长期凭据，但可用于向该设备发推送）。
- 建议：错误消息只保留 status 与固定错误码，body 仅记录长度/摘要哈希。

#### 25. `KeyAtRest::generate_and_persist` 生成的 `v1:` 密文文件无法被 `load_plaintext` 读取
- 模块：E2EE / 静态加密
- 等级：低危
- 证据：`synapse-e2ee/src/crypto/key_at_rest.rs:146-163` 用派生密钥加密后写 `v1:` 前缀内容；而生产加载路径 `synapse-services/src/wiring/e2ee.rs:147` 调用 `load_plaintext`，其 `key_at_rest.rs:112-122` 要求文件内容为**明文 base64**；`KeyAtRest::load`（`:95-108`）却用全零密钥 `Self::new([0u8; 32])` 解密，同样无法解开自身产物。
- 问题：生成工具与加载器格式互不兼容，三条路径（generate/load/load_plaintext）不一致；`load` 使用全零密钥属于错误的加密用法。
- 影响：**仅限测试/工具链**——`generate_and_persist` 只在 `key_at_rest.rs:288,294` 的单测中调用，生产装配走 `load_plaintext`（`wiring/e2ee.rs:147`）；因此不会直接导致生产启动失败。但若运维据此函数生成密钥文件，仍会 fail-closed；若有人误用 `load` 则不具备任何保护（当前 `load` 无生产调用者）。
- 建议：统一为“生成即写明文 base64（0600）”或“生成即写 v1 密文并由同一加载器解密”；删除零密钥 `load` 或改为正确密钥派生；若保留测试用途，加 `#[cfg(test)]` 或明确文档标注。

#### 26. 入站联邦事务先处理 EDU，后校验 PDU 数量上限
- 模块：联邦入站
- 等级：低危
- 证据：`synapse-web/src/routes/federation/transaction.rs:77-96`（`process_edus` 在 `:97` 的 `max_pdus` 检查之前执行）
  ```rust
  let edus_array_ref = if process_inbound_edus { edus } else { None };
  if let Some(edus) = edus_array_ref { let stats = process_edus(...) }
  ...
  let max_pdus = ctx.config.federation.inbound_max_pdus_per_txn.max(1);
  ```
- 问题：PDU 数量超限的事务仍会先消耗 EDU 处理预算（含 presence 反查、permit 获取），超限响应只影响 PDU。
- 影响：攻击者可在超限事务里塞入大量 EDU 做 CPU/DB 放大，绕过 PDU 闸门的成本控制（EDU 另有上限，故为低危）。
- 建议：先执行 PDU 数量校验再处理 EDU；把事务级总预算前置。

#### 27. 联邦媒体响应头缺少 nosniff/CSP/Content-Disposition
- 模块：媒体 / 联邦
- 等级：低危
- 证据：`synapse-web/src/routes/federation/media.rs:79-81`
  ```rust
  fn federation_media_response_headers(content_type: String, content_length: usize) -> [(String, String); 2] {
      [("Content-Type".to_string(), content_type), ("Content-Length".to_string(), content_length.to_string())]
  ```
  对比客户端路径 `synapse-services/src/media/mod.rs:657-665` 设置了 `nosniff`、CSP、CORP。
- 问题：联邦分发使用落库的 content_type（可源自上传者声明，见第 12 条），且不带 `X-Content-Type-Options: nosniff` 与安全 CSP。
- 影响：远端客户端/浏览器若直接渲染该响应，可能触发 MIME 混淆型 XSS/内容嗅探。
- 建议：复用 `build_media_response_headers`，至少补 `nosniff` + `Content-Disposition: attachment`（SVG/HTML 场景）。

#### 28. `/thirdparty/protocols` 向任意登录用户暴露全部桥接协议与配置
- 模块：第三方集成
- 等级：低危
- 证据：`synapse-web/src/routes/thirdparty.rs:41-51`
  ```rust
  async fn get_protocols(State(ctx): State<RoomContext>, _auth_user: AuthenticatedUser) -> Result<Json<serde_json::Value>, ApiError> {
      let services = ctx.app_service_manager.get_all_active().await ...;
      Ok(Json(...::aggregate_protocols(&services)))
  ```
- 问题：`aggregate_protocols` 汇总所有活跃 AS 的 protocol 元数据（含实例/字段定义，可能含内部 URL、bridge 类型与配置项），任何注册用户可读取。
- 影响：信息泄漏，便于攻击者绘制部署拓扑（哪些 bridge、哪些服务在跑），为后续针对性攻击做侦察。
- 建议：`protocols` 仅返回公开字段白名单，剔除实例/内部 URL/凭据类配置；必要时限制为管理员或共享房间用户。

#### 29. AppService token 以明文等值比较
- 模块：AppService
- 等级：低危
- 证据：`synapse-services/src/application_service/mod.rs:241-245`
  ```rust
  pub async fn validate_token(&self, as_token: &str) -> Result<ApplicationService, ApiError> {
      self.get_by_token(as_token).await?.ok_or_else(|| ApiError::unknown_token("Invalid application service token"))
  ```
- 问题：`get_by_token` 走 SQL 等值匹配（`mod.rs:177-180`），未使用常量时间比较；数据库侧比较也不保证恒定时间。
- 影响：理论上可通过时序差异枚举 as_token（熵较高，实际风险低，但违反凭据比较基线）。
- 建议：加载候选后使用 `secure_compare`；或至少对 token 做哈希后比较并加失败速率限制。

#### 30. 联邦 notary 的 `skip_ssrf_check` 为默认关闭的逃生开关，启用时无启动告警
- 模块：联邦 / notary
- 等级：低危
- 证据：`synapse-web/src/routes/federation/keys.rs:386`
  ```
  is independently controlled by `skip_ssrf_check` (both default false).
  ```
  以及 `keys.rs:372-387` 使用 `check_url_and_resolve` + `pinned_client_for_url`。
- 问题：提供 `skip_ssrf_check` 逃生开关（`#[serde(default)]` 即默认 false，文档注明仅供本地 mock）。生产误开时不再做私网/环回拦截，且**启动期无任何告警**。
- **2026-12-05 复核**：开关本身是有意设计的运维逃生阀（已与 `allow_http_key_fetch` 解耦，见 `synapse-common/src/config/federation.rs:78-89`），不计为 SSRF 缺陷；保留的差距仅是「开启时无高优先级安全告警」。
- 影响：配置漂移会把已修好的 SSRF 防护整体关掉，且该开关在配置审查中容易被忽略。
- 建议：删除该开关或改为显式 `allow_private_notary_targets` 并强制启动告警；至少在启用时打印高优先级安全告警。

---

### 复核补充风险（2026-12-05，不计入原 134 项统计）

- **R1（高危）`PUT /room_keys/version/{v}` 无 UIA，且允许替换 `auth_data.public_key`**：`synapse-web/src/routes/key_backup.rs:228-240` 的更新端点只要求 `AuthenticatedUser`；`synapse-e2ee/src/backup/service.rs:112-140` 的 `validate_auth_data_update` 只校验结构，不要求新 `public_key` 与旧值一致。被盗令牌可把备份公钥换成攻击者密钥，后续客户端上传的新房间密钥将被加密到攻击者可控公钥（并可用于阻断恢复）。建议：更新/删除版本统一接入 UIA，并禁止 `public_key` 变更（变更必须新建版本）。

### 附：本次已核实为“不是问题”的高风险点（避免误报）
- 媒体下载路径穿越：`synapse-services/src/media_service.rs:103-112` 的 `validate_media_id` 只允许 `[A-Za-z0-9_\-+=]`，`get_media_file_path`（`:286-292`）在 join 前强制校验，`%2F` 解码后会被拦截。
- URL 预览 SSRF：`synapse-services/src/url_preview.rs` 使用 `check_url_and_resolve` + `pinned_client_for_url` + 禁重定向，逐跳校验，IPv4-mapped IPv6 在 `synapse-common/src/security.rs:249-252` 已处理。
- 联邦入站签名/重放/时间戳：`synapse-web/src/middleware/federation_auth.rs:141-277` 有 origin 校验、destination 校验、签名缓存与时间窗。
- 联邦出站重试/队列：`synapse-federation/src/event_broadcaster.rs:88` 有 `MAX_PENDING_QUEUE_ENTRIES = 10_000`，退避表固定，不存在无界增长。
- 普通媒体上传：有 `max_upload_size` 流式限额（`routes/media/upload.rs:93-124`）、扫描 fail-closed、quarantine 强制（客户端下载链路）。
- 设备密钥上传验签：`synapse-e2ee/src/device_keys/service.rs:259-278` 强制自签名验签，缺失即拒绝（D4 修复已落地）。

# 第 5 章  基础设施 / 配置 / 可观测性 / 依赖 / 容器

## 5.1 问题清单

### 【高危】I1. Redis 连接失败时静默降级为本地缓存，多实例一致性与限流失效且无启动失败

- 模块：infrastructure / cache
- 等级：高危
- 复核状态：**已修复**（`deb8bfe38`，INF-01）——`synapse-cache/src/manager.rs:102-108` 已改为 `tracing::error!` 并返回 `Err(e)`，`with_redis` 不再静默降级（附录 D）。
- 证据（基线 `ae6e31ce4`）：`synapse-cache/src/manager.rs:102-116`
  ```rust
  Err(e) => {
      tracing::warn!("Failed to connect to Redis: {}, using local cache only", e);
      Ok(Self { local: LocalCache::new(cache_config), redis: None, use_redis: false, ... })
  }
  ```
  调用链：`src/server/mod.rs:210-211` 的 `build_service_container` 不区分“Redis 未配置”与“Redis 配置了但连接失败”。
- 问题：配置了 Redis 的生产部署，只要启动瞬间 Redis 不可达，本实例会永久以“本地缓存 + 进程内限流 + 无跨实例失效广播”运行，仅打一条 warn；没有健康状态降级、没有启动失败、没有重连恢复路径。
- 影响：多实例部署下各实例缓存互相不可见（最长 300s TTL），限流阈值被放大 N 倍，登出/权限/房间状态变更可能在其他实例上长时间不生效；运维从“启动成功”看不出架构已退化。
- 建议：区分 `redis.enabled=false`（允许本地模式）与“已启用但连接失败”（fail-fast 或标记 degraded 并周期性重连）；将缓存后端的实际模式暴露为 health/metric，并在多实例（`worker.enabled` / `instance_map` 非空）时禁止静默降级。

### 【低危】I2. 指标注册表以 name 为键：同名 gauge 会被覆盖（当前生产仅 Redis 一个熔断器，属潜伏项）

- 模块：infrastructure / observability
- 等级：低危
- 复核状态：**已修复**（`cf0d101e8`，INF-02）——新增 `metric_key(name, labels)`（含 label 序列），同名不同 label 不再互相覆盖；旧调用回退按 name 取，保持兼容。
- 证据：`synapse-common/src/metrics.rs:465-469`
  ```rust
  pub fn register_counter_with_labels(&self, name: String, labels: HashMap<String, String>) -> Counter {
      let counter = Counter::with_labels(name.clone(), labels);
      let mut counters = self.counters.lock();
      counters.insert(name, counter.clone());   // key 只有 name，labels 不参与
  ```
  调用方：`synapse-cache/src/circuit_breaker.rs:235-243` 用 `name` label 区分多个熔断器。
- 问题：注册表以指标名为唯一键；同名指标第二次注册会覆盖第一次。多个熔断器（不同 `name` label）注册同名 `circuit_breaker_state` 时，registry 只保留最后一个，先前熔断器的状态不再被导出。`circuit_breaker.rs:237-239` 的注释已经承认这一限制。
- 影响：一旦新增第二个熔断器，监控面板只能看到“最后一个 attach 的熔断器”，其他熔断器长期静默；当前单熔断器场景下无实际影响。
- 建议：注册表改为以 `(name, sorted labels)` 为键；或直接接入 `prometheus`/`opentelemetry` 的官方 registry。在修复前，至少让每个熔断器使用包含实例名的独立指标名。

### 【中危】I3. CSRF 密钥未显式配置时按进程随机生成，多实例/重启后 token 全部失效

- 模块：infrastructure / config / security
- 等级：中危
- 复核状态：**已修复**（`cf0d101e8`，INF-03）——`csrf_secret` 改为 `Option<String>`：release 未配置启动即失败；debug 随机生成并 `warn!`。
- 证据：`synapse-common/src/config/security.rs:249-253`
  ```rust
  fn default_csrf_secret() -> String {
      let mut bytes = [0u8; 32];
      rand::rng().fill_bytes(&mut bytes);
      base64::engine::general_purpose::STANDARD.encode(bytes)
  }
  ```
  使用点：`synapse-web/src/middleware/csrf.rs:100` 每次请求用 `ctx.config.security.csrf_secret` 构造 `CsrfTokenManager`。
- 问题：token 签名依赖该密钥。未显式配置时，每个进程、每次重启都会生成不同密钥。
- 影响：多实例负载均衡下，A 实例签发的 CSRF token 到 B 实例必然 403（浏览器登录/管理页面随机失败）；重启后所有在途表单失效。单实例可用，但部署一扩就坏。
- 建议：多实例/生产模式下要求显式配置 `security.csrf_secret`（与 `security.secret` 同等启动校验）；或由 `security.secret` 派生（HKDF）以避免新增运维必填项。

### 【低危】I4. 缓存删除墓碑集合无上限，Redis 长期故障时内存持续增长

- 模块：infrastructure / cache
- 等级：低危
- 证据：`synapse-cache/src/manager.rs:50`（`tombstones: Arc<RwLock<HashSet<String>>>`）、`:536`（删除失败时 `tombstones.insert(key)`）；仅在后续成功 `set`/`delete` 时移除（`:442-445`、`:525`、`:559`）。
- 问题：墓碑没有 TTL，唯一摘除条件是同一 key 的 L2 写/删成功。若 Redis 长期不可用且流量持续，所有失败删除的 key 都会累积。
- 影响：长尾内存增长；key 数量大的实例可能达到数百万条。属于慢速泄漏，不立即致命。
- 建议：为墓碑增加容量上限（LRU）或按时间淘汰，并暴露 tombstone 数量指标。

### 【低危】I5. 启动 warmup 对大表执行 `COUNT(*) FROM users`

- 模块：infrastructure / startup
- 等级：低危
- 证据：`src/server/mod.rs:1191-1199`
  ```rust
  async fn warmup(&self) -> ... {
      sqlx::query_scalar!(r#"SELECT 1 AS "health_check!""#).fetch_one(&**pool).await?;
      let _ = sqlx::query_scalar!(r#"SELECT COUNT(*)::BIGINT AS "count!" FROM users"#).fetch_one(&**pool).await?;
  ```
- 问题：warmup 的目的只是探测连接，却对 `users` 做全表计数；PG 必须扫描全表/全索引。
- 影响：用户量大的实例每次启动多一次重查询；并发滚动重启时叠加 IO。
- 建议：改为 `SELECT 1` 或读取 `pg_class.reltuples` 估算；计数需求交给指标采集。

### 【低危】I6. 开发 compose 使用 `:latest` 镜像 tag

- 模块：infrastructure / docker
- 等级：低危
- 证据：`docker/docker-compose.yml:36` `image: ${SYNAPSE_IMAGE:-synapse-rust}:${SYNAPSE_IMAGE_TAG:-latest}`。
- 问题：默认 `latest` 使本地/CI 拉取不可复现；生产 compose（`docker/deploy/docker-compose.yml:220`）使用 `:local`，但共享变量时可能误用。
- 影响：环境间镜像不一致，排障时无法确定实际版本。
- 建议：默认改为 git SHA 或产品版本号；`latest` 仅作为显式覆盖。

### 【低危】I7. `sha2` 同时存在 0.10 与 0.11 两个主版本

- 模块：infrastructure / dependencies
- 等级：低危
- 证据：`Cargo.lock:4239-4251` 同时包含 `sha2 0.10.9` 与 `sha2 0.11.0`。
- 问题：两个不兼容主版本并存，增加编译体积与审计面。
- 影响：构建时间与二进制体积轻微增加；未来安全公告需要同时跟踪两条线。
- 建议：统一到 0.11（或按传递依赖约束统一到 0.10），在 `deny.toml` 的 `skip` 中登记并设定复审日期。

### 【低危】I8. `chrono` 处于 unmaintained 公告，例外复审日期临近

- 模块：infrastructure / dependencies
- 等级：低危
- 证据：`deny.toml:49-52`
  ```toml
  # chrono 全版本被标记 unmaintained（RUSTSEC-2026-0543），无安全升级路径；
  # Review-by 2026-12-31.
  "RUSTSEC-2026-0543",
  ```
- 问题：该例外在 2026-12-31 到期，当前无替代迁移计划。
- 影响：到期后 CI 供应链门禁会红；长期使用无维护库存在未修复漏洞风险。
- 建议：评估 `time` crate 或 chrono 的维护分支；至少把复审动作排入 12 月迭代，并记录迁移阻塞点。

### 【低危】I9. Worker 负载统计大部分字段恒为 `None`（按设计，当前调度只依赖队列深度）

- 模块：infrastructure / worker / observability
- 等级：低危
- 复核状态：**基线误报（按设计）**——`src/worker/heartbeat.rs:43-49` 明确注释这些字段暂不采集、避免引入 `sysinfo` 依赖；心跳协议保留字段是为了向前兼容。
- 证据：`src/worker/heartbeat.rs:43-49`
  ```rust
  WorkerLoadStatsUpdate {
      cpu_usage: None,
      memory_usage: None,
      active_connections: None,
      requests_per_second: None,
      average_latency_ms: None,
      queue_depth: queue_length...,
  }
  ```
- 问题（基线表述）：CPU/内存/连接数/延迟均无采集来源，只有队列深度可用。
- 影响：负载均衡与容量判断只能依赖队列深度；worker 过载无法从心跳侧发现。该限制是有意取舍，不计为缺陷。
- 建议：如未来需要按负载调度，再引入轻量采集；在此之前，调度器不要把缺失字段当作 0 参与打分。

### 【低危】I10. 配置环境变量命名存在双下划线与单下划线两套规则

- 模块：infrastructure / config
- 等级：低危
- 证据：`synapse-common/src/config/loader.rs:21` 使用 `Environment::with_prefix("SYNAPSE").separator("__")`；而运行时开关使用单下划线，如 `src/server/database.rs:116-121` 的 `SYNAPSE_ENABLE_RUNTIME_DB_INIT`、`SYNAPSE_SKIP_DB_INIT`。
- 问题：同一前缀下两套命名约定；嵌套配置必须用双下划线（`SYNAPSE__REDIS__HOST`、`SYNAPSE__SECURITY__SECRET`），运行时开关用单下划线（`SYNAPSE_SKIP_DB_INIT`）。运维把嵌套项误写成 `SYNAPSE_REDIS__HOST` 或 `SYNAPSE_SECURITY_SECRET` 时会静默无效。`loader.rs:367-382,390` 的测试专门锁定“单下划线不生效”。
- 影响：配置看似设置成功但未生效，属于难以发现的部署错误。
- 建议：在文档与启动日志中显式打印“已生效的覆盖项”；或统一为单一约定（运行时开关也走 `SYNAPSE__RUNTIME__...`）。至少对未识别的 `SYNAPSE_*` 变量打印一次 warn。

### 【低危】I11. 全局 panic hook 在 `RUST_BACKTRACE` 开启时向 stderr 打印完整 backtrace

- 模块：infrastructure / observability
- 等级：低危
- 证据：`src/main.rs:14-29`
  ```rust
  std::panic::set_hook(Box::new(|panic_info| {
      ...
      eprintln!("PANIC at {location}: {message}");
      eprintln!("Backtrace: {:?}", std::backtrace::Backtrace::capture());
  }));
  ```
- 问题：`Backtrace::capture()` 的输出受 `RUST_BACKTRACE` 门控——未设置时仅返回 `BacktraceStatus::Disabled` 的占位文本；设置 `RUST_BACKTRACE=1` / `full` 后才向 stderr 输出完整调用栈。该路径绕过 tracing 的日志级别与脱敏，且 `panic_info.payload()` 被原样打印，可能包含用户输入或服务器内部路径。
- 影响：一旦生产实例为排障打开 `RUST_BACKTRACE`，日志会持续输出噪声调用栈，并与结构化日志/脱敏策略不一致，存在信息泄露面。
- 建议：默认不输出 backtrace（仅保留 `location` + panic 摘要）；需要时通过独立开关（如 `SYNAPSE_PANIC_BACKTRACE=1`）显式开启，并对 panic payload 做长度截断与换行转义。

## 5.2 已核对但不构成缺陷的点

- 连接池 `acquire_timeout` 默认 60s、`test_before_acquire(false)` 已列入第 2 章第 27 条，不在此重复计数。
- `SYNAPSE_SKIP_SCHEMA_CHECK` 的哨兵值设计为“显式长句 + fail-closed”，属于有意的应急逃生口，不作为缺陷。
- Prometheus 未配置凭据时默认 401、`public=true` 时启动告警，行为正确。
- Docker 运行时使用非 root UID 1000、HEALTHCHECK、基础镜像 digest pin，符合基线。
- `deny.toml` 的 advisory 例外均有复审日期与理由，且与 `.cargo/audit.toml` 分工明确。

## 5.3 复核补充风险（2026-12-05，不计入原 134 项统计）

- **R1（低危）`/metrics` Bearer token 使用非恒定时间比较**：`src/server/prometheus.rs:55-63` 的 `allows()` 以 `presented == expected` 直接比较 token 字符串。比较时长虽随首个不匹配字符位置变化，但该端点为内网监控路径、token 长且请求抖动大，远程时序攻击可行性低，故列为低危潜伏项。建议改用 `synapse_common::crypto::constant_time_eq`（工作区已随 WEB-25 新增）统一常量时间比较。
  - **已修复（`a1d60f6dd`）**：`allows()` 改用 `constant_time_eq`，并补充「同长度错误 token」回归断言；`prometheus_auth` 3 条单测通过。

# 第 6 章  修复路线图

## 6.1 优先修复路线图

> **状态说明（2026-12-05 终态）**：本节是中期复核（`9a8cfa4cf`）时的排期快照。截至终态 `cf0d101e8`，下方 P1/P2/P3 所列剩余项**均已闭环**或转入附录 J.3 的「需设计」7 项；P0 仅剩 3-S1 的分页游标作为残余风险（附录 J.6）。本节保留为历史排期与回归范围参考，最终口径以附录 J 与逐条跟踪清单为准。

### P0 — 阻断发布（建议 1 周内）

| 条目 | 修复要点 | 验收判据 |
| :--- | :--- | :--- |
| 3-S1 `/sync` 初始同步截断无游标 | 首屏房间数上限已落地；补初始同步分页/摘要游标，确保被截断房间可被客户端取回 | 万房间账号首屏响应受控，且全部房间最终可见 |
| 4-H5 备份删除/更新版本无 UIA | `DELETE /room_keys/version/{v}` 已接入 UIA（`cf0d101e8`，含「按 SDK 是否转发 `auth`」双路径兼容）；导出/导入与 `/keys/upload` 已在复核期修复，补回归测试 | 无 UIA 的删除返回 401；跨设备上传密钥返回 403 |

> 已在复核期闭环的原 P0：1-S1、4-S1、4-S2、2-S1、1-H1–H4（`5876140c6`/`2e4c741f7`/`deb8bfe38`）、3-S2（`c62e31fae`）、4-H3/4-H4（`2e4c741f7`，MED-03/04：出网前 DNS + 黑名单校验、IP 钉扎、禁重定向）。这些条目仅保留回归测试，不再计入排期。

> 本路线图以基线 `ae6e31ce4` 为底稿、按复核后的**剩余风险**排序；复核期间已修复的条目以「（已修复）」标注，仅保留为回归测试范围，不再计入排期工作量。

### P1 — 高危收敛（建议 2 周内）

- 认证域：以共享 `PasswordAuthGuard` 统一 `/login`、CAS、内置 OIDC、UIA 密码阶段的“锁定 + 校验 + 计数 + MFA”（1-H5 已由 `deb8bfe38` 修复，保留跨入口回归测试防退化）。
- 业务域（剩余）：成员投影与 `m.room.member` 事件同事务，覆盖 moderation 的 ban/kick（3-H3）、状态记录写入按房间串行化（3-H6）、房间升级事务化与别名迁移（3-H10）、管理员删房改为封存 + 踢出（3-H11）。
- 业务域（已修复，回归范围）：Sliding Sync 水位线错误传播（3-H4）、reconcile/GC 节流（3-H5）、`get_aggregations` 分页与可见性裁剪（3-H7）、typing 集合语义（3-H8）、举报 score 服务端计算（3-H9）、Sliding Sync E2EE 扩展增量计算（3-H12）。
- 存储域（剩余）：成员加载统一分页（2-H6）、追加表补保留期（2-H8）、schema 健康检查补约束校验（2-H9）、baseline 外键 `NOT VALID` + `VALIDATE`（2-H10）。
- 存储域（已修复，回归范围）：推送队列重复认领（2-H1）、推送重试达上限后置 `failed` 并校验 `rows_affected`（2-H2）、`delete_room` 分批/独立事务（2-H3）、异常数据清理事务化（2-H4）、管理端房间列表改走 `room_summaries.joined_member_count`（2-H5）、线程分页改复合 keyset（2-H7）。
- 媒体/联邦（剩余）：交叉签名验签（4-M20）、MSC4512 响应流式转发（4-M10）、`proxy_to_as` 路径与响应头收紧（4-M9）。
- 媒体/联邦（已修复，回归范围）：分片上传完成接入扫描（4-H7，`2e4c741f7`）。
- 媒体/联邦（已完整闭环）：key backup `auth_data` 必填与算法白名单（4-M18）创建路径已修；删除/导出/导入已接入 UIA（MED-05，`cf0d101e8`）；`PUT /room_keys/version/{v}` 仅替换 `auth_data`、不销毁密钥，保持登录态校验（如后续要求更高保证可复用同一 UIA 门控）。

### P2 — 中危治理（建议 1 个月内）

1. **认证用例收敛**：把“密码校验 + 失败计数 + 锁定 + MFA”做成单一用例，所有入口复用（覆盖 1-M10、1-M12；1-M12 的大小写/空白变体已修复（`9a8cfa4cf`），注册仅允许小写 localpart，跨形式 identifier 无法成为独立账号；1-H5 已修复）。
2. **CSRF 硬化**：CSRF 改为“有 cookie 就必须校验”；补 `frame-ancestors 'none'` 与 `X-Frame-Options`（1-M5；1-M4 已降级为低危，移至 P3）。
3. **SSO 对齐**：SAML 对既有本地账号增加绑定判定；SLO 验签；OIDC redirect_uri 精确匹配 scheme/host/port/path；内置 OIDC 默认拒绝未知 client/redirect（1-M1、1-M2、1-M6、1-M7）。
4. **权限边界**：把“目标为管理员”的守卫下沉为 handler 强制前置；路由注册期声明超管专属，而不是解析 URL（1-M9）。
5. **事务一致性专项**：特性开关 + 审计、黑名单 + 审计、beacon 写入 + 过期、房间摘要 upsert、pinned 原子更新（3-M13、3-M16、2-M19、2-M20、2-M24）。
6. **无界放大专项**：成员/聚合/状态查询/订阅统一 clamp 与游标；DAG 递归加深度上限（2-M29、2-M32；3-H7 已修复，4-M10 见 P1）。
7. **保留期与分区专项**：为 `events`、`room_memberships` 设计声明式分区；为 `beacon_locations`、`rendezvous_session` 增加后台清理任务（2-M21、4-M17、4-M23；追加表清理见 2-H8）。

### P3 — 低危与加固（季度排期）

- 移除死代码与重复实现（3-L24、3-L25、3-L27、1-L8）。
- CORS 模式自动锚定（1-M4，已由中危下调为低危）。
- 常量时间比较统一（4-L29、5-R1；1-L7 已修复 `9a8cfa4cf`）。
- 超大文件拆分（3-L30，>800 行）。
- 信息泄露收敛：错误信息、captcha target、`/thirdparty/protocols`、FCM 错误体、alert-handler payload（4-L24、4-L28；1-L6、1-L9 已修复 `9a8cfa4cf`）。
- 依赖与供应链：`sha2` 版本统一、`chrono` 替换评估、`:latest` tag 清理（5-I7、5-I8、5-I6）。
- 可观测性：指标注册表按 `(name, labels)` 索引（5-I2，已降级为低危）；worker 负载字段补齐（5-I9，按设计，可选）。

## 6.2 横向工程建议（一次性投入，长期收益）

1. **统一认证入口**：新增 `PasswordAuthGuard`（锁定、校验、计数、MFA），禁止任何路由绕过它直接调用 `verify_user_credentials`；用 Clippy/自定义守卫禁止直接调用。
2. **统一 URL 出站校验**：所有用户或远端可控 URL（推送 endpoint、联邦、notary、webhook、URL 预览）必须经过同一 `validate_outbound_url` + IP 钉扎 + 禁重定向；禁止新建裸 `reqwest::Client`。
3. **统一分页/上限**：storage 层对 `limit` 做 `clamp`，查询强制 keyset（`(ts, id)` 复合游标），禁止 `OFFSET` 深分页与无排序 `LIMIT`。
4. **统一事务模板**：涉及“状态变更 + 审计 + 投影”的操作必须同事务；为 storage 提供 `with_tx` 组合器，减少手工 `begin/commit`。
5. **统一保留期框架**：新增表必须声明保留策略（TTL/分区/清理任务），并在 schema 健康检查中校验“append-only 表必须有清理注册”。
6. **门禁自证**：本次发现的多处“配置存在但无消费点”（registration captcha、registration token、`is_processed` 索引）说明需要“配置/索引/字段是否有消费者”的静态检查，避免长期死配置。

# 第 7 章  审计方法与局限

## 7.1 方法

- 五个域并行逐文件读码：Web/认证、存储/迁移、核心业务、媒体/E2EE/联邦、基础设施/配置/依赖。
- 每条问题均给出真实 `相对路径:行号` 与关键代码片段；对严重/高危条目做了抽样二次复核（UIA 邮箱阶段、推送队列锁、WebPush 加密、设备密钥路径、房间成员投影、线程分页）。
- 对“看起来像问题但已正确实现”的点单列清单，避免误报（见各章末尾）。

## 7.2 未验证清单（需要动态/端到端证据）

> **终态处置（2026-12-05）**：4-M22（STO-22）、3-L28（BUS-28）、4-L20（MED-20）、4-M17（MED-17）已随后续提交闭环；1-M1、1-M3 属附录 J.3 的「需设计」；4-L25 的生成/加载格式不兼容已由 MED-25 统一，`KeyAtRest::load` 的全零密钥分支未检索到外部调用者，按「保留观察、无调用即不可达」处置。本表保留原始验证方法，供后续回归参考。

| 条目 | 待验证内容 | 建议验证方式 |
| :--- | :--- | :--- |
| 1-M3 SAML XSW/C14N | 正则解析 + 自实现规范化是否可被经典 XSW 样本绕过 | 用真实 IdP 响应 + 3 类 XSW 样本做回归；优先替换为成熟 XML 安全库 |
| 1-M1 `allow_existing_users` | 该开关语义是否为有意对齐上游 Synapse | 查上游文档 + 端到端“非映射用户断言登录”测试 |
| 4-M22 beacon 按 `beacon_info_id` 查询未带 room_id | 当前 web 层是否接线该接口 | 全局检索调用方；接入时必须校验房间成员资格 |
| 3-L28 `com.hula.privacy` 状态事件 | v1/v2 房间是否仍允许该 event_id 形状 | 在 v1/v2 房间执行写入并检查 CHECK 约束 |
| 4-L25 `KeyAtRest::load` 全零密钥 | 是否有外部工具调用 | 全局检索与部署脚本核查；建议直接删除 |
| 4-L20 交叉签名“只存不验签” | `get_verified_devices_batch` 是否在客户端侧二次验签 | 端到端设备验证测试 |
| 4-M17 MSC4108 过期行清理 | 是否存在外部 cron 调用 `cleanup_expired` | 检索部署脚本；无则必须挂后台任务 |

## 7.3 覆盖边界

- 已排除：`burn_after_read` 全部源码与迁移段、admin 死信路由、媒体清理/sweep 专项逻辑。
- 未执行：运行时压测、模糊测试、真实 IdP/推送网关联调、数据库执行计划实测。性能结论基于查询形态与索引定义推断，建议对第 2 章的高危性能项补 `EXPLAIN (ANALYZE, BUFFERS)` 证据。
- 未覆盖：前端/移动端、部署编排的完整安全评审（仅抽检 Dockerfile 与 compose）、历史迁移文件的逐版本回放。

## 7.4 建议的验收命令

```bash
# 后端（在 synapse-rust 目录）
cargo fmt --all --check
SQLX_OFFLINE=true cargo clippy --workspace --all-targets --features test-utils --all-features --locked -- -D warnings
cargo nextest run --workspace --all-features --locked -- --test-threads=4

# 前端文档门禁（在 Tjg 目录）
pnpm check:doc-paths
pnpm check:doc-coverage
```

> 说明：第 1–7 章为 2026-12-04 的只读审计快照，各条「复核状态」标注截至快照 `9a8cfa4cf` 的闭环情况。审计后已按用户要求分批整改，修复记录见文末「附录 A：P0 修复记录」「附录 B：第二批修复记录（P0/P1）」「附录 C：第三批修复记录（P1/P2，2026-12-05）」「附录 D：第四批修复记录（P1，2026-12-05）」「附录 E：第五批修复记录（P1，2026-12-05）」「附录 F：第六批修复记录（P1，2026-12-05）」「附录 G：第七批修复记录（P1，2026-12-05）」「附录 H：第八批修复记录（P0/P1，2026-12-05）」「附录 I：第九批修复记录（鉴权与信息披露低危收口，2026-12-05）」。附录 A–I 合计记录 50 项修复（A+B 8、C 16、D 5、E 3、F 3、G 2、H 9、I 4，含部分闭环；I 中的 WEB-19 为误报不计入），未修复项以正文「复核状态」为准。

# 附录 A：P0 修复记录（2026-12-04）

本次修复仅覆盖报告「最需要立即处理的 12 项」中的前 3 项严重问题；当时工作区为未提交状态，随后由提交 `5876140c6` 落地（见附录 B）。

## 1. UIA `m.login.email.identity` 无证明绕过

- 变更：从全部 UIA flow 构造器中移除 `m.login.email.identity` 与 `m.login.msisdn`；`require_uia` 不再接受这两类 stage；删除只做“存在任意已验证邮箱”判断的 `verify_email_identity_stage` / `verify_msisdn_stage`；`build_uia_response` 不再宣告 3PID `params`。
- 理由：threepid 存储没有“用 sid + client_secret 查已验会话”的接口，任何“只检查账号有已验证邮箱”的实现都无法证明请求者控制该邮箱。移除后，敏感 UIA 只接受可真正验证的 `m.login.password`（以及适用的 `m.login.token`）。
- 未受影响：`POST /account/password` 的邮箱重置分支仍保留，并继续使用 `email_verification_service` 的已消费验证令牌 + `client_secret` 校验。
- 代码：`synapse-services/src/uia_service.rs`、`synapse-services/src/account_identity_service.rs`、`synapse-web/src/routes/account_compat.rs`。

## 2. WebPush“假加密”

- 变更：实现 RFC 8291（`aes128gcm`）：P-256 ECDH、HKDF-SHA256（`WebPush: info` / CEK / nonce）、AES-128-GCM、RFC 8188 单记录分帧（`salt || rs || idlen || as_public || ciphertext`）。
- 移除：直接把明文拷贝进 body、把 VAPID 公钥当作 `server_public_key` 的旧实现。
- 密钥校验：`p256dh` 必须是 65 字节未压缩 P-256 点，`auth` 必须是 16 字节；非法订阅直接失败。
- 代码：`synapse-services/src/push/providers/webpush.rs`。
- 测试：新增 RFC 8291 往返解密测试，并断言请求 body 中不出现明文子串。

## 3. WebPush endpoint SSRF

- 变更：注册时（`register_device`）与投递时（`parse_subscription` / `send_to_endpoint`）都复用 push gateway 校验；投递前解析一次并钉扎 IP，客户端禁止跟随重定向；只允许 https、拒绝 IP 字面量与 localhost。
- 代码：`synapse-services/src/push/service.rs`、`push/providers/webpush.rs`、`push/providers/mod.rs`。
- 测试：新增 `http://169.254.169.254/...`、`http://`、`https://127.0.0.1`、`https://localhost` 拒绝用例。

## 验证

| 命令 | 结果 |
| :--- | :--- |
| `cargo fmt --all` + `./scripts/check_fmt_ratchet.sh` | `fmt debt: current=0 baseline=0` |
| `cargo check -p synapse-services -p synapse-web --all-features` | 通过 |
| `cargo clippy -p synapse-services -p synapse-web --all-targets --all-features -- -D warnings` | 通过 |
| `cargo clippy -p synapse-rust --all-targets --all-features -- -D warnings` | 通过 |
| `cargo test -p synapse-services --lib uia` | 15 passed |
| `cargo test -p synapse-services --lib webpush` | 9 passed |
| `cargo test --test unit security_critical` | 26 passed |
| `cargo test --test integration uia_service_tests` | 43 passed |

> 已修复 8 项（P0 4 / P1 4）。当时剩余 2 个严重问题（`/sync` 初始同步上限、presence 扇出）后由 `c62e31fae`（BUS-01/02，见附录 H）闭环；其余高危/中低危项按第 6 章路线图继续推进。逐项状态见 [整改跟踪清单](./2026-12-04-synapse-rust-remediation-tracker.md)。

# 附录 B：第二批修复记录（P0/P1）

> 提交：`5876140c6`（安全修复与测试拆分）、`fc51fb834`（重复率/文件体量基线收紧）。逐项状态与提交记录见 [整改跟踪清单](./2026-12-04-synapse-rust-remediation-tracker.md)。

## 4. 推送队列重复认领

- 变更：`get_pending_notifications` 改为在事务中执行 `SELECT ... FOR UPDATE SKIP LOCKED`，随后把认出行的 `next_attempt_at` 推到 300s 后作为租约；worker 崩溃后租约到期自动可重认领。
- 保留原 SELECT 文本以兼容 `.sqlx` offline cache。
- 验证：`push_notification::db_tests` 8 passed，新增「租约期内不可重复认领」与「租约到期可重认领」断言。

## 5. 推送重试耗尽静默 no-op

- 变更：重试 UPDATE 的 `rows_affected == 0` 时，把仍为 `pending` 的行置为 `failed`，避免毒消息无限重投。
- 验证：新增「attempts == max_attempts 时转 failed」用例，8 passed。

## 6. 刷新令牌复用检测跨用户撤销

- 变更：改用 `delete_user_device_tokens(user_id, device_id)`；删除无 `user_id` 过滤的 `delete_device_tokens` 公共 API，消除越权调用面。
- 验证：`token_storage_tests` 通过。

## 7. `/keys/upload/{device_id}` 设备越权

- 变更：路径中的 `device_id` 必须等于 access token 绑定设备，否则返回 403。
- 验证：编译通过；HTTP 层 403 用例待补。

## 8. Sliding Sync 水位线静默回落 0

- 变更：`get_max_stream_ordering()` 失败时返回 500，不再 `unwrap_or(0)` 导致整段 timeline 重复下发。
- 验证：编译通过；错误注入用例待补。

# 附录 C：第三批修复记录（P1/P2，2026-12-05）

> 提交：`2e4c741f7`（16 项）。逐项状态、修复说明与验证结果见 [整改跟踪清单](./2026-12-04-synapse-rust-remediation-tracker.md)。

## 认证入口一致性

- **WEB-02 / WEB-03**：新增 `synapse-web/src/utils/password_login.rs`，`/login` 与 CAS 表单共用「锁定 → 密码 → 管理员 MFA → 建会话」单一用例。MFA 不再早于密码执行，失败计入锁定计数；CAS 表单新增可选 `mfa_code`。
  - 验证：`cargo test -p synapse-web password_login`、`cas_login` 通过。
- **WEB-05**：注册 UIA 广播/校验改为 `m.login.dummy` + `m.login.registration_token`（开启 captcha 时为 `m.login.registration_captcha`）；token 经 `validate_token` 校验、建号成功后 `use_token` 消费；captcha 必须通过并在建号后作废；移除无校验的 `m.login.password` 阶段。注册端点改用窄上下文 `RegisterContext` 以获取 captcha/token 服务。
  - 验证：`cargo test -p synapse-web registration_uia` 通过。
  - 残余：尚无 `registration_requires_token` 配置项，token 阶段为「可用且严格校验」，未全局强制；如需邀请制可在后续补配置项（需同步更新多处 `ServerConfig` 字面量与文档度量）。
- **WEB-12 / WEB-13 / WEB-14 / WEB-16**：OIDC `redirect_uri` 改比完整 origin；内置 OIDC 空白名单改为同源校验（拆出 `builtin_oidc_provider/redirect.rs`）；captcha 发送回传 IP/UA 恢复 IP 级限流；管理员 MFA 密钥缺失时 fail-closed。
  - 验证：`cargo check`/`cargo clippy` 通过。

## 联邦出站

- **MED-03 / MED-04**：出网前对最终 host/port 再做 DNS + 黑名单校验，并把验证过的 IP 钉扎进本次请求的 client、禁用重定向（`synapse-federation/src/client/pinned_transport.rs`）。
  - 验证：`cargo test -p synapse-federation client::` 通过。
  - 残余：`resolve_server` 的 `host:port` 分支仍只做格式校验；实际连接目标由 pinned client 在发送前重新解析并校验，校验口径已统一，但校验点尚未前移到 `resolve_server`。

## 媒体与密钥备份

- **MED-07**：分片上传完成前对组装内容执行与普通上传相同的 fail-closed 扫描（`synapse-services/src/media/chunked_upload/scan.rs`），失败则不落盘。
  - 验证：`cargo test -p synapse-services media::chunked_upload::scan` 通过。
- **MED-18**：密钥备份创建强制算法白名单与 `auth_data.public_key` 非空。
  - 验证：`cargo check` 通过。

## 存储与边界限幅

- **STO-12 / STO-17 / STO-29**：用户房间列表补稳定 `ORDER BY`；presence 订阅双向查询统一上限并告警（拆出 `presence/subscriptions.rs`）；`get_room_events` 的 limit 在存储层 `clamp(1, 1000)`。
- **BUS-19 / BUS-21**：typing timeout `clamp` 到 `[1s, 60s]`；管理端举报列表 limit 默认 100、`clamp(1, 1000)`。
  - 验证：`cargo check --workspace` 通过；`.sqlx` 缓存已按 `sqlx_prepare.sh` 重生成并同步文档计数（1446）。
  - 守门：`scripts/quality/preflight.sh` 通过（`check_doc_metrics.py`、`check_plan_numbers_fresh.sh`、`check_file_size_ratchet.py` 均 OK）。

# 附录 D：第四批修复记录（P1，2026-12-05）

> 提交：`deb8bfe38`（4 项闭环 + 1 项部分闭环）。逐项状态、修复说明与验证结果见 [整改跟踪清单](./2026-12-04-synapse-rust-remediation-tracker.md)。

## 认证与在线爆破面

- **WEB-06**：内置 OIDC 登录此前是第二个「校验本地口令」的公开入口，完全绕过登录锁定。现在与 `/login` 共用 `check_login_lockout` / `record_login_failure` / `clear_login_failures`，客户端 IP 统一取 `effective_client_ip`（可信代理 + 转发头优先级）。
  - UIA 密码阶段（持 access token 换账号口令）新增 `PasswordLockoutPolicy`：按账号固定窗口计数，达到 `security.login_failure_lockout_threshold` 后在 `login_lockout_duration_seconds` 内直接 429，不再触碰密码哈希；成功即清零。装配点在 `synapse-services/src/wiring/extensions.rs`。
  - 口径差异：UIA 在服务层执行、拿不到客户端 IP，因此以「单账号尝试上限」替代 `(ip, username)` 桶；攻击者无法通过更换出口放大单个账号的在线猜测次数。内置 OIDC 用户来自独立配置，不是 Matrix 账号，故不涉及管理员 MFA。
  - 验证：`cargo test -p synapse-services --all-features --lib uia_`（17 passed，含新增锁定用例）。

## 同步与内容治理

- **BUS-08**：`m.typing` 的 content 语义是「当前完整集合」，旧实现每人各写一行、content 只含自己，/sync 下发多条后客户端只剩最后一个 PUT 者。写入侧改为合并当前集合、只保留一行完整内容（并清理其他用户遗留的单元素行）；停止输入时以剩余集合重写，确实无人输入才删除。`/sync` 聚合侧对多行 `m.typing` 取并集并只下发一条，兼容历史数据。
  - 验证：`cargo test -p synapse-services --all-features --lib aggregate_ephemeral`（11 passed，含新增并集用例）。
- **BUS-09**：事件举报此前直接采信客户端 `score`（并做 `i64 as i32` 截断），举报人可下调分值绕过自动处置或上调陷害他人。现在固定服务端分值 `-100`，客户端原值仅写审计日志；`report_event` 补 `take_rc_reports_token`，与 report_room / report_user 同口径限流。
  - 验证：`cargo test -p synapse-web --all-features --lib directory_reporting`（10 passed）。

## E2EE 与基础设施

- **MED-05（部分）**：`GET /room_keys/export[/{version}]` 与 `POST /room_keys/import[/{version}]` 现在强制 UIA（GET 用 `auth` 查询参数 JSON，POST 用 body `auth`），未认证返回 401 + flows；避免被窃取的 access token 一次性导出全部 Megolm 密钥。
  - 残余：`DELETE /room_keys/version/{version}` 仍未加 UIA。matrix-js-sdk 的 `KeyBackupManager.deleteBackupVersion` 不转发 auth dict，直接强制会让 Tjg 现有删除流程失效，需 SDK/前端同步支持后再闭环。
  - 验证：`cargo test -p synapse-web --all-features --lib key_backup`（6 passed）。
- **INF-01**：`redis.enabled=true` 时启动期 `PING` 失败改为 fail-fast（错误信息含 `host:port` 与「改用 enabled=false」指引）；`CacheManager::with_redis` 初始化失败不再静默退回本地模式，改为向上抛错。多实例部署不再出现「启动成功但缓存不共享、限流按实例放大」的静默退化。
  - 验证：`cargo test -p synapse-cache --all-features`（97 passed）；`cargo clippy -p synapse-cache --all-features -- -D warnings`。

## 本批守门

- `cargo check --workspace --all-features`、`cargo clippy -p synapse-services -p synapse-web -p synapse-cache --all-features -- -D warnings` 均通过。
- 契约面：`docs/synapse-rust/ROUTE_HANDLERS.json` 与 `scripts/contract/query_unknown_decisions.txt` 已随新增 `UiaQuery` 同步。
- 守门：`bash scripts/quality/preflight.sh` 通过（含 `check_file_size_ratchet.py --staged`、`check_doc_metrics.py`、`gen_route_handlers.py --check`、`gates.py fast`）。
- 棘轮说明：本批安全改动使 6 个既有超 600 行文件增长（`uia_service.rs`、`key_backup.rs`、`directory_reporting.rs`、`data_fetch.rs`、`sync_service/tests.rs`、`routes/context.rs`），按「显式评审才可上调」的约定同步了 `scripts/ci/file_size_baseline`；重复率基线按上一批已进入 HEAD 的 4.80（clones=1337）重设，本批未新增克隆。
- 并行会话：提交期间工作区存在另一个会话的存储层未提交改动；本批仅暂存自身路径，未包含对方的 `.sqlx` 与 `synapse-storage` 变更。

# 附录 E：第五批修复记录（P1，2026-12-05）

后端提交 `7d4092d8e`（`fix(service): 修复成员写入原子性、聚合无界与 presence 全量加载`）。本批闭环 3 项 P1，均补了可复现的回归测试。

## 成员写入（BUS-03）

- `join_room` / `leave_room` / `leave_and_forget` 原先「先提交成员投影，再写 `m.room.member`」：事件写失败时 `room_memberships` 已落库，留下无状态事件支撑的幽灵成员（且 summary 已刷新）。
- 现在成员投影、成员计数、`room_summary_members` 与状态事件同处一个事务：事件 `create_event(params, tx.as_mut())` 成功后才 `commit`，随后统一 `on_event_committed` 触发提交后装饰。任一步失败整体回滚。无连接池的 mock 场景按原语义逐条自动提交。
- 测试：新增 `actions_db_tests.rs`（拆出以守住 600 行红线），在隔离 Postgres schema 上注入 `CHECK (false)` 阻断 events 写入，断言「join 后无成员行」「leave 后成员仍为 join」。

## 关系聚合（BUS-07）

- `get_aggregations` 原先把该事件的全部 annotation 聚合一次性取回，既无 key 上限，也不看 `m.room.history_visibility`。现在：
  - 先按 `history_cut(room_id, user_id).unread_floor_ts()` 求计数下界（与未读数同一计数面口径），SQL 过滤 `origin_server_ts`；
  - distinct annotation key 增加 `LIMIT 1000`，路由分页上限与之对齐；
  - 路由把已认证用户传入服务，存储 trait / 实现 / mock 同步加参。
- 测试：`aggregate_annotations` 新增可见性下界与 key 上限用例；relations 服务单测 14 passed、集成测试 35 passed。

## Sliding Sync presence（BUS-12）

- presence 扩展此前先 `get_members_batch` 拉取响应中**全部房间的全部 join 成员**，再查状态；大账号单次同步即可把成员表整体载入内存。
- 新增 `PresenceStorage::get_presence_snapshots_for_room_members(room_ids, limit)`：成员-状态 JOIN、`DISTINCT ON` 去重与 `LIMIT` 全部下推 SQL，单请求最多 500 个不同用户（`MAX_PRESENCE_TARGETS`）；调用者自身快照始终补入。presence 为尽力而为扩展，超限截断是可接受取舍。
- 测试：隔离库用例覆盖 JOIN、`limit` 截断；`sliding_sync` 相关 74 个测试通过。

## 本批守门

- `cargo check --workspace --all-features`、`cargo clippy -p synapse-storage -p synapse-services -p synapse-web --all-features -- -D warnings` 通过。
- `bash scripts/quality/preflight.sh` 通过；`.sqlx` 由 `scripts/ci/sqlx_prepare.sh` 全量重生成（1446 → 1447，净 +1，BUS-12 新查询；BUS-07 为同条改写）。重复率基线收紧至 4.76（clones=1323），文档度量与 `file_size_baseline` 同步更新（4 个既有超限文件显式上调，新增测试拆出独立文件）。
- 并行会话：工作区仍存在另一会话的存储层未提交改动（`background_update`、`beacon`、`membership`、`module`、`thread` 等）；本批只暂存自身路径，未包含对方改动。

# 附录 F：第六批修复记录（P1，2026-12-05）

后端提交 `f1d431461`（`fix(service): 限制房间清理批次并改用摘要计数`）。本批闭环 3 项存储类 P1，均补了可复现的隔离库回归测试（新增 `room/remediation_db_tests.rs`，避免继续膨胀既有 `db_tests.rs`）。

## 删除房间的长事务（STO-03）

- `delete_room` 原先在**一个事务**里循环删除整房事件（百万级房间会执行上千次批量 DELETE），事务长时间持锁、产生巨量 WAL，并阻塞 autovacuum；同时注释仍写「FK 为 NO ACTION」，而 baseline 早已是 `ON DELETE CASCADE`。
- 现在每 1000 条事件一个独立事务并立即提交，房间行最后在单独事务中删除。任一批失败只影响该批，操作可重入：房间行尚在，重试会继续删剩余事件。注释与 baseline 对齐。
- 测试：插入 3 条事件后删除，断言计数为 3、事件与房间均消失；再次删除返回 0（幂等）。

## 异常数据清理的非原子与无界删除（STO-04）

- `cleanup_abnormal_data` 原先「先删事件（池上自动提交）、再删房间」两步不在同一事务：第二步失败会让房间仍在但事件已永久丢失；`empty_room_ids` 也无上限。
- 现在空房间集合每次最多 100 个（`ORDER BY created_ts LIMIT`），事件按 1000 条分批删除后删房间，全部在同一事务内完成，失败整体回滚。
- 测试：构造一个超龄空房间（含 1 条事件）与一个超龄但有 join 成员的房间，断言仅前者被清理、其事件同步删除，后者保留。

## 管理端房间列表的全量聚合（STO-05）

- `get_all_rooms_with_members` 原先 `LEFT JOIN room_memberships ... COUNT(rm.user_id)` + `GROUP BY`，`LIMIT` 在聚合之后才生效，每翻一页都要扫描全部房间 × 全部 join 成员。
- 现在直接读取 `room_summaries.joined_member_count`（由成员触发器与回填维护），去掉 JOIN 与 `GROUP BY`，分页可正常下推。
- 测试：写入 2 条真实 join 成员，再把 summary 计数写成 5，断言列表返回 5 而不是 `COUNT(*)` 的 2。

## 本批守门

- `cargo check --workspace --all-features`；`cargo clippy -p synapse-storage --all-features -- -D warnings`；`rustfmt --check` 通过。
- `cargo test -p synapse-storage --all-features --lib remediation_db_tests`：3 passed。
- `.sqlx` 由 `scripts/ci/sqlx_prepare.sh` 重生成，净条目数仍为 1447（STO-04 的两条查询为同条改写，STO-05 用 `QueryBuilder` 无静态缓存）。
- `file_size_baseline`：`room/admin.rs` 因事务化清理增长，显式上调 1068 → 1098；`room/mod.rs` 仍在基线内（1562 < 1583）。
- 并行会话：工作区仍有另一会话的未提交改动（`beacon`、`membership`、`module`、`thread`、`background_update` 等）；本批只暂存自身路径，未包含对方改动。

# 附录 G：第七批修复记录（P1，2026-12-05）

后端提交 `938d5d977`（`fix(service): 补全 schema 约束健康检查并消除迁移重放全表锁`）。本批闭环 2 项存储类 P1（STO-09、STO-10），补了真 baseline 往返与四类反向自证。

## schema 健康检查覆盖极窄（STO-09）

- 原 `run_schema_health_check` 只校验表、列、索引与字段命名：半迁移库（列在，但外键/唯一/CHECK 已被删）会被判 PASSED。完整性约束缺失的后果不是"慢"，而是"能写脏"（重复账号、孤儿成员、越界 membership），因此必须与缺表/缺列同级。
- 新增 `CORE_CONSTRAINTS`（28 条：8 主键 / 5 唯一 / 9 外键 / 6 CHECK）与 `CORE_NOT_NULL_COLUMNS`（30 列）。`check_missing_constraints` 从 `pg_constraint` 取目标表上的具名约束做差集——约束存在但 `contype` 不符（例如主键位置被外键占用）与完全不存在同型；`check_nullable_core_columns` 用 `information_schema.columns` 做 `LEFT JOIN`，同时识别"被 ALTER 放宽为可空"与"整列缺失"。
- 两类问题都置 `passed = false`（fail-closed），详细报告新增 `Missing constraints` / `Nullable core columns` 两节与对应 metrics。
- 测试：真 baseline 往返断言两份清单全部满足；反向自证覆盖缺失约束、类型不符、可空列、缺列四种形态（否则上面的"全部满足"断言可能只是空转）。清单中的名字另有基线文本守卫，防止拼错导致永久误报。

## baseline 每次重放都 DROP+ADD event_edges 外键（STO-10）

- 原迁移对 `fk_event_edges_prev` **无条件** DROP+ADD：每次重放都对 `event_edges`（最大的表之一）做全表校验扫描，并在 DROP 与 ADD 之间留下无约束窗口。
- 现在先读 `pg_constraint` 的 `confdeltype` / `confrelid` / `convalidated`：定义已正确（`ON DELETE CASCADE` 且指向本 schema 的 `events`）时只按需 `VALIDATE`，不再重建；确实需要换定义时才 DROP，并以 `ADD ... NOT VALID`（不扫表、AccessExclusiveLock 窗口≈0）+ 独立 `VALIDATE`（`ShareUpdateExclusiveLock`，不挡读写）完成。定义已正确的库重放时这两步都不执行。
- 测试：隔离库完整应用 baseline 后，schema 健康检查断言约束存在、核心列 NOT NULL 全部满足；孤儿 `prev_event_id` 会让 `VALIDATE` 如实失败，而不是静默留下违规数据。

## 本批守门

- `cargo clippy -p synapse-storage --all-features -- -D warnings` 通过；`rustfmt` 通过。
- `cargo test -p synapse-storage --all-features --lib schema_health_check`：20 passed（含真 baseline 往返与四类反向自证）。
- `.sqlx`：新增 2 条静态查询（`pg_constraint` 差集、`information_schema` LEFT JOIN），全量重生成后磁盘实数 1449；`SQLX_CACHE_ENTRIES` 同步。
- `file_size_baseline`：`schema_health_check.rs` 因约束/NOT NULL 检查与回归增长，显式上调 864 → 1180。
- 重复率：并行批次 `1f2eaa944` 已把 HEAD 推到 4.77 但未同步基线；本批实测 `clones=1333`（低于该批的 1334），未新增克隆，基线按实测同步至 4.78。
- 并行会话：本批只暂存自身 7 个路径；对方的 P2 批次已并入 `1f2eaa944`，本批未包含其改动。

# 附录 H：第八批修复记录（P0/P1 收口，2026-12-05）

后端提交 `c62e31fae`（`fix(storage,services): 收口 P0/P1 同步与房间生命周期问题`）。本批闭环 9 项 P0/P1（BUS-01/02/05/06/10/11、STO-06/07/08），P0 清零；同批恢复上一提交误删的 `.sqlx` 离线缓存。

## 初始 /sync 无房间上限（BUS-01）

- 新增 `performance.sync_max_initial_rooms`（默认 1000，`0` = 不限）。`rooms_to_include` 在非增量同步时按服务端顺序截断并 `warn`，增量同步不受影响。
- 取舍：无上限时单个机器人账号加入数千房间会让一次首屏请求物化全部 state；设限后超出部分本次不下发，但这些房间在后续有活动时进入增量响应。滑动同步仍是本部署的主路径，legacy `/sync` 是其回退。
- 残余收口（`4e2dadc78` + `e71493147`）：`room_ids` 改为保留 `get_sync_rooms` 的 `updated_ts DESC, room_id ASC` 顺序（此前从 `HashMap::keys()` 重建，截断的是随机子集）；截断发生时响应写入 `org.synapse_rust.sync.initial_rooms_omitted`，客户端/运维可观测被省略数量。仍无分页游标——按“轻量收口”决策不新增协议分页。

## presence 扇出无界（BUS-02）

- `presence_fanout_targets` 引入 `PRESENCE_FANOUT_LIMIT = 500`（与滑动同步 `MAX_PRESENCE_TARGETS` 对齐）。选择顺序为本⼈ → 显式订阅 → 共享房间用户；超限丢弃数打 `warn`。presence 是 best-effort 扩展，订阅关系优先保证联系人列表的在线态。

## Sliding Sync 每请求全量维护（BUS-05）

- 连接 GC 按 `user+device` 30s、房间集 reconcile 按 `user+device+conn` 5s 节流（cache marker；cache 故障时退回每次都跑，保持原行为）。空轮询不再每轮读取全部房间集；新加入房间最迟 5s 后出现。说明：代码注释中的 250ms 指客户端在空响应后的重发间隔，服务端单次长轮询默认 10s、上限 30s（`sliding_sync_service/mod.rs:54,57`）。

## state_record 播种竞态（BUS-06）

- 跨进程收口（`9e67209bf` + `64a8e4592`）：`StateGroupStorage::lock_room_maintenance` 在返回的事务存活期间持有 `pg_advisory_xact_lock(hashtext('room_state_record:' || room_id))`，`after_state_event` 与 `seed_new_room` 在进程内 Mutex 之后获取该锁；同房间维护跨 Pod 串行，剩余成本是维护期间多占用一个数据库连接。

## 房间升级（BUS-10）

- preset 由 `old_room.is_public` 推导（public_chat / private_chat），不再固定 private_chat。
- 升级者自动入房改为在写墓碑前执行，失败直接返回错误，避免“旧房已墓碑、创建者不在新房”的半完成状态。
- 旧房本地别名逐条迁移到替换房：先释放再绑定，绑定失败回滚到旧房；单个别名冲突不阻断升级。残余：space 父房间的 `m.space.child` 仍未重指。

## 管理员硬删除房间（BUS-11）

- 物理删除前先写 `m.room.tombstone`（无 replacement，best-effort，失败只告警不阻断），并补齐 requester / is_admin / is_creator 审计日志。残余：不逐个向成员下发 leave，二次确认仍属前端职责。

## 无分页成员读取（STO-06）

- `get_joined_members` / `get_room_members_with_profiles` 增加 `LIMIT 10001` 与 `MAX_UNPAGINATED_MEMBERS = 10_000` 硬上限；超限返回 `sqlx::Error::Protocol`，调用方应改用分页接口。测试用 `generate_series` 批量写入 10001 行触发上限。残余：该错误在 `GET /rooms/{id}/joined_members` 等路由上会落成 500，建议映射为明确的 4xx/分页提示。

## 线程回复游标（STO-07）

- `get_thread_replies` 改为复用 `get_thread_replies_page` 的 `(origin_server_ts, event_id)` 复合键集；游标锚点缺失返回空页。新增回归用例构造“event_id 字典序与时间戳相反”的两条回复，旧实现第二页为空。

## 追加表保留期（STO-08）

- 新增 `prune_old_event_receipts_stream` / `prune_old_module_execution_logs` / `prune_old_spam_check_results`（保留 30 天，`ctid` 分批），接入 `src/server/mod.rs` 的周期 prune。DB 用例验证过期行删除、窗口内行保留。

## 本批守门

- `cargo nextest -p synapse-storage --lib --all-features -E 'test(sto08) | test(unpaginated_member_readers) | test(thread_replies)'`：6 passed。
- `cargo nextest -p synapse-services --lib --all-features -E 'test(sliding_sync) or test(presence_fanout)'`：81 passed。
- `cargo nextest -p synapse-common -p synapse-services --all-features -E 'test(performance_config) or test(rooms_to_include)'`：3 passed。
- `cargo check --workspace --all-features`、`cargo clippy -p synapse-common -p synapse-storage -p synapse-services --all-features -- -D warnings`、`rustfmt --check` 通过（见批末门禁记录）。
- `.sqlx`：恢复被 `eb3639981` 误删的全部离线缓存（1462 个文件），并以 `scripts/ci/sqlx_prepare.sh --all-features` 重生成；本批新增查询均已入缓存。
- 并行会话：工作区仍有另一会话的未提交改动（`beacon.rs`、`src/server/database.rs` 等），本批只暂存自身路径与 `.sqlx`，未包含对方改动。

# 附录 I：第九批修复记录（鉴权与信息披露低危收口，2026-12-05）

后端提交 `9a8cfa4cf`（`fix(web,common): 收口鉴权与信息披露低危项`）。

- **WEB-18**：登录锁定 bucket key 归一化（trim + ASCII 小写），修复大小写/空白变体绕过；新增变体共享预算用例。残余：`@alice:server` 与 `alice` 等跨形式 identifier 未统一解析为 `user_id`。
- **WEB-24**：`account_compat` 三处数据库错误不再回显内部步骤名，客户端只见 `Database error`。
- **WEB-25**：新增 `synapse_common::crypto::constant_time_eq`，AppService `hs_token` 改用常量时间比较；新增单测。
- **WEB-27**：公开的 `/register/captcha/status` 对 target 掩码（邮箱 `al***@example.com`、手机 `***5678`），不再回显完整邮箱/手机号；新增单测。
- **WEB-19（复核改判）**：`Claims` 已含必填 `jti` 且默认 `Uuid::new_v4()` 生成，原“同秒登录 token 冲突”结论不成立，条目标记为**误报**（保留防御性观察）。

守门：`cargo check -p synapse-web -p synapse-common --all-features`；三条新增单测全过；`cargo clippy -p synapse-common -p synapse-services -p synapse-web --all-features -- -D warnings` 通过；`rustfmt --check` 通过。

> 说明：工作区同时存在另一会话的未提交改动（beacon / 连接池等）。本批仍按文件隔离暂存与提交，未包含对方改动。

# 附录 J：整改最终闭环（2026-12-05）

本附录是本轮整改的**终态口径**：与逐条跟踪清单
[2026-12-04-synapse-rust-remediation-tracker.md](./2026-12-04-synapse-rust-remediation-tracker.md)
一一对应，下方数字由该清单逐行统计得出，不得单独维护。

## J.1 终态统计

| 章节 | 模块域 | 总数 | 已修复 | 已修复（部分） | 已验证（改判/设计选择） | 需设计 | 待修复/修复中 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| 第 1 章 | Web 边界与认证/会话/权限 | 28 | 27 | 0 | 1（WEB-21） | 0 | 0 |
| 第 2 章 | 存储 / 事务 / 迁移 / 数据库设计 | 35 | 32 | 1（STO-34：34a 已落地） | 2（STO-27/31） | 0 | 0 |
| 第 3 章 | 核心业务服务（房间/同步/消息/在线状态） | 30 | 29 | 0 | 1（BUS-13） | 0 | 0 |
| 第 4 章 | 媒体 / 推送 / E2EE / 联邦 / 第三方集成 | 30 | 30 | 0 | 0 | 0 | 0 |
| 第 5 章 | 基础设施 / 配置 / 可观测性 / 依赖 / 容器 | 11 | 10 | 0 | 1（INF-07） | 0 | 0 |
| **合计** | | **134** | **128** | **1** | **5** | **0** | **0** |

- **严重（P0）6 项：全部已修复**（WEB-01、MED-01、MED-02、STO-01、BUS-01、BUS-02）。
- **高危（P1）30 项：全部已修复**。
- 闭环率：**133 / 134 = 99.3%**；余下 1 项为 STO-34 的 **34b 分区**（34a 已落地），按设计文档 §8.5-8.7 等待容量指标触发，不属可单点修补的代码缺陷。

## J.2 各章闭环要点（主体提交 `cf0d101e8`）

> 前序批次（`5876140c6` … `9a8cfa4cf`）见附录 A–I；本批为 P1 残余 + P2/P3 主体，共 57 条。

- **第 1 章 Web**：CORS 全串锚定（WEB-10）、CSRF fail-closed + anti-framing（WEB-11）、管理端目标守卫统一收敛（WEB-15）、RBAC 表驱动 fail-closed（WEB-26）、guest 路径段匹配（WEB-20）、federation `key_id` 白名单（WEB-22）、`register/available` 匿名抹平（WEB-28）、CAS 未知用户 dummy 哈希（WEB-23）；WEB-21 复核为规范允许（不计缺陷）。
- **第 2 章 存储**：推送队列索引（STO-11）、beacon 审计与变更同事务（STO-20）；STO-27/STO-31 经实测改判。
- **第 3 章 业务**：presence 后台化不吞错（BUS-14）、特性开关审计同事务（BUS-16）、`history_visibility` 批量 `ANY($1)`（BUS-17）、房间摘要 upsert + allowed 过滤（BUS-18）、关系分页扫描与 annotation key（BUS-20/24）、保留策略有界并发（BUS-22）、消息可见性与真实时间（BUS-23/29）、删重复实现（BUS-25）、`-1` 哨兵（BUS-26）、删死代码（BUS-27）、规范 event_id（BUS-28）、ban/kick 事务化（BUS-03）。
- **第 4 章 媒体/推送/E2EE/联邦**：quarantine→404 与六安全头（MED-08/27）、代理响应 10 MiB 流式截断（MED-10）、禁重定向 + SSRF（MED-11/30）、上传嗅探为准（MED-12）、解码像素上限（MED-14）、IPv4-mapped IPv6（MED-15）、FCM 错误体脱敏（MED-24）、rendezvous 64 KiB + TTL clamp + 限流 + 常量时间（MED-16/17/22/23）、备份 schema 校验（MED-19）、落库前验签（MED-20）、key_at_rest v1 格式统一（MED-25）、AppService 代理路径净化（MED-09）、删除备份版本 UIA（MED-05）。
- **第 5 章 基础设施**：`metric_key` 去重（INF-02）、墓碑 FIFO 上限（INF-04）、reltuples 估算（INF-05）、镜像 tag 必填（INF-06）、依赖审计例外到期（INF-07/08）、worker 心跳（INF-09）、配置加载文档化（INF-10）、panic backtrace 门控（INF-11）、CSRF secret release 必填（INF-03）；INF-01 复核为设计选择。

## J.3 「需设计」7 项裁决

以下 7 项**不是遗漏**，而是需要独立设计评审的架构级变更，本轮明确不静默跳过：

| ID | 问题 | 裁决理由 | 设计方案 | 当前状态（2026-12-06） |
| :--- | :--- | :--- | :--- | :--- |
| WEB-07 | SAML 断言可登录同名既有本地账号 | 需「NameID ↔ 本地账号」显式绑定模型 + 账号迁移方案，属架构级变更；当前建议保持 `allow_existing_users=false` | [§2](./2026-12-05-synapse-rust-design-needed-items.md) | **已实现**（`2e2436175`）：默认 `allow_existing_users=false`、`require_explicit_binding=true`，冲突签发一次性绑定令牌，新增 `POST /login/saml/bind` 与管理端路由 |
| WEB-08 | SAML SLO 回调不验签 | 需引入 XML-DSig 证书链校验与时序偏移策略，属架构级变更 | [§3](./2026-12-05-synapse-rust-design-needed-items.md) | **已实现**（`df29a0136`）：Redirect/POST 回包验签、Issuer/StatusCode/`InResponseTo` 校验与原子一次性消费 |
| WEB-09 | SAML 断言正则解析 + 自实现 C14N（XSW 风险） | 需替换为成熟 SAML/XML-DSig 库，消除正则解析与自实现规范化 | [§4](./2026-12-05-synapse-rust-design-needed-items.md) | **已实现**（`df29a0136`）：引入 `xml-sec 0.7`，删除正则/自实现 C14N/`extract_element_by_id` |
| STO-16 | 关键表缺外键约束 | 需先清理历史孤儿行并在迁移窗口内加约束，属在线迁移工程 | [§5](./2026-12-05-synapse-rust-design-needed-items.md) | **已实现**（`703d079a4`/`d01b8a0da`）：`thread_subscriptions` room/user FK（新库内联、存量 `NOT VALID`）+ 孤儿清理脚本 + 回归测试 |
| STO-21 | 同上（另一组外键） | 同上，需孤儿数据审计 + 迁移窗口 | [§6](./2026-12-05-synapse-rust-design-needed-items.md) | **已实现**（`703d079a4`/`d01b8a0da`）：`beacon_locations → beacon_info` FK CASCADE + 索引 + 孤儿清理脚本 + 回归测试 |
| STO-33 | baseline DML 与迁移重放 | 需在线迁移方案（避免全表锁/重复写入） | [§7](./2026-12-05-synapse-rust-design-needed-items.md) | **已实现**（`703d079a4`）：基线移除去重 DML，改为 `scripts/migration/dedupe_notifications.sql`；迁移一致性检查拒绝基线 DML |
| STO-34 | 热表分区 | 需分区键选型、在线切换与回填方案 | [§8](./2026-12-05-synapse-rust-design-needed-items.md) | **阶段 1 已实施**：34a 已落地（`f54378fb3`，删除 `event_edges`、JSONB + GIN）；34b `room_memberships` HASH 分区已落地（`35548ee27`，16 分区 + 存量迁移脚本 + CI 验收）；阶段 2 `events` 分区按容量门禁（50 GiB）延期 |

> 2026-12-05：上述 7 项已完成详细设计方案 —— [2026-12-05-synapse-rust-design-needed-items.md](./2026-12-05-synapse-rust-design-needed-items.md)（根因 → 不变量 → 选型 → DDL/接口 → 迁移回滚 → 验收测试）。按文档 §9 路线图分批实施（批次 1：WEB-09 + STO-16/21/33；批次 2：WEB-07/08；批次 3：STO-34）。
>
> 2026-12-05 批次 1/2 落地（main `ce11c7f11`）：批次 1 —— **WEB-09** `df29a0136`（引入 `xml-sec` 替换正则解析/自实现 C14N）、**STO-16/21/33** `703d079a4`（thread/beacon 外键 + `NOT VALID` 存量补约束 + 孤儿清理脚本；baseline 去重 DML 移出）与 `d01b8a0da`（存储约束回归测试）；批次 2 —— **WEB-08** `df29a0136`（SLO Redirect/元素验签）、**WEB-07** `2e2436175`（显式账号绑定挑战 + 管理端路由）。`.sqlx` 离线缓存同步于 `f5d731492`。至此 J.3 七项中 6 项已实现。
> 2026-12-05 更新：批次 3 的 **STO-34a 已实施**（删除 `event_edges`，`events.prev_events` JSONB 成为 DAG 唯一保真源，新增 GIN `idx_events_prev_events_gin`；已以 `f54378fb3` 并入 main，原分支 `fix/sto-34a` 可清理）。
> 2026-12-06 更新：**STO-34b 阶段 1 已实施**（`35548ee27`）：基线 `room_memberships` 改 `PARTITION BY HASH (room_id)` + 16 分区，存量库脚本与只读验收脚本落地，CI 在 `db-migration-gate.yml` 真回放验收；阶段 2 `events` 分区仍按设计 §8.5-8.7 等待 50 GiB 容量指标触发。

## J.4 验证证据

- **编译门禁**：`SQLX_OFFLINE=true cargo check --workspace --all-features --locked` 通过；终验复跑补充 `--tests` 目标：`SQLX_OFFLINE=true cargo check --workspace --all-features --tests --locked` 通过。
- **静态检查**：`cargo clippy --workspace --all-targets --features test-utils --all-features --locked -- -D warnings` 通过；`cargo fmt --all --check` 通过。
- **提交前门禁**：`bash scripts/quality/preflight.sh` 退出码 0，0 项 FAIL（快档 35 项 OK；含 file_size / duplication / markdownlint / aspell / doc_metrics / route_handlers / API 响应快照等）。
- **单元/集成测试**：`E2EE_INTEROP=1 SQLX_OFFLINE=true cargo nextest run --workspace --all-features --locked --lib` 在 HEAD（`b97d3b94a`）全量复跑：**7432 tests run / 7432 passed / 0 failed / 5 skipped**（3779s）。首轮 `cf0d101e8` 的 23 个 `room_summary` 失败由 `55e45bb32` 修正返回列名后消除（定向 52/52 通过）；中途一次「测试环境缺模板库」失败经 `bash scripts/test_db_template.sh ensure` 修复后完整复跑 0 失败。回归后收尾 `c48f1b234` 为测试装配去重，13 项 csrf 测试全部通过。
- **重复率棘轮**：`cf0d101e8` 后实测 4.82 > 基线 4.81；按规则 §18.4 抽取 CSRF 测试装配 helper 后降至 **4.80**（clones 1346 / 14165 行），`abbc6d3a9` 按「只许下降」收紧基线。
- **生成基线同步**：`scripts/ci/file_size_baseline`、`duplication_baseline`、`ROUTE_HANDLERS.json`、`ts_order_single_key_baseline`、`mock_stub_drift_baseline` 与文档度量（`.rs` 行数 558,117、索引 357、SQLx 缓存 1446）均已同步。

## J.5 提交记录（审计基线 `ae6e31ce4` 之后）

```
abbc6d3a9 chore(ci): 收紧重复率基线至 4.80
c48f1b234 refactor(web): 抽取 CSRF 中间件测试装配 helper 消除重复样板
b97d3b94a fix(services): 修正 pinned client 构造错误的 cause 类型
55e45bb32 fix(storage): 修正房间摘要 upsert 返回列名与 sqlx rename 不匹配
cf0d101e8 fix: remediate remaining P2/P3 audit findings
5cccc7493 test(storage): 对齐 beacon 位置查询到新 API，修复 workspace 测试目标编译
746ec9669 fix(moderation): 允许对已停用成员执行 ban/kick（BUS-15）
9a8cfa4cf fix(web,common): 收口鉴权与信息披露低危项（WEB-18/24/25/27）
c62e31fae fix(storage,services): 收口 P0/P1 同步与房间生命周期问题
a054dfae1 perf(presence): 联邦广播改为有上限并发（BUS-14 部分）
eb3639981 fix(storage): P2 批次 4 —— 房间统计合并查询、beacon 过期只进不退
b40aacde9 fix(storage): 房间统计总览合并为单条查询（STO-13）
938d5d977 fix(service): 补全 schema 约束健康检查并消除迁移重放全表锁
1f2eaa944 fix(storage): P2 批次 3 —— 黑名单原子性、游标键、事件删除分批与 DAG 递归上限
c150af803 fix(storage): P2 批次 2 —— 影响行数、原子性与游标一致性
f1d431461 fix(service): 限制房间清理批次并改用摘要计数
7d4092d8e fix(service): 修复成员写入原子性、聚合无界与 presence 全量加载
deb8bfe38 fix(service): close P1 gaps in oidc/uia lockout, typing, reports and cache
2e4c741f7 fix(security): close P1/P2 audit gaps across auth, federation, media and storage
5876140c6 fix(security): harden UIA, WebPush and token scoping
a5727864a chore(lint): 消除 test_mocks 重复 cfg 与未使用绑定，恢复全仓 clippy 绿灯
```

## J.6 残余风险（不阻断本轮闭环，建议后续专项）

- **BUS-01**：~~`/sync` 初始同步设房间上限后为静默截断、无分页游标，长期无新事件的超额房间可能延迟出现，建议补初始同步分页。~~ **已收口（`4e2dadc78` + `e71493147`）**：保留存储顺序 + namespaced 省略计数；分页仍按轻量收口决策不新增。
- **BUS-06**：~~Sliding Sync state_record 播种跨进程仍依赖进程级锁，跨 Pod 并发需 Postgres advisory lock。~~ **已收口（`9e67209bf` + `64a8e4592`）**：`lock_room_maintenance` 事务级 advisory lock 接入两个写缝。
- **BUS-10**：~~房间升级后 space 父房间的 `m.space.child` 未重指。~~ **已闭环（`e9a012286`，见附录 K）**。
- **STO-06**：~~无分页成员读取超限返回 `sqlx::Error::Protocol`，部分路由会落成 500，建议映射为明确 4xx/分页提示。~~ **已闭环（`73289299d`，见附录 K）**。
- **SAML 三条 + 迁移四条**：~~见 J.3，需独立设计评审后再排期。~~ **已落地 6 项（`df29a0136`/`2e2436175`/`703d079a4`/`d01b8a0da`）**；STO-34b 阶段 1 已落地（`35548ee27`），阶段 2 `events` 分区按容量门禁延期（见附录 L）。

# 附录 K：阶段 1 残余风险收口（2026-12-05）

本附录只收口 J.6 中可代码化的三项残余与 5.3 的复核补充项，不改变 134 项统计口径。

## K.1 STO-06 超限映射为 4xx（`73289299d`）

- 存储层超限错误带固定标记 `UNPAGINATED_MEMBERS_CAP_MARKER`，并新增 `is_unpaginated_members_cap_error` 判定；`MAX_UNPAGINATED_MEMBERS` 改为公开常量。
- 服务层 `member_read_api_error` 在 `get_room_members` / `get_joined_members_with_profiles` 两个入口把该标记映射为 **400 M_INVALID_PARAM**，消息提示改用分页接口；其他存储错误继续走 `internal_with_cause`（500）。
- 测试：`unpaginated_cap_maps_to_client_error`（400 + 分页提示）、`unrelated_storage_errors_stay_internal`（500）均通过。

## K.2 BUS-10 父 space 子项重指（`e9a012286` / `f27602263`）

- `SpaceService::repoint_child_references`：按 `space_children` 反查包含旧房的父空间；逐父空间校验空间创建者权限后，将子项改绑到替换房（保留 `suggested`，`via` 改为替换房所在服务器），删除旧行、重算摘要，并追加替换房的 `m.space.child` 状态事件与旧 `state_key` 的空内容移除事件。
- 逐父空间 best-effort：无写权限或存储失败仅 `warn` 跳过，不影响已提交的升级；`/rooms/{id}/upgrade` 在升级成功后调用该逻辑。
- 测试：`repoint_child_references_moves_link_to_replacement_room`（旧行被替换、`suggested` 保留）、`repoint_child_references_skips_spaces_without_write_access`（非创建者不改变空间）均通过。
- `f27602263` 为同一改动的 clippy 修正（`map(...).unwrap_or(...)` → `map_or(...)`），行为不变。

## K.3 5-R1 `/metrics` 恒定时间比较（`a1d60f6dd`）

- `PrometheusAuth::allows` 改用 `synapse_common::crypto::constant_time_eq`；新增同长度错误 token 的断言，原有 `prometheus_auth_*` 三条单测全部通过。

## K.4 守门

- `SQLX_OFFLINE=true cargo check --workspace --all-features --tests --locked` 通过；`cargo clippy -p synapse-rust -p synapse-storage -p synapse-services -p synapse-web --all-features --tests --locked -- -D warnings` 通过。
- `cargo fmt --all` 后仅上述目标文件变更；定向 `nextest` 共 **7 passed**（`prometheus_auth` 3 + STO-06 映射 2 + BUS-10 2）。首轮 BUS-10 复跑遇到模板库缺失（`bash scripts/test_db_template.sh ensure` 后恢复），非代码缺陷。
- 提交按文件隔离：`73289299d`（STO-06）、`e9a012286`（BUS-10）、`a1d60f6dd`（5-R1）、`f27602263`（BUS-10 clippy 修正）。

# 附录 L：2026-12-07 复核与未完成任务清单

> 复核快照：`d11575cd2`（main；工作区干净）。本节不改变第 1–7 章原始编号，只更新闭环状态并列出**当前仍未完成的任务**；数字口径与跟踪清单同步。

## L.1 复核范围与方式

- 复核快照：`d11575cd2`（main）；相对上一快照的对比区间为 `5a94993d4..d11575cd2`，5 个提交：`8ad14e1cf`（依赖升级，重复版本组 31→25）、`4f720316f`（`events` HASH(event_id) 16 分区）、`322845f1f`（FULL_REVIEW §7 跟进）、`05ef45558`（路由台账派生产物同步）、`d11575cd2`（release 部署补 `security.csrf_secret`）。
- 方式：只读静态复核（逐文件读码 + 迁移 DDL + 守卫脚本 + 提交记录）、门禁实跑、定向测试；审计快照用 `git archive HEAD` 导出到临时目录，避免工作区未提交改动污染结论。
- 本轮新增验证（2026-12-07）：门禁脚本 8 项 —— `check_file_size_ratchet.py`、`check_clippy_allow_ratchet.py`、`check_duplication_ratchet.py`、`check_config_sections_wired.py`、`check_sleep_ratchet.py`、`check_shape_only_tests.py`、`check_migration_consistency.py`、`check_baseline_consolidation.py` 全部 PASS；`cargo check --workspace --all-features` 与 `cargo fmt --check` 通过；BUS-01/BUS-06 的代码与单测已存在（`selection.rs`、`response.rs`、`state_groups.rs`、`state_record.rs`）。
- 工作区状态：复核开始时 `d11575cd2` 上 `git status` 干净；复核期间本次仅在 `docs/sdk/sync.md` 补了首屏截断说明（未提交），另有并行会话在同一时段把 `scripts/ci/file_size_baseline` 中 `builtin_oidc_provider.rs` 的 ceiling 由 1573 收紧到 1566（棘轮仍 PASS），两处均不影响测试结论。`git worktree list` 仅剩主工作区，L.3 第 12 行已闭环。
- 局限：未复跑 workspace 全量 `nextest` 与 workspace 级 clippy；未做 staging 全量副本演练与生产库实测。

## L.2 原「需设计」7 项与 STO-34 复核结果

| ID | 复核结论 | 关键证据 |
| :--- | :--- | :--- |
| WEB-09 | **已实现** | `Cargo.toml:320` 引入 `xml-sec 0.7`；`saml_service.rs` 已无 `cached_regex`/`canonicalize_xml`/`extract_element_by_id`/`verify_rsa_signature`；提交 `df29a0136` |
| WEB-08 | **已实现** | `saml_service/logout.rs:57-135`：Redirect 先验签再解压，POST 验签后校验 Issuer/StatusCode/`InResponseTo`，`consume_logout_request` 原子一次性消费；默认 `want_logout_response_signed=true`（`config/auth.rs:307-309`） |
| WEB-07 | **已实现** | 默认 `allow_existing_users=false`、`require_explicit_binding=true`（`config/auth.rs:275-289`）；冲突不再猜归属（`saml_service/login.rs:106-134`）；绑定令牌一次一密、只存 SHA-256、原子消费并回滚冲突（`saml/repository.rs:434-496`）；新增 `POST /_matrix/client/v3/login/saml/bind`（`routes/saml.rs:438`）；提交 `2e2436175` |
| STO-16 | **已实现** | 基线 `thread_subscriptions` 内联 room/user FK（`migrations/00000000_unified_schema_v12.sql:2868-2869`），存量库 `NOT VALID` 追加（`:2879-2893`）；孤儿清理脚本 `scripts/migration/cleanup_thread_orphans.sql`；回归测试 `thread/fk_tests.rs` |
| STO-21 | **已实现** | 基线 `fk_beacon_locations_info` CASCADE（`:3357`）+ 存量 `NOT VALID`（`:3364-3372`）+ 索引；孤儿清理脚本 `scripts/migration/cleanup_beacon_orphans.sql`；回归测试 `beacon/fk_tests.rs` |
| STO-33 | **已实现** | 基线已无 `DELETE FROM notifications a USING ...`；一次性去重移至 `scripts/migration/dedupe_notifications.sql`；`scripts/check_migration_consistency.py` 拒绝基线 DML |
| STO-34 | **阶段 1/2 均已实现** | 34a：`DROP TABLE IF EXISTS event_edges`（基线尾部）、`idx_events_prev_events_gin`（`:5818`）、DAG 读写改走 `events.prev_events`（`f54378fb3`）。34b 阶段 1：`room_memberships` 为 `PARTITION BY HASH (room_id)` 16 分区（`migrations/00000000_unified_schema_v12.sql:347` 起），脚本 `partition_room_memberships.sql` + `verify_room_memberships_partitioning.sql`（`35548ee27`）。**阶段 2 已落地（`4f720316f`，2026-12-07）**：`events` 改为 `PARTITION BY HASH (event_id)` 16 分区（基线 `:413` 起，守卫块按 `relkind='p'` 建子分区），新增 `scripts/migration/partition_events.sql` 与 `verify_events_partitioning.sql`，`BASELINE_PARTITION_CHILD_TABLES` 16→32；实际实现与原设计 §8.6/§8.7 的「RANGE(stream_ordering)」建议不同，决策与理由已回填设计文档（保 `pk_events(event_id)`、4 个入向外键与 `ON CONFLICT (event_id)` 语义，代价是时间线查询 MergeAppend） |

## L.3 未完成任务清单

> 分类说明：**P1 回归/门禁（阻塞合并）** / **P2 延期与运维** / **P3 已决策与验证缺口**。原 L.3 中的 4-R1、2-R1、3-R1/R2/R3/R4 与 2026-12-05 后新增链路安全复审均已闭环，本轮不再列为待办；BUS-30 于 2026-12-06 按方案 1（保持现状）标记完成。

| # | 任务 | 类别 | 当前状态与证据 | 建议 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | ~~storage lib 测试红：分区计数漂移 16~~ **已修复** | P1（回归，已闭环） | **2026-12-06 已提交（`570846d7c`）**：漂移期望值改为「逻辑表 + 基线分区子表」——新增 `BASELINE_PARTITION_CHILD_TABLES = 16`（`synapse-storage/src/migration_checks.rs`），`schema_health_check` 用 `expected_tables.len() + 16` 计算 drift，报告与测试同步；`tests/integration/database_integrity_tests.rs` 增加 `partition_child_constant_matches_baseline`，断言基线仍是 `FOR part_no IN 0..15` + `MODULUS 16`。验证：`baseline_satisfies_the_schema_health_checks` PASS；`database_integrity_tests` 6/6 PASS | — |
| 2 | ~~storage lib 测试红：2-R1 新外键与旧夹具冲突~~ **已修复** | P1（回归，已闭环） | 夹具先补 `users`/`rooms` 父行再写 receipt/notification：`room/db_tests/receipt_tests.rs`（`ensure_test_user` + `ensure_test_room`）、`push/db_tests/notifications.rs`（`seed_user`/`seed_room`）、`sliding_sync/db_tests/token_sync_and_account_data.rs`（内联 seed）；提交 `5a94993d4`。定向实跑：**123 run / 123 passed / 0 failed**；全量 lib：**1964 run / 1964 passed / 2 skipped**（2026-12-06） | — |
| 3 | ~~CI 门禁红：文件体积棘轮~~ **已恢复绿** | P1（门禁，已闭环） | 提交 `5a94993d4` 完成 BUS-30 拆分（`synapse_worker/tests.rs`、`server/tuning.rs`、`state_record/resolution_helpers.rs`、`sync_service/response/`、`feature_flags/tests.rs`、`pruning/db_tests.rs`、`push_notification/tests.rs`、`state_groups/db_tests.rs` 等）并调整 `scripts/ci/file_size_baseline`；`scheduler.rs` 的 tokio 时钟改动曾使 1447→1450 越界，已合并 `tokio::time` 导入回到 1447。实测 `check_file_size_ratchet.py` ⇒ **OK: file sizes at baseline（183/183）**，EXIT=0 | 后续新增长继续拆分，不再抬基线 |
| 4 | ~~CI 门禁红：clippy allow 棘轮~~ **已恢复绿** | P1（门禁，已闭环） | `synapse-services/src/saml_service/login.rs` 三处 `too_many_arguments` 已补 `reason = "..."`，随 `5a94993d4` 提交；`check_clippy_allow_ratchet.py` ⇒ **OK: clippy allow suppression at baseline**，EXIT=0 | — |
| 5 | ~~STO-34b 阶段 2：`events` 分区~~ **已落地（2026-12-07）** | P2（已闭环） | 提交 `4f720316f`：基线 `events` 改为 `PARTITION BY HASH (event_id)` + 16 分区守卫块（`migrations/00000000_unified_schema_v12.sql:413` 起）；新增 `scripts/migration/partition_events.sql`（存量转换，幂等/整体回滚）与 `verify_events_partitioning.sql`（只读验收，已接 `db-migration-gate.yml`）；`BASELINE_PARTITION_CHILD_TABLES` 16→32、指纹重算；`migrations/README.md`、`INDEXES.md`、STO-34b runbook 已更新。**与原设计 §8.6/§8.7 的 RANGE(stream_ordering) 建议不一致**，实现选择 HASH(event_id) 以保住主键、4 个入向外键与 `ON CONFLICT (event_id)`；决策已回填设计文档 §8.6-8.7 | 遗留：`synapse-storage/src/maintenance/capacity.rs` 与 `src/tasks/mod.rs` 的注释/告警文案已统一为「容量观测」口径（阶段 2 已落地，越线提示评估归档或进一步分区；2026-12-07，工作区未提交）；staging 转换演练见第 6 行 |
| 6 | 存量库迁移与清理脚本 | P2（运维，发布前） | 分区：阶段 1 `partition_room_memberships.sql` + `verify_room_memberships_partitioning.sql`，**阶段 2 `partition_events.sql` + `verify_events_partitioning.sql`**（`migrations/README.md:436-445`）；孤儿清理与去重：`cleanup_thread_orphans.sql`、`cleanup_beacon_orphans.sql`、`cleanup_receipt_notifications_orphans.sql`、`dedupe_notifications.sql`（同文件 `:431-435`）。均需在真实库执行并 `VALIDATE CONSTRAINT`。staging runbook（`docs/runbook/STO34B_PARTITION_STAGING_DRILL.md`）已扩到阶段 2（§11），但仅有本地 40 条事件的非 staging 验证，不能替代 staging 全量副本演练 | staging 全量副本先演练（含 `events` 最大表的 DDL 耗时与 `ACCESS EXCLUSIVE` 锁等待），再按发布窗口执行；执行后跑两个验收脚本 |
| 7 | 依赖分裂 BE-21 | P2（等上游，已部分改善） | `8ad14e1cf` 升级 `rsa 0.10` / `x509-cert 0.3` / `criterion 0.8`，重复版本组 **31→25**；`scripts/ci/duplicate_deps_baseline` 已同步为 25，棘轮 PASS。剩余 25 组仍被上游硬锁（`docs/audit/BACKEND_REMAINING_ISSUES_2026-12-02.md` §0、`docs/synapse-rust/DEPENDENCY_UPGRADE_TRACKER.md`） | 无本地可动项，随上游升级复核 |
| 8 | ~~BUS-01 初始同步分页游标~~ **已决策不实施 + 客户端文档已补（工作区未提交）** | P3（已闭环） | 首屏房间上限（`performance.sync_max_initial_rooms`，默认 1000）+ 存储顺序（`selection.rs:101`）+ `initial_rooms_omitted`（`selection.rs:14`、`response.rs:84,330`）已落地，单测在 `sync_service/tests.rs:824,838` 与 `response/tests.rs:26`；无分页游标（附录 J.6）。**2026-12-07 已在 `docs/sdk/sync.md` 补「首屏截断语义 + `org.synapse_rust.sync.initial_rooms_omitted`」说明** | 如后续要求「超额房间最终可达」，再补分页/摘要游标 |
| 9 | ~~BUS-30 超大文件拆分~~ **已关闭（2026-12-06 按方案 1 保持现状）** | P3（已决策，已闭环） | 拆分已在工作区完成（12 父文件 → 13 新文件；3 个降到 600 行以下移出基线，9 个 ceiling 收紧后不再增长），文件体积棘轮恢复绿（见第 3 行）。按**方案 1 保持现状**：剩余超大文件按基线锁定、不再继续拆，「锁定不再增长」前提成立 | 后续新增功能继续走拆分，不再抬高基线 |
| 10 | 远端成员入房未写 `device_list` 变更 | P3（E2EE 覆盖缺口） | 本地 join 已写 device list（P2-3），远程成员入房仍无等效写入入口：`docs/synapse-rust-vs-synapse-comparison.md:339-344` 明确「远程成员入房的等效写入尚无单一入口，未覆盖」；`synapse-services/src/room/membership/` 无 `device_list` 写入 | 若存在远端成员入房路径，补单一写入入口与测试；否则把该段升级为「已知限制（E2EE）」并在客户端文档标注 |
| 11 | 全量 `nextest` 未复跑 | P3（验证缺口，部分收窄） | 2026-12-07 复跑：门禁脚本 8 项 PASS、`cargo check --workspace --all-features` PASS、`cargo fmt --check` PASS、`cargo clippy --workspace --all-targets --all-features -- -D warnings` **PASS**（1m02s）；定向测试：BUS-01/06 **9/9**、storage 分区/健康/锁 **23/23**、`database_integrity_tests` **6/6**；历史证据：`synapse-storage` lib 1964/1964（`5a94993d4`）。**workspace 全量 `nextest` 仍未跑** | 发布前跑 `cargo nextest run --workspace` |
| 12 | ~~仓储卫生：worktree 残留~~ **已清理** | P3（已闭环） | 2026-12-07 `git worktree list` 仅剩 `/Users/ljf/Desktop/hu_ts/synapse-rust d11575cd2 [main]`，原 5 个残留已移除 | — |

> **2026-12-06 收口（`5a94993d4`）**：BUS-30 拆分、2-R1 夹具修复、SAML allow-reason、`scheduler.rs` tokio 时钟等约 35 个文件已提交，工作区干净；L.3 第 2、3、4 行随该提交闭环，第 9 行（BUS-30）于 2026-12-06 按方案 1「保持现状」正式关闭；第 11 行的 `synapse-storage` 部分已补齐。
>
> **2026-12-07 收口（`d11575cd2`）**：第 5 行（STO-34b 阶段 2）、第 8 行（客户端截断语义文档）、第 12 行（worktree 残留）闭环；第 7 行重复依赖 31→25；第 6 行补入 `partition_events.sql` / `verify_events_partitioning.sql` 后仍待 staging 演练；第 10 行远端成员 device_list、第 11 行 workspace 全量测试仍开放。门禁 8 项、`cargo check --workspace --all-features`、`cargo clippy --workspace --all-targets --all-features -D warnings`、`cargo fmt --check` 本轮全部 PASS，定向测试全绿；`capacity.rs` 与 `src/tasks/mod.rs` 的注释/告警文案已统一为容量观测口径（2026-12-07，工作区未提交）。

## L.4 验证与回归建议

**本轮（快照 `5a94993d4`，工作区干净）门禁实跑**：

| 命令 | 结果 |
| :--- | :--- |
| `python3 scripts/ci/check_file_size_ratchet.py` | **PASS（工作区，2026-12-06 复跑）**：`OK: file sizes at baseline`（183/183） |
| `python3 scripts/ci/check_clippy_allow_ratchet.py` | **PASS（工作区，2026-12-06 复跑）**：`OK: clippy allow suppression at baseline` |
| `python3 scripts/ci/check_doc_metrics.py` | PASS（`570846d7c` 提交前 preflight 实测） |
| `python3 scripts/check_migration_consistency.py` | PASS（HEAD 快照复验） |
| `python3 scripts/check_baseline_consolidation.py` | PASS（HEAD 快照复验） |
| `python3 scripts/ci/check_duplication_ratchet.py` | PASS（4.71 / 基线 4.71，上轮实测，无相关改动） |
| `python3 scripts/ci/check_config_sections_wired.py` | PASS（上轮实测，无相关改动） |
| `bash scripts/check_deploy_privacy.sh` | PASS（上轮实测，无相关改动） |
| `python3 scripts/ci/check_sleep_ratchet.py` | PASS（上轮实测，无相关改动） |
| `python3 scripts/ci/check_shape_only_tests.py` | PASS（上轮实测，无相关改动） |

- 定向测试实跑（2026-12-06，工作区修复后）：`SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib --no-fail-fast --test-threads 4 -E 'test(/schema_health|receipt|notification|push/)'` ⇒ **123 run / 123 passed / 0 failed**（138s）。2-R1 外键夹具问题已消除（L.3 第 2 行）；分区计数漂移用例此前已转绿（L.3 第 1 行）。
- 同日门禁复跑（`5a94993d4`，工作区干净）：`python3 scripts/ci/check_file_size_ratchet.py` PASS（183/183）、`python3 scripts/ci/check_clippy_allow_ratchet.py` PASS、`cargo fmt --check` PASS、`cargo clippy -p synapse-storage --all-features --lib --tests -- -D warnings` PASS、`cargo clippy -p synapse-services --all-features --lib -- -D warnings` PASS。
- 全量 `synapse-storage` lib 实跑（2026-12-06，`5a94993d4`）：`SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib --no-fail-fast --test-threads 4` ⇒ **1964 run / 1964 passed / 2 skipped，EXIT=0**（1910s）。2-R1 外键夹具与分区计数漂移均无回归。
- 本次复核本身为只读；L.3 第 1 行的修复已提交 `570846d7c`（`migration_checks.rs`、`schema_health_check.rs`、`tests/integration/database_integrity_tests.rs`，并同步代码规模度量）。`570846d7c` 快照上第 2–4 行确为红；2026-12-06 工作区修复后四项均已转绿，切换口径以本节最新实测为准。建议顺序：先提交工作区的夹具/拆分/allow-reason 改动，随后在 staging 执行第 6 行运维脚本，最后复跑全量门禁与 `nextest`（第 11 行）。
- 2026-12-07 五次复核实测（快照 `d11575cd2`，工作区干净）：门禁脚本 8 项全部 PASS（`check_file_size_ratchet`、`check_clippy_allow_ratchet`、`check_duplication_ratchet`、`check_config_sections_wired`、`check_sleep_ratchet`、`check_shape_only_tests`、`check_migration_consistency`、`check_baseline_consolidation`）；`SQLX_OFFLINE=true cargo check --workspace --all-features` PASS（2m01s）；`cargo fmt --check` PASS；`git worktree list` 仅主工作区。`4f720316f` 的 `events` 分区本地验证记录（40 条事件、验收 exit=0、二次幂等、`ON CONFLICT` 可用）见 `migrations/README.md` 与 runbook §11，属非 staging 证据。
- 2026-12-07 定向测试实跑：BUS-01/06 `-E 'test(/ordered_room_ids|initial_rooms_omitted|state_record/)'` ⇒ **9/9 passed**；`synapse-storage` 分区/健康检查/锁 `-E 'test(/room_maintenance|partition|schema_health/)'` ⇒ **23/23 passed**（需先 `bash scripts/test_db_template.sh ensure` 重建模板，指纹随分区改动更新）；`--test integration -E 'test(database_integrity_tests)'` ⇒ **6/6 passed**（含 `partition_child_constant_matches_baseline`，16→32 分区子表）。
- 仍缺：`cargo nextest run --workspace`；staging 全量副本上 `partition_events.sql` 的耗时/锁等待演练。workspace 级 clippy 已补跑通过（`--all-targets --all-features -D warnings`，1m02s）。
- 4-R1/2-R1 修复验证（提交 `32c8c5af7`）：`cleanup_tests` 2 passed、`test_e02` 5 passed、`update_validation_tests` 2 passed、基线指纹测试 1 passed；`cargo check -p synapse-web -p synapse-e2ee --all-features`、`cargo clippy -p synapse-e2ee -p synapse-storage -p synapse-web --lib -- -D warnings`、`check_migration_consistency.py`、`check_file_size_ratchet.py`、`cargo fmt --check`、pre-commit preflight 通过。全量 `nextest` 仍未复跑。
- 2026-12-05 后新增改动安全复审（2026-12-06，只读，未改代码）：范围 `2377c4314`/`502cc235c`（邮箱验证/SMTP）、`9cf30f50d`（identity SSRF）。已验证安全项包括：identity scheme 固定 `https`、多 A 记录逐条校验、DNS 失败 fail-closed；STARTTLS 为 `Required` 不降级、证书校验未关闭、SMTP 日志不含口令、Mailbox 拒绝 CRLF；worker 失败进死信不无界重试；compose 无硬编码口令且管理端口仅绑回环。复审发现的 2 个条件高危与 3 个低危已在 `142d04060`/`4d6408674`/`ab0a88981` 全部闭环。
- 安全复审问题修复验证（2026-12-06，提交 `142d04060`）：identity `validate_id_server` 拒绝 `@` / `?` / `#` 与空白、控制字符；`validated_client` 用 `resolve_host_checked` 的 IP 钉扎 client 并禁重定向；解析失败统一 400 且细节只记日志；`BackgroundJob` 日志改用 `Display` 仅输出类型名。验证：identity 39 项、background_job 8 项、task_queue 3 项测试通过；`clippy -p synapse-services -p synapse-common --all-features --lib --tests -D warnings`、`rustfmt`、文件体积棘轮、`preflight.sh` 均通过。
- STO-23/STO-26 修复验证（2026-12-06，提交 `51dd20eb6`）：`federation_blacklist_config` 持久化 `get_config*`（改为 async 真读库），`federation_access_stats` 增加 `total_response_time_ms`/`timed_requests` 并改用真实加权均值；`cargo fmt --check`、`cargo clippy -p synapse-storage -p synapse-services --all-features --lib --tests -D warnings` 通过；加权均值测试、配置持久化 6 项集成测试、基线指纹测试通过；`check_doc_metrics.py` 与 `preflight` 通过。本地 `public` 测试 schema 已用 `scripts/init_test_public_schema.sh` 幂等重放基线（227 表），配置集成测试不再依赖 `TEST_DB_TEMPLATE_SCHEMA` 临时切换。
- 3-R1/R2/R3/R4 修复验证（2026-12-06，提交 `d55050ad2`）：`cargo fmt --check` 通过；`cargo clippy -p synapse-web --all-features --lib -- -D warnings`、`cargo clippy -p synapse-services -p synapse-storage --all-features --lib --tests -- -D warnings` 通过；定向测试 `presence_target_failure_is_not_cached_and_is_counted_each_time`、`presence_snapshot_failure_is_counted_and_degrades_to_empty`、`reconcile_membership_failure_is_counted`、`concurrent_set_typing_under_room_lock_keeps_all_users` 全部通过。`synapse-services + synapse-web` 全量 lib 测试 2595 passed，唯一失败 `rtc::metrics::tests::test_concurrent_increments`（1003≠1000）为既有并发 flaky，单独复跑通过，与本次改动无关。文件体积棘轮：本次改动文件均未新增超限，`data_fetch.rs` 保持基线 756 行。

```bash
# 后端（synapse-rust）
SQLX_OFFLINE=true cargo check --workspace --all-features --locked
SQLX_OFFLINE=true cargo nextest run -p synapse-services --all-features --lib saml
SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib thread
SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib beacon
SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib event
python3 scripts/check_migration_consistency.py
python3 scripts/check_baseline_consolidation.py
```

- 定向用例覆盖：SAML 绑定/登出验签与 XSW 负例、thread/beacon FK 级联、`event_edges` 删除后的 DAG 对拍。
- 存量库演练：在 staging 副本上依次执行孤儿清理脚本、`VALIDATE CONSTRAINT`、`dedupe_notifications.sql`，再连续两次重放基线确认幂等。

## L.5 2026-12-07 六次复核（`ac68f194c`）：当前问题与未完成任务

- 增量范围：`d11575cd2..ac68f194c` 仅 3 个文件（+25/−14），全部是文档/注释（`docs/sdk/sync.md`、`src/tasks/mod.rs`、`synapse-storage/src/maintenance/capacity.rs`），无运行时行为变化；实质代码基线仍是 `d11575cd2`。
- 本轮复跑：门禁脚本 8 项全 PASS（文件体积、clippy allow、依赖重复、配置接线、sleep、shape-only、迁移一致性、基线归并）；前一轮已实测 `cargo check --workspace --all-features`、`cargo clippy --workspace --all-targets --all-features -D warnings`、`cargo fmt --check` 与定向测试 9/9、23/23、6/6。
- 结论：原 134 项审计结论不变，安全类 0 项待修；下表是**当前仍存在的问题/未完成任务**（含已知限制与外部依赖，不是新增审计漏报）。

| # | 级别 | 问题 / 未完成任务 | 证据与建议 |
| :-- | :-- | :--- | :--- |
| R-1 | P2 运维 | `room_memberships` / `events` 分区转换未在 staging 全量副本演练 | 脚本 `partition_room_memberships.sql`、`partition_events.sql` 与两个验收脚本已就绪；需记录 `ACCESS EXCLUSIVE` 锁等待与 DDL 耗时后再按发布窗口执行（详见 L.3 第 6 行） |
| R-2 | ~~P2 门禁~~ **已修复（2026-12-07）** | preflight 的 `probe_responses.py --check` 曾因 `GET /_matrix/client/v3/register` 快照过期而红 | 根因：HEAD 的 `get_register_flows` 返回 `flows: [{"stages": [...]}]`，存档与 OpenAPI 仍是旧结构 `{"type": ...}`。已用 `python3 scripts/api_test/probe_responses.py --anonymous` 对镜像 `synapse-rust:6.3.0-d11575cd2` 重采，`response_schemas.json` 的 register 改为 `stages`；`--check` 复验 51/51 一致。重采同时暴露 `check_doc_metrics.py` 的 `.rs` 行数漂移（562,667→562,672，由 `ac68f194c` 注释新增导致），已同步；`bash scripts/quality/preflight.sh` 整体 EXIT=0 |
| R-3 | P3 E2EE | 远端成员入房仍不写 `device_list` 变更 | `docs/synapse-rust-vs-synapse-comparison.md:339-344` 明确「远程成员入房的等效写入尚无单一入口，未覆盖」；`synapse-services/src/room/membership/` 无 `device_list` 写入 |
| R-4 | P3 验证 | workspace 全量 `nextest` 未跑 | 发布前必须执行 `cargo nextest run --workspace`；当前仅有 `synapse-storage` 全量（1964 项）与定向测试证据 |
| R-5 | P3 验证 | 真实 HTTP E2E 未进 CI | `tests/e2e/user_flow_tests.rs` 全部 `#[ignore]`（需 `E2E_RUN=1` + 运行中的 homeserver），CI 仅执行模拟 e2e（`.github/workflows/ci.yml:1395-1418`）；建议增加 nightly job 启真实 homeserver 跑端到端用户流程 |
| R-6 | P3 供应链 | BE-21 剩余 25 组重复依赖被上游硬锁 | `8ad14e1cf` 已由 31 降到 25 并同步棘轮；其余随上游升级复核（`docs/audit/BACKEND_REMAINING_ISSUES_2026-12-02.md` §0） |
| R-7 | P3 仓储卫生 | `scripts/ci/file_size_baseline` 有未提交改动（并行会话将 `builtin_oidc_provider.rs` ceiling 1573→1566） | 提交前确认归属并与棘轮口径一并复核，避免与本次审计改动混淆 |
| R-8 | P3 文档 | `2026-12-05-bus-01-bus-06-residual.md` 的 28 个复选框仍未回勾 | 实际 Task 2/3/4/5 均已实现并核实（计划顶部已加状态块），仅历史 TDD 记录未勾选，无功能风险 |

已在本轮确认关闭、无需再列入任务的项：`capacity.rs` 与 `src/tasks/mod.rs` 的「阶段 2 待触发 / schedule partition review」过期口径已统一为容量观测；`events` 分区计数 16→32 已由测试固定；`git worktree list` 仅主工作区；preflight 的 API 响应快照与文档度量已修复，`preflight.sh` EXIT=0。

## L.6 2026-12-11 七次复核（`4aa8cd3a1`，90 个提交增量）

- 增量范围：`de13a253b..4aa8cd3a1` 共 **90 个提交**。主要批次：P3-1 死代码清理（6 批，删无路由实现/零引用 pub/poison 机制/SAML IdP CRUD）、E2EE P2-1/2/3（新成员转发历史 megolm 密钥、`key_rotation_pending` 不再累积、`e2ee_key_requests` 周期清理）、可观测性 P2-5（接通 11 个安全/容量指标）、契约 P1-1/2/3/4/5（注册令牌白名单生效、媒体下载真验签、CAS/线程回复包裹结构、复合游标）、ARCH-06（42 处可空 `updated_ts` 收敛 NOT NULL DEFAULT）、CQ-04 大规模文件拆分、依赖安全升级（`serde_json` 1.0.157、`libsqlite3-sys` 0.40、`lettre`/`p521`/`ecdsa`）。
- 工作区：9 个文件未提交（`client_push_service.rs` 拆为 4 个新文件 + `tests.rs`，`file_size_baseline` 删除旧条目）；`cargo fmt --check` 与 `cargo check -p synapse-services --all-features` 通过。本报告按 HEAD 记录，未把 WIP 计入结论。
- 本轮复跑门禁：文件体积、clippy allow、代码重复率（5.30 与基线一致）、配置接线、sleep、shape-only、doc metrics、ts_order、依赖版本分裂（16 组）全部 PASS。
- ARCH-06 核实：统一基线内先 `UPDATE` 回填再 `SET NOT NULL`（如 `e2ee_audit_log.operation`），`check_schema_timestamp_convention.py` 同步；`migrations/README.md` 说明项目未发布、无存量兼容义务，故未新增增量迁移。

| # | 级别 | 问题 / 未完成任务 | 证据与建议 |
| :-- | :-- | :--- | :--- |
| R-1 | ~~P2 运维~~ **已关闭（2026-12-11）** | 分区演练判据统一 + 阶段 2 等规模演练完成 | 判据统一为「有存量部署用生产全量副本；当前未发布无存量部署时，用等规模合成数据（≥100 万行）+ `pg_dump -Fc`/`pg_restore` 副本作等效判据」。阶段 2 实测：100 万 events / 100 万 event_search / 100 万 ETGS / 10 万 SGS；dump 133.8 MB/5.75 s、restore 32.85 s、转换 **35.66 s**（自身锁等待 7.77 s，读请求排队最长 32.19 s、峰值 11）、16 分区且 `ONLY events`=0、行数守恒、索引 1202→970 MB（368 子索引）、验收退出 0、幂等 `nothing to do`、基线重放 7.31 s/0 ERROR、RTO 34.35 s/RPO 0。记录已回填 runbook §9 与 `migrations/README.md`；出现存量部署后须用生产副本重做 |
| R-4 | P3 验证 | 缺一次性全量 `nextest --workspace`（全部 target）记录 | CI 已覆盖 `--workspace --lib --all-features`（`.github/workflows/ci.yml:1010`）与 unit/integration 分片（`:793`、`:1208`、`:1387`），但没有覆盖全部 target 的单次发布前记录；90 个提交后应补跑一次 |
| R-5 | P3 验证 | 真实 HTTP E2E 仍未进 CI | `.github/workflows/ci.yml:1476` 仅注释「需 `E2E_RUN=1` + 运行中的 homeserver」，无 job 设置；CI 只跑模拟 e2e |
| R-9 | P2 发布 | 68 个提交与 9 个 WIP 文件未推送/未提交 | `origin/main` 停在 `a405350d6`，本地领先 68；`client_push_service` 拆分仍在工作区。发布前需收尾、提交并推送 |
| R-10 | P3 回归保护 | 契约变更未被响应快照覆盖 | 快照仅 51 条路由、7 条 2xx；P1-2/3/4/5 涉及的媒体下载、CAS 服务列表、线程回复均不在 archive 中，探针不会报警。建议在按 HEAD 构建的服务器上重采并扩展探针路由，或补契约单测 |
| R-11 | P3 跨仓 | 契约包裹结构变更需同步前端契约产物 | P1-3/4/5 改了 CAS/线程回复响应结构；Tjg 的 `scripts/contract-*.json` 与 `matrix-js-sdk` pin 需同步核对，否则前端解析落空 |
| R-8 | P3 文档 | BUS-01/06 计划 28 个复选框未回勾 | 同前，Task 2/3/4/5 已实现并核实，仅历史 TDD 记录未勾选 |

本轮确认已关闭的既有项：**R-1 分区演练**（口径统一 + 阶段 1/2 等规模演练与记录回填）；**R-3 远端成员 device_list**（`synapse-services/src/room/membership/actions.rs:240-260`，join 提交后写 `record_device_list_change(..., "changed")`，失败记 error 但不回滚入房）；**R-6 BE-21 依赖版本分裂**由 25 组降至 **16 组**（`check_duplicate_deps_ratchet.py` 与基线一致）；依赖侧 6 条 RUSTSEC 与 1 条 yanked（ecdsa）已随升级消除；R-2 探针与文档度量保持绿。
