# Task 15 · 移动端测试记录（A 端 / testuser1）

> 执行者：A（移动端 Android 模拟器 + CDP）
> 计划：`docs/testing/Task15-双账号E2EE验收-测试计划.md`
> 状态：**S0 已完成；可自动化验收已于 2026-12-16 执行**（协议层 28/0/3、双端 12/0/1、客户端交互 55/0/4，S1/S2 与 S3 E2EE 核心、S4 解锁/会话恢复通过；未覆盖边界见验收计划 §12 与 §4）；**P1 剩余人工边界已于 2026-12-17 执行**（发现并登记 K-28 ~ K-32，详见 §3.3 与清单 §8）；**2026-12-17 复测补充**：K-28 冷重启会话恢复与 A4 统一登出入口已在 Android 模拟器复测 PASS，复测暴露 K-34（`sessionUnread` 登出未清内存 store）并已修复（详见 §3.3）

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
| P2 本地解锁 | ✅ 已复验通过（S4，2026-12-16，见 §3.2） | 设置门禁落盘 / 冷启动弹框 / 错密码拒绝 / 正确密码恢复会话 |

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

### 3.2 【已关闭】D2（Android 安全存储全链失败）S4 复验通过

预期：冷启动后应弹本地解锁框（既有文档 TC-02：弹框 → 输入 → 2s 内进入）。
S0 现象：`pm clear` 后首次登录直接进入主页，全程无 `.van-dialog` 弹窗，crypto 正常上报 `device_keys`。

**S4 复验（2026-12-16，Android 模拟器 `Medium_Phone` + 当前代码 dev 壳 APK + 真实 WebView CDP）**

环境事实：`window.__TAURI_INTERNALS__.invoke('check_secure_storage_available')` 返回
`{"available":true,"backend":"android_keystore","nativeAvailable":true,"degraded":false}`。

1. **S0「首登不弹窗」属设计预期**：`useLocalUnlockGate.ensureReady()` 在系统密钥库可用且尚未配置本地解锁密码时直接放行（`info.available && !isLocalUnlockConfigured()` → `true`），不会弹设置框；只有 `remote backend 不可用` 且未配置时才进入 `setup`。另外 D2 用例写的 `.van-dialog` 与实际组件不符——`LocalUnlockDialog.vue` 使用 naive-ui `n-modal`，容器 class 为 `.local-unlock-dialog`。
2. **setup 门禁落盘**：`pm clear` 后登录页通过门禁状态注入（`mode='setup'`、`backendUnavailable=true`、`visible=true`）渲染设置对话框：标题「设置本地解锁密码」、`[data-test="local-unlock-keychain-unavailable"]` 提示可见、输入框与「稍后 / 设置并继续」按钮齐全；输入 `TjgUnlock!123` 提交后对话框关闭，`localStorage['tjg-local-unlock-verifier-v1']` 落盘 `pbkdf2-sha256-64$600000$...`，错误文案为空。
3. **解锁门禁（reload 触发真实 `ensureReady`）**：重载后自动弹出 `.local-unlock-dialog`，标题「输入本地解锁密码」；提交错误密码 `WrongPass!999` 显示「密码不正确」且对话框保持打开；提交正确密码后对话框关闭，模块态 `isLocalUnlockUnlocked()=true`、`getLocalUnlockStorageKey()` 长度 32 字节。
4. **冷启动（`am force-stop` → `am start`）**：splashscreen 阶段即弹出「输入本地解锁密码」，解锁后进入 `/mobile/login`；登录 `testuser1 / Test@123` 进入 `/mobile/message` 后再次 force-stop 冷启动，解锁后直接恢复 `/mobile/message`（无需重新登录），`unlocked=true`、`keyLen=32`。

**结论**：D2 关闭。既有实现行为正确，S4 已按 TC-02/TC-09 在真实 Android WebView 上复验通过；用例选择器需以 `.local-unlock-dialog` / `[data-test="local-unlock-*"]` 为准。

### 3.3 P1 剩余人工边界执行发现（2026-12-17）

| 编号 | 等级 | 发现 | 状态 / 归属 |
|---|---|---|---|
| K-28 | P1 | 移动端冷重启会话恢复失败：Rust 默认库水合出其他账号 token 与 JS 本地 uid 不一致；恢复未传持久化 deviceId，whoami 401 后随机生成新 deviceId，服务器无该设备密钥，sync 报错 | 已修复（工作区）：`SessionBootstrapService` uid/token 归属不一致时 `switchUserDatabase(uid)` 重读并校验；`deviceIdPersistence.resolvePersistedDeviceId` 支持完整 MXID / localpart 回查；`SessionRestoreService` 传入并回写持久化 deviceId；`MatrixClientLifecycle` whoami 401/403 抛错；`MatrixClientAuth.loginWithToken` 复用持久化 deviceId 并跳过 whoami；`useLoginFlow` 校验 `tokens.uid === uid`；4 个单测文件 112 项通过；Android 模拟器冷重启复测 PASS（`am force-stop` 后 `am start`，新 pid 11301，UI 本地解锁后自动恢复 `/mobile/message`，uid `@testuser1:matrix.test`、deviceId `DEVICEVsHHhyQxNX`、sync `SYNCING`、rooms 19 与重启前一致，见清单 §8） |
| K-29 | P2 | 旧桌面持久化 profile 缓存过期移动端设备密钥，K2n v4 解密失败；新建干净 profile 复测正常 | 已记录：归属 SDK / rust-crypto 设备密钥缓存或服务端更新链路，按 R1 不在前端另起实现；缓解为清理 / 重建旧 profile 或重新登录 |
| K-30 | P1 | SAS 验证 UI 链路阻塞：桌面 `phase=2`、移动端 `phase=4` / `verifier=true`；rust 侧取消重复验证请求并忽略未在 rust 侧启动的请求；移动端 UI 调 `startSas` 出现 wasm 越界（OOB） | 已记录：归属 rust-crypto / SDK wasm 侧；K3 / K4 / K5 / K6 blocked，待 SDK 侧修复后回归 |
| K-31 | P3 | dev 模式 webview 在 adb 断网恢复后因 Vite HMR 重连整页重载，弹出本地解锁门禁 | 已记录：dev 环境现象，生产包无 HMR；测试时重新输入本地解锁密码继续 |
| K-32 | P3 | A4 取证脚本经 CDP 直接调用低层 `useMatrixStore().logout()` 后页面停留 `/message` 未跳登录页 | 已关闭（取证方式问题，非产品缺陷）：统一登出入口为 `SessionOrchestrator.logoutCurrentSession` / `SessionLogoutService`（桌面开登录窗 / 移动端 `LOGOUT` 事件并跳转），低层 `logout()` 不承担导航职责；A4 已改走移动端设置页「退出登录」统一入口在 Android 模拟器复测 PASS（登出清空本地状态跳登录页、换号 `testuser2` 数据隔离、重登 `testuser1` 设备与房间与基线一致，见清单 §8） |
| K-33 | P1 | 移动端运行中授予通知权限后 WebView 内权限状态不刷新（需重启页面 / app）：Android 回前台不派发 `visibilitychange` / `focus`，且移动端 Rust 入口未接管恢复事件（移动端 tao Resume 映射为 `RunEvent::WindowEvent(WindowEvent::Resumed)`），`system-resumed` 永不送达（页面内监听计数 0、app 日志无 `[LIFECYCLE]`） | 已修复（工作区，未提交）：共享 `useSystemNotificationPermission` 增加 `focus` / `visibilitychange` / `system-resumed` 刷新与卸载清理；移动端 `NotificationSettings.vue` 改用共享 composable；`src-tauri/src/lib.rs` 移动端入口 `.build().run(...)` 承接 `RunEvent::Resumed` 与 `RunEvent::WindowEvent(WindowEvent::Resumed)` 并 `emit("system-resumed")`；单测 35 项通过；重建 Android dev 壳 APK 后模拟器复测 PASS（运行中 `pm grant` 后回前台页面自动刷新，pid / probe 标记保留） |
| K-34 | P2 | 移动端登出只 `localStorage.removeItem('sessionUnread')` 未清内存 Pinia store，换号登录后任意写入会把旧账号 uid 条目重新写回 localStorage（A4 复测时发现历史 uid 条目复活） | 已修复（工作区）：`useSessionUnreadStore` 新增 `reset()` 清空 `cacheStore` / `lastReadActiveTimeStore`；`SessionStorePort` 增加 `unread.reset` 并在 `SessionOrchestrator.createSessionStorePort` 接线；`SessionLogoutService.resetLocalSessionState()` 调用 `port.unread.reset()`、`await nextTick()` 等持久化订阅写回空账本后再删除持久化键；单测 4 文件 65 项通过；未做模拟器复测 |
| K-55 | P1 | 密钥备份 / 安全密钥创建触发服务端 UIA 失败：`/mobile/mobileMy/securityKey` 点「开始设置」留空口令生成约 31s 失败「生成安全密钥失败，请重试。」，日志 `密钥备份版本创建失败：User-Interactive Authentication required（当前备份版本=1795624403）` 后 `deleteKeyBackupVersion`，`CryptoKeyBackupAdapter` 调 `resetKeyBackup()` 未带 authData | 待修复（源码未改，Task15 K7 blocked）：见清单 §9.10 与台账 K-55（§2.26） |
| K-56 | P1 | 清缓存重登后首帧假断网横幅：显示「网络已断开，请检查网络连接 / 网络已断开 / 重试」，运行态 `connectionState='DISCONNECTED'`、`syncState='SYNCING'`、`getSyncState()=null`、`rooms=30`，reload 后转 `CONNECTED / SYNCING` 且横幅消失 | 待修复（源码未改）：见清单 §9.10 与台账 K-56（§2.26） |
| K-57 | P2 | 移动端加密设置页冷启动 / 深链进入时设备列表加载失败且无重试：mount 早于 DeviceManager 就绪，`loadDevices` 抛「DeviceManager 不可用」→ toast「加载设备列表失败」、`devices=[]`、`finished=true`；先进入 `/mobile/message` 等 6s 再进正常加载 139 行 | 待修复（源码未改）：见清单 §9.10 与台账 K-57（§2.26） |
| K-58 | P2 | 设备列表混入无 device_keys 旧设备（如 `DEVICEskLYrTjKho`），选中验证仅弹通用「发起验证失败 / 取消 / 重试」（日志 `Error: Not a known device`）；页面「设备信任已降级」横幅与本机已验证文案并存且「交叉签名状态：未设置交叉签名」（`getCrossSigningStatus()` 返回 `{}`）；服务端 141 台历史设备基线污染 | 待修复（源码未改）：见清单 §9.10 与台账 K-58（§2.26） |
| K-59 | P2 | 阅后即焚删除语义文案口径不一致：i18n「服务器会在消息到期后删除」/ 移动端设置页「阅后即焚消息到期后将永久删除，无法恢复。请谨慎使用此功能。」与私密模式弹窗「到期仅在本机移除显示」及服务端仍保留 `m.room.encrypted` 密文事件不符 | 待修复（源码未改）：见清单 §9.10 与台账 K-59（§2.26） |
| K-60 | P2 | 移动端会话列表未读为 0 仍渲染红色 `0` 徽标：G3 打开会话清零后列表 `badge="0"` 仍可见红色，基线 `zeroBadgeCount=21`；`MobileSessionList.vue` 的 `van-badge` 缺少 0 隐藏条件 | 待修复（源码未改）：见清单 §9.11 与台账 K-60（§2.27）；证据 `/tmp/t15-p1/out/r14-batch2.json`、`shots/r14-p5-secret.png` |
| K-61 | P1 | 移动端会话列表未读数与 SDK 不一致且偏大：G3 2 条新消息 SDK `unreadNotification=2` / store `unreadCount=3` / DOM badge `3`；G8 非顶部房 1 条新消息 SDK=1 / store=2 / DOM badge 2 | 待修复（源码未改）：见清单 §9.11 与台账 K-61（§2.27）；证据 `r14-batch2.json`、`r15-diag-g1-g8.json` |
| K-62 | P1 | 增量 sync 不下发 `m.typing` / `m.receipt` ephemeral：initial sync 可见、PUT typing / POST receipt 均 200，但 `since` 增量 sync 6 轮 30278ms `seen:[]`，导致 G1 对端无 typing、G2 U2 40s 无增量回执 | 待修复（服务端 / SDK 侧定位，按 R1 不在前端绕过）：见清单 §9.11 与台账 K-62（§2.27）；证据 `r15-diag-typing.json`、`diag-g2-receipt.json` |
| K-63 | P2 | 移动端聊天页无「正在输入」指示 UI：`src/mobile` 内无 typing indicator 实现（仅桌面 / 通用 `TjgMessageMeta.vue`），G1 期间 U1 房间页 `hasTypingText=false`、`typingNodes=[]` | 待修复（源码未改）：见清单 §9.11 与台账 K-63（§2.27） |
| K-64 | P2 | 房间级焚毁标准状态事件 `m.room.burn_after_read` 404：vendor `/burn` 时长同步正常（30000 → 60000 → 30000），但标准 state 事件 U1 / U2 均 404 `M_NOT_FOUND` | 待修复（源码未改，需服务端 / SDK 对齐规范）：见清单 §9.11 与台账 K-64（§2.27） |
| K-65 | P2 | `/mobile/secretChat` 未配置密码时被守卫静默挡回 `/mobile/message` 且无配置引导：状态 `{unlocked:true, configured:false, secretChat:{enabled:false, hasHash:false}}`，`hasPasswordInput=false`、`dialogTexts=[]`；未观察到密码门禁 UI | 待修复（源码未改）：见清单 §9.11 与台账 K-65（§2.27）；证据 `r14-batch2.json`、`shots/r14-p5-secret.png` |
| K-66 | P1 | 移动端搜索 worker 30s 握手超时，搜索索引事件被丢弃（28 / 21 条周期性），焚毁 purge `redactSearch` 持续失败致账本长期 `pending`（`purgeAttempts=4`） | 待修复（源码未改）：见清单 §9.12 与台账 K-66（§2.28）；证据 `r16-burn.json`、`r16-logcat-worker.txt` |
| K-67 | P2 | 焚毁到期后消息直接消失，未展示「已焚毁 / 此消息已在本机移除」提示（burned overlay 因 `removeFromMemory` 卸载不可达） | 待修复（源码未改）：见清单 §9.12 与台账 K-67（§2.28）；证据 `r16-burn.json`、`shots/r16-f3-after-expiry.png` |
| K-68 | P1 | 开启私密聊天并解锁后，私密房 `RID`（testuser2）仍出现在 `/mobile/message` 普通会话列表（初测 28 条原始 store，`hasRid=true`）；仅私密页 `hiddenSessions` 过滤 | 已撤销（2026-12-19 复核为测试误报，无源码改动）：普通列表实际渲染 23 条名称不含 `testuser2`（`visibleHasRid=false`），搜索 `testuser2` 0 条而对照 `e2e-live-group` 1 条，私密房仅在解锁后 `/mobile/secretChat` 可见；初测 `hasTestuser2=true` 系普通群预览 `testuser2:R15-G8-1797639869783` 子串误命中；见清单 §9.12 与台账 K-68（§2.28）；证据 `r18-verify-k68b.json`、`shots/r18b-*.png.png` |

> 明细与验收回执见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` K-28 ~ K-34 与 `docs/testing/Task15-剩余人工边界验证清单.md` §8；2026-12-18 清缓存重打包后模拟器复测回执见清单 §9.10，新登记 K-55 ~ K-59 见台账 §2.26；2026-12-19 剩余人工边界模拟器复测回执见清单 §9.11，新登记 K-60 ~ K-65 见台账 §2.27；2026-12-19 焚毁与私密聊天组（F2 / F3 / F4 / E4 / F5 / F6）模拟器复测回执见清单 §9.12，新登记 K-66 ~ K-67（K-68 经同日复核为测试误报并撤销，F6 复核通过）见台账 §2.28。

---

## 4. 待办与自动化执行状态（2026-12-17 更新）

| 用例 | 说明 |
|---|---|
| P1 剩余项 | 2026-12-17 执行：冷重启会话恢复（K-28，已修复工作区、补单测并通过 Android 模拟器冷重启复测）、旧桌面 profile 设备密钥缓存（K-29，登记归属）、SAS UI 阻塞致 K3/K4/K5/K6 blocked（K-30）、dev HMR 重载门禁（K-31）、A4 低层 logout 取证方式问题（K-32，已改走统一登出入口在 Android 模拟器复测 PASS）、运行中授予通知权限后 WebView 权限状态不刷新（K-33，已修复工作区、补单测并通过 Android 模拟器复测）、登出 `sessionUnread` 未清内存 store 致旧账号条目复活（K-34，已修复工作区、单测 65 项通过）；详见 §3.3 与清单 §8 |
| P4/P5 | 双方校时；确认 DM 房间 ID 与移动端列表条目一一对应（未执行） |
| S1 | 协议层 L4 设备密钥链路全通，双端两端均上报 `device_keys`；交叉签名已随 K-22 修复并 live 回归通过（`e2e/cross-signing-live.spec.ts` 1 passed）；K1/K2/K3 协议与服务层已由 `e2ee-client-interactions.mjs` 自动化覆盖（K2 验证前两端 `verified=false`；K1 两端 SAS emoji 7 项 / decimal 3 项 JSON 完全一致；K3 验证后 `isDeviceVerified=true` 且状态明细一致；期间发现并修复 SAS 双端并发 start 相互取消缺陷，见 `MatrixVerificationService.ts` 按设备 ID 字典序主启动 + 6s 兜底，单测更新通过）；K1 SAS UI 人工比对、K2 未验证提示 UI 人工确认、K5 账号切换缓存仍待人工验收 |
| S2 | `e2ee-two-device.mjs` 双向文本通过：Android UI 真实点击发送 → 服务端 `m.room.encrypted`、SDK 直发、服务端 `encrypted=2 / plaintext=0`、Chromium 解密渲染；反向 Chromium → Android 解密渲染；脚本汇总 12 passed / 0 failed / 1 skipped |
| S3/S4 | 本地解锁门禁（D2）已于 S4 复验通过（见 §3.2）；A12 整页 reload 弹解锁并恢复会话且 `hasCrypto=true`、K4n/K5n 冷启动/force-stop 解锁恢复会话均通过；`e2ee-client-interactions.mjs`（双 Chromium 上下文，真实登录 + 真实 SDK）55 passed / 0 failed / 0 skipped / 4 info 覆盖 E3 明文房对照、D2 长文本/换行/emoji、D4 图片加密上传/下载解密（密文长度一致、sha256 不同、无 PNG 文件头、`hashes.sha256` 匹配、服务端无文件名明文、B 端解密字节等于原图）、D5 文件加密上传/下载解密（服务端密文无正文 marker 与文件名明文、B 端解密后文件名与正文一致）、D9 链接、D10 回复、D13 编辑、D14 撤回、D16 reaction 的服务端事件形态与解密一致性、K2/K1/K3 SAS 设备验证（验证前两端 `verified=false`；两端 SAS emoji 7 项 / decimal 3 项 JSON 完全一致并 confirm；验证后两端 `isDeviceVerified=true` 且状态明细一致），以及 S6 新设备 UTD 自愈全链（新设备 `isDecryptionFailure()=true` → 应用真实入口 `retryDecryptAndRequestKey` 经标准 to-device `m.room_key_request`（`action=request`、`session_id` / `sender_key` 匹配）→ 同账号设备 `verifyDevice` 双向互信 → 旧设备转发密钥 → 新设备自愈解密 `utd=false bodyMatch=true`）；期间发现并修复 `MatrixVerificationService` 两端并发 `m.sas.v1` start 被 rust-crypto 以 `m.user` 取消的缺陷（按设备 ID 字典序主启动 + 6s 兜底 + 防重入，单测通过），并修复脚本 `waitEvent` 未等解密完成导致的 D2/D9/D10/D16 偶发抖动；发现在加密房内 `m.reaction` 以明文 `m.reaction` 存储（matrix-js-sdk `shouldEncryptEventForRoom` 显式排除，属 SDK 既有行为，R1 不在前端另起实现）；移动端真实 Android WebView UI 渲染边界由 `scripts/e2ee-mobile-ui.mjs` 覆盖（21 passed / 0 failed / 2 info，49.0s）：Android B2 真实登出/解锁/登录 → UTD 卡片（标题/描述/无明文/role=note）→ 真实点击展开与隐藏原始事件（`<pre>` 含 event_id 与 `m.bad.encrypted`、无明文）→ 真实点击重试发出标准 `m.room_key_request`（断言 `action=request` / `session_id` / `sender_key` / 目标仅同账号另一设备）→ B1↔B2 `verifyDevice` 互信后重试自愈（卡片卸载、正文出现）→ D2 长文本/换行/emoji 与 `docOverflow=0`、D9 复制图标 + 链接卡片标题完整 URL、D10 引用块、D13「已编辑」标记、D16 reaction 芯片 `👍` 1、D14 撤回态；期间发现并修复 `Text.vue` 链接卡片标题取到 replace 偏移量、`HeaderBar.vue` 缺 `box-border` 导致 2px 横向溢出；S3 其余人工/SAS UI 交互矩阵与桌面端视觉细节仍属人工边界（边界见验收计划 §12） |

## 5. 截图索引

| 文件 | 内容 |
|---|---|
| `s0-01-launch.png` | 登录页（homeserver 默认 `https://matrix.test`，已改为 8008） |
| `s0-02-mobile-logged-in.png` | 登录后消息列表（可见与 testuser2 的 DM、多个历史测试房间） |
