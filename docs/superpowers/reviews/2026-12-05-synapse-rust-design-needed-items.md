# synapse-rust「需设计」7 项详细设计方案

> 日期: 2026-12-05
> 范围: WEB-07 / WEB-08 / WEB-09 / STO-16 / STO-21 / STO-33 / STO-34
> 状态: **2026-12-06 复核更新** —— WEB-07/08/09、STO-16/21/33 已实施（提交 `df29a0136`/`2e2436175`/`703d079a4`/`d01b8a0da`），STO-34a 已实施（`f54378fb3`）；仅 STO-34b 分区未实施（待容量指标触发）。未完成任务清单见审计报告附录 L。
> 关联: `2026-12-04-synapse-rust-full-audit.md`（J.3 裁决表）、`2026-12-04-synapse-rust-remediation-tracker.md`（第 36-38、78、83、95、96 行）

## 0. 共同前提（决定方案取舍）

| 前提 | 事实 | 对设计的影响 |
|---|---|---|
| 项目状态 | **未发布、无外部用户、无生产数据**（`AGENTS.md` 反冗余铁律 1） | 不存在向后兼容义务；schema 变更优先直接改唯一基线，而非长期双写/在线迁移 |
| 唯一迁移源 | `migrations/00000000_unified_schema_v12.sql` 单基线；新增变更必须折入基线并保持幂等（`migrations/README.md`） | 所有 DDL 方案以「基线可重放」为约束；数据修复走 `scripts/migration/` |
| 迁移器行为 | 内容哈希变化即**整份重放基线**（幂等 DDL + 一条幂等去重 `DELETE`） | 基线内不得出现全表 DML（STO-33 的根因） |
| 分区版本 | PostgreSQL 13+ | 可用声明式分区、`DETACH PARTITION ... CONCURRENTLY`（PG14+ 才支持 CONCURRENTLY，方案中按 PG13 保守处理） |
| 门禁 | fmt / clippy `-D warnings` / nextest lib 全量 / `preflight.sh` | 每个方案必须给出可执行验收命令与测试落点 |

## 1. 总览与实施顺序

| 项 | 优先级 | 主题 | 类型 | 依赖 | 建议批次 |
|---|---|---|---|---|---|
| WEB-07 | P2 | SAML 账号接管（默认允许同名账号 + 无首次绑定确认） | 安全 + 产品流程 | WEB-09（强签名解析） | 批次 2 |
| WEB-08 | P2 | SLO 回包完全不验签 | 安全 | WEB-09 | 批次 2 |
| WEB-09 | P2 | 正则/自实现 XML-DSig，XSW 风险 | 安全底座 | 新增依赖评审 | 批次 1 |
| STO-16 | P2 | thread 表缺外键 | 数据完整性 | 无 | 批次 1 |
| STO-21 | P2 | `beacon_locations` 无外键、清理不级联 | 数据完整性 | 无 | 批次 1 |
| STO-33 | P2 | 基线内全表去重 DML 每次重放 | 迁移性能 | 无 | 批次 1 |
| STO-34 | P2 | `events`/`room_memberships` 无分区；`prev_events`/`auth_events` 与 `event_edges` 冗余 | 架构演进 | STO-33 经验 | 批次 3（分阶段） |

> 严重度沿用审计原文与跟踪清单口径（7 项均为 **P2 / 中危**）；「建议批次」只表示实施顺序（安全底座先行、低风险 DDL 优先），不代表严重度。
>
> 批次 1（低风险、可独立回滚）→ 批次 2（SAML 安全，WEB-09 先行）→ 批次 3（分区/去重架构，需性能基线）。

---

## 2. WEB-07：SAML 登录的账号接管风险

### 2.1 现状与根因

证据（`synapse-services/src/saml_service.rs`）：

- `process_auth_response`（L306）完成验签与 assertion 校验后，进入映射阶段：先按 `(name_id, issuer)` 查 `saml_user_mapping`；无映射时按 `map_user`（约 L549）用 `name_id` / `uid` 属性 / `user_id_template` 生成 localpart，再拼成 `@localpart:server_name`。
- `default_saml_allow_existing_users()` 返回 **`true`**（`synapse-common/src/config/auth.rs:236-238`）。
- `saml_user_mapping` 只有 `UNIQUE (name_id, issuer)`，没有「该 localpart 是否属于他人」的确认步骤，也没有绑定来源/确认时间字段。

根因：**把「IdP 断言的外部身份」直接等同于「本地账号归属」**。当 `name_id` 可被终端用户影响（部分 IdP 允许自定义 NameID、或用邮箱/工号），攻击者只要把自己的 NameID 改成受害者 localpart，就会在首次登录时被自动映射到受害者账号（含管理员），形成账号接管。配置默认 `true` 进一步放大了默认暴露面。

### 2.2 目标不变量

1. 登录路径**永不**因为 `name_id` 生成的 localpart 与既有本地账号相同而自动建立映射。
2. 绑定只允许两种来源：管理员预置映射，或**已通过本地 UIA 认证的用户本人**显式确认。
3. 同一 `(name_id, issuer)` 只能绑定一个本地账号；同一本地账号在同一 IdP 下只能有一个有效绑定。
4. 任何拒绝都必须 fail-closed，且不产生半成品映射。

### 2.3 方案选型

| 方案 | 做法 | 取舍 |
|---|---|---|
| A. 仅改默认值 | `allow_existing_users` 默认 false | 改动最小，但配置一开仍可接管；不满足不变量 2 |
| B. 默认关闭 + 冲突拒绝 | 默认 false；即使开启，命中既有账号且无映射时拒绝并提示 | 无前端改动即可堵住接管；但合法用户无法自助绑定 |
| **C. B + 显式绑定流程（推荐）** | 冲突时签发一次性绑定令牌，用户用本地密码确认后落映射 | 完整满足不变量；需前端一个确认页与一个 API |

推荐 **C**，分两阶段落地：先上 B（安全止血），再上绑定流程（可用性）。

### 2.4 配置与语义

```yaml
saml:
  # 语义收窄：仅表示「已存在映射/已显式绑定的本地账号是否允许登录」
  allow_existing_users: false        # 默认由 true 改为 false
  # 新增：是否允许为不存在的本地账号自动建号（与「接管既有账号」解耦）
  auto_create_users: true
  # 新增：冲突时必须走显式绑定
  require_explicit_binding: true
  # 新增：绑定令牌有效期
  binding_token_ttl_secs: 300
  # 新增：绑定确认页地址（前端路由），ACS 冲突时 302 到此
  binding_url: "https://app.example.com/saml/bind"
```

语义矩阵（无映射时）：

| 目标 localpart | `auto_create_users` | 结果 |
|---|---|---|
| 不存在 | true | 建号 + 建映射（沿用现状） |
| 不存在 | false | 拒绝 `M_SAML_USER_NOT_FOUND` |
| 已存在 | 任意 | 拒绝 `M_SAML_ACCOUNT_CONFLICT`，仅在 `require_explicit_binding=true` 时签发绑定令牌 |

### 2.5 数据模型变更（折入基线）

```sql
-- 绑定令牌：一次一密，只存哈希
CREATE TABLE IF NOT EXISTS saml_pending_bindings (
    id BIGSERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name_id TEXT NOT NULL,
    issuer TEXT NOT NULL,
    device_id TEXT,
    created_ts BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    consumed_at BIGINT,
    CONSTRAINT uq_saml_pending_bindings_token UNIQUE (token_hash),
    CONSTRAINT fk_saml_pending_bindings_user
        FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

-- 同一用户同一 IdP 只允许一个未消费令牌（并发 ACS 去重）
CREATE UNIQUE INDEX IF NOT EXISTS uq_saml_pending_bindings_active
    ON saml_pending_bindings(user_id, issuer)
    WHERE consumed_at IS NULL;

-- 绑定审计与查询
ALTER TABLE saml_user_mapping ADD COLUMN IF NOT EXISTS bound_via TEXT;      -- 'admin' | 'user_confirm'
ALTER TABLE saml_user_mapping ADD COLUMN IF NOT EXISTS bound_ts BIGINT;
CREATE INDEX IF NOT EXISTS idx_saml_user_mapping_user ON saml_user_mapping(user_id);
```

### 2.6 接口设计

1. **ACS 冲突分支**（`GET/POST /_matrix/client/v3/login/saml/callback`）
   - 验签（依赖 WEB-09）→ 发现冲突且 `require_explicit_binding=true`：
     - 生成 32 字节随机令牌，存 `sha256(token)`，TTL = `binding_token_ttl_secs`；
     - 写入用 `INSERT ... ON CONFLICT (user_id, issuer) WHERE consumed_at IS NULL DO UPDATE SET token_hash=EXCLUDED.token_hash, created_ts=EXCLUDED.created_ts, expires_at=EXCLUDED.expires_at`：同一用户重复发起时**覆盖旧令牌**（旧链接失效），避免撞上部分唯一索引；
     - `302` 到 `binding_url#token=<token>`：令牌放在 **URL fragment**（不会随请求发送到服务器、不进入访问日志/Referer），前端读取后立即 `POST /login/saml/bind`，不要持久化到 localStorage；
   - 不签发任何 Matrix access token；不写 `saml_user_mapping`。
2. **绑定确认** `POST /_matrix/client/v3/login/saml/bind`
   - 请求：`{ "token": "...", "auth": { "type": "m.login.password", "identifier": {...}, "password": "..." } }`
   - 校验：令牌存在、未过期、未消费；`auth` 解析出的 `user_id` 必须等于令牌的 `user_id`；本地密码校验（UIA，含失败限速）。
   - 成功：单事务内
     1. `UPDATE saml_pending_bindings SET consumed_at=now WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at > now RETURNING user_id, name_id, issuer`（0 行 = 重放/并发/过期，拒绝）；
     2. `INSERT INTO saml_user_mapping(name_id, issuer, user_id, bound_via, bound_ts) VALUES (...) ON CONFLICT (name_id, issuer) DO NOTHING`；
     3. `SELECT user_id FROM saml_user_mapping WHERE name_id=$1 AND issuer=$2 FOR UPDATE`，**断言等于令牌的 user_id**；不等则整事务回滚并返回 `M_SAML_ACCOUNT_CONFLICT`（绝不允许改绑到他人）。
     4. 成功后签发登录令牌。
   - 失败：**不消费令牌**（允许在 TTL 内重试），但按 `user_id` + IP 计失败次数并限速；统一返回 `M_FORBIDDEN`，不泄露令牌是否存在。
3. **管理员预置**（可选，复用现有 admin 能力）：`PUT /_synapse/admin/v1/saml/mappings`，写 `bound_via='admin'`。

### 2.7 与现有代码的衔接

- `process_auth_response`：在 `get_user_mapping_by_name_id` 之后插入冲突判定，不再直接拼 `@localpart:server` 返回。
- `map_user` 只负责「生成候选 localpart」，不负责决定归属；归属判定上移到 `process_auth_response`。
- 新增 `saml_binding_service.rs`（或在 `saml_service.rs` 内新增方法）承载令牌签发/消费，避免路由层直接写 SQL。
- 审计：复用 `saml_auth_events`，新增 `event_type`：`binding_required` / `binding_success` / `binding_rejected`。

### 2.8 迁移、回滚与兼容

- 项目未发布：新表/新列直接折入 `00000000_unified_schema_v12.sql`，旧开发库通过基线内容哈希重放自动建表。
- 旧开发库若已有错误映射：提供 `scripts/migration/audit_saml_mappings.sql`（只读查询，列出 `saml_user_mapping` 与 `users.creation_ts` 的时序异常），不自动删除。
- 回滚：删除绑定路由与新表即可；配置默认值回滚只影响新登录，不影响已建立的映射。

### 2.9 测试与验收

| 用例 | 断言 |
|---|---|
| 既有账号 + 无映射（`allow_existing_users` 任意取值） | 拒绝；`saml_user_mapping` 行数不变；仅 `require_explicit_binding=true` 时返回令牌 |
| 既有映射 + `allow_existing_users=true` | 允许登录（映射已建立，不是「按 localpart 猜归属」） |
| 既有映射 + `allow_existing_users=false` | 拒绝（`M_FORBIDDEN`，管理员关闭了已存在账号的 SSO 登录） |
| 绑定：正确本地密码 | 映射创建，`bound_via='user_confirm'`，令牌 `consumed_at` 非空 |
| 绑定：错误密码 | 拒绝；映射未创建；限速计数递增 |
| 绑定：令牌过期/重放/换用户 | 全部拒绝 |
| 并发：两次 ACS 同名冲突 | 只允许一个 active 令牌（唯一索引） |
| 已有正确映射的正常登录 | 回归通过，`last_authenticated_ts` 更新 |

验收命令：

```bash
SQLX_OFFLINE=true cargo nextest run -p synapse-services --all-features --lib saml
SQLX_OFFLINE=true cargo nextest run -p synapse-web --features test-utils --all-features --lib saml
```

---

## 3. WEB-08：SLO 回包完全不验签

### 3.1 现状与根因

证据（`synapse-services/src/saml_service.rs`）：

- `initiate_logout`（L401）取 `saml_sessions`、IdP metadata 的 `slo_url`，用 `build_logout_request`（L865）生成 `LogoutRequest`，写 `saml_logout_requests`（`request_id` 唯一），再 `invalidate_session` 并返回重定向 URL。
- `process_logout_response`（L434-458）只做：`decode_saml_response` → `extract_in_response_to`（L1005）→ `get_logout_request` → `process_logout_request` → `invalidate_session`。
- **整条路径没有任何签名校验**；也没有校验 `Issuer`、`StatusCode`、请求是否过期、是否已被消费。

根因：把「能说出一个 `InResponseTo`」当作「IdP 的注销确认」。`request_id` 由本服务器生成，但一旦泄露（日志、Referer、浏览器历史）或被猜测，任何一方都能构造一个未签名回包注销他人会话；更常见的是把 SLO 当成可被 CSRF 触发的副作用接口。

### 3.2 目标不变量

1. 只有**持有 IdP 私钥签名**、且 `InResponseTo` 命中本服务器未消费 `LogoutRequest` 的回包，才能注销对应会话。
2. `InResponseTo` 只能消费一次；消费是原子的。
3. 回包的 `Issuer` 必须等于发起该请求的 IdP；`StatusCode` 必须为 `Success`。
4. IdP 主动发起的注销（无 `InResponseTo`）默认拒绝，除非显式开启并同样验签。
5. 失败响应不泄露「该 request_id 是否存在 / 该会话是否存在」。

### 3.3 方案

新增 `validate_logout_response(xml, binding) -> LogoutValidation`，复用 WEB-09 的严格 XML-DSig 校验器，并补齐业务校验：

```
1. 解析 <LogoutResponse>：Issuer、StatusCode、InResponseTo、Destination（可选）
2. 签名校验（POST binding：内嵌 ds:Signature；Redirect binding：query 签名）
3. Issuer == 该 request 记录的 issuer == IdP metadata entity_id
4. StatusCode == ...:Success（其余状态记录审计但不注销）
5. InResponseTo 非空 → 查 saml_logout_requests(request_id)
   - 必须存在、status='pending'、未过期（created_ts + TTL）
   - session_id / user_id 与请求记录一致
6. 原子消费：
   UPDATE saml_logout_requests
      SET status='processed', processed_at=$now
    WHERE request_id=$1 AND status='pending'
    RETURNING session_id, user_id
   -- 0 行 = 重放/并发，直接拒绝
7. 仅注销 RETURNING 出来的那个 session_id
```

Redirect binding 细节：`SAMLResponse` 为 DEFLATE+base64url，签名覆盖原始 query string 的 `SAMLResponse=<urlencoded>&RelayState=<urlencoded>&SigAlg=<urlencoded>`（字段存在性与顺序按规范），先验签再做解压解析，防止解压炸弹（限制解压后大小，例如 1 MiB）。

### 3.4 配置与数据模型

```yaml
saml:
  want_logout_response_signed: true     # 新增，默认 true，fail-closed
  allow_idp_initiated_logout: false     # 新增，默认 false
  logout_request_ttl_secs: 600          # 新增
  clock_skew_secs: 300                  # 新增（也用于 assertion 时间校验）
```

```sql
-- 复用现有列：status('pending'|'processed'|'rejected')、processed_at
ALTER TABLE saml_logout_requests ADD COLUMN IF NOT EXISTS expires_at BIGINT;
ALTER TABLE saml_logout_requests ADD COLUMN IF NOT EXISTS idp_entity_id TEXT;
CREATE INDEX IF NOT EXISTS idx_saml_logout_requests_pending
    ON saml_logout_requests(status, created_ts) WHERE status = 'pending';
```

`initiate_logout` 写记录时同时写入 `expires_at = now + ttl`、`idp_entity_id`。

### 3.5 错误语义

| 场景 | 返回 | 审计 |
|---|---|---|
| 签名缺失/无效（`want_logout_response_signed=true`） | `M_SAML_SIGNATURE_INVALID`（403） | `logout_rejected` + reason |
| `Issuer` 不匹配 | `M_SAML_LOGOUT_INVALID`（400） | 同上 |
| `InResponseTo` 缺失且未开启 IdP-initiated | `M_SAML_LOGOUT_INVALID`（400） | 同上 |
| `request_id` 不存在/已消费/过期 | 统一 `M_SAML_LOGOUT_INVALID`（400） | 同上 |
| `StatusCode != Success` | 200（幂等确认），不注销 | `logout_failed_status` |
| 正常 | 200 | `logout_success` |

### 3.6 兼容与回滚

- 未发布项目：直接把新校验接入 `process_logout_response`，不保留「跳过验签」分支（反冗余铁律 1）。
- 若担心现有 IdP 未配置 SLO 签名：通过配置 `want_logout_response_signed=false` 临时放行，但代码路径仍执行 Issuer/InResponseTo/一次性消费校验；该配置项需在文档中标注为「仅兼容不支持签名的 IdP」。
- 回滚：恢复 `process_logout_response` 旧实现即可；数据列新增无副作用。

### 3.7 测试与验收

| 用例 | 断言 |
|---|---|
| 未签名回包（默认配置） | 403；会话仍有效 |
| 错误证书签名 | 403；会话仍有效 |
| 正确签名 + 正确 `InResponseTo` | 200；目标会话失效 |
| 重放同一回包 | 第二次 400；不重复注销 |
| `InResponseTo` 指向他人会话 | 400；目标会话不受影响 |
| 过期 `LogoutRequest` | 400 |
| `StatusCode=Requester` | 200 但不注销 |
| Redirect binding 签名被篡改 | 403 |

```bash
SQLX_OFFLINE=true cargo nextest run -p synapse-services --all-features --lib logout
SQLX_OFFLINE=true cargo nextest run -p synapse-web --features test-utils --all-features --lib saml
```

---

## 4. WEB-09：自实现 XML-DSig（正则 + 自写 C14N）

### 4.1 现状与根因

证据（`synapse-services/src/saml_service.rs`）：

- `cached_regex!` 定义 4 条正则：`signature_value_re`、`signed_info_re`、`digest_value_re`、`reference_uri_re`。
- `verify_saml_signature`（L653-806）：用 `contains` 判断「Response/Assertion 有没有签名」→ 正则抽 `SignatureValue`/`SignedInfo`/`DigestValue`/`Reference URI` → `extract_element_by_id` 按字符串找元素 → `canonicalize_xml`（自实现 C14N）→ SHA-256 摘要比对 → `verify_rsa_signature`（L808）只用 `RSA_PKCS1_2048_8192_SHA256`。
- `verify_rsa_signature` 从 metadata 的 base64 证书取 SPKI，交给 `ring` 验签。

根因：XML 签名安全依赖**命名空间感知的解析、规范化与引用解析**三者严格一致。正则与字符串包含无法建立这种一致性，等价于在不可信 XML 上做模式匹配。

### 4.2 具体缺陷（按可利用性排序）

| # | 缺陷 | 后果 |
|---|---|---|
| 1 | `contains("<ds:Signature")` 类判断 + 正则匹配**第一个**签名元素 | XML Signature Wrapping（XSW）：把合法签名移到攻击者控制的断言/元素上，业务读另一个未签名断言 |
| 2 | `Reference URI` 仅按字符串抽 ID，未强制「签名覆盖的正是被消费的 Response/Assertion」 | 签名与断言的绑定关系可被替换 |
| 3 | 自写 C14N 未处理命名空间前缀重写、属性顺序、空元素、注释、CDATA、实体 | 摘要校验可能与 IdP 实现不一致（误拒），或与攻击者构造的等价文档不一致（误放） |
| 4 | 未限制签名/引用数量、未做 ID 唯一性检查 | 多签名混淆、重复 ID 劫持 |
| 5 | 算法仅硬编码 RSA-SHA256，无显式拒绝清单 | 无法阻止 `rsa-sha1` 等已弃用算法（未来扩展时） |
| 6 | 证书只用于取公钥，缺少有效期/用途校验；未与配置证书做严格 pin | 过期或错误证书可能被接受 |
| 7 | 业务校验（Audience/Recipient/Destination/InResponseTo/时间窗）分散在字符串解析上 | 字段缺失或重复时取到错误值 |

### 4.3 方案选型

| 候选 | 优点 | 代价/风险 | 结论 |
|---|---|---|---|
| **`xmlsec`（libxmlsec1 绑定）** | 事实标准实现；C14N、引用解析、XSW 防护成熟；算法覆盖全 | 系统 C 库依赖（Docker/CI 需安装 `libxmlsec1-dev`）；FFI `unsafe` | **首选**（POC 通过后） |
| `samael`（纯 Rust SAML 库） | 纯 Rust；面向 SAML SP；减少 FFI | 版本成熟度需评估；SLO/边界特性覆盖需 POC | 备选 |
| `xmldsig` + `xml-c14n` | 纯 Rust、可组合 | 需自行强制「单签名/单引用/Transform 白名单」，易回退到半自研 | 次选 |
| 保留自研 | 零依赖 | 结构上无法满足 XSW 防护 | **否决** |

决策规则：先做 2 天 POC（同一攻击语料分别跑 `xmlsec` 与 `samael`），若 `xmlsec` 在 CI/Docker 中可稳定构建且性能可接受（单次 < 10 ms），采用 `xmlsec`；否则采用 `samael`。无论选哪个，都通过 trait 隔离：

```rust
pub trait SamlSignatureVerifier: Send + Sync {
    fn verify(&self, xml: &[u8], idp_certs_der: &[Vec<u8>], expect: SignedElement)
        -> Result<VerifiedSamlDocument, SamlSigError>;
}
```

`SignedElement` 明确要求「Response」或「Assertion」，避免调用方自行决定消费哪一段。

### 4.4 强制不变量（实现清单）

1. **证书 pin**：只用 `saml_identity_providers` 配置的证书（支持轮换期多证书）；忽略文档内 `KeyInfo` 自带证书。
2. **算法白名单**：签名 `rsa-sha256|rsa-sha384|rsa-sha512`；摘要 `sha256|sha384|sha512`；其余（含 SHA-1）一律拒绝。
3. **单签名单引用**：被校验元素上恰好 1 个 `ds:Signature`，其中恰好 1 个 `ds:Reference`；`Reference URI` 必须等于该元素 `ID`（`#<id>`），拒绝空 URI、`xpointer`、外部 URI。
4. **ID 唯一**：全文档 `ID` 属性去重，重复即拒绝。
5. **Transform 白名单**：仅 `enveloped-signature` + `exclusive-c14n`（或 `c14n11`）；拒绝 XPath/XSLT/Base64 等。
6. **C14N**：使用库实现，禁止注释（`WithComments` 关闭）；统一一种规范化算法。
7. **解析加固**：禁用 DTD/外部实体（XXE）、限制文档大小（如 1 MiB）与嵌套深度。
8. **证书校验**：`notBefore <= now <= notAfter`（允许 `clock_skew_secs`）；证书用途/KeyUsage 若可获取则校验 digitalSignature。
9. **业务字段**（签名通过后、以解析树为准，禁止再用正则）：`Issuer`、`Audience == SP entityID`、`Destination == ACS URL`、`SubjectConfirmationData.Recipient == ACS URL`、`InResponseTo == 待消费请求`、`NotBefore/NotOnOrAfter`（含 skew）、`SessionNotOnOrAfter`。
10. **断言重放**：`Assertion ID` 在 TTL 内只消费一次（复用 `saml_pending_requests` 的原子消费，另加内存/DB 重放表可选）。
11. **删除**：4 条正则、`extract_element_by_id`、`canonicalize_xml`、`verify_rsa_signature` 的手写实现全部删除，不留「旧路径」开关（反冗余铁律 1）。

### 4.5 依赖与构建影响

- 若选 `xmlsec`：
  - `Cargo.toml` 增加 `xmlsec = { version = "...", features = ["static"]? }`（具体以 POC 为准）；
  - Dockerfile / CI 镜像安装 `libxmlsec1-dev`、`pkg-config`；
  - `cargo deny` 增加对新依赖的 license/advisory 检查；
  - 交叉编译与 macOS 本地开发需在 `README`/脚本中补充安装说明。
- 若选 `samael`：仅 Cargo 依赖，无系统库；需评估其 `quick-xml` 版本与仓库现有 `quick-xml 0.41` 是否重复（`cargo tree -d`）。
- 版本只在根 `[workspace.dependencies]` 声明一次，成员 `workspace = true`（项目规则 §18.5）。

### 4.6 测试计划

建立 `tests/fixtures/saml/` 攻击语料（每条 XML 用注释标注期望结果）：

| 语料 | 期望 |
|---|---|
| 合法 Response（签名覆盖 Response） | 通过 |
| 合法 Response（签名覆盖 Assertion） | 通过 |
| XSW：签名元素被移动、业务断言替换 | 拒绝 |
| 重复 `ID` | 拒绝 |
| `Reference URI` 指向不存在/其他元素 | 拒绝 |
| 注释注入改变 C14N 结果 | 拒绝 |
| `rsa-sha1` / `sha1` 摘要 | 拒绝 |
| 过期证书 / 错误证书 | 拒绝 |
| 缺失 `Audience` 或 `Recipient` 不匹配 | 拒绝 |
| 时间窗外（含 skew 边界） | 拒绝/通过各一例 |
| 超大文档 / 带 DTD 实体 | 拒绝（不 panic、不 OOM） |

测试落点：`synapse-services` 单测（verifier 层）+ `synapse-web` 集成（回调端到端，使用 mock IdP 提供固定 XML）。POC 阶段先用同一语料跑候选库，确保负例全部拒绝后再替换生产实现。

### 4.7 验收

```bash
SQLX_OFFLINE=true cargo nextest run -p synapse-services --all-features --lib saml
SQLX_OFFLINE=true cargo nextest run -p synapse-web --features test-utils --all-features --lib saml
cargo tree -d --workspace | grep -E 'quick-xml|xml'   # 无新增版本分裂
```

性能：单次完整校验 P95 < 10 ms（本机基准，记录在测试报告）。

---

## 5. STO-16：thread 相关表缺外键

### 5.1 现状核对（以基线为准）

| 表 | room FK | user FK | 备注 |
|---|---|---|---|
| `thread_subscriptions` | **无** | **无** | 仅 `UNIQUE (room_id, thread_id, user_id)`；`id BIGSERIAL PK` |
| `thread_relations` | 有（`fk_thread_relations_room` CASCADE） | 不适用 | 该表**没有 `user_id` 列**；`UNIQUE (room_id, event_id, relation_type)` |
| `thread_read_receipts` | 有（CASCADE） | 有（CASCADE） | 可作为目标范式 |

> 订正：审计条目把 `thread_relations` 也列为「缺 room/user FK」，实测其 room FK 已存在、且无 `user_id` 列。**实际缺口只有 `thread_subscriptions` 的 room + user 两个外键**。本设计按实测收窄范围。

### 5.2 目标不变量

1. `thread_subscriptions.room_id` 必须存在于 `rooms`，`user_id` 必须存在于 `users`。
2. 删除房间或用户时，订阅随 `ON DELETE CASCADE` 清理，不产生孤儿。
3. 新写入在任何路径（含批量/内部 API）都被数据库约束兜底。

### 5.3 方案

**新库**：直接在基线建表语句内声明约束与索引。

```sql
CREATE TABLE IF NOT EXISTS thread_subscriptions (
    ...
    CONSTRAINT uq_thread_subscriptions UNIQUE (room_id, thread_id, user_id),
    CONSTRAINT fk_thread_subscriptions_room
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE,
    CONSTRAINT fk_thread_subscriptions_user
        FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

-- 用户删除的级联需要 user_id 索引；room_id 已由唯一索引前缀覆盖
CREATE INDEX IF NOT EXISTS idx_thread_subscriptions_user ON thread_subscriptions(user_id);
```

**存量库（基线重放）**：追加幂等 `DO` 块，用 `NOT VALID` 避免每次重放全表校验；校验放到一次性脚本。

```sql
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_thread_subscriptions_room'
          AND conrelid = 'thread_subscriptions'::regclass
    ) THEN
        ALTER TABLE thread_subscriptions
            ADD CONSTRAINT fk_thread_subscriptions_room
            FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE NOT VALID;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_thread_subscriptions_user'
          AND conrelid = 'thread_subscriptions'::regclass
    ) THEN
        ALTER TABLE thread_subscriptions
            ADD CONSTRAINT fk_thread_subscriptions_user
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE NOT VALID;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_thread_subscriptions_user ON thread_subscriptions(user_id);
```

### 5.4 孤儿清理（一次性脚本，不进基线）

新增 `scripts/migration/cleanup_thread_orphans.sql`：

```sql
-- 先看规模
SELECT count(*) FROM thread_subscriptions ts
WHERE NOT EXISTS (SELECT 1 FROM rooms r WHERE r.room_id = ts.room_id)
   OR NOT EXISTS (SELECT 1 FROM users u WHERE u.user_id = ts.user_id);

-- 分批删除，避免长事务
DELETE FROM thread_subscriptions ts
WHERE ts.id IN (
    SELECT ts2.id FROM thread_subscriptions ts2
    WHERE NOT EXISTS (SELECT 1 FROM rooms r WHERE r.room_id = ts2.room_id)
       OR NOT EXISTS (SELECT 1 FROM users u WHERE u.user_id = ts2.user_id)
    LIMIT 10000
);

-- 清理完成后提升为已校验约束
ALTER TABLE thread_subscriptions VALIDATE CONSTRAINT fk_thread_subscriptions_room;
ALTER TABLE thread_subscriptions VALIDATE CONSTRAINT fk_thread_subscriptions_user;
```

脚本可重复执行（每次最多删 10000 行），循环到删除 0 行为止；前提是基线重放已用 `NOT VALID` 加上约束，清理干净后再 `VALIDATE`（否则校验失败）。

### 5.5 写入路径核查

`thread_subscriptions` 的写入点（服务层/路由层）需要确认在插入前已校验用户是房间成员（FK 只能保证用户/房间存在，不保证成员关系）。本项不引入「成员关系」约束（那属于业务规则，放服务层），避免把成员校验耦合进订阅表。

### 5.6 回滚

```sql
ALTER TABLE thread_subscriptions DROP CONSTRAINT IF EXISTS fk_thread_subscriptions_user;
ALTER TABLE thread_subscriptions DROP CONSTRAINT IF EXISTS fk_thread_subscriptions_room;
DROP INDEX IF EXISTS idx_thread_subscriptions_user;
```

回滚只放宽约束，不丢数据。

### 5.7 测试与验收

| 用例 | 断言 |
|---|---|
| 插入不存在 room 的订阅 | `23503` 外键错误 |
| 插入不存在 user 的订阅 | `23503` 外键错误 |
| 删除房间 | 该房间订阅全部消失 |
| 删除用户 | 该用户订阅全部消失 |
| 正常订阅/取消订阅 | 回归通过 |

```bash
python3 scripts/check_migration_consistency.py
python3 scripts/check_baseline_consolidation.py
# 用例随实施新增（`integration` 目标要求 features，必须带 --all-features）
SQLX_OFFLINE=true cargo nextest run --all-features --test integration thread_subscription_fk
```

---

## 6. STO-21：`beacon_locations` 无外键、过期清理不级联

### 6.1 现状与根因

- `beacon_info.event_id TEXT NOT NULL UNIQUE`（UNIQUE 可作为 FK 目标）。
- `beacon_locations.beacon_info_id TEXT NOT NULL`，**没有任何 `REFERENCES`**。
- `synapse-storage/src/beacon.rs` 的 `cleanup_expired_beacons`（L493-508）的过期清理只执行：

```sql
DELETE FROM beacon_info WHERE expires_at IS NOT NULL AND expires_at < $1
```

不删除 `beacon_locations`，每次清理都会留下永久孤儿行（位置数据持续增长，且可能被按 `beacon_info_id` 查询的路径读到）。

根因：两层缺失——**没有数据库级引用完整性**，且**清理逻辑假设级联存在**。

### 6.2 目标不变量

1. `beacon_locations.beacon_info_id` 必须指向存在的 `beacon_info.event_id`。
2. `beacon_info` 删除时，其位置记录自动删除（CASCADE）。
3. 过期清理是**有界批处理**，不产生长事务/长锁。
4. 历史孤儿被一次性清空，且清理可观测（计数 + 日志 + 指标）。

### 6.3 方案

**基线 DDL**：

```sql
-- 新库：建表时直接声明
CREATE TABLE IF NOT EXISTS beacon_locations (
    ...
    CONSTRAINT fk_beacon_locations_info
        FOREIGN KEY (beacon_info_id) REFERENCES beacon_info(event_id) ON DELETE CASCADE
);

-- 级联删除与按 beacon 查询都需要该索引
CREATE INDEX IF NOT EXISTS idx_beacon_locations_info
    ON beacon_locations(beacon_info_id);
```

**存量库（幂等追加）**：

```sql
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_beacon_locations_info'
          AND conrelid = 'beacon_locations'::regclass
    ) THEN
        ALTER TABLE beacon_locations
            ADD CONSTRAINT fk_beacon_locations_info
            FOREIGN KEY (beacon_info_id) REFERENCES beacon_info(event_id)
            ON DELETE CASCADE NOT VALID;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_beacon_locations_info
    ON beacon_locations(beacon_info_id);
```

`NOT VALID` 只跳过存量检查；**新删除/新插入从生效起即受约束**，因此「先加约束」不会让孤儿继续增长。

### 6.4 清理逻辑改造

```rust
// 伪代码：有界循环，直到无过期行
const BATCH: i64 = 1000;
loop {
    let deleted = sqlx::query_scalar::<_, i64>(
        r#"
        WITH expired AS (
            SELECT event_id FROM beacon_info
            WHERE expires_at IS NOT NULL AND expires_at < $1
            ORDER BY expires_at
            LIMIT $2
        )
        DELETE FROM beacon_info b
        USING expired e
        WHERE b.event_id = e.event_id
        RETURNING 1
        "#
    )
    .bind(now)
    .bind(BATCH)
    .fetch_all(&pool)
    .await?
    .len();

    metrics.beacon_expired_deleted.add(deleted as u64);
    if deleted == 0 { break; }
    tokio::task::yield_now().await; // 让出调度，避免长占连接
}
```

要点：

- `ORDER BY expires_at` 走 `(expires_at)` 索引（若无则补 `CREATE INDEX ... WHERE expires_at IS NOT NULL`）。
- 依赖 FK CASCADE 删 `beacon_locations`；若某环境尚未加 FK，清理语句需退化为显式两条 DELETE（本仓库未发布，统一按已加 FK 处理，不加兼容分支）。
- 记录 `beacon_orphans_remaining` 指标便于观察收敛。

### 6.5 历史孤儿清理（一次性）

`scripts/migration/cleanup_beacon_orphans.sql`：

```sql
SELECT count(*) FROM beacon_locations l
WHERE NOT EXISTS (SELECT 1 FROM beacon_info i WHERE i.event_id = l.beacon_info_id);

DELETE FROM beacon_locations l
WHERE l.ctid IN (
    SELECT l2.ctid FROM beacon_locations l2
    WHERE NOT EXISTS (SELECT 1 FROM beacon_info i WHERE i.event_id = l2.beacon_info_id)
    LIMIT 10000
);

ALTER TABLE beacon_locations VALIDATE CONSTRAINT fk_beacon_locations_info;
```

（若 `beacon_locations` 没有合适唯一列，用 `ctid` 分批；每批提交。）

### 6.6 回滚

```sql
ALTER TABLE beacon_locations DROP CONSTRAINT IF EXISTS fk_beacon_locations_info;
DROP INDEX IF EXISTS idx_beacon_locations_info;
```

回滚后清理逻辑仍按批处理删除 `beacon_info`，只是不再级联（需同时回退清理代码，避免再次产生孤儿）。

### 6.7 测试与验收

| 用例 | 断言 |
|---|---|
| 插入不存在 `beacon_info_id` 的位置 | `23503` |
| 删除 `beacon_info` | 对应 `beacon_locations` 全部消失 |
| 过期清理（3 条过期 + 2 条未过期） | 只删 3 条，且位置记录同步消失 |
| 过期行 > 2 个批次 | 循环清理干净，每批 ≤ BATCH |
| 历史孤儿脚本 | 清理后 `VALIDATE` 成功 |

```bash
python3 scripts/check_migration_consistency.py
SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib beacon
```

---

## 7. STO-33：基线内全表去重 DML 每次重放

### 7.1 现状与成本

基线（`00000000_unified_schema_v12.sql` 约 L3730-3737）在创建 `uq_notifications_user_event_unread` 前执行一次自连接去重：

```sql
DELETE FROM notifications a
USING notifications b
WHERE a.id > b.id
  AND a.user_id = b.user_id
  AND a.event_id = b.event_id
  AND a.event_id IS NOT NULL
  AND COALESCE(a.is_read, FALSE) = FALSE
  AND COALESCE(b.is_read, FALSE) = FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_event_unread
    ON notifications(user_id, event_id)
    WHERE COALESCE(is_read, FALSE) = FALSE AND event_id IS NOT NULL;
```

基线注释已说明：写入端 `record_room_event_notifications` **已经**带 `ON CONFLICT DO NOTHING`，这条 DML 只是为历史重复兜底。

迁移器的语义是「基线内容哈希变化 → **整份重放**」。因此每次改基线（哪怕只加一个索引）都会重跑这条 DML：

- 成本随 `notifications` 行数增长（自连接 + 删除 + WAL + vacuum 压力）；
- 与「基线应只有幂等 DDL」的约定冲突（`migrations/README.md` 目前把它列为特例）；
- 在只读副本/受限权限环境中可能直接失败。

### 7.2 目标

1. 基线重放只做 DDL，时间与表数据量弱相关。
2. 唯一性由**唯一索引**保证，而不是靠一次性去重。
3. 写入路径从源头避免重复，冲突语义明确。
4. 仍为历史开发库提供可重复执行的一次性清理脚本。

### 7.3 方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 加存在性守卫 | `DO $$ IF EXISTS(重复) THEN DELETE ... END IF $$` | 仍需聚合扫描，只是少一次删除；治标 |
| **B. 移出基线** | 基线只留 `CREATE UNIQUE INDEX IF NOT EXISTS`；去重进 `scripts/migration/` | 推荐；符合未发布项目的无兼容义务 |
| C. 写入端去重 | `INSERT ... ON CONFLICT DO NOTHING` | **已实现**（`record_room_event_notifications`），只需保留并加测试 |
| D. 分区/异步清理 | 定时任务删除重复 | 过度设计，且唯一索引仍会阻塞 |

采用 **B**；C 保持现状并对齐部分唯一索引谓词。

### 7.4 实施步骤

1. **改基线**：删除上述 `DELETE`，保留唯一索引：

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_event_unread
    ON notifications(user_id, event_id)
    WHERE COALESCE(is_read, FALSE) = FALSE AND event_id IS NOT NULL;
```

> 唯一索引定义必须与现有基线**逐字一致**（部分索引的谓词参与 `ON CONFLICT` 推断）。

2. **新增一次性脚本** `scripts/migration/dedupe_notifications.sql`：

```sql
BEGIN;
WITH dup AS (
    SELECT id,
           row_number() OVER (
               PARTITION BY user_id, event_id
               ORDER BY id
           ) AS rn
    FROM notifications
    WHERE COALESCE(is_read, FALSE) = FALSE AND event_id IS NOT NULL
)
DELETE FROM notifications n
USING dup
WHERE n.id = dup.id AND dup.rn > 1;
COMMIT;
```

脚本可重复执行（第二次 0 行）；执行后 `CREATE UNIQUE INDEX` 才能成功。

3. **写入路径核对**（已实现，补测试即可）：`record_room_event_notifications` 的 `ON CONFLICT DO NOTHING` 必须与上面的部分索引谓词一致：

```sql
INSERT INTO notifications (user_id, event_id, is_read, ...)
VALUES (...)
ON CONFLICT (user_id, event_id)
    WHERE COALESCE(is_read, FALSE) = FALSE AND event_id IS NOT NULL
DO NOTHING;
```

核对点：①冲突目标列与部分谓词完全匹配；②`event_id IS NULL` 的行不参与唯一约束；③并发插入同 `(user_id, event_id)` 只留一条。

4. **文档与检查**：
   - `migrations/README.md` 把「唯一基线可含一条幂等去重 DELETE」改为「基线**只允许 DDL**；数据修复放 `scripts/migration/`」；
   - `scripts/check_migration_consistency.py` 增加规则：基线中不得出现 `DELETE/UPDATE/INSERT`（白名单：`INSERT` 到 `schema_migrations` 之外一律拒绝）。
   - 旧开发库升级说明：先跑 `dedupe_notifications.sql`，再让迁移器重放；否则会在 `CREATE UNIQUE INDEX` 处失败（fail loudly，可接受）。

### 7.5 回滚

- 基线回滚：恢复旧 DML 无意义；如需恢复，仅把脚本内容粘回基线并删除脚本。
- 数据回滚：去重不可逆，需依赖备份（迁移 README 的生产回滚口径即恢复备份）。

### 7.6 测试与验收

| 用例 | 断言 |
|---|---|
| 全新库执行基线 | 成功；无 `notifications` DML 痕迹 |
| 构造 3 条重复 → 跑脚本 | 剩 1 条；再跑一次不变 |
| 有重复但未跑脚本 → 重放基线 | 在唯一索引处失败并给出明确错误 |
| 并发两次插入同 `(user_id,event_id)` | 只有 1 条 |
| 基线重放耗时 | 与 `notifications` 行数无关（对比 0 行 / 10 万行） |

```bash
python3 scripts/check_migration_consistency.py
python3 scripts/check_baseline_consolidation.py
docker/db_migrate.sh migrate && docker/db_migrate.sh migrate   # 连续两次重放
```

---

## 8. STO-34：事件表冗余存储与分区演进

> 状态（2026-12-06 复核更新）：**34a 已实施**（main 提交 `f54378fb3`，其来源为分支 `fix/sto-34a` 的 `44af88d5e`：删除 `event_edges`，JSONB 为 DAG 唯一保真源，新增 GIN 索引；验收证据见跟踪清单第 100 行）。**34b 未实施**：§8.5-8.7 的分区方案仍以容量指标为前提，当前无触发性数据。

本项包含两个独立子问题，必须拆开决策：

- **34a 冗余**：`events.prev_events` / `events.auth_events`（JSONB）与 `event_edges`（关系表）重复表达同一事实。
- **34b 分区**：`events` / `room_memberships` 无分区，单表无限增长。

### 8.1 34a 实施前现状

> 下表及其行号描述的是 **34a 实施前**的基线状态，用于说明问题成因；实施后这些行号已随删表失效。

| 事实 | 证据 |
|---|---|
| `events.prev_events`、`events.auth_events` 为 JSONB | 基线 `events` 建表（约 L355-356） |
| `event_edges(event_id, prev_event_id)`，PK 两列，两个 FK 均 CASCADE，**无 ordinal** | 基线建表 L1812-1818（`fk_event_edges_event`）；`prev_event_id` 侧 FK 由 DO 块动态维护（L5522-5564，`fk_event_edges_prev`，NOT VALID → VALIDATE）；索引 `idx_event_edges_prev_room`（L5567） |
| 写入时两者同时落库 | `synapse-storage/src/event/create.rs` 同时写 JSONB 与 `event_edges` |
| 读取时两者并用 | `event/dag.rs` 用 `event_edges` 做邻接查询；`depth.rs`/`state.rs` 等读 JSONB 列 |
| `event_edges` **只存 prev，不存 auth** | 表结构只有 `prev_event_id` |

关键约束：Matrix 事件 ID / 签名覆盖的原始 JSON 中，数组**顺序**是语义的一部分。若要删除 JSONB 列，必须能无损重建 `prev_events` 与 `auth_events` 的原始顺序；`event_edges` 目前两者都做不到（无 ordinal、无 auth 边）。

### 8.2 34a 方案对比

| 方案 | 做法 | 成本 | 风险 | 结论 |
|---|---|---|---|---|
| A. 保留双写，加一致性校验 | 维持现状 + 定期对账测试 | 低 | 冗余仍在（写放大、双份存储） | 兜底 |
| **B. JSONB 为权威，删除 `event_edges`** | 邻接查询改 `prev_events @> jsonb_build_array($1)`（GIN）；删除表与 2 个 FK | 中（11 个生产文件、约 50 行引用） | GIN 写放大；失去「父事件必须存在」的 FK；需基准验证 | **推荐** |
| C. `event_edges` 为权威，删除 JSONB | 增加 `ordinal` + `auth_event_edges`，重建数组；改约 50 处读点 | 高 | 保真风险高（顺序/签名）；改动面大 | 不建议 |
| D. 保留双写并声明为「派生索引」 | 文档化 + 一致性测试 | 低 | 未真正去重 | 次选 |

推荐 **B**，理由：

1. JSONB 是**保真源**（原始数组顺序、auth/prev 都在），删除它风险最高；
2. `event_edges` 只覆盖 prev，本身就是不完整的第二份事实；
3. 反向 DAG 查询可用 `prev_events` 的 GIN 索引服务，避免维护两张表；
4. 项目未发布，可直接改基线，无在线双写负担。

### 8.3 34a 实施步骤（分三小步，可独立回滚）

1. **基线加索引**（先于删除）：

```sql
CREATE INDEX IF NOT EXISTS idx_events_prev_events_gin
    ON events USING GIN (prev_events jsonb_path_ops);
```

2. **改写读路径**（`event/dag.rs` 等）：

```sql
-- 旧：SELECT event_id FROM event_edges WHERE prev_event_id = $1
SELECT event_id FROM events
WHERE prev_events @> jsonb_build_array($1::text);

-- 旧：正向遍历 prev 列表
SELECT e.event_id
FROM events e, jsonb_array_elements_text(e.prev_events) AS p(prev_id)
WHERE e.event_id = $1;
```

同步修改其余引用（实施前实测：`synapse-storage/src/monitoring.rs` 12 行、`schema_health_check.rs` 9 行，另有 `create.rs`/`writer.rs`/`dag.rs`/`graph_metadata`/联邦成员与事件路由等）。

3. **停止写入并删除表**：

- 删除 `create.rs`/`writer.rs` 中对 `event_edges` 的 INSERT；
- 基线删除 `CREATE TABLE event_edges`（原 L1812-1818）、`fk_event_edges_prev` 的 DO 块（原 L5496-5564）与 `idx_event_edges_prev_room`（原 L5567），即两个 FK 一并消失；
- 删除 `event_edges` 上的孤儿清理/对账脚本与相关守卫。实施时 scripts 侧需清理的是 `ci/test_ddl_allowlist`、`db_capacity_assessment.sql`（2 个文件已清理）；`ci/sqlx_dynamic_ratio_baseline` 属**变更日志类**文件，保留记录基线变更原因的历史注释不算残留。本仓库**不存在** `monitoring/` 目录，该项不适用；
- 删除相关测试夹具与 SQLx 缓存条目（`cargo sqlx prepare`）。

### 8.4 34a 验证

| 用例 | 断言 |
|---|---|
| 建事件后反向查子事件 | 表删除后无法与旧 `event_edges` 并行对拍；改由 `db_tests::test_create_event_with_graph_with_prev_events` 断言 `prev_events` 顺序保真、且每个父事件反向查询恰好命中该子事件，并以 `test_get_missing_events_between_walks_dag` 覆盖 DAG 回溯 |
| 深度/状态回溯 | `depth.rs`/`state.rs` 回归通过 |
| 联邦入站事件（多 prev） | prev 顺序保持，事件 ID 复算一致 |
| 查询计划 | 反向查询走 `idx_events_prev_events_gin`（`EXPLAIN` 记录见修复报告 L125；未固化为可复跑脚本） |

```bash
SQLX_OFFLINE=true cargo nextest run -p synapse-storage --all-features --lib event
SQLX_OFFLINE=true cargo nextest run --all-features --test integration federation_event
```

---

### 8.5 34b 分区：硬约束分析

PostgreSQL 声明式分区的三条硬约束决定了可行方案：

1. **主键/唯一约束必须包含全部分区键**；
2. **外键只能引用「包含分区键的唯一约束」**，因此分区表无法被 `REFERENCES events(event_id)` 引用；
3. 分区裁剪依赖查询条件命中分区键，否则退化为扫描全部分区。

实测基线：**5 个外键**引用 `events(event_id)`（`grep -c "REFERENCES events(event_id)"`）。这意味着一旦 `events` 按 `origin_server_ts` 或 `stream_ordering` 分区，这 5 个 FK 必须删除或改造；`room_memberships` 则没有入向外键，约束负担小得多。

### 8.6 34b 方案对比

| 表 | 方案 | 优点 | 代价 | 结论 |
|---|---|---|---|---|
| `room_memberships` | **HASH(room_id) 16/32 分区** | 唯一键 `(room_id,user_id)` 天然含分区键；按房间查询可裁剪；无入向 FK | 按 user 查询扫全部分区；PK 改为 `(room_id,id)` | **优先实施** |
| `events` | RANGE(origin_server_ts) 月分区 | 时间范围/保留期直观 | 时间戳可被联邦伪造（分区爆炸）；需删 5 个 FK；查询多为 stream_ordering 分页，裁剪不一定命中 | 不推荐 |
| `events` | **RANGE(stream_ordering) 月分区** | stream_ordering 由本服务器单调分配，不可伪造；分页查询天然命中；按分区 DROP 做保留期 | 需删 5 个 FK；event_id 全局唯一需旁路表；按 origin_server_ts 的范围查询需跨分区 | **若必须分区，选它** |
| `events` | HASH(room_id) | 按房间裁剪好 | 无法按时间删分区；PK 需含 room_id，FK 同样不可用 | 不推荐 |
| `events` | 不分区 + 归档表 | 零 FK/唯一键破坏；可先落地 | 热表仍增长；归档需处理依赖表 | **当前推荐** |

> **实施修订（2026-12-07，提交 `4f720316f`）**：`events` 已直接落地为 `PARTITION BY HASH (event_id)`（16 分区），未采用上表「若必须分区选 RANGE(stream_ordering)」的建议，也未等待 §8.7 的 50 GiB 容量门禁。决策理由（以实现为准）：
>
> 1. `pk_events (event_id)` 天然包含分区键，HASH(event_id) 下主键合法；RANGE(stream_ordering) 需改主键并引入 `event_ids` 旁路表。
> 2. 4 个入向外键（`event_search` / `event_to_state_groups` / `state_group_state` / `state_groups`）与自引用 `fk_events_redacted_by` 保持有效；RANGE 方案需删除这 5 个 FK 并改为应用层校验。
> 3. 生产侧 `INSERT … ON CONFLICT (event_id)` 语义不变；RANGE 方案需改写写入协议（旁路表判重）。
> 4. 代价：按 `room_id` 的时间线查询会跨 16 分区 `MergeAppend`，依赖各分区 `idx_events_room_ts` 的有序合并；已由 `EXPLAIN`/验收脚本与容量报表观测。
>
> 因此本文 §8.6 的 RANGE 结论与 §8.7 阶段 2 方案**已被上述实现取代**；RANGE 方案保留为历史备选，不再作为待实施路线。转换脚本与验收：`scripts/migration/partition_events.sql`、`verify_events_partitioning.sql`；staging 演练口径见 `docs/runbook/STO34B_PARTITION_STAGING_DRILL.md` §11。

### 8.7 推荐路线（分三阶段，按度量触发）

**阶段 0：先做 34a**（删 `event_edges`、加 GIN），并建立基线指标：`events` 表大小、行数、p95 时间线查询延迟、autovacuum 频率。**未达到阈值不做分区。**

**阶段 1：`room_memberships` HASH 分区**（收益确定、约束风险低）

```sql
-- 新库直接建分区表（未发布，无在线迁移负担）
CREATE TABLE room_memberships (
    id BIGINT NOT NULL DEFAULT nextval('room_memberships_id_seq'),
    room_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    membership TEXT NOT NULL,
    ...
    PRIMARY KEY (room_id, id),
    CONSTRAINT uq_room_memberships_room_user UNIQUE (room_id, user_id),
    CONSTRAINT fk_room_memberships_room FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE,
    CONSTRAINT fk_room_memberships_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) PARTITION BY HASH (room_id);

CREATE TABLE room_memberships_p0 PARTITION OF room_memberships
    FOR VALUES WITH (MODULUS 16, REMAINDER 0);
-- ... p1..p15（脚本生成，勿手抄）
```

配套改造：

- 所有 `WHERE room_id = $1` 查询自动裁剪；`WHERE user_id = $1` 的查询需在各分区上建 `(user_id, membership)` 索引（分区表上的 `CREATE INDEX` 会自动下推到每个分区）。
- `id` 改为独立 sequence + 默认值（分区表上的 `BIGSERIAL` 行为依赖版本，显式 sequence 更稳）。
- 统计/健康检查 SQL 按分区聚合。

**阶段 2：`events` 分区（已于 2026-12-07 以 HASH(event_id) 直接落地，见 §8.6 实施修订；以下 RANGE 方案仅作历史备选，不再执行）**

采用 `RANGE(stream_ordering)`，并做三件事：

1. **全局唯一旁路表**（替代被分区打散的唯一约束）：

```sql
CREATE TABLE event_ids (
    event_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    stream_ordering BIGINT NOT NULL
);
```

写入事件时在同一事务执行 `INSERT INTO event_ids ... ON CONFLICT (event_id) DO NOTHING RETURNING event_id`：**无返回行**即该 `event_id` 已存在（重复事件，按幂等处理）；有返回行才继续写分区表。按 `event_id` 查询先取 `stream_ordering` 再定位分区。

2. **删除 5 个 `REFERENCES events(event_id)`**，改为应用层校验 + 事件写入路径的显式检查。注意 Matrix 允许 DAG 缺口（missing prev events），严格 FK 本身与协议语义存在张力，删除 FK 不必然是退步，但必须在设计评审中逐条确认这 5 张表的读路径能容忍「父事件尚未到达」。
3. **分区运维**：按月预建分区（定时任务，提前 2 个月）；保留期用 `DROP TABLE <old partition>`（瞬时、无 vacuum 压力）；监控分区数量与最小/最大 `stream_ordering`。

```sql
CREATE TABLE events (
    ...
    PRIMARY KEY (event_id, stream_ordering)
) PARTITION BY RANGE (stream_ordering);

CREATE TABLE events_p2026_12 PARTITION OF events
    FOR VALUES FROM (1000000) TO (2000000);   -- 边界由运维脚本按实际 stream_ordering 生成
```

**若不做分区**：至少实现「归档表 + 分批迁移」——`events_archive`（同构、无 FK、可按月分区），后台任务把冷数据搬入；但依赖表（reactions/threads/receipts 等）引用了 `events`，删除热行会受 FK 限制，必须同步定义这些表的保留策略。这是产品决策，不能只由存储层决定。

### 8.8 回滚

- 阶段 1 回滚：新建非分区表 → `INSERT ... SELECT` → 重命名切换（未发布环境可直接重建）。
- 阶段 2 回滚：保留旧 `events` 表直到新表验证通过；回滚即切回旧表名 + 丢弃 `event_ids`。
- 所有分区变更都必须先在**全量数据副本**上演练，记录 DDL 耗时与锁等待。
  **2026-12-11 口径统一**：有存量生产部署时必须用生产最近一次逻辑备份；项目当前未发布、
  无存量部署（`AGENTS.md` 铁律 1），以等规模合成数据 + `pg_dump -Fc` / `pg_restore` 全量副本
  作为等效判据，记录须注明「无生产副本（未发布）」，出现存量部署后必须重做。
  详见 `docs/runbook/STO34B_PARTITION_STAGING_DRILL.md`；阶段 1（2026-12-06）与阶段 2
  （2026-12-11，100 万 events 等规模副本）均已完成等效演练；阶段 2 实测转换 35.66 s、
  转换等待 7.77 s、读请求排队最长 32.19 s、RTO 34.35 s。

### 8.9 监控与验收

| 指标 | 阈值/动作 |
|---|---|
| `events` 表大小 / 行数 | 阶段 2 已落地（HASH(event_id)）；该指标改为**容量观测**，不再作为分区触发条件 |
| 时间线分页 p95 | 超过 150 ms 连续 7 天 → 检查索引/分区 |
| autovacuum 单轮时长 | 超过 5 min → 考虑分区 |
| 分区数量 | 超过 36 个月分区 → 归档/清理策略 |
| 查询计划 | 关键查询必须出现 `Partition Pruning` |

```bash
# 分区正确性（有数据环境）
SELECT count(*) FROM events;                          -- 与分区求和一致
SELECT count(*) FROM ONLY events;                      -- 必须为 0
SQLX_OFFLINE=true cargo nextest run --all-features --test integration event_pagination
```

---

## 9. 实施路线图

| 批次 | 内容 | 前置 | 完成判据 |
|---|---|---|---|
| 1 | STO-16、STO-21、STO-33 | 无 | 基线重放幂等；孤儿为 0；FK/索引存在；相关单测绿 |
| 2 | WEB-09 → WEB-07 → WEB-08 | 依赖评审（`xmlsec`/`samael` POC） | 攻击语料全部拒绝；绑定流程与 SLO 校验通过；全量 nextest 绿 |
| 3 | STO-34a →（度量触发）STO-34b 阶段 1 → 阶段 2 | 34a 对拍通过；性能基线建立 | 查询计划符合预期；表大小/延迟达标 |

每个批次独立提交、独立回滚；批次内按上表顺序执行（WEB-09 是 WEB-07/08 的安全底座）。

## 10. 风险登记

| 风险 | 影响 | 缓解 |
|---|---|---|
| `xmlsec` 系统库导致 CI/部署复杂化 | 构建失败 | POC 先行；失败则切 `samael`；trait 隔离 |
| 删除 `event_edges` 后反向 DAG 查询变慢 | 同步/联邦延迟 | 先加 GIN + 改写读路径 + 对拍，再删表（分三次提交，每步可独立回滚；未发布项目不保留旧表） |
| `events` 分区需删 5 个 FK | 数据完整性下降 | 仅在有数据环境评审通过后执行；旁路 `event_ids` 保证唯一 |
| 基线改为纯 DDL 后旧开发库重放失败 | 本地开发受阻 | 提供 `scripts/migration/dedupe_notifications.sql` 与明确报错文案 |
| 绑定流程依赖前端 | 功能不可用 | 先上「默认 false + 冲突拒绝」止血；前端就绪再开绑定 |

## 11. 证据索引

| 主题 | 位置 |
|---|---|
| SAML 登录映射 | `synapse-services/src/saml_service.rs` `process_auth_response`（L306）、`map_user`（约 L549） |
| SAML 登出 | 同文件 `initiate_logout`（L401）、`process_logout_response`（L434-458）、`build_logout_request`（L865） |
| 签名校验 | 同文件 `verify_saml_signature`（L653-806）、`verify_rsa_signature`（L808-840） |
| 配置默认值 | `synapse-common/src/config/auth.rs:236-238` |
| SAML 表 | 基线 `saml_sessions`（L1294）、`saml_user_mapping`（L1310）、`saml_identity_providers`（L1323）、`saml_auth_events`（L1341）、`saml_logout_requests`（L1358） |
| thread 表 | 基线 `thread_relations`（L2810）、`thread_subscriptions`（L2823）、`thread_read_receipts`（L2836） |
| beacon | 基线 `beacon_info`（L3276）、`beacon_locations`（L3291）；`synapse-storage/src/beacon.rs` `cleanup_expired_beacons`（L493-508） |
| events DAG | 基线 `events`（约 L342-380）、`event_edges`（L1812-1818 + DO 块 L5522-5564）；`synapse-storage/src/event/create.rs`、`event/dag.rs` |
| notifications 去重 | 基线约 L3730-3737 及其后的唯一索引 |
| 迁移策略 | `migrations/README.md`（唯一基线、内容哈希重放、破坏性变更审计、回填脚本位置） |


