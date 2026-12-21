# Task 15 · 双账号 E2EE 验收 · 测试计划

> **状态：S0 完成；可自动化验收已于 2026-12-16 执行（见 §12）。** 协议层 28 passed / 0 failed / 3 info，双端 12 passed / 0 failed / 1 skipped（S6 UTD 未触发），客户端交互 55 passed / 0 failed / 4 info（E3/D2/D9/D10/D13/D14/D16、S6 新设备 UTD → 标准 `m.room_key_request` → 旧设备转发 → 新设备自愈解密、D4/D5 加密媒体上传/下载解密、K1/K2/K3 SAS 设备验证两端 emoji/decimal 一致与信任状态一致）；S1/S2 与 S3 E2EE 核心（D1 双向密文/解密）通过，S4 本地解锁门禁（D2）与会话恢复通过；全量 107 条人工交互矩阵其余项（SAS UI 人工比对、通知等）尚未派发执行。
> 版本：v2（2026-12-02）— 相对 v1 新增三智能体执行架构、全量交互矩阵、S0 已完成事实（2026-12-16 追加 §12 自动化执行记录）
> 关联：既有 E2EE 用例编号体系（TC-01…TC-11）沿用原《TJG-E2EE真机联调评估与测试方案》，该文档已于 2026-12-04 清理，可经 git 历史检索

---

## 0. 一句话

三仓联动（synapse-rust / matrix-js-sdk fork / Tjg）、真后端、双账号：
**一个编排智能体派任务 + 两个执行智能体（移动端 / 桌面端）跑用例 + 编排智能体汇总**，
产出移动端问题记录、桌面端问题记录、联合验收结论三份文档。

**判定不看"UI 里有没有显示明文"** —— 明文房间同样显示明文。看的是「服务端存的是不是密文」+「双向是否都解得出」。

---

## 1. 判定口径（唯一事实源，由编排智能体持有）

每条消息类用例必须同时满足三条，缺一不算通过：

| 判据 | 内容 | 取证方式 | 谁取证 |
|---|---|---|---|
| **J1** | 发送端出现明文气泡，且不是"发送失败/重试中" | 截图 | 发送端执行者 |
| **J2** | 服务端事件 `type === 'm.room.encrypted'` 且 `algorithm === 'm.megolm.v1.aes-sha2'` | `/rooms/{id}/messages` 直读脚本 | **编排者统一取** |
| **J3** | 接收端渲染明文，且**没有**「无法解密 / 等待密钥」占位 | 截图 + timeline 数据（不用 innerText） | 接收端执行者 |

> 只满足 J1+J3 = 只证明"两边都能看见"，**不能**证明加密。
> E3 用例专门证明 J2 有分辨力：明文房间的 J2 必须是 `m.room.message`。

**裁决规则**
- 争议一律以 J2 为准；J2 缺席即"未取证"，该用例记 **未测**，不记通过。
- 执行者只报**事实与证据**，不自行判"通过/失败"；判定由编排者按判据给出。
- 任何 P0 现象 → 队列立即冻结，编排者裁决后决定继续或终止。

---

## 2. 与既有方案的关系（复用，不重造）

| 既有资产 | 本轮用途 |
|---|---|
| `scripts/e2ee-device-smoke.mjs` | 协议层 31 断言（加密房 / 密文事件 / keys / to-device） |
| `scripts/e2ee-device-cdp.mjs` | 单端 crypto 初始化 + TC-06 三判据 |
| `scripts/e2ee-two-device.mjs` | 双端编排（Android CDP + Chromium） |
| `scripts/e2ee-two-androids.mjs` | 双模拟器（备用） |
| `scripts/tc06-real-send.mjs` | 真实点击发送单点复跑 |
| `scripts/d5-key-request-probe.mjs` | D5（UTD 兑现）取证 |
| `scripts/cdp-eval.mjs` | 移动端 WebView 执行 JS（CDP） |
| `/tmp/t15-clear-devices.mjs` | 设备基线清理（UIA 删设备，已验证） |
| `/tmp/t15-login.mjs` | 移动端真实输入事件登录（已验证可用） |

**本轮新增**：三智能体执行架构（§3）、全量交互矩阵（§6）、三份报告结构（§9）。

---

## 3. 执行架构：三智能体

### 3.1 角色与边界

| 角色 | 代号 | 职责 | **不做** |
|---|---|---|---|
| **编排者** | `orchestrator` | 持有任务队列与判据；派发用例；统一取 J2 证据；维护同步点；裁决争议；冻结/恢复队列；汇总三份报告 | 不亲自点 UI，不代写执行者的观察记录 |
| **移动端执行者** | `mobile-exec` | Android 模拟器（CDP 驱动 + 截图）；执行标注为 A 的用例；写移动端记录 | 不改判据；不判通过/失败；不碰桌面端 |
| **桌面端执行者** | `desktop-exec` | 桌面端（`pnpm tauri dev`）；执行标注为 B 的用例；写桌面端记录 | 同上 |

> 跨角色信息**一律经编排者中转**（执行者之间不直连），避免两边口径漂移。

### 3.2 协作协议（写进每个 agent 的初始指令）

1. **任务粒度**：编排者一次派一个"用例批次"（3–6 条），带 ID / 步骤 / 判据 / 期望证据；执行者完成即回执。
2. **回执格式**（固定，便于汇总）：
   ```
   [ID] 结果=observed|blocked|not-run
   事实：<看到了什么，不含判断>
   证据：<截图路径 / JSON 路径>
   异常：<若有，原始报错，不解释>
   ```
3. **不许说"通过"**：执行者只写 `observed`（观察到）；通过与否由编排者按 J1/J2/J3 判。
4. **J2 由编排者取**：执行者报"已发送"后，编排者立刻拉服务端事件，把密文证据与该用例绑定。
5. **阻塞上报**：执行者遇阻超过 2 分钟即报 `blocked` + 原因，不自行绕过。
6. **P0 冻结**：出现明文外泄、密文可被第三方读、密钥错误、解密失败无提示 → 立即停队列并上报。
7. **时钟**：S0 双方校时，执行者在回执里带本地时间戳（用于跨端消息对齐）。

### 3.3 派工顺序（谁先谁后）

```
S0 环境          orchestrator 自做（已完成，见 §4）
S1 身份/密钥     两边并行：mobile-exec 先登录 → 编排者核对 → 再让 desktop-exec 登录
S2 基础收发      desktop-exec 发起 → mobile-exec 接收 → 编排者取 J2 → 反向再来
S3 全量交互      orchestrator 按 §6 分组派发，一组一回合，组内双端配合
S4 恢复/回归     mobile-exec 为主（清数据重登），desktop-exec 配合
S5 汇总          orchestrator 汇总三判据矩阵 + 三份文档
```

**为什么 S1 要串行**：两个账号同时首登时，设备密钥上报有先有后，`/keys/query` 容易取到半成品状态，会把 P1/P3 判成失败。串行 + 编排者核对，避免假失败。

### 3.4 判据归属表（防止执行者越权）

| 动作 | 执行者 | 编排者 |
|---|---|---|
| 点 UI、填表单、截图 | ✅ | — |
| 报告"看到/没看到" | ✅ | — |
| 读服务端事件判是否密文 | — | ✅ |
| 判"通过/失败/未测" | — | ✅ |
| 决定是否继续下一组 | — | ✅ |
| 写入最终报告结论 | — | ✅ |

---

## 4. 已完成的前置（S0，2026-12-02 实测）

> 这些是**已发生的事实**，不是计划；执行时直接作为基线，不重复做。

| 项 | 结果 |
|---|---|
| 后端 | `http://127.0.0.1:8008`，`server_name=matrix.test`（与 `https://matrix.test` 同一实例） |
| 端口 | 桌面 `localhost:6130`、移动 `127.0.0.1:5210`，**可并发**（vite 按 `TAURI_ENV_PLATFORM` 分两套编译） |
| 设备基线 | `testuser1` 9→**0**、`testuser2` 51→**0**（UIA 逐个删，58 台全成功） |
| 模拟器 | `emulator-5554`，`boot_completed=1`，`com.tjg.app` 已 `pm clear` |
| 通道 | `adb reverse 5210/8008` + CDP `9222` 打通；`cdp-eval` 可读页面 |
| 移动端登录 | ✅ testuser1 进入 `/mobile/message`；恰好 **1 台**设备，`curve25519`+`ed25519` 齐全 |
| E1 预检 | `testuser1 ↔ testuser2` 的 DM 房间**已加密**（`m.megolm.v1.aes-sha2`）；另有 3 个**未加密**历史房（`e2e-live-room`/`e2e-live-group`/`GUI-yanzheng-1128`）可作 E3 对照 |

**S0 已暴露的两个待验发现**

1. **账号无交叉签名**：`/keys/query` 对 testuser1 返回 `master_keys=false`、`self_signing_keys=false`。若无交叉签名，SAS 只能建立**设备级**信任，无法上卷到账号 → K1/K3 判据需按"设备级"执行并在报告中标注该局限。
2. **D2 未复现**：`pm clear` 后首登**未弹**本地解锁框，crypto 正常上报。**已于 2026-12-16 S4 复验关闭**（`android_keystore` 可用且未配置本地解锁时首登不弹窗属设计预期；用例选择器应为 `.local-unlock-dialog`；setup 落盘 / 解锁框 / 错密码拒绝 / 冷启动恢复会话均通过，详见 `Task15-移动端问题记录.md` §3.2）。

---

## 5. 环境与前置（除 §4 之外仍需准备）

| 项 | 要求 |
|---|---|
| 桌面端 | `pnpm tauri dev`（自带 vite，6130）；登录 testuser2 / `Test@123` |
| 移动端 dev server | `TAURI_ENV_PLATFORM=android VITE_HOMESERVER_URL=http://127.0.0.1:8008 npx vite --host 127.0.0.1 --port 5210` |
| 账号 | `@testuser1:matrix.test` / `@testuser2:matrix.test`，密码 `Test@123` |
| 好友关系 | 已存在（DM 房间 `!8fPJGlrb5kh…`，已加密） |
| 证据目录 | `/tmp/t15-shots/`（截图）、`/tmp/t15-evidence/`（JSON） |

---

## 6. 全量交互矩阵

> 列说明：**端** A=移动端执行者 / B=桌面端执行者 / 双=两端配合；
> **自动** = 可由脚本/CDP 驱动（是/半/否）；`—` 表示非消息类不适用 J2。

### A · 身份与账号（13）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| A1 | 登录（正确密码） | 双 | 半 | 进入主界面；恰好 1 台设备 |
| A2 | 登录（错误密码） | B | 否 | 明确报错，不进入主界面 |
| A3 | 登出 | 双 | 半 | 回到登录页；本地会话清理 |
| A4 | 切换账号（A→B→A） | B | 否 | 数据不串；信任状态不残留（对应 K5） |
| A5 | 编辑昵称 | 双 | 半 | 对端 5s 内可见 |
| A6 | 上传头像 | 双 | 半 | 对端刷新可见；裁切窗口可操作 |
| A7 | 编辑签名 / 状态 | B | 否 | 对端可见 |
| A8 | 修改密码 | B | 否 | 成功后旧密码失效 |
| A9 | 忘记密码流程 | B | 否 | 能走到验证码环节（不实际改密） |
| A10 | 设备管理（查看设备列表） | B | 半 | 列表与实际设备一致（清基线后应为 1） |
| A11 | 删除设备 | B | 半 | 被删设备下线；其余设备不受影响 |
| A12 | 会话恢复（整页 reload） | A | 是 | 不要求重登；crypto 可用 |
| A13 | 多端并存（同账号两处登录） | B | 否 | **本轮不做**（规避 sync 游标冲突），仅记录未测 |

### B · 社交关系（10）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| B1 | 搜索账号并发起好友请求 | B | 否 | 对端收到通知 / 待处理 |
| B2 | 接受好友请求 | A | 否 | 双方好友列表互现 |
| B3 | 拒绝好友请求 | A | 否 | 请求消失，不建立关系 |
| B4 | **好友 DM 房间加密状态** | 双 | 是 | 新 DM 必须含 `m.room.encryption`（E1 正式复核） |
| B5 | 修改好友备注 | B | 否 | 备注仅本端可见 |
| B6 | 好友分组管理 | B | 否 | 分组增删改后重启保留 |
| B7 | 删除好友 | B | 否 | 关系解除；**已建 DM 是否保留**记录实际行为 |
| B8 | 拉黑 / 解除拉黑 | B | 否 | 拉黑后对方消息是否被拦截 |
| B9 | 好友详情页 | 双 | 否 | 资料完整；操作项可点 |
| B10 | 好友在线状态 | 双 | 半 | 绿点与实际一致 |

### C · 会话与房间（14）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| C1 | 创建群聊（默认是否加密） | B | 否 | 记录实际默认值（E2） |
| C2 | 邀请成员 | 双 | 否 | 被邀方出现房间 |
| C3 | 被邀请方接受 | A | 否 | 房间出现在列表 |
| C4 | 踢出成员 | B | 否 | 被踢方失去房间；**历史密钥轮换**（对应 R3） |
| C5 | 主动退群 | A | 否 | 列表移除；再进需重新邀请 |
| C6 | 修改群名 | B | 否 | 对端可见，含系统提示 |
| C7 | 修改群头像 | B | 半 | 对端可见 |
| C8 | 群公告 / 话题 | B | 否 | 对端可见 |
| C9 | 设为管理员 / 撤销 | B | 否 | 权限实际生效（能否踢人） |
| C10 | 转让群主 | B | 否 | 权限转移 |
| C11 | 解散群 | B | 否 | 双方列表移除 |
| C12 | 置顶会话 | 双 | 否 | 各端独立（本端设置不上云） |
| C13 | 免打扰 | 双 | 否 | 本端生效；不影响对端 |
| C14 | 标记已读 / 清空聊天记录 | 双 | 半 | 本端清空；**对端不受影响** |

### D · 消息（18）— E2EE 主战场

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| D1 | 文本双向（中英混排） | 双 | 半 | **J1+J2+J3** |
| D2 | 长文本 / 换行 / 折行 | 双 | 半 | 三判据；显示不溢出 |
| D3 | Emoji / 贴纸 | 双 | 半 | 三判据；贴纸渲染正确 |
| D4 | 图片（加密上传） | 双 | 半 | 三判据 + 媒体加密（`mxc` + 密钥信息） |
| D5 | 文件（加密上传 + 下载解密） | 双 | 半 | 下载可打开；文件名/大小正确 |
| D6 | 语音消息 | A→B | 否 | 录制→发送→对端可播（模拟器无麦，仅验发送端自录自播） |
| D7 | 视频消息 | 双 | 否 | 能发送与播放（大文件注意超时） |
| D8 | 位置消息 | B→A | 否 | 地图/坐标正确；使用合规地图数据源 |
| D9 | 链接预览 | 双 | 半 | 预览卡片生成；是否泄露链接明文 |
| D10 | 引用 / 回复 | 双 | 半 | 引用块正确；三判据 |
| D11 | 转发（单条） | 双 | 否 | 目标房正确；加密房→明文房是否提示降级 |
| D12 | 合并转发 | B | 否 | 内容完整；降级提示 |
| D13 | 编辑消息 | 双 | 否 | 编辑后仍为密文；对端显示"已编辑" |
| D14 | 撤回消息 | 双 | 半 | 两端都显示已撤回，无残留明文 |
| D15 | 删除本地消息 | 双 | 否 | 仅本端消失 |
| D16 | 表情回应（reaction） | 双 | 否 | 回应是否加密（记录实际）；两端同步 |
| D17 | 话题 / Thread | 双 | 否 | 线程内消息独立且加密 |
| D18 | 消息搜索（本地） | 双 | 否 | 加密消息能否被搜到（记录行为，非对错） |

### E · 加密与信任（12）— 本轮核心

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| **E1** | 好友 DM 房间 `m.room.encryption` | 双 | 是 | `algorithm=megolm`；缺失即 **P1** |
| E2 | 群聊默认加密策略 | B | 否 | 记录实际默认，不预设对错 |
| E3 | **非加密房对照** | 双 | 是 | 事件 type 为 `m.room.message`（证明 J2 有分辨力） |
| E4 | 私密聊天房 + 加密叠加 | A | 否 | 两者同时生效；焚毁文案不得写"服务端已删" |
| **K1** | SAS 设备验证（emoji/decimal） | 双 | 否 | 两端 emoji 序列**完全一致**；受 §4-1 影响只到设备级 |
| K2 | 验证**前**发消息 | 双 | 否 | 有"未验证设备"提示，不静默当已验证 |
| K3 | 绿锁 / 信任标识与实际一致 | 双 | 否 | 未验证不得显示安全（设备级口径） |
| K4 | SAS 取不到时**失败而非降级** | A | 否 | 必须明确失败；禁止回退到"设备指纹"（对他机恒 null） |
| K5 | 账号切换后信任缓存 | A | 否 | A→登出→B，绿锁/信任状态必须清空 |
| K6 | 撤销验证 / 删设备后 | B | 否 | 该设备消息降级为可疑 |
| K7 | 密钥备份 / 恢复密钥 | A | 否 | 未实现则记"未测"并注明 |
| K8 | 新设备 UTD 提示 | A | 否 | 不可解时必须明确提示（非静默空白） |

### F · 阅后即焚 & 私密聊天（6）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| F1 | 开启房间级焚毁 | 双 | 否 | 对端收到设置同步 |
| F2 | 焚毁倒计时显示 | 双 | 半 | 两端倒计时一致 |
| F3 | 到期自动移除 | 双 | 否 | **仅本机遮罩**；文案不得暗示服务端已删 |
| F4 | 立即焚毁 | 双 | 否 | 触发即隐藏 |
| F5 | 私密聊天：设密码 / 上锁 / 解锁 | A | 否 | 门禁生效；重启后仍锁 |
| F6 | 私密房在普通列表不可见 | A | 否 | 普通列表与搜索都不出现 |

### G · 实时状态与通知（8）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| G1 | Typing 指示 | 双 | 否 | 5s 内对端可见，停止后消失 |
| G2 | 已读回执 | 双 | 否 | 对端消息状态更新 |
| G3 | 未读计数 | 双 | 半 | 一端读完另一端清零 |
| G4 | 消息通知（应用内） | 双 | 否 | 应用内提示出现 |
| G5 | **系统通知是否泄露明文** | A | 否 | 锁屏/通知栏**不应**出现明文（E2EE 常见破口） |
| G6 | 免打扰下是否静音 | 双 | 否 | 设置生效 |
| G7 | 在线状态同步 | 双 | 半 | 绿点与真实状态一致 |
| G8 | 会话列表排序（最新置顶） | 双 | 半 | 新消息后该会话上浮 |

### H · 空间与目录（6）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| H1 | 创建空间 | B | 否 | `room_types:['m.space']` 正确 |
| H2 | 空间内建子房间 | B | 否 | 层级正确 |
| H3 | 邀请成员进空间 | B | 否 | 对端可见 |
| H4 | 空间设置（名称/头像/可见性） | B | 否 | 保存生效 |
| H5 | 目录浏览 / 加入房间 | B | 否 | 可加入且出现在列表 |
| H6 | 空间内消息加密继承 | 双 | 是 | 子房间是否继承加密（记录实际） |

### I · 设置（8）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| I1 | 通知设置 | 双 | 否 | 保存并重启后保留 |
| I2 | 主题切换（浅/深） | 双 | 半 | 全局生效；文字对比度可读 |
| I3 | 字号调整 | 双 | 半 | 生效且不破版 |
| I4 | 快捷键设置 / 恢复默认 | B | 否 | 生效 |
| I5 | 隐私设置 | B | 否 | 生效 |
| I6 | 存储 / 缓存清理 | B | 否 | 清理后应用可用 |
| I7 | 语言切换 | 双 | 半 | 文案整体切换，无残留中/英 |
| I8 | 关于 / 版本信息 | 双 | 否 | 版本号正确 |

### J · 跨端一致性（6）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| J1c | 同一房间消息顺序一致 | 双 | 半 | 逐条比对；时间差 ≤ 校时偏差 |
| J2c | 未读数一致 | 双 | 半 | 一端读完另一端清零 |
| J3c | 撤回 / 编辑同步 | 双 | 否 | 两端状态一致 |
| J4c | 昵称 / 头像更新同步 | 双 | 半 | 两端一致 |
| J5c | 置顶 / 免打扰不串端 | 双 | 否 | 本端设置不影响对端 |
| J6c | 时间显示与时区 | 双 | 否 | 跨日/跨时区一致 |

### K · 弱网与恢复（6）

| ID | 交互 | 端 | 自动 | 判据 / 期望 |
|---|---|---|---|---|
| K1n | 断网发送 | A | 半 | `adb shell svc data disable`；恢复后不重复不丢 |
| K2n | 重连补解 | 双 | 半 | 离线期消息上线后自动出明文 |
| K3n | 快速连发 5 条 | 双 | 半 | 顺序一致、无丢失 |
| K4n | 杀进程重启 | A | 是 | 会话恢复；crypto 可用 |
| K5n | 整页 reload | A | 是 | 仍弹解锁（TC-09）；crypto 可用 |
| K6n | 冷启动解锁门禁 | A | 是 | 按 TC-02 判据（§4-2 待复验） |

---

**覆盖统计**：13 + 10 + 14 + 18 + 12 + 6 + 8 + 6 + 8 + 6 + 6 = **107 条**

- **E2EE 强相关（必须做）**：D1–D5、D10、D13、D14、D16、E1–E4、K1–K8、F1–F4、G5、H6 ≈ **28 条**
- **可自动化（是/半）**：约 45 条
- **明确不可自动化**：SAS 比对、媒体播放、系统通知、摄像头类
- **本轮不做**：A13（同账号多端，规避 sync 游标冲突）

---

## 7. 阶段编排与同步点

| 阶段 | 内容 | 主责 | 同步点（对齐后才进下一阶段） |
|---|---|---|---|
| S0 | 环境就绪 | orchestrator | ✅ 已完成（§4） |
| S1 | 身份 / 设备密钥 / 交叉签名现状 | orchestrator | 两账号各 1 台设备、密钥齐全；交叉签名缺失已确认口径 |
| S2 | 基础收发（D1、D2） | desktop-exec 发起 → mobile-exec 接 | 双向各 1 轮 J1+J2+J3 全中 |
| S3 | 全量交互矩阵（A–K 组） | 按 §6 分组派发 | 每组回执齐 + J2 证据齐 |
| S4 | 恢复与回归（K 组 + K5/K8） | mobile-exec 为主 | 解锁门禁、新设备行为有结论 |
| S5 | 汇总 | orchestrator | 三份文档产出 |

**每阶段产出**：`/tmp/t15-evidence/S<n>-summary.json`（编排者写），并给一段阶段小结。

---

## 8. 证据规范

- 截图：`T15-<ID>-<A|B>-<序号>.png`（例 `T15-D1-A-02.png`）
- 服务端证据：`T15-<ID>-server.json`（`/rooms/{id}/messages` 原始响应，编排者取）
- 每条用例至少一份证据；**J2 必须有 JSON，不接受截图代替**
- 失败用例写全四段：**复现步骤 / 期望 / 实际 / 证据**
- 移动端日志：`adb logcat -s RustStdout:* chromium:*`
- 桌面端日志：dev 终端输出 / `~/Library/Logs/com.tjg.pc/`

---

## 9. 缺陷分级与报告

| 级别 | 定义 | 例子 |
|---|---|---|
| **P0** | 明文外泄、非成员可读、密钥错误、解密失败无提示 | 加密房事件 type 为 `m.room.message` |
| **P1** | 加密开关缺失、信任状态错误、恢复路径断 | E1 缺 `m.room.encryption`；K3 绿锁误报 |
| **P2** | 交互 / 样式 / 一致性，不影响机密性 | 排序不一致、按钮错位 |
| **P3** | 文案 / 细节 | 提示语不通顺 |

**三份产出**

| 文件 | 作者 | 内容 |
|---|---|---|
| `Task15-移动端问题记录.md` | mobile-exec | A 端逐用例事实 + 证据索引 |
| `Task15-桌面端问题记录.md` | desktop-exec | B 端逐用例事实 + 证据索引 |
| `Task15-联合验收结论.md` | orchestrator | 107 条三判据总矩阵、按级别缺陷清单、未测项与原因、是否放行 |

联合结论必须回答三问：
1. E2EE 在**两账号 × 两端**之间是否真实成立（J2 证据条数）？
2. 哪些用例**没测到**（不是"通过"）？为什么？
3. 是否放行？阻塞项归哪个仓（synapse-rust / SDK fork / Tjg）？

---

## 10. 风险与已知坑（决定结论可信度）

| # | 风险 | 影响 | 处置 |
|---|---|---|---|
| 1 | **账号无交叉签名**（§4-1） | SAS 只能到设备级，K1/K3 口径受限 | 按设备级执行并标注；先确认是实现缺失还是未触发 |
| 2 | **D2 未复现**（§4-2） | 已关闭（2026-12-16 S4 实测通过） | 用例选择器改为 `.local-unlock-dialog` / `[data-test="local-unlock-*"]`，结论见 `Task15-移动端问题记录.md` §3.2 |
| 3 | **D5 UTD 兑现侧缺失** | 新设备读历史预期失败 | 记已知缺陷，不算回归 |
| 4 | **D4 `/keys/upload` 不验签** | 安全基线问题 | 不在矩阵内，结论里记一笔 |
| 5 | **D8 Chromium 下移动页渲染慢** | 用浏览器当第二端会假失败 | 本轮用真模拟器 + 桌面端 |
| 6 | 双端 sync 游标冲突 | 同账号双端 400/游标回退 | 双账号各一端；A13 明确不做 |
| 7 | 设备基线再次被污染 | 每次 E2EE 脚本都会留设备 | **每阶段开始前编排者复核 `/devices` 数量**，超基线即清 |
| 8 | 无法操作物理手机 | 真机钥匙串、系统通知覆盖不到 | G5、D6 标注"覆盖度不足"，需人工真机补 |
| 9 | 模拟器无麦克风 | D6 只能验发送端自录自播 | 显式标注 |
| 10 | 地图/位置合规 | D8 涉及地图展示 | 使用合规数据源，不接违规瓦片 |

---

## 11. 派工前决策（2026-12-22 已定）

| # | 确认项 | 结论 | 落地方式 |
|---|---|---|---|
| 1 | 是否接受 **A13（同账号多端）不做** | ✅ **不做**（仅登记未测，不计通过） | 已写入清单 §7 说明 |
| 2 | 交叉签名缺失时 K1/K3 是否接受**设备级**结论 | ✅ **按设备级结论** | 交叉签名已于 K-22 修复并 live 回归（`e2e/cross-signing-live.spec.ts` 1 passed）；K1/K3 按 `isDeviceVerified` 与 `getDeviceVerificationStatus` 判定，报告中标注 crossSigningVerified 口径 |
| 3 | 107 条全做 还是 先做 **28 条 E2EE 强相关** | ✅ **先做 28 条** | 已由 §12 四套自动化脚本 + §13–§15 人工边界补测覆盖主体；剩余项见 `docs/testing/Task15-剩余人工边界验证清单.md`（101 条人工/真机边界） |

**执行状态（2026-12-22 复核）**：
- 28 条 E2EE 强相关的**协议/服务/UI 自动化部分已完成**：`e2ee-device-smoke`（28 通过）、`e2ee-two-device`（12 通过）、`e2ee-mobile-ui`（21 通过）、`e2ee-client-interactions`（55 通过）、`cross-signing-live`（1 通过）
- 人工边界部分见 `Task15-剩余人工边界验证清单.md`：多数已 observed/blocked/not-run，其中 **K-55 ~ K-67 已修复并模拟器复测 observed**（真机/iOS not-run），K-62/K-64 已由 synapse-rust 服务端修复并 API 回归通过（模拟器端到端 not-run）
- **A13 不做**（计划明确），全量 107 条剩余人工边界仍待派发（见清单 §7 合计 101 条）

---

## 12. 自动化验收执行记录（2026-12-16）

**环境**：Android 模拟器 `Medium_Phone`（`com.tjg.app` 当前代码 dev 壳 APK，WebView 加载 `http://tauri.localhost`）+ 移动端 vite dev server `127.0.0.1:5210` + Playwright Chromium（作为桌面/第二端 B，`127.0.0.1:5210/mobile/login`）+ 后端 `http://127.0.0.1:8008`；`adb reverse 5210/8008` 与 CDP `9222` 打通。

| 脚本 | 结果 | 覆盖要点 |
|---|---|---|
| `scripts/e2ee-device-smoke.mjs` | **28 passed / 0 failed / 3 info**（6.9s） | L0 homeserver 可达；L1 加密房 + `m.room.encryption` 落库；L2 明文互见；L3 双向 `m.room.encrypted` 字段完整；L4 device_keys/one_time_key 上传、对端查询、一次性密钥领取、匿名 401、缺签名拒绝；L5 SAS 验证信封通道（to-device request/ready/key/mac/done）；说明：SAS 数值仍由客户端比对 |
| `scripts/e2ee-two-device.mjs` | **12 passed / 0 failed / 1 skipped**（111.3s） | S0 账号与加密房；**S1** Chromium B 与 Android A 分别登录并上报 device_keys；**S2/S3** Android UI 真实点击发送出现 `m.room.encrypted`、SDK 直发、服务端 `encrypted=2 / plaintext=0`、Chromium 解密渲染；反向 Chromium → Android 解密渲染；未验证设备提示弹窗出现（2 台，提示性不阻断） |
| `scripts/e2ee-mobile-ui.mjs` | **21 passed / 0 failed / 0 skipped / 2 info**（49.0s，另两轮 20/1、21/0） | 真实 Android WebView（`emulator-5554` + `com.tjg.app` + CDP 9222）+ 两个 Playwright Chromium 上下文（A / B1）+ 移动端 vite 5210 + 后端 8008：**U1** Android B2 真实登出（`logoutExpiredSession` 清 Rust 令牌）→ 解锁门禁 → 登录账号 B 新设备并上报 `device_keys`、同步加密房；**UTD** 卡片渲染（标题「无法解密这条消息」/描述/role=note/无明文）、按钮存在、真实点击「查看原始事件」展开 `<pre>` 原始事件 JSON（含 event_id 与 `m.bad.encrypted` 密文失败标记、无明文）并可再次点击隐藏、真实点击「重试」发出标准 `m.room_key_request`（页面内包装 SDK `DeviceKeysManager.sendToDevice` 断言 `action=request`、`request_id`、`body.room_id/session_id/sender_key`，目标仅同账号另一设备）、B1↔B2 双向 `verifyDevice` 互信后点击重试/自动转发自愈（卡片卸载且正文出现 `utd-*`）；**D2** 长文本/换行/emoji 气泡与页面无横向溢出（`docOverflow=0`）；**D9** 链接复制图标 + 预览卡片标题为完整 URL；**D10** 回复引用块含被回复正文；**D13** 编辑正文替换 + 「已编辑」标记；**D16** reaction 芯片 `👍` 计数 1；**D14** 撤回后原文消失且行显示「对方撤回了一条消息」 |
| `scripts/e2ee-client-interactions.mjs` | **55 passed / 0 failed / 0 skipped / 4 info**（两轮复跑均稳定通过） | 双 Chromium 独立上下文（A 发送 / B 接收）真实登录 + 真实 SDK：**E3** 明文房对照（服务端 `m.room.message`、B 端原文）；**D2** 长文本/换行/emoji（`m.room.encrypted` + megolm、服务端 JSON 无 token/中文/emoji 明文、B 端解密 224/224 字符逐字一致）；**D4** 图片加密上传/下载解密（`uploadEncryptedFile` → `m.image` 加密内容；服务端事件为 `m.room.encrypted` + `m.megolm.v1.aes-sha2` 且无文件名明文；下载密文字节与上传密文长度一致、sha256 不同、无 PNG 文件头，`hashes.sha256` 与密文摘要匹配；B 端解密出 `m.image` + `file` 元数据，下载解密字节长度与 sha256 等于原图）；**D5** 文件加密上传/下载解密（同构 `m.file`，服务端密文经 `TextDecoder` 检查无正文 marker、无文件名明文，B 端下载解密后文件名与正文逐字一致）；**D9** 链接消息（服务端仅密文、链接明文未落库、B 端解出）；**D10** 回复（`m.in_reply_to` 随密文、B 端解出关系与正文）；**D13** 编辑（`m.replace` + `m.new_content` 密文、B 端解出新内容）；**D14** 撤回（服务端 `m.room.redaction` 指向目标事件、无残留明文、B 端 `isRedacted()=true`）；**D16** reaction（服务端记录实际形态 + B 端解出 `m.annotation` 关系）；**S6** 新设备 UTD 自愈（A 发加密消息 → B 新设备登录 `isDecryptionFailure()=true` → 应用真实入口 `retryDecryptAndRequestKey` / `matrixCryptoService.createRoomKeyRequest` 发出标准 to-device `m.room_key_request`（`action=request`、`session_id` / `sender_key` 与密文一致）→ 两侧 `verifyDevice` 互信 → 旧设备转发密钥 → 新设备重试解密 `isDecryptionFailure()=false` 且正文逐字一致）；**K2** 验证前状态（两端并行 `getDeviceVerificationStatus` 均为 `verified=false / crossSigningVerified=false / tofu=false`，不静默当已验证）；**K1** SAS 设备验证（B1 发起 `startSasVerification`、B2 接受、两端并行 `waitForSasView` 取 SAS：emoji 7 项 / decimal 3 项且两端 JSON 完全一致，两端并行 `confirmSas`）；**K3** 验证后信任状态（两端并行 `isDeviceVerified` 为 true，`getDeviceVerificationStatus` 明细一致）；**S9** 加密房服务端事件全量回扫明文泄露 0 |

**新增发现（D16，info）**：加密房内 `m.reaction` 在服务端以明文 `m.reaction` 存储（含 `m.annotation` 关系元数据：目标事件 ID 与 emoji key），未随 Megolm 加密。原因为 matrix-js-sdk `shouldEncryptEventForRoom()` 显式排除 `EventType.Reaction` 与 redaction 事件（`node_modules/matrix-js-sdk/src/client-encryption-utils.ts`），属 SDK 既有行为；前端按 R1 不另起平行加密实现，登记为已知边界（如需加密需在 SDK fork 侧调整）。撤回事件 `m.room.redaction` 同理按规范明文存储，但内容为空且服务端消息 JSON 无明文残留（D14 已断言）。

**新增发现（K-27，产品缺陷已修复）**：双端同时进入 SAS 验证 Ready 状态时，`MatrixVerificationService.handlePhaseChange` 两端均调用 `request.startVerification('m.sas.v1')`，rust-crypto 将并发 start 视为冲突并以 `m.user` 取消验证（B1 日志出现 `Verification cancelled by us with code m.user`，B2 日志出现 `Started a new SAS verification, replacing an already started one` 后请求被注销），导致两端 `waitForSasView` 报 `has no SAS available` / `verification request ... was not found`。修复（`MatrixVerificationService.ts` 委托新增 `src/services/matrix/crypto/sasStartCoordinator.ts`）：按设备 ID 字典序确定主启动侧（`SasStartCoordinator.shouldStartNow`，本端设备 ID 字典序更小者立即启动），非主启动侧延迟 `SAS_START_FALLBACK_DELAY_MS`（6s）兜底接管（若宽限期内收到对端 start 进入 Started 即清理兜底定时器并直接 `driveVerifier`），协调器内 `startPromises` 去重防重入，`clearTransactions` 清理全部定时器；`VerificationPhase` / `VerificationRequest` / `Verifier` 经 `src/services/matrix/sdk.ts` 转发保持 SDK 边界；同步更新单测 `MatrixVerificationService.test.ts`（主启动侧立即启动、非主启动侧宽限期兜底、宽限期内收到对端 start 不再自启）。修复后 live 复跑 K1/K2/K3 通过（连续两轮）。

**脚本稳定性修复**：`waitEvent` 原实现仅按 `eventId` 等待事件进入 timeline，而加密事件 wire content 可先带顶层明文 `m.relates_to` 进入本地事件且 `isDecryptionFailure()` 暂为 false、`body` 尚未解出，导致 D2/D9/D10/D16 偶发读到未解密内容；已为这些等待增加「解密后内容」predicate（如 `!e.utd && body` / `relates_to` 关系匹配），全量复跑 55 passed / 0 failed / 0 skipped / 4 info。

**本轮发现的协议/ SDK 行为登记（非缺陷）**：加密事件 `m.room.encrypted` 的 wire content 可能携带顶层明文 `m.relates_to`（加密关系），这是 SDK 既有实现，`waitEvent` 已按解密后内容判定。

**S4 复验证据（同一 Android 设备，账号 `@e2eamxpv6cqqsky:matrix.test` / `DEVICEGRzWAw6xri`）**：

- **D2 本地解锁门禁**：见 `Task15-移动端问题记录.md` §3.2（setup 落盘 verifier、reload/冷启动弹出 `.local-unlock-dialog`、错密码拒绝、正确密码解锁 32B key 并恢复会话）。
- **A12 / K5n 整页 reload**：重载后弹出「输入本地解锁密码」；解锁后自动恢复 `/mobile/message`，`isLocalUnlockUnlocked()=true`、`keyLen=32`、客户端 `hasClient=true`、`hasCrypto=true`、`deviceId=DEVICEGRzWAw6xri`。
- **K4n 冷启动**：`am force-stop` 后重启，splash 阶段弹解锁框，解锁后恢复会话且 crypto 可用（K-25 已验 testuser1，本轮双端账号复验一致）。

**验收脚本修复**：`e2ee-two-device.mjs` ① Chromium 登录提交按钮误选 `.login-tab`（登录 tab）→ 过滤 tab 只点提交按钮；② Android 登出后改为整页重载 `/mobile/login` 并自动处理 `.local-unlock-dialog` 解锁门禁。

**UI 渲染边界自动化（`e2ee-mobile-ui.mjs`）发现的产品缺陷（已修复并实测回归）**：

- **D9 链接预览卡片标题错误**（`src/components/rightBox/renderMessage/Text.vue` `processLongUrls`）：`URL_REGEX` 无捕获组，`content.replace(URL_REGEX, (match, url) => …)` 的第二个参数实为匹配偏移量，卡片标题显示为数字（实测 `"5"` 而非 URL）；修复为使用 `match` 作为标题，复测 `title=https://example.com/tjg-<tag>`。
- **页面 2px 横向溢出**（`src/mobile/components/chat-room/HeaderBar.vue`）：根节点 `.tjg-glass` 含 1px 边框且为 content-box，`w-full` 下宽度 413 > viewport 411，`documentElement.scrollWidth - innerWidth = 2`；根节点补 `box-border` 后复测 `docOverflow=0`、`bubbleOverflow=0`。

**脚本实现说明**：Android WebView 下 Matrix HTTP 走 Tauri `nativeFetch`，CDP `Network` 域捕获不到 `/sendToDevice/`，因此 `m.room_key_request` 断言通过在页面内一次性包装 `CryptoSDKAdapter.requireSDKDeviceKeysManager()` 返回实例的 `sendToDevice` 将调用载荷记入 `window.__tjgKeyReqLog`（不改产品代码）；登出需走 `matrixClientPlatform.logoutExpiredSession()` 真正清除 Rust 侧令牌后再 `location.replace('/mobile/login?platform=mobile')`，否则整页重载会恢复旧会话。

**未覆盖边界（不伪造通过）**：

- ~~双端脚本 `[S6] UTD 后是否发出 m.room_key_request` 本轮未触发（设备 UTD=0），跳过~~ 已由 `e2ee-client-interactions.mjs` 的 S6 段覆盖（新设备 UTD → 应用真实入口发标准 to-device `m.room_key_request` → 同账号设备 `verifyDevice` 互信 → 旧设备转发密钥 → 新设备自愈解密 `utd=false bodyMatch=true`）；`e2ee-two-device.mjs` 中的 `[S6]` 仍为历史占位（设备无 UTD 时跳过）。
- 全量 107 条交互矩阵中需人工/媒体/系统能力的项尚未自动化覆盖或仅覆盖协议/服务层：K1 SAS 协议层（两端 emoji/decimal 完全一致、confirm 与信任状态）已由 `e2ee-client-interactions.mjs` 覆盖，但**验证 UI 展示（验证框/比对界面/取消入口）**仍需人工比对；K2 未验证设备提示的**协议/服务层状态**已自动化（两端 `verified=false`），UI 提示展示已由 `e2ee-two-device.mjs` 见弹窗与 `e2ee-mobile-ui.mjs` 间接覆盖，人工复核保留；K3 设备级信任状态已自动化（`isDeviceVerified` + `getDeviceVerificationStatus`），UI 绿锁/信任标识显示仍属人工；D4/D5 的协议与媒体加解密已由 `e2ee-client-interactions.mjs` 覆盖（加密上传/下载解密/密文摘要匹配/服务端无明文），但 UI 气泡图片渲染与文件打开交互仍属人工；D6~D8 语音/视频/位置、G5 系统通知、F 组焚毁/私密聊天、K5 账号切换缓存、真机钥匙串与通知仍留作人工验收与既有缺陷跟踪。E3 / D2 / D9 / D10 / D13 / D14 / D16 与 S6 密钥请求 / 转发自愈的协议与 SDK 层已由 `e2ee-client-interactions.mjs` 覆盖（见上表）；移动端真实 WebView 的 UI 渲染边界（UTD 卡片/展开原始事件/隐藏/点击重试与 `m.room_key_request` 载荷/互信后自愈、D2 换行与横向溢出、D9 链接复制图标与预览卡片、D10 引用块、D13「已编辑」标记、D16 reaction 芯片、D14 撤回态）已由 `e2ee-mobile-ui.mjs` 真实点击断言覆盖（21 passed / 0 failed），其余视觉细节（配色、字号、动画、桌面端渲染）仍属人工/视觉验收边界。
- 交叉签名现状：已随 K-22 修复并完成 live 回归（`e2e/cross-signing-live.spec.ts` 1 passed），S1 设备密钥与交叉签名链路已具备。

---

## 13. 2026-12-18 清缓存重打包后模拟器复测补记

按「先清除缓存、重新打包再测试」清除应用数据（`pm clear com.tjg.app`）、重装 dev 壳 APK 并重启移动端 Vite dev server 后重新登录 U1，在 Android 模拟器 `emulator-5554`（非实体真机；iOS not-run）补测剩余人工边界，完整回执与证据路径见 `docs/testing/Task15-剩余人工边界验证清单.md` §9.10，问题台账见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` K-55 ~ K-59（§1、§2.26、§4、§6）与 `docs/testing/Task15-移动端问题记录.md` §3.3。

| 项 | 结果 | 要点 |
| :--- | :--- | :--- |
| K4 SAS 设备验证 | observed | 针对有 device_keys 的非当前设备 `DEVICE2x5RaDCMgB` 发起 SAS，约 120s 超时弹窗「获取验证码失败，请重试」+ 取消 / 重试，无指纹降级、无静默成功 |
| K2 未验证设备提示 | observed | 房间 banner「本房间有 96 台设备未通过交叉签名验证 / 仅向已验证设备发送 / 关闭」，不阻断收发 |
| K7 安全密钥 / 密钥备份 | blocked | 生成约 31s 失败「生成安全密钥失败，请重试。」，服务端返回 UIA required 且旧备份版本保留；登记 K-55 |
| K8 新设备 UTD 卡片 | observed | 沿用上一轮 observed（`§9.8` K-52） |
| E4 私密房 | observed | `m.room.encryption` 与 `com.hula.privacy.is_private:true` 同时生效 |
| F3 阅后即焚服务端形态 | observed | 服务端事件仍为 `m.room.encrypted`，`/event/$id` 仍返回密文 content，timeline 存在 `m.room.redaction`（`burn_after_read`）；删除语义文案口径不一致登记 K-59 |
| F4 立即焚毁 | not-run | 仅服务层方法，无 UI 入口 |
| F6 普通会话列表 / 搜索 | observed | `/mobile/message` 列表无独立 testuser2 DM 行，搜索 `testuser2` 显示「暂无会话」 |
| 新问题 | K-55 ~ K-59 | K-55 密钥备份 / 安全密钥创建 UIA 失败（P1）；K-56 清缓存重登后首帧假断网横幅（P1）；K-57 加密设置页冷启动 / 深链设备列表加载失败且无重试（P2）；K-58 设备列表旧设备 / 验证报错 / 交叉签名状态展示与 141 台历史设备基线污染（P2）；K-59 阅后即焚删除语义文案口径不一致（P2） |

未覆盖项保持 not-run：K1a / K1b / K3 / K6、F1 / F2 / F5、D 组剩余项（D3 / D4 UI / D5 UI / D6-D8 / D11 / D12 / D15 / D17 / D18）、A 组剩余项（A2 / A5-A10）、B 组、C 组、G 组、H / I / J、K1n-K3n、P4 / P5、V1-V4、真机与 iOS（A13 计划明确不做）。本轮仅文档回写（未改源码 / 服务端 / vendored SDK tarball），门禁结果见清单 §9.10 结论。

---

## 14. 2026-12-19 剩余人工边界（G / K3n / P4 / P5 / F1）模拟器复测补记

在 Android 模拟器 `emulator-5554`（非实体真机；iOS not-run）沿用既有 Vite `5210` 与后端 `8008`，以 U1 移动端 UI + U2 REST 辅助复测剩余可自动化边界，完整回执与证据路径见 `docs/testing/Task15-剩余人工边界验证清单.md` §9.11；新登记问题见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` K-60 ~ K-65（§1、§2.27、§6）与 `docs/testing/Task15-移动端问题记录.md` §3.3。

| 项 | 结果 | 要点 |
| :--- | :--- | :--- |
| G1 typing 指示 | observed（未达标） | U2 REST typing PUT 200，U1 房间页 7.7s 无「正在输入」；移动端无 typing UI，且 initial sync 有 `m.typing` / 增量 sync 30s 无（K-62 / K-63） |
| G2 已读回执 | observed（未达标） | U2 发消息 U1 1072ms 可见且本地 `readUpTo` / receipts 正确；U2 40s 轮询及双向增量 sync 均无 `m.receipt`，REST POST receipt 200 但增量 `seen:[]`（K-62） |
| G3 未读计数 | observed（未达标） | 2 条新消息列表显示 `badge="3"`（SDK=2 / store=3）；打开会话清零后列表仍显示红色 `0` 徽标（基线 `zeroBadgeCount=21`）（K-60 / K-61） |
| G8 非顶部会话上浮 | observed（排序达标，未读偏差） | 非顶部房 `R4-JoinProbe-1797509083601` 发消息后 505ms 上浮 index 0、预览更新；badge 0→2（SDK=1 / store=2）（K-61） |
| K3n 快速连续发送 | observed（通过） | 移动端快速发 5 条全部 clicked+cleared（6828ms），SDK 5 条时间戳单调，服务端顺序 [1..5]、无重复无丢失 |
| P4 双端校时 | observed | 设备比服务端慢 5404ms、比宿主慢 5153ms（模拟器时钟漂移，非应用缺陷） |
| P5 私密聊天隔离与密码门禁 | observed（隔离成立，门禁未观察到） | 普通列表无加密 DM；`secretChat` 未配置（`configured=false / enabled=false / hasHash=false`）时 `/mobile/secretChat` 被守卫静默挡回 `/mobile/message`、无配置引导（K-65） |
| F1 房间级焚毁时长同步 | observed（部分达标，U2 为 REST 观测） | vendor `/burn` 初始 30000ms；点 60s 后 175ms 双端 60000、UI 高亮 266ms；点回 30s 后 219ms 恢复；标准 `m.room.burn_after_read` 状态事件 404（K-64） |
| 新问题 | K-60 ~ K-65 | K-60 会话列表未读 0 红色徽标（P2）；K-61 列表未读数与 SDK 不一致且偏大（P1）；K-62 增量 sync 不下发 `m.typing` / `m.receipt`（P1）；K-63 移动端无 typing UI（P2）；K-64 焚毁标准状态事件 404（P2）；K-65 私密路由未配置静默挡回无引导（P2） |

未覆盖项保持 not-run：K1a / K1b / K3 / K6、F2 / F3 / F4 / F5 / F6、D 组、A 组、B 组、C 组、H / I / J、K1n / K2n、V1-V4、G4-G7、真机与 iOS（A13 计划明确不做）。本轮仅文档回写（未改源码 / 服务端 / vendored SDK tarball），门禁结果与 R3 结论见清单 §9.11。

---

## 15. 2026-12-19 焚毁与私密聊天（F2 / F3 / F4 / E4 / F5 / F6）模拟器复测补记

环境同 §14（Android 模拟器 `emulator-5554`，非实体真机；iOS not-run）；U1 经 `pm clear` 清除应用数据后重新 UI 登录获得新设备 `DEVICEYCn-VJA9Nj`（旧设备密钥不一致属 K-54 类，不计新缺陷），U2 仅 REST 辅助，无第二可加密 UI 客户端。完整回执与证据路径见 `docs/testing/Task15-剩余人工边界验证清单.md` §9.12；新登记问题见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` K-66 ~ K-67（K-68 复核撤销，§1、§2.28、§6）与 `docs/testing/Task15-移动端问题记录.md` §3.3。

| 项 | 结果 | 要点 |
| :--- | :--- | :--- |
| F2 焚毁倒计时显示 | observed（部分达标） | 加密 DM `RID` 焚毁 30000ms；U1 发消息显示「等待阅读」，U2 REST `markBurnRead` 200 后 U1 转 burning 倒计时 `30s`；U2 无加密 UI，「双端倒计时一致」未实测 |
| F3 到期自动移除 | observed（部分达标） | 到期约 36.5s 后消息整体消失，无「已焚毁 / 本机已移除」提示（K-67）；服务端事件仍为 `m.room.encrypted`、无明文、`redacted=false`；本地账本 `pending` / `purgeAttempts=4`，logcat 搜索 worker 30s 握手超时丢弃索引事件（K-66） |
| F4 立即焚毁 | blocked | 仅 `MatrixBurnAfterReadService.burnMessage` 服务方法，无 UI 入口 / i18n 文案 |
| E4 私密聊天 + 加密叠加 | observed（通过） | `RID` 私密模式 + Megolm；服务端事件 `m.room.encrypted` 无明文；UI 文案「等待阅读」/ 倒计时 `30s`，无「服务端已删」 |
| F5 私密聊天密码门禁 | observed（通过） | 设置密码后 `secretChat` enabled + passwordHash → reload → 守卫弹「解锁私密聊天」→ 错密码 3 次 toast「密码不正确」/ 输入清空 / 第 3 次出现失败提示与「去设置密码」→ 正确密码跳转 `/mobile/secretChat` 并显示私密会话 |
| F6 私密房不在普通列表与搜索 | observed（通过；K-68 复核撤销） | 解锁后私密页可见；普通列表实际渲染 23 条名称不含 `RID`（`visibleHasRid=false`），原始 store 28 条含 `RID` 属按设计保留；搜索 `testuser2` 0 条、对照 `e2e-live-group` 1 条；初测 `hasTestuser2` 系群预览子串误命中，K-68 误报撤销 |
| 新问题 | K-66 ~ K-67 | K-66 移动端搜索 worker 握手超时致索引事件丢弃与焚毁 purge `redactSearch` 长期 pending（P1）；K-67 焚毁到期消息直接消失无「已焚毁 / 本机已移除」提示（P2）；K-68 经复核为误报并撤销 |

未覆盖项保持 not-run：K1a / K1b / K3 / K6、F2 双端倒计时一致性、D 组、A 组、B 组、C 组、H / I / J、K1n / K2n、V1-V4、G4-G7、真机与 iOS（A13 计划明确不做）。本轮仅文档回写（未改源码 / 服务端 / vendored SDK tarball），门禁结果与 R3 结论见清单 §9.12。

K-68 复核（2026-12-19，Android 模拟器 `emulator-5554`，非实体真机；iOS not-run）：经 CDP 精确核验，普通会话列表实际渲染 `.mobile-session-list .session-row` 23 条名称不含 `testuser2`（`visibleHasRid=false`，首条 `R4-JoinProbe-1797509083601`），搜索 `testuser2` 0 条而对照 `e2e-live-group` 命中 1 条，私密房仅在解锁后的 `/mobile/secretChat` 展示；原始 Pinia store `session.sessionList` 28 条含 `RID` 属设计内数据源（视图层 `useMobileSessionList.ts:117` 已按 `!isPrivateRoom` 过滤）。初测 `hasTestuser2=true` 系普通群预览 `testuser2:R15-G8-1797639869783` 子串误命中，K-68 撤销，无源码改动。证据 `/tmp/t15-p1/out/r18-verify-k68b.json`、截图 `/tmp/t15-p1/shots/r18b-ordinary.png.png`、`r18b-search-private.png.png`、`r18b-search-control.png.png`、`r18b-secret.png.png`（临时产物不入库）。
