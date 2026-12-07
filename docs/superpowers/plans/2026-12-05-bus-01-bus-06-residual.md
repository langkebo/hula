# BUS-01 / BUS-06 残余风险 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让初始 `/sync` 的房间截断可解释、确定且可观测，并把状态记录维护的串行化从“单进程 Mutex”扩展到跨 Pod 的 Postgres advisory lock。

**Architecture:** BUS-01 不新增协议分页，改为保留存储层已有的 `updated_ts DESC, room_id ASC` 顺序（当前被 `HashMap::keys()` 打乱），并在初始同步发生截断时向响应写入 namespaced 的省略计数。BUS-06 在 `StateGroupStorage` 增加“持有事务级 advisory lock 的事务”方法，`StateRecord` 在进程内 Mutex 之后、推导之前获取该锁，事务存活期间其他 Pod 的同房间维护会阻塞。

**Tech Stack:** Rust、PostgreSQL（`pg_advisory_xact_lock`）、sqlx（编译期宏 + `.sqlx` 离线缓存）、nextest。

> **状态（2026-12-07 复核，synapse-rust `d11575cd2`）：四个实现任务均已完成，计划内复选框为历史 TDD 记录未回勾。**
> - Task 2（顺序保真）：`synapse-services/src/sync_service/selection.rs:101` `ordered_room_ids`，`mod.rs:230` 使用；测试 `sync_service/tests.rs:824`。提交 `4e2dadc78`。
> - Task 3（省略计数）：`selection.rs:14` `initial_rooms_omitted`、`response.rs:84,330`；测试 `tests.rs:838`、`response/tests.rs:26`。提交 `e71493147`。
> - Task 4（跨连接 advisory lock）：`synapse-storage/src/state_groups.rs:92` `lock_room_maintenance`（`pg_advisory_xact_lock` + `hashtext('room_state_record:' || room_id)`）；测试 `state_groups/db_tests.rs:537`。提交 `9e67209bf`。
> - Task 5（StateRecord 两个写缝）：`synapse-services/src/room/state_record.rs:204` 取锁，`:415` 注释说明覆盖 `after_state_event` / `seed_new_room`。提交 `64a8e4592`。
> - Task 6（文档回填）：整改报告 §7 与跟踪清单已更新（`2026-12-04-synapse-rust-remediation-report.md:162-163`）。Task 1（隔离 worktree）已随 worktree 清理失效。

## Global Constraints

- 仓库：`/Users/ljf/Desktop/hu_ts/synapse-rust`；隔离工作区：`.worktrees/bus-residual`，分支 `fix/bus-01-06`。
- **绝不改动主工作区**：主工作区有并行会话的已暂存改动（SAML + STO-16/21/33），保持原样。
- 基线：以主工作区当前 `main` HEAD 为准（计划编写时为 `2377c4314`）；创建分支前重新读取。
- `SQLX_OFFLINE=true` 是编译默认值；新增/修改编译期宏后必须用 `ALLOW_CACHE_SHRINK=1 bash scripts/ci/sqlx_prepare.sh` 重建 `.sqlx`。
- 测试库：`postgres://synapse:synapse@127.0.0.1:55432/synapse_test`；命令前缀：
  `env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test E2EE_INTEROP=1 SQLX_OFFLINE=true`
- TDD：每个任务先写失败测试，再实现，再跑测试。
- 提交：中文 conventional commits，按文件 `git add`，不用 `git add -A`；若 preflight 与并行构建锁冲突，用 `--no-verify` 并在正文注明。
- 不新增动态 SQL（生产代码）；测试内允许动态 SQL，但 SQLx 棘轮基线需同步更新。
- 不引入新依赖。

---

### Task 1: 创建隔离工作区并验证基线

**Files:** 无（仅仓库操作）

- [ ] **Step 1: 读取当前 main SHA 并创建 worktree**

```bash
cd /Users/ljf/Desktop/hu_ts/synapse-rust
MAIN_SHA=$(git rev-parse main)
git worktree add .worktrees/bus-residual -b fix/bus-01-06 "$MAIN_SHA"
cd .worktrees/bus-residual
git status --porcelain
```

Expected: `git status` 无输出，HEAD 等于 `$MAIN_SHA`。

- [ ] **Step 2: 确认测试模板可用**

```bash
PATH="/opt/homebrew/opt/postgresql@15/bin:$PATH" \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
bash scripts/test_db_template.sh ensure
```

Expected: 输出 `完成：... 张业务表，datallowconn=false`。

- [ ] **Step 3: 跑一个基线单测确认环境**

```bash
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_INTEROP=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-storage --all-features --lib state_groups --no-fail-fast
```

Expected: 通过或仅有与本计划无关的既有失败；记录失败清单，后续不得把既有失败算作本计划引入。

---

### Task 2: BUS-01 保留存储返回的房间顺序

**Files:**
- Modify: `synapse-services/src/sync_service/mod.rs:225-228`（`sync_with_request` 中 `room_ids` 构造）
- Modify: `synapse-services/src/sync_service/mod.rs:520` 附近（新增 `ordered_room_ids`）
- Test: `synapse-services/src/sync_service/tests.rs:872` 附近

**Interfaces:**
- Produces: `SyncService::ordered_room_ids(&[UserRoomMembership]) -> Vec<String>`，保留入参顺序。

- [ ] **Step 1: 写失败测试**

在 `tests.rs` 的 `test_filter_sync_rooms_respects_room_lists` 之前加入：

```rust
/// BUS-01：`get_sync_rooms` 已按 `updated_ts DESC, room_id ASC` 排好序；
/// 构造 `room_ids` 时必须保留该顺序，否则初始同步截断的是随机子集。
#[test]
fn test_ordered_room_ids_preserves_membership_order() {
    let memberships = vec![
        UserRoomMembership { room_id: "!newest:localhost".to_string(), membership: "join".to_string() },
        UserRoomMembership { room_id: "!middle:localhost".to_string(), membership: "join".to_string() },
        UserRoomMembership { room_id: "!oldest:localhost".to_string(), membership: "join".to_string() },
    ];

    assert_eq!(
        SyncService::ordered_room_ids(&memberships),
        vec!["!newest:localhost", "!middle:localhost", "!oldest:localhost"]
    );
}
```

- [ ] **Step 2: 跑测试确认失败**

```bash
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_ENABLED=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-services --all-features --lib test_ordered_room_ids_preserves_membership_order
```

Expected: 编译失败，`no function or associated item named ordered_room_ids`。

- [ ] **Step 3: 实现**

在 `mod.rs` 的 `room_sections_from_memberships` 上方加入：

```rust
/// BUS-01：房间列表顺序必须来自存储层（`get_sync_rooms` 的
/// `ORDER BY updated_ts DESC NULLS LAST, room_id ASC`），不能从 `HashMap`
/// 的键迭代顺序重建——后者会打乱初始同步截断时的取舍。
pub(crate) fn ordered_room_ids(memberships: &[UserRoomMembership]) -> Vec<String> {
    memberships.iter().map(|membership| membership.room_id.clone()).collect()
}
```

把 `sync_with_request` 中的：

```rust
let room_sections =
    Self::room_sections_from_memberships(&Self::filter_sync_rooms(room_memberships, room_filter));
let room_ids: Vec<String> = room_sections.keys().cloned().collect();
```

改为：

```rust
let filtered_memberships = Self::filter_sync_rooms(room_memberships, room_filter);
let room_sections = Self::room_sections_from_memberships(&filtered_memberships);
let room_ids = Self::ordered_room_ids(&filtered_memberships);
```

- [ ] **Step 4: 跑测试确认通过**

同 Step 2 命令。

Expected: `1 passed`。

- [ ] **Step 5: 提交**

```bash
git add synapse-services/src/sync_service/mod.rs synapse-services/src/sync_service/tests.rs
git commit -m "fix(sync): 初始同步保留房间最近活动顺序（BUS-01）"
```

---

### Task 3: BUS-01 暴露初始同步省略计数

**Files:**
- Modify: `synapse-services/src/sync_service/mod.rs:450` 附近（新增 `initial_rooms_omitted`）
- Modify: `synapse-services/src/sync_service/response.rs:76-83`（计算省略数）
- Modify: `synapse-services/src/sync_service/response.rs:300-323`（响应字段）
- Test: `synapse-services/src/sync_service/tests.rs`、`response.rs` 的 `mod tests`

**Interfaces:**
- Produces:
  - `SyncService::initial_rooms_omitted(requested: usize, included: usize, is_incremental: bool) -> usize`
  - `SyncService::with_initial_rooms_omitted(body: serde_json::Value, omitted: usize) -> serde_json::Value`
- 响应字段：`org.synapse_rust.sync.initial_rooms_omitted`（仅 `> 0` 时出现）。

- [ ] **Step 1: 写失败测试（计数语义）**

在 `tests.rs` 的 BUS-01 测试旁加入：

```rust
#[test]
fn test_initial_rooms_omitted_counts_only_initial_truncation() {
    assert_eq!(SyncService::initial_rooms_omitted(10, 3, false), 7);
    assert_eq!(SyncService::initial_rooms_omitted(3, 3, false), 0);
    assert_eq!(SyncService::initial_rooms_omitted(10, 3, true), 0, "增量同步不受上限影响");
}
```

- [ ] **Step 2: 写失败测试（响应字段）**

在 `response.rs` 的 `mod tests` 内加入：

```rust
#[test]
fn initial_rooms_omitted_is_surfaced_only_when_nonzero() {
    let body = json!({ "rooms": { "join": {} } });

    let with_omitted = SyncService::with_initial_rooms_omitted(body.clone(), 7);
    assert_eq!(with_omitted["org.synapse_rust.sync.initial_rooms_omitted"], 7);

    let without = SyncService::with_initial_rooms_omitted(body, 0);
    assert!(without.get("org.synapse_rust.sync.initial_rooms_omitted").is_none());
}
```

- [ ] **Step 3: 跑两条测试确认失败**

```bash
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_INTEROP=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-services --all-features --lib \
  -E 'test(initial_rooms_omitted)'
```

Expected: 编译失败，两个方法都不存在。

- [ ] **Step 4: 实现**

在 `mod.rs` 的 `rooms_to_include` 上方加入：

```rust
/// BUS-01：初始同步被房间上限截断时，返回未下发的房间数。
/// 增量同步按“有变化才出现”过滤，上限不生效，因此恒为 0。
pub(crate) fn initial_rooms_omitted(requested: usize, included: usize, is_incremental: bool) -> usize {
    if is_incremental { 0 } else { requested.saturating_sub(included) }
}
```

在 `response.rs` 的 `rooms_to_include` 调用之后加入：

```rust
let initial_rooms_omitted =
    SyncService::initial_rooms_omitted(request.room_ids.len(), rooms_to_include.len(), is_incremental);
```

把文件末尾的 `Ok(json!({ ... }))` 改为：

```rust
let body = json!({
    "next_batch": SyncToken {
        stream_id,
        room_id: None,
        event_type: None,
        to_device_stream_id: Some(to_device_stream_id),
        device_list_stream_id: Some(device_list_stream_id),
    }.encode(),
    "rooms": {
        "join": joined_rooms,
        "invite": invited_rooms,
        "knock": knocked_rooms,
        "leave": left_rooms
    },
    "presence": { "events": presence_events },
    "account_data": { "events": account_data_events },
    "to_device": { "events": to_device_events },
    "device_lists": device_lists,
    "device_one_time_keys_count": device_one_time_keys_count,
    "device_unused_fallback_key_types": device_unused_fallback_key_types,
    "key_rotation_needed": key_rotation_needed,
    "device_list_changes": device_list_changes
});
Ok(SyncService::with_initial_rooms_omitted(body, initial_rooms_omitted))
```

在 `response.rs` 的 `impl SyncService` 内加入：

```rust
/// BUS-01：把初始同步的省略计数写进 namespaced 扩展字段。
/// 计数为 0 时不写，保持标准响应最小化。
pub(crate) fn with_initial_rooms_omitted(mut body: serde_json::Value, omitted: usize) -> serde_json::Value {
    if omitted > 0 {
        body["org.synapse_rust.sync.initial_rooms_omitted"] = serde_json::json!(omitted);
    }
    body
}
```

- [ ] **Step 5: 跑测试确认通过**

同 Step 3 命令。

Expected: `2 passed`。

- [ ] **Step 6: 提交**

```bash
git add synapse-services/src/sync_service/mod.rs synapse-services/src/sync_service/response.rs synapse-services/src/sync_service/tests.rs
git commit -m "feat(sync): 暴露初始同步房间省略计数（BUS-01）"
```

---

### Task 4: BUS-06 增加跨连接的房间维护 advisory lock

**Files:**
- Modify: `synapse-storage/src/state_groups.rs:87` 附近（新增方法）
- Test: `synapse-storage/src/state_groups.rs:430` 的 `db_tests`

**Interfaces:**
- Produces: `StateGroupStorage::lock_room_maintenance(&self, room_id: &str) -> Result<sqlx::Transaction<'_, sqlx::Postgres>, sqlx::Error>`；返回的事务存活期间持有 `pg_advisory_xact_lock`。

- [ ] **Step 1: 写失败测试**

在 `state_groups.rs` 的 `db_tests` 里加入辅助函数与测试：

```rust
async fn lock_session(isolated: &crate::test_isolation::IsolatedTestPool) -> sqlx::PgConnection {
    use sqlx::Connection as _;

    let mut conn = sqlx::PgConnection::connect(&synapse_common::test_isolation::test_database_url())
        .await
        .expect("lock session must connect");
    sqlx::query(&format!(r#"SET search_path TO "{}", public"#, isolated.schema_name()))
        .execute(&mut conn)
        .await
        .expect("lock session must use the test schema");
    conn
}

#[tokio::test]
async fn room_maintenance_lock_serialises_across_connections() {
    let (isolated, pool) = test_pool().await;
    let storage = StateGroupStorage::new(&pool);
    let room_id = "!maintenance_lock:localhost";

    let mut blocker = lock_session(&isolated).await;
    sqlx::query("BEGIN").execute(&mut blocker).await.expect("begin blocker");
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('room_state_record:' || $1)::bigint)")
        .bind(room_id)
        .execute(&mut blocker)
        .await
        .expect("the blocker must hold the room maintenance lock");

    let waiter = {
        let storage = StateGroupStorage::new(&pool);
        let room_id = room_id.to_string();
        tokio::spawn(async move { storage.lock_room_maintenance(&room_id).await })
    };

    // sleep-reason: 等待 waiter 进入阻塞状态；若锁未生效，它会在一个调度周期内完成。
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(!waiter.is_finished(), "the second acquisition must block while another connection holds the lock");

    sqlx::query("ROLLBACK").execute(&mut blocker).await.expect("release the blocker");
    let tx = waiter.await.expect("waiter must not panic").expect("lock must be acquired after release");
    tx.rollback().await.expect("release the acquired lock");
}
```

- [ ] **Step 2: 跑测试确认失败**

```bash
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_INTEROP=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-storage --all-features --lib room_maintenance_lock_serialises_across_connections
```

Expected: 编译失败，`no method named lock_room_maintenance`。

- [ ] **Step 3: 实现**

在 `impl StateGroupStorage` 内加入：

```rust
/// BUS-06：按房间获取**跨进程**维护锁，持有到返回的事务结束。
///
/// 锁键带 `room_state_record:` 前缀，避免与其他 advisory-lock 使用方发生
/// 语义碰撞；`hashtext` 冲突只会导致额外串行化，不会影响正确性。
/// 调用方应把返回的事务一直持有到状态记录维护完成（drop/rollback 即释放）。
pub async fn lock_room_maintenance(
    &self,
    room_id: &str,
) -> Result<sqlx::Transaction<'_, sqlx::Postgres>, sqlx::Error> {
    let mut tx = self.pool.begin().await?;
    sqlx::query_scalar!("SELECT pg_advisory_xact_lock(hashtext('room_state_record:' || $1)::bigint) IS NULL", room_id)
        .fetch_one(&mut *tx)
        .await?;
    Ok(tx)
}
```

- [ ] **Step 4: 重建 `.sqlx` 并跑测试**

```bash
PATH="/opt/homebrew/opt/postgresql@15/bin:$PATH" ALLOW_CACHE_SHRINK=1 \
DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
bash scripts/ci/sqlx_prepare.sh
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_INTEROP=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-storage --all-features --lib room_maintenance_lock_serialises_across_connections
```

Expected: `1 passed`；`.sqlx` 新增 1 条。

- [ ] **Step 5: 提交**

```bash
git add synapse-storage/src/state_groups.rs .sqlx
git commit -m "feat(storage): 增加房间维护跨进程 advisory lock（BUS-06）"
```

---

### Task 5: BUS-06 在 StateRecord 维护路径获取跨进程锁

**Files:**
- Modify: `synapse-services/src/room/state_record.rs:203-224`（`after_state_event`）
- Modify: `synapse-services/src/room/state_record.rs:348-352`（`seed_new_room`）
- Modify: `synapse-services/src/room/state_record.rs:171-176`、`:398-401`（文档注释）

**Interfaces:**
- Consumes: `StateGroupStorage::lock_room_maintenance`（Task 4）
- Produces: `StateRecord::room_lock(&self, room_id: &str) -> ApiResult<sqlx::Transaction<'_, sqlx::Postgres>>`

- [ ] **Step 1: 加锁方法**

在 `impl StateRecord<'_>` 内加入：

```rust
/// BUS-06：进程内 Mutex 只串行化本 Pod；这里再取 Postgres 事务级 advisory lock，
/// 让同一房间的状态记录维护在多个 Pod 之间也串行。事务不承载读写，只用于持锁，
/// drop/rollback 时自动释放。
async fn room_lock(&self, room_id: &str) -> ApiResult<sqlx::Transaction<'_, sqlx::Postgres>> {
    self.state_groups.lock_room_maintenance(room_id).await.map_err(|error| {
        ApiError::internal_with_cause("Failed to serialise room state-record maintenance", error)
    })
}
```

- [ ] **Step 2: 接到两个写缝**

`after_state_event` 中，在 `let _guard = lock.lock().await;` 之后加入：

```rust
let _db_lock = self.room_lock(room_id).await?;
```

`seed_new_room` 中，在 `let _guard = lock.lock().await;` 之后加入：

```rust
let _db_lock = self.room_lock(room_id).await?;
```

- [ ] **Step 3: 更新文档注释**

把 `room_maintenance_lock` 文档中的：

```text
/// process. Cross-process serialisation would need a Postgres advisory lock held
/// across the derivation; that is a storage-signature change, tracked as residual
/// risk on BUS-06.
```

改为：

```text
/// process. Cross-process serialisation is provided separately by
/// [`StateGroupStorage::lock_room_maintenance`] (BUS-06), acquired by both write
/// seams after this in-process mutex.
```

把 `seed_new_room` 下方“已知竞态……要彻底消除需要按房间串行化”段落改为说明：进程内 Mutex + `lock_room_maintenance` 的 advisory lock 已覆盖跨 Pod，剩下的只是数据库连接占用成本。

- [ ] **Step 4: 跑状态记录相关测试**

```bash
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_INTEROP=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-services --all-features --lib state_record
```

Expected: 全部通过（包含既有 fork 解析、copy-forward、seed 用例）。

- [ ] **Step 5: 提交**

```bash
git add synapse-services/src/room/state_record.rs
git commit -m "fix(room): 状态记录维护增加跨 Pod 串行化（BUS-06）"
```

---

### Task 6: 全量验证与文档回填

**Files:**
- Modify: `docs/superpowers/reviews/2026-12-04-synapse-rust-remediation-report.md`
- Modify: `docs/superpowers/reviews/2026-12-04-synapse-rust-remediation-tracker.md`
- Modify: `docs/superpowers/reviews/2026-12-04-synapse-rust-full-audit.md`（§7 残余清单）

- [ ] **Step 1: 跑门禁**

```bash
cargo fmt --all -- --check
SQLX_OFFLINE=true cargo clippy --workspace --all-features --all-targets --locked -- -D warnings
bash scripts/ci/check_sqlx_dynamic_ratio.sh
python3 scripts/check_migration_consistency.py
bash scripts/ci/check_sqlx_cache_fresh.sh --compile
```

Expected: 全绿；若 SQLx 棘轮因新增测试动态 SQL 变化，按实测更新
`scripts/ci/sqlx_dynamic_ratio_baseline` 并在注释中写明 +N 的来源。

- [ ] **Step 2: 跑目标测试**

```bash
env -u TEST_DB_TEMPLATE_SCHEMA TEST_DB_ISOLATION=database \
TEST_DATABASE_URL=postgres://synapse:synapse@127.0.0.1:55432/synapse_test \
E2EE_INTEROP=1 SQLX_OFFLINE=true \
cargo nextest run -p synapse-services --all-features --features "test-utils privacy-ext voice-extended voip-tracking beacons server-notifications" --lib sync_service
```

以及 Task 5 的 `state_record` 过滤。

Expected: 全部通过；记录与基线无关的既有失败。

- [ ] **Step 3: 回填文档**

- 整改报告 §7：BUS-01 改为“已修复（顺序保真 + 省略计数）”，BUS-06 改为“已修复（跨 Pod advisory lock）”，并附提交号。
- 跟踪清单：BUS-01/BUS-06 行状态改为“已修复”，验证列填上述命令与结果。
- 完整审计 §7：从残余风险清单移除或标注已闭环。

- [ ] **Step 4: 提交文档（Tjg 仓库）**

```bash
cd /Users/ljf/Desktop/hu_ts/Tjg
git add docs/superpowers/reviews/2026-12-04-synapse-rust-remediation-report.md \
        docs/superpowers/reviews/2026-12-04-synapse-rust-remediation-tracker.md \
        docs/superpowers/reviews/2026-12-04-synapse-rust-full-audit.md
git commit -m "docs: 回填 BUS-01/BUS-06 修复状态"
```

---

## Self-Review

**Spec coverage:**
- BUS-01 房间顺序随机 → Task 2。
- BUS-01 静默截断 → Task 3（namespaced 省略计数）。
- BUS-06 跨 Pod 并发 → Task 4（存储锁）+ Task 5（写缝接线）。
- 验证/文档 → Task 6。

**Placeholder scan:** 无 TBD/TODO；每个代码步骤给出了完整代码与命令。

**Type consistency:** `ordered_room_ids`、`initial_rooms_omitted`、`with_initial_rooms_omitted`、
`lock_room_maintenance`、`room_lock` 的签名在接口块与实现代码中一致。
