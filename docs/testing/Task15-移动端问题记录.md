# Task 15 · 移动端测试记录（A 端 / testuser1）

> 执行者：A（移动端 Android 模拟器 + CDP）
> 计划：`docs/testing/Task15-双账号E2EE验收-测试计划.md`
> 状态：**S0 已完成**，S1 起待桌面端（B）就位

---

## 1. 环境事实

| 项 | 值 |
|---|---|
| 设备 | Android 模拟器 `Medium_Phone`（`emulator-5554`），`boot_completed=1` |
| 后端 | `http://127.0.0.1:8008`（`server_name=matrix.test`，与 `https://matrix.test` **同一实例**） |
| 通道 | `adb reverse tcp:5210` / `tcp:8008`；CDP `tcp:9222` → `webview_devtools_remote_<pid>` |
| dev server | `TAURI_ENV_PLATFORM=android` + vite `127.0.0.1:5210` |
| 应用 | `com.tjg.app`，已 `pm clear`（全新首启） |
| 账号 | `@testuser1:matrix.test` |

---

## 2. S0 执行结果

### 2.1 设备基线清理（前置，已完成）

| 账号 | 清理前 | 清理后 |
|---|---|---|
| `testuser1` | 9（8 台残留 + 1 探测） | **0** |
| `testuser2` | 51（50 台残留 + 1 探测） | **0** |

删除方式：`DELETE /devices/{id}` + UIA（`m.login.password`）。脚本 `/tmp/t15-clear-devices.mjs`。
**影响**：这些设备上的既存会话被登出。未触碰任何消息/房间/加密历史。

### 2.2 登录与设备密钥（P1 / P2 / P3）

| 用例 | 结果 | 证据 |
|---|---|---|
| P1 登录 | ✅ 进入 `/mobile/message` | `s0-02-mobile-logged-in.png` |
| P1 设备数 | ✅ testuser1 恰好 **1 台** `DEVICEe7EtLd3boM` | `/keys/query` |
| P3 设备密钥 | ✅ `curve25519` + `ed25519` 均在 | 同上 |
| P2 本地解锁 | ⚠️ **未出现解锁弹窗**（D2 未复现，见 §3.2） | 登录后全程无 `.van-dialog` |

### 2.3 E1 预检（加密开关）

用 testuser2 作观察者拉取 9 个房间的状态（探测设备用完即删）：

| 房间 | 加密 | 成员 |
|---|---|---|
| `!8fPJGlrb5kh…`（无名，疑似移动端列表里的「testuser2」DM） | ✅ `m.megolm.v1.aes-sha2` | testuser1 + testuser2 |
| `e2e-live-encrypted` | ✅ | 同上 |
| `R1-验收测试房间` | ✅ | 同上 |
| `P27inv` | ✅ | 同上 |
| `e2e-live-room` | ❌ 未加密 | 同上 |
| `e2e-live-group` | ❌ 未加密 | 同上 |
| `GUI-yanzheng-1128` | ❌ 未加密 | 同上 |
| `Friends` / `R1-验收空间` | ❌（单人群/空间） | 仅 testuser2 |

**初步结论**：`testuser1 ↔ testuser2` 的 DM 房间**是加密的**；但历史测试房间中**明文房与加密房并存**，
正好可作为 E3（非加密对照）的现成素材。

---

## 3. S0 暴露的两个发现

### 3.1 【P1】账号没有交叉签名（`master_keys` / `self_signing_keys` 均缺失）

`/keys/query` 对 `@testuser1:matrix.test` 返回：

```
master_keys        = false
self_signing_keys  = false
device_keys        = 1 台（curve25519 + ed25519 正常）
```

**影响**：没有 cross-signing，就**没有"账号级信任"的载体**。SAS 验证只能证明"这台设备与那台设备对上了"，
无法把信任上卷到账号；K1（互验）、K3（绿锁一致性）的判据需要相应调整——
要么先补建交叉签名，要么把 K1/K3 降级为"设备级信任"并写清该限制。

这也意味着客户端**可能根本没有实现交叉签名初始化**，属产品能力缺口，需要确认是"未实现"还是"未触发"。

### 3.2 【观察】D2（Android 安全存储全链失败）本轮**未复现**

预期：冷启动后应弹本地解锁框（既有文档 TC-02：弹框 → 输入 → 2s 内进入）。
实际：`pm clear` 后首次登录直接进入主页，**全程无解锁弹窗**，crypto 也正常上报了 `device_keys`。

可能性：
1. D2 已修复；
2. 或本轮走的路径没触发安全存储（例如 token 落在可用的存储后端）；
3. 或解锁门禁只在"已登录后冷启动"触发，而这次是"首登"，没走到该分支。

**结论**：不能据此认为 D2 已解决。需在 S4（登出重登 / 冷启动）专门复验，按 TC-02/TC-09 判据走。

---

## 4. 待办（等桌面端就位）

| 用例 | 说明 |
|---|---|
| P4/P5 | 双方校时；确认 DM 房间 ID 与移动端列表条目一一对应 |
| S1 | K1 SAS 互验（**先解决 3.1 交叉签名缺失**）、K2 未验证提示、K5 账号切换缓存 |
| S2 | M1 文本双向三判据（每轮都要 J2 服务端密文证据） |
| S3/S4 | 见计划 §6 |

## 5. 截图索引

| 文件 | 内容 |
|---|---|
| `s0-01-launch.png` | 登录页（homeserver 默认 `https://matrix.test`，已改为 8008） |
| `s0-02-mobile-logged-in.png` | 登录后消息列表（可见与 testuser2 的 DM、多个历史测试房间） |
