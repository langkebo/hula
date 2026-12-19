# Task 15 · 剩余人工边界测试验证清单

> 生成日期：2026-12-16
> 依据：`docs/testing/Task15-双账号E2EE验收-测试计划.md`（§4 已完成前置、§5 环境、§6 全量交互矩阵、§8 证据规范、§9 缺陷分级、§12 自动化执行记录与未覆盖边界）、`docs/testing/Task15-移动端问题记录.md`（§3.2、§4）、`docs/testing/桌面端功能测试记录-20261127.md`（§8、§12.14、§12.21 等历史遗留）。
> 用途：覆盖已自动化之外的剩余人工 / 真机 / 视觉边界，可直接按条目派工与回执。不重复自动化已覆盖项，也不把未测项记为通过。

---

## 0. 执行口径

### 0.1 自动化已完成基线（不重复执行）

| 维度 | 覆盖内容 | 结果 |
|---|---|---|
| 协议层 | `scripts/e2ee-device-smoke.mjs`：L0-L5（加密房、密文事件、device_keys / one_time_key、SAS to-device 信封） | 28 passed / 0 failed / 3 info |
| 双端收发 | `scripts/e2ee-two-device.mjs`：Android 真实点击发送、双向密文 / 解密、未验证设备弹窗 | 12 passed / 0 failed / 1 skipped |
| 移动端 UI | `scripts/e2ee-mobile-ui.mjs`：UTD 卡片 / 展开原始事件 / 点击重试 `m.room_key_request` / 互信自愈、D2 换行与溢出、D9 链接卡片、D10 引用块、D13 已编辑、D16 reaction 芯片、D14 撤回态 | 21 passed / 0 failed / 2 info |
| 客户端交互 | `scripts/e2ee-client-interactions.mjs`：E3、D2、D4、D5（加密媒体上传/下载解密）、D9、D10、D13、D14、D16、S6 UTD 自愈、K1 两端 SAS emoji/decimal JSON 一致、K2 验证前 `verified=false`、K3 验证后 `isDeviceVerified=true`、S9 明文回扫 | 55 passed / 0 failed / 4 info |
| 交叉签名 | `e2e/cross-signing-live.spec.ts`（K-22 修复后 live 回归） | 1 passed |
| 本地解锁与恢复 | S4：setup 落盘、`.local-unlock-dialog` 解锁、错密码拒绝、整页 reload、`am force-stop` 冷启动恢复会话（A12、K4n、K5n、K6n 对应部分） | 已复验通过 |

### 0.2 通用前置

| 项 | 值 |
|---|---|
| 后端 | `http://127.0.0.1:8008`（`server_name=matrix.test`） |
| 账号 | `@testuser1:matrix.test` / `@testuser2:matrix.test`，密码均为 `Test@123`（仅人工验收；脚本类账号见各脚本） |
| 桌面端 | `pnpm tauri dev`（端口 6130），登录 testuser2 或 testuser1 |
| 移动端 | Android 模拟器 `Medium_Phone`（`emulator-5554`）+ `com.tjg.app` + CDP `9222`；dev server `TAURI_ENV_PLATFORM=android VITE_HOMESERVER_URL=http://127.0.0.1:8008 npx vite --host 127.0.0.1 --port 5210`；`adb reverse tcp:5210` / `tcp:8008` |
| 加密房 | 双账号 DM `!8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0`（已加密）；历史未加密对照房 `e2e-live-room` / `e2e-live-group` / `GUI-yanzheng-1128` |
| 截图目录 | `/tmp/t15-shots/`，命名 `T15-<ID>-<A|B>-<序号>.png` |
| JSON 目录 | `/tmp/t15-evidence/`，命名 `T15-<ID>-server.json` 等 |
| 日志 | 移动端 `adb logcat -s RustStdout:* chromium:*`；桌面端 dev 终端 / `~/Library/Logs/com.tjg.pc/` |

### 0.3 判定与回执

- 消息类条目须同时按 §1 三判据判定：**J1** 发送端明文气泡；**J2** 服务端事件 `type === 'm.room.encrypted'` 且 `algorithm === 'm.megolm.v1.aes-sha2'`（由编排者统一拉 `/rooms/{id}/messages`，不接受截图替代）；**J3** 接收端渲染明文且无 UTD 占位。
- 执行者只回执 `observed` / `blocked` / `not-run` + 事实 + 证据路径，不自行判通过；判定与定级由编排者按 §9 给出。
- 出现明文外泄、非成员可读、密钥错误、解密失败无提示 → 立即停队列按 **P0** 上报。
- 优先级沿用计划 §9：P0 机密性 / P1 信任与恢复路径 / P2 交互样式一致性 / P3 文案细节。

---

## 1. E2EE 信任与验证 UI（K 组，协议层已自动化、UI 人工）

> 说明：K1/K2/K3 的协议与服务层状态已由 `e2ee-client-interactions.mjs` 断言，以下只验界面展示、人工比对与交互入口；不得据此重复声称协议层通过。

| 编号 | 优先级 | 前置 | 操作步骤 | 判定标准 | 取证 | 现状 / 备注 |
|---|---|---|---|---|---|---|
| K1a | P1 | 双账号各一台在线设备，DM 加密房已建；交叉签名已随 K-22 具备 | A 移动端（testuser1）向 B 桌面端（testuser2 的另一设备）发起设备验证；两端进入验证弹窗 | 两端同时出现验证框；显示 7 个 emoji 及对应名称，逐一人工比对**完全一致**；存在「确认 / 取消」入口 | 两端截图 `T15-K1a-A/B-01/02.png`；服务端 to-device 信封 JSON | 协议层已由 `e2ee-client-interactions.mjs` 覆盖（JSON 一致），仅 UI 展示与人工比对待验 |
| K1b | P1 | 同 K1a | 同 K1a，但在验证方式中选择 decimal（如界面提供）；记录 3 组数字并两端比对；另触发一次取消 | 两端 3 组数字完全一致；点击取消后两端均进入已取消态、不残留信任；重试验证可重新建立 | 两端截图 + 取消后设备信任状态 JSON | 与 K1a 同期执行；若界面不支持切换 decimal，记录实际并提供「仅 emoji」结论 |
| K2 | P1 | 新设备未完成 SAS 验证 | 用未验证设备在加密房发送 / 接收消息，观察提示 | 出现「未验证设备」类提示，不静默显示为已验证；提示不阻断正常收发 | 截图 + 设备验证状态 JSON | 协议层已验证 `verified=false`；`e2ee-two-device.mjs` 已观察到弹窗，人工复核提示文案与出现时机 |
| K3 | P1 | 完成 K1a/K1b | 分别在验证前、验证后观察加密房/会话列表的绿锁或信任标识 | 未验证时不显示安全标识；验证后仅对该设备显示设备级信任（交叉签名可用时按账号级口径记录）；状态明细与 `getDeviceVerificationStatus` 一致 | 前/后对照截图 + 状态 JSON | 协议层已断言 `isDeviceVerified` 与状态明细一致，UI 标识待人工核对 |
| K4 | P1 | 移动端开发者选项可断网或拦截 to-device | 发起 SAS 验证后切断网络 / 阻止 SAS 信封交换，等待超时 | 验证明确失败并提示重试；**不得**降级为「设备指纹」或静默成功（他机指纹恒为 null） | 截图 + 失败日志 | 计划 §6 K4 要求；本轮未自动化。执行时记录超时时长与文案 |
| K5 | P1 | 移动端已有 testuser2 已验证设备状态 | 以 testuser1 完成验证并产生信任状态后登出，切到 testuser2 登录（再切回 testuser1） | 切换账号后绿锁/信任状态清空，不把上一账号的信任带到新账号；切回后状态按账号独立重取 | 切换前后截图 + 本地存储/状态 JSON | 与 A4 同批执行（A4 验数据不串，K5 验信任缓存）；2026-12-18 模拟器回归 PASS（模拟器非真机）：U1 本机设备验证与降级横幅 → 统一登出 → U2 无 U1 信任残留 / 无横幅 → 回登 U1 恢复，详见 §9.9；SDK issue #8 仍待真机回归后关闭 |
| K6 | P1 | 双账号均已完成设备验证并有加密消息 | B 桌面端在设备管理中删除已验证设备（或撤销验证），继续发送加密消息 | 被删/被撤销设备的消息降级为可疑（提示未验证 / 信任失效），不继续显示绿锁 | 截图 + 服务端设备列表 + 信任状态 JSON | 需先确认界面是否提供「撤销验证」入口；无入口时只做删设备路径并记录 |
| K7 | — | 无 | 检查设置 / 安全页是否存在密钥备份、恢复密钥入口 | 若存在：按界面完成备份 → 换设备恢复并验证历史消息可解；若不存在：直接记 **未测（能力未实现）** 并注明 | 入口截图或「无入口」截图 | 计划 §6 明确「未实现则记未测并注明」；不得记为通过 |
| K8 | P1 | 新设备登录同账号，且历史加密消息密钥未转发 | 新设备打开含历史加密消息的房间 | 显示 UTD 卡片（标题 / 描述 / 查看原始事件 / 重试），不可解时不静默空白 | 截图 | 卡片渲染与点重试已由 `e2ee-mobile-ui.mjs` 覆盖；此处仅人工确认展示保留且无明文泄露 |
| E4 | P1 | 私密聊天房且开启加密叠加 | 创建 / 打开私密聊天并确认房间同时启用 Megolm 加密；查看焚毁提示文案 | 私密聊天与加密同时生效；焚毁相关文案不得写「服务端已删」；服务端事件为 `m.room.encrypted` | 截图 + 服务端事件 JSON | 计划 §6 E4 要求；与 F 组同批执行 |

---

## 2. 媒体与消息 UI（协议 / 加解密已自动化，剩余 UI 交互与真机播放）

| 编号 | 优先级 | 前置 | 操作步骤 | 判定标准 | 取证 | 现状 / 备注 |
|---|---|---|---|---|---|---|
| D3 | P2 | 加密 DM 房 | 发送 Emoji 与贴纸各一条，对端查看 | J1+J2+J3；贴纸渲染正确、无裂图；气泡内 Emoji 与正文一致 | 两端截图 + 服务端事件 JSON | 协议层尚未单独覆盖贴纸，D2 仅覆盖文本内 emoji |
| D4 | P2 | 加密 DM 房，准备 JPG/PNG | 一端选图发送，另一端查看并点击放大 | J1+J2+J3；服务端为密文且无文件名明文；对端气泡渲染图片、可预览、无裂图；下载解密字节与原文一致 | 两端截图 + 服务端事件 JSON | 加密上传/下载解密已由 `e2ee-client-interactions.mjs` 覆盖；**气泡渲染与预览交互**待人工 |
| D5 | P2 | 加密 DM 房，准备带中文名的文件 | 一端发送文件，另一端点击打开 / 下载 | J1+J2+J3；显示文件名与大小正确；下载后可打开且内容一致 | 两端截图 + 下载文件 sha256 | 加密上传/下载解密已自动化；**UI 文件名 / 大小展示与打开交互**待人工 |
| D6 | P2 | 真机（非模拟器）或确认模拟器无麦限制 | 录制语音 → 发送 → 本端自播；真机加测对端播放 | 录音时长 / 波形正常；本端可播；对端可播且无杂音；服务端为密文 | 截图 / 录屏 + 服务端事件 JSON | 模拟器无麦，仅能验发送端自录自播；对端播放与真机麦克风权限需真机补验 |
| D7 | P2 | 加密 DM 房，准备短视频与小体积视频 | 发送视频，对端播放；另测大文件超时行为 | 发送后气泡可播；对端可播放；超时给出明确失败提示而非卡死；服务端为密文 | 截图 / 录屏 + 日志 | 计划 §6 标注「大文件注意超时」 |
| D8 | P2 | 桌面端 / 移动端具备定位权限（或手输位置） | B 端发送位置，A 端查看地图与坐标；确认地图数据源合规 | 地图可加载且坐标正确；使用合规地图数据源，不加载违规瓦片；服务端为密文 | 截图 + 服务端事件 JSON + 地图源配置 | 合规性需显式核对地图数据源 |
| D11 | P2 | 准备加密房与明文对照房 | 在加密房转发单条消息到加密房；再转发到明文房 | 目标房内容正确；加密房→加密房仍为密文；加密房→明文房有明确降级提示（如适用） | 目标房截图 + 两端服务端事件 JSON | 记录降级提示实际文案；无提示则登记缺陷 |
| D12 | P2 | 桌面端，准备多条消息 | 执行合并转发到加密房与明文房 | 合并内容完整、顺序一致；目标房加密属性正确；降级提示同上 | 截图 + 服务端事件 JSON | 桌面端操作入口待人工确认 |
| D15 | P2 | 两端均有同一消息 | 一端执行「删除本地消息」 | 仅本端消失，对端仍可见；服务端原始事件未被撤回 / 删除；重新同步后本端仍按删除策略处理 | 两端截图 + 服务端事件 JSON | 与 D14 撤回区分：D14 已自动化（服务端 `m.room.redaction`），D15 仅本端 |
| D17 | P2 | 加密房 | 发起话题 / 线程回复并互发消息 | 线程内消息独立展示；线程内事件为 `m.room.encrypted`；对端可正常解密 | 截图 + 服务端事件 JSON | 计划 §6 标注线程内消息独立且加密 |
| D18 | P2 | 两端均有历史加密消息 | 使用本地消息搜索关键字检索 | **记录实际行为**（能否搜到密文消息、搜索结果是否回填）；不得因搜索把明文写入服务端 | 搜索截图 + 服务端事件 / 索引落盘检查 | 计划 §6 明确「记录行为，非对错」；若存在本地明文索引需在结论中标注 |

---

## 3. 阅后即焚与私密聊天（F 组）

> 桌面端功能测试记录 §6.5 已有服务层 + 真实 homeserver 的双账号验证底账，但 Task15 计划 §12 仍将 F 组列为人工验收边界；本节侧重 UI、倒计时视觉、文案与重启持久化，不复述服务层结论。

| 编号 | 优先级 | 前置 | 操作步骤 | 判定标准 | 取证 | 现状 / 备注 |
|---|---|---|---|---|---|---|
| F1 | P1 | 双账号在加密 DM 房 | 一端开启房间级阅后即焚并设置时长 | 对端收到设置同步；两端设置显示一致 | 两端截图 + 房间状态事件 JSON | 需记录同步耗时 |
| F2 | P2 | 已开启房间级焚毁 | 两端各发一条消息，观察倒计时显示 | 两端倒计时数值一致（误差在校时范围内）；倒计时视觉清晰可读 | 两端截图 | 桌面端记录 12.21 曾因无法切账号阻塞「阅后即焚 UI 倒计时/销毁视觉」，本轮补验前先确认该阻塞是否已解除 |
| F3 | P1 | 房间级焚毁生效，等待到期 | 到期后观察两端消息状态与服务端事件 | 消息仅在**本机遮罩 / 隐藏**；文案不得暗示服务端已删除；服务端事件仍存在且无明文 | 截图 + 服务端事件 JSON | 文案审查为重点（不得出现「服务端已删」类表述） |
| F4 | P2 | 房间级焚毁已开启 | 手动触发「立即焚毁」 | 触发即隐藏 / 移除；对端行为按设计记录；服务端事件形态记录 | 截图 + 服务端事件 JSON | 记录两端是否同时触发 |
| F5 | P1 | 移动端，私密聊天功能可用 | 设置私密聊天密码 → 退出重进 → 上锁 → 解锁；另测错误密码 | 门禁生效；重启后仍锁；错误密码被拒绝且不进入私密列表 | 截图 + 关键状态日志 | 与本地解锁门禁区分：此处是私密聊天独立密码 |
| F6 | P1 | 已存在私密聊天房 | 在普通会话列表与搜索结果中查看 | 私密房间在普通列表与搜索均不出现；仅通过私密入口解锁后可见 | 列表与搜索截图 | 若搜索仍能命中，按 P1 登记 |

---

## 4. 通知与系统能力（真机）

| 编号 | 优先级 | 前置 | 操作步骤 | 判定标准 | 取证 | 现状 / 备注 |
|---|---|---|---|---|---|---|
| G5 | P0 | 真机（Android / iOS），应用在后台；加密房有未读消息 | 对端发送带唯一 marker 的加密消息，观察系统通知栏与锁屏 | 通知栏 / 锁屏**不得出现明文 marker**；仅显示通用提示或脱敏摘要；点击通知进入后正常解密 | 锁屏与通知栏截图 + 服务端事件 JSON | E2EE 常见破口；计划 §10 风险表第 8 条明确真机才能覆盖 |
| S-01 | P0 | Android 真机 / 模拟器 + iOS 真机 | 检查安全存储后端与系统通知权限；冷启动验证会话恢复 | Android 为 `android_keystore`；iOS 使用 Keychain；通知权限申请 / 拒绝路径正常；掉电重启后密钥可用 | 后端信息截图 / 日志 + 冷启动截图 | 计划 §10 第 8 条：真机钥匙串覆盖不足，需补 |
| G1 | P2 | 双端进入同一加密房 | 一端持续输入，另一端观察；停止输入后再观察 | 5s 内对端出现 typing 指示，停止后消失 | 两端截图 / 录屏 | 计划 §6 G1 |
| G2 | P2 | 双端在加密房 | 一端发送消息，另一端阅读后回看发送端状态 | 对端消息状态（已读 / 已送达）正确更新 | 截图 | 计划 §6 G2 |
| G3 | P2 | 存在未读消息 | 一端读完，另一端核对未读计数 | 一端读完后另一端未读清零（或按产品设计同步） | 两端截图 | 计划 §6 G3 |
| G4 | P2 | 应用在前台 | 对端发消息，观察应用内提示 | 应用内提示出现，不泄露正文（若含预览必须为密文态 / 脱敏） | 截图 | 与 G5 一并核查预览内容 |
| G6 | P2 | 开启会话免打扰 | 对端发消息 | 免打扰下不响铃 / 不震动，应用内仍可见 | 录屏 / 日志 | 计划 §6 G6 |
| G7 | P2 | 双端在线 | 切换在线 / 离开状态并互看 | 在线状态与真实状态一致 | 两端截图 | 计划 §6 G7 |
| G8 | P2 | 多个会话 | 向非顶部会话发新消息 | 新消息后该会话上浮；排序稳定 | 截图 | 计划 §6 G8 |

---

## 5. 非 E2EE 交互矩阵剩余项（A / B / C / H / I / J / 弱网 K 组）

> 这些条目非 E2EE 核心，但属于计划 §6 全量 107 条矩阵的剩余部分；除标注外均未自动化。

### 5.1 身份与账号（A 组）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 | 备注 |
|---|---|---|---|---|---|
| A2 | P2 | 登录页输入错误密码提交 | 明确报错，不进入主界面，不残留会话 | 截图 + 登录日志 | |
| A3 | P2 | 任一账号执行登出 | 回到登录页；本地会话清理（不残留 token / 同步游标） | 截图 + 本地存储检查 | |
| A4 | P1 | 账号 A 登录产生数据与信任状态后登出，切账号 B 再切回 A | 数据不串；B 看不到 A 的房间 / 消息 / 信任状态；切回 A 正常 | 切换前后截图 | 与 K5 同批执行；2026-12-18 K5 模拟器回归同批验证无 U1 信任 / 存储残留，见 §9.9 |
| A5 | P2 | 修改昵称，对端刷新观察 | 对端 5s 内可见新昵称 | 两端截图 | |
| A6 | P2 | 上传头像并裁切，对端刷新观察 | 裁切窗口可操作；对端可见新头像 | 截图 | |
| A7 | P2 | 编辑签名 / 状态，对端观察 | 对端可见 | 截图 | 桌面端 |
| A8 | P2 | 修改密码后用旧密码登录 | 新密码成功，旧密码失效 | 截图 / 接口返回 | 桌面端；注意测试后恢复 `Test@123` |
| A9 | P2 | 触发忘记密码流程 | 能走到验证码环节（不实际改密） | 截图 | 桌面端 |
| A10 | P2 | 查看设备管理列表 | 列表与实际设备一致（清基线后不含残留） | 截图 + `/devices` 返回 | 执行前先核对基线 |
| A11 | P2 | 删除另一台设备 | 被删设备下线；其余设备不受影响 | 截图 + 日志 | 桌面端 |
| A13 | — | 同账号两处同时登录 | **本轮不做**，仅记录未测及原因（规避 sync 游标冲突） | — | 计划明确不做，保留未测标注 |

### 5.2 社交关系（B 组）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 |
|---|---|---|---|---|
| B1 | P2 | 搜索账号并发起好友请求 | 对端收到通知 / 待处理 | 两端截图 |
| B2 | P2 | 对端接受好友请求 | 双方好友列表互现 | 两端截图 |
| B3 | P2 | 对端拒绝好友请求 | 请求消失，不建立关系 | 两端截图 |
| B4 | P1 | 建立新 DM 后检查房间加密状态 | 新 DM 含 `m.room.encryption` 且 `algorithm=megolm`（E1 正式复核） | 房间状态 JSON + 截图 |
| B5 | P2 | 修改好友备注 | 备注仅本端可见 | 两端截图 |
| B6 | P2 | 好友分组增删改后重启应用 | 重启后分组保留 | 截图 |
| B7 | P2 | 删除好友 | 关系解除；记录已建 DM 是否保留的实际行为 | 截图 + 两端房间列表 |
| B8 | P2 | 拉黑 / 解除拉黑后互发消息 | 拉黑后对方消息被拦截（按实际行为记录） | 两端截图 |
| B9 | P2 | 打开好友详情页 | 资料完整；操作项可点 | 截图 |
| B10 | P2 | 对端上线 / 下线观察绿点 | 绿点与实际一致 | 两端截图 |

### 5.3 会话与房间（C 组）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 |
|---|---|---|---|---|
| C1 | P1 | 创建群聊（不改默认项） | 记录默认是否加密（E2 默认策略） | 创建后房间状态 JSON + 截图 |
| C2 | P2 | 邀请成员 | 被邀方出现房间 | 两端截图 |
| C3 | P2 | 被邀请方接受 | 房间出现在列表 | 截图 |
| C4 | P1 | 踢出成员 | 被踢方失去房间；记录历史密钥轮换行为（对应 R3） | 两端截图 + 服务端事件 JSON |
| C5 | P2 | 主动退群 | 列表移除；再进需重新邀请 | 截图 |
| C6 | P2 | 修改群名 | 对端可见并出现系统提示 | 两端截图 |
| C7 | P2 | 修改群头像 | 对端可见 | 两端截图 |
| C8 | P2 | 发布群公告 / 话题 | 对端可见 | 两端截图 |
| C9 | P2 | 设为管理员 / 撤销后尝试踢人 | 权限实际生效 | 截图 + 操作结果 |
| C10 | P2 | 转让群主 | 权限转移生效 | 截图 |
| C11 | P2 | 解散群 | 双方列表移除 | 两端截图 |
| C12 | P2 | 置顶会话 | 各端独立，本端设置不上云 | 两端截图 |
| C13 | P2 | 设置免打扰 | 本端生效，不影响对端 | 两端截图 |
| C14 | P2 | 标记已读 / 清空聊天记录 | 本端清空，对端不受影响 | 两端截图 + 服务端事件 |

### 5.4 空间与目录（H 组）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 |
|---|---|---|---|---|
| H1 | P2 | 创建空间 | `room_types:['m.space']` 正确 | 房间状态 JSON + 截图 |
| H2 | P2 | 空间内建子房间 | 层级正确 | 截图 + 状态 JSON |
| H3 | P2 | 邀请成员进空间 | 对端可见 | 两端截图 |
| H4 | P2 | 修改空间名称 / 头像 / 可见性 | 保存生效 | 截图 |
| H5 | P2 | 目录浏览并加入房间 | 可加入且出现在列表 | 截图 |
| H6 | P1 | 在空间子房间发消息 | 记录子房间是否继承加密（`m.room.encryption` 状态；不预设对错） | 子房间状态 JSON + 服务端事件 JSON |

### 5.5 设置（I 组）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 |
|---|---|---|---|---|
| I1 | P2 | 修改通知设置，重启后查看 | 保存并保留 | 重启前后截图 |
| I2 | P2 | 切换浅 / 深主题 | 全局生效；文字对比度可读 | 截图 |
| I3 | P2 | 调整字号 | 生效且不破版 | 截图 |
| I4 | P2 | 修改快捷键并恢复默认 | 生效 | 截图 / 日志 |
| I5 | P2 | 修改隐私设置 | 生效 | 截图 |
| I6 | P2 | 清理存储 / 缓存 | 清理后应用可用、可重新同步 | 清理前后截图 + 日志 |
| I7 | P2 | 切换语言 | 文案整体切换，无中 / 英残留 | 截图 |
| I8 | P2 | 查看关于 / 版本信息 | 版本号正确 | 截图 |

### 5.6 跨端一致性（J 组）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 |
|---|---|---|---|---|
| J1c | P2 | 两端同房逐条比对消息顺序 | 顺序一致；时间差不超过校时偏差 | 两端截图 |
| J2c | P2 | 一端读完，另一端核对未读数 | 一端读完另一端清零 | 两端截图 |
| J3c | P2 | 一端撤回 / 编辑，观察另一端 | 两端状态一致 | 两端截图 |
| J4c | P2 | 一端改昵称 / 头像，观察另一端 | 两端一致 | 两端截图 |
| J5c | P2 | 一端置顶 / 免打扰，另一端核对 | 本端设置不影响对端 | 两端截图 |
| J6c | P2 | 跨日 / 跨时区查看时间显示 | 显示与时区一致 | 两端截图 |

### 5.7 弱网与恢复剩余项（K 组弱网）

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 | 备注 |
|---|---|---|---|---|---|
| K1n | P1 | `adb shell svc data disable` 后从移动端发送消息，再恢复网络 | 恢复后消息不重复、不丢失，服务端事件唯一 | 截图 + 服务端事件 JSON | K4n / K5n / K6n 已由 S4 覆盖，不重复 |
| K2n | P1 | 离线期间对端发消息，恢复上线后查看 | 离线期消息上线后自动解出明文，无永久 UTD | 两端截图 + timeline 状态 | |
| K3n | P1 | 快速连发 5 条 | 两端顺序一致、无丢失 | 两端截图 + 服务端事件 JSON | |
| P4 | P2 | 双端核对系统时间与消息时间戳 | 校时偏差可解释跨端时间差 | 截图 / 时间戳 JSON | 移动端记录 §4 标注未执行 |
| P5 | P2 | 核对 DM 房间 ID 与移动端会话列表条目 | 一一对应，无错配 | 截图 + 房间 ID | 移动端记录 §4 标注未执行 |

---

## 6. 桌面端视觉 / 渲染与历史遗留

| 编号 | 优先级 | 操作步骤 | 判定标准 | 取证 | 现状 / 备注 |
|---|---|---|---|---|---|
| V1 | P2 | 桌面端走查主界面、消息气泡、会话列表浅 / 深主题 | 配色与 token 一致；字号层级清晰；对比度可读；无硬编码色差 | 截图对照 | 计划 §12 明确配色 / 字号 / 动画 / 桌面端渲染属人工视觉验收 |
| V2 | P2 | 系统开启「减少动态效果」后操作动效 | 动效遵守 `prefers-reduced-motion`，无强制动画 | 录屏 / 截图 | 仓库 UI 规范硬性要求 |
| V3 | P2 | 桌面端图片 / 文件 / 引用块 / 语音条渲染 | 视觉完整、无裂图、无溢出；与移动端表现一致（允许平台差异，需记录） | 截图 | 桌面记录 §8 / 12.13 历史观察项 |
| V4 | P2 | 打开服务器通知弹窗并尝试提交 | 内容渲染完整、提交行为正确 | 截图 + 日志 | 桌面记录 12.14 曾记为阻塞（独立 Tauri 窗口 AX 不可达），属历史遗留，需先确认是否已关闭 |
| V5 | P2 | 复验历史「待人工确认」项：退出登录禁用导致无法切账号、阅后即焚 UI 倒计时 / 销毁视觉 | 按当前版本实际行为记录；已修复项标注关闭依据 | 截图 + 版本号 | 桌面记录 12.21 曾遗留；本轮与 K5 / F2 / F3 合并执行；2026-12-18 K-38 模拟器 UI 复测已覆盖私密模式焚毁开关 / 等待阅读 / 服务端 redaction，见 §9.9；工作区修复后再次复测通过（receipts 归一化后 burning 倒计时至焚毁移除、`expires_in=30000`、UI 选中 30 秒），真机 not-run |

---

## 7. 汇总与统计口径

| 分组 | 条目数 | 其中 P0 / P1 重点 |
|---|---|---|
| 1. E2EE 信任与验证 UI（K1a、K1b、K2-K8、E4） | 10 | K1a / K1b / K2 / K3 / K4 / K5 / K6 / K8 / E4 |
| 2. 媒体与消息 UI（D3-D8、D11、D12、D15、D17、D18） | 11 | 无 P0，均为 P2（媒体加密协议层已覆盖） |
| 3. 阅后即焚与私密聊天（F1-F6） | 6 | F1 / F3 / F5 / F6 |
| 4. 通知与系统能力（G1-G8、S-01） | 9 | G5 / S-01（P0） |
| 5. 非 E2EE 交互矩阵（A 11 项、B 10 项、C 14 项、H 6 项、I 8 项、J 6 项、弱网与 P 5 项） | 60 | B4 / C1 / C4 / H6 / K1n / K2n / K3n |
| 6. 桌面端视觉与历史遗留（V1-V5） | 5 | 无 |
| **合计** | **101** | P0：G5、S-01；其余重点见各组 |

说明：
- A13（同账号多端）按计划明确本轮不做，仅登记未测，不计入通过。
- K7 若界面无入口，按「未测（能力未实现）」记录，不计入通过。
- 本清单不覆盖已自动化项（协议层、双端、移动端 UI、客户端交互、交叉签名、S4 解锁恢复），相关证据与结果以 `docs/testing/Task15-双账号E2EE验收-测试计划.md` §12、`docs/testing/Task15-移动端问题记录.md` §3.2 / §4 为准。
- 每条回执建议格式：`[ID] 结果=observed|blocked|not-run；事实=…；证据=…；异常=…（原始报错不解释）`。

---

## 8. P1 剩余项执行回执（2026-12-17）

> 环境：后端 `http://127.0.0.1:8008`；桌面 dev `http://127.0.0.1:6130`；Android 模拟器 `emulator-5554`（`com.tjg.app`，webview `http://tauri.localhost`，CDP 9222）。证据留存 `/tmp/t15-evidence/` 与 `/tmp/t15-shots/`，取证脚本在 `/tmp/t15-p1/`（临时产物不入库）。

| 条目 / 场景 | 结果 | 事实摘要 | 关联问题 |
| :--- | :--- | :--- | :--- |
| 移动端冷重启会话恢复（force-stop 后重启） | PASS（Android 模拟器复测） | 修复前：冷重启时 Rust 默认库水合出其他账号 token 与 JS 本地 uid 不一致；恢复未传 deviceId，whoami 401 后随机生成新 deviceId，服务器无该设备密钥导致 sync ERROR。复测：`am force-stop` 后 `am start`（新 pid 11301），UI 输入本地解锁密码后自动恢复 `/mobile/message`，pid / 页面未重载，uid `@testuser1:matrix.test`、deviceId `DEVICEVsHHhyQxNX`、sync `SYNCING`、rooms 19 与重启前一致（证据 `/tmp/t15-p1/out/K28-after-unlock.json`） | K-28（已修复，Android 模拟器复测通过） |
| 旧桌面持久化 profile 解密（K2n v4） | observed（非缺陷，新 profile 通过） | 旧桌面持久化 profile 缓存了过期移动端设备密钥导致 K2n v4 解密失败；新建干净 profile 复测同一账号与移动端设备正常解密 | K-29（已记录，归属 SDK / rust-crypto） |
| K3 信任标识 UI | blocked | SAS 验证 UI 链路阻塞：桌面 `phase=2`、移动端 `phase=4` / `verifier=true`，无法到达验证完成态核对绿锁 | K-30 |
| K4 SAS 断网 / 超时失败 | blocked | 同上，SAS 流程无法稳定建立；rust 侧取消重复验证请求并忽略未在 rust 侧启动的请求 | K-30 |
| K5 跨账号信任缓存隔离 | blocked | 依赖 K3 验证完成后的信任状态，SAS UI 阻塞导致无法建立验证后状态 | K-30；2026-12-18 模拟器回归 PASS（见 §9.9；模拟器非真机，issue #8 仍待真机回归后关闭） |
| K6 设备删除 / 撤销验证 | blocked | 依赖已完成设备验证的前置状态，SAS UI 阻塞 | K-30 |
| A4 登出后数据不串（自动化取证，低层 logout） | 取证方式问题（已关闭） | 脚本经 CDP 直接调用低层 `useMatrixStore().logout()`，页面停留 `/message` 未跳登录页；产品统一登出入口为 `SessionOrchestrator.logoutCurrentSession` / `SessionLogoutService`（桌面开登录窗 / 移动端 `LOGOUT` 事件并跳转），低层 `logout()` 不承担导航职责 | K-32 |
| A4 登出后数据不串（统一登出入口复测，Android 模拟器） | PASS | 移动端 `/mobile/mobileMy/settings` 点「退出登录」→「确定」约 2s 跳 `/mobile/login`，client 为空、native tokenLen 0，`sessionUnread` / `user` / `tjg-offline-queue` / `tjg-push-dnd-owner` 清空、`matrix` 快照 userId/deviceId 为 null；登录 `testuser2` → `@testuser2:matrix.test` / `DEVICEW495XkZUOT` / 11 rooms（不含 A 独有 10 房，共享 9 房）；B 登出约 1s 跳登录页、native tokenLen 0；重登 `testuser1` → `DEVICEVsHHhyQxNX` / 19 rooms 与基线完全相等（证据 `/tmp/t15-p1/out/A4-after-logout.json`、`A4-login-testuser2.json`、`A4-step3-4.json`、截图 `/tmp/t15-shots/`）；共享 9 房中 5 条 UTD 为既有历史加密消息（同 deviceId 无历史密钥、无 key backup，B 侧同样存在，非回归） | K-32 关闭；A4 通过 |
| A4 复测暴露：登出后 `sessionUnread` 旧账号条目在换号后复活 | 已修复（单测 65 项通过，未做模拟器复测） | 登出只 `localStorage.removeItem('sessionUnread')` 未清内存 Pinia store，换号后任意写入会把旧 uid 条目重新写回 localStorage；`useSessionUnreadStore` 新增 `reset()`，经 `SessionStorePort.unread.reset()` 由 `SessionLogoutService.resetLocalSessionState()` 调用，`await nextTick()` 后删除持久化键 | K-34（已修复，工作区） |
| 移动端 dev 断网恢复 | observed（dev 环境现象） | `adb` 断网恢复后 Vite HMR 重连触发整页 reload，弹出本地解锁门禁；生产包无 HMR 链路 | K-31 |

**结论**：本轮 P1 剩余项中，K-28 冷重启恢复已在工作区修复并补单测，且经 Android 模拟器复测 PASS（`am force-stop` 后 `am start`，UI 本地解锁后自动恢复 `/mobile/message`，uid / deviceId / rooms 19 与重启前一致）；A4 改走统一登出入口（移动端设置页「退出登录」）在 Android 模拟器复测 PASS（登出清空本地状态并跳登录页、换号 `testuser2` 数据隔离、重登 `testuser1` 设备与房间与基线一致），复测期间暴露的 `sessionUnread` 登出未清内存 store 问题已按 K-34 在工作区修复并补单测；K3 ~ K6 因 SAS UI 链路阻塞（K-30）保持 blocked，不得记为通过；K-29 / K-31 分别登记归属与缓解方式。注：本轮复测均在 Android 模拟器（`emulator-5554`）完成，非实体真机。详细问题明细见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` K-28 ~ K-34。

---

## 9. P0 与 P1 优化后复测回执（2026-12-17，HEAD `baaa46009`）

> 环境：后端 `http://127.0.0.1:8008`；桌面 dev `http://127.0.0.1:6130`（持久化 profile `/tmp/t15-p1/desktop-profile-r2`，账号 `@testuser2:matrix.test` / `DEVICEXehXQOfmvd`）；Android 模拟器 `Medium_Phone`（`com.tjg.app` 重建 dev 壳 APK，webview `http://tauri.localhost`，CDP 9222）；移动端账号 `@testuser1:matrix.test` / `DEVICEVsHHhyQxNX`。本轮证据归档 `/tmp/t15-evidence/r3/`（JSON、日志、截图），取证脚本 `/tmp/t15-p1/r3_*.mjs`（临时产物不入库）。本轮未改仓库源码，仅做复测与文档登记。Android 侧结论均来自模拟器，非实体真机；iOS 无真机 / 模拟器现场，相关项记 not-run。

### 9.1 P0

| 条目 | 结果 | 事实 | 证据 |
| :--- | :--- | :--- | :--- |
| G5 后台加密通知 / 锁屏无明文 | observed（存在未达标现象） | 1) 应用退 HOME 后被 Android 冻结，`dumpsys notification` 无 `com.tjg.app` 系统通知，marker 命中 0（仅 AppSettings 记录）；2) 前台异房触发关键词通知：标题仅发送者 `@testuser2:matrix.test`，正文“内容已隐藏”，marker 命中 0；3) 锁屏仅时钟无通知内容，下拉通知面板显示 `@testuser2:matrix.test` + “内容已隐藏”；4) 服务端事件全部 `m.room.encrypted` / `m.megolm.v1.aes-sha2`，无 marker 明文（event `$1zk2BbdeuO9dSYr83IQzLwYKaFeaqMCwG4crOJWfkec`，cipherLen 339）；5) 进入 e2e 房手动可解出 G5 消息明文；6) 异常：点击通知仅打开 MainActivity 并停留在旧会话，未跳转到来源 e2e 房 | `r3-G5-dumpsys-notif.txt`、`r3-G5-fg-notif.txt`、`r3-G5-lockscreen3-ui.xml`、`r3-G5-fg-shade-ui.xml`、`r3-G5-server-events.json`、`r3-G5-after-click-notif.json`、`shots/r3-G5-fg-shade.png`、`shots/r3-G5-lockscreen3.png`；问题 K-37 / K-41 |
| S-01 安全存储后端（Android） | observed | `secureStorage` 可用：`backend=android_keystore`、`nativeAvailable=true`、`degraded=false`；移动端登录态 `uid=@testuser1:matrix.test`、`sync=SYNCING`、`crypto=true` | `r3-S01-final.json` |
| S-01 通知权限申请 / 拒绝 | observed（存在未达标现象） | 拒绝系统权限弹窗后可拒绝；通知设置页显示“系统通知权限 未开启，所有通知都不会送达。点击前往开启”，点击提示未打开系统设置；重建后 APK 现场运行中 `adb pm grant` + HOME/回前台：logcat 已出现 `[LIFECYCLE] System resumed from background, notifying frontend` 与 `[MatrixClient] System resumed`，但页面仍显示未开启 / `Notification.permission=denied`（K-33 修复本轮复测未生效）；force-stop 重启后才刷新为已授权（`jsPerm=granted`、`warned=false`） | `r3-S01-perm.json`、`r3-S01-perm-fixverify.json`、`r3-S01-perm-restart.json`、`shots/r3-S01-*`；问题 K-33（复测未通过） |
| S-01 冷启动 / 掉电后密钥可用（Android） | observed（存在未达标现象） | 1) 屏幕锁定状态下 `am force-stop` 冷启动：native 恢复旧账号 `@s01cmxq0mg8w9nj:matrix.test` 的 active token，与前端 localStorage 的 testuser1 不一致，最终 `uid=null / sync=null / conn=DISCONNECTED / tokenLen=0 / rooms=0`，80s 未恢复；2) 解锁屏幕并修复登录现场后再次冷启动：2s 内恢复 `uid=@testuser1:matrix.test / sync=SYNCING / conn=CONNECTED / crypto=true / roomCount=23`；3) 冷启动后解密今日消息成功：e2e 今日 3/5 条 G5 加密消息解出明文（1 条旧事件 UTD），C1 新群 `R3-K2` 消息解出明文 | `r3-S01-coldstart-fail.json/.log`、`r3-S01-coldstart2.json/.log`、`r3-S01-decrypt-check2.json`、`r3-c1-decrypt.json`；问题 K-36（并关联 A4） |
| S-01 iOS Keychain | not-run | 本机无可用 iOS 真机 / 模拟器运行现场，未执行 Keychain 后端与冷启动密钥可用性验证；不得记为通过 | — |

### 9.2 P1 E2EE 组

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| K1a 移动端发起 SAS 验证 | blocked | 移动端 `MobileDeviceVerifyDialog.vue:12` 为 `@click="startSas"`，DOM 点击会把 MouseEvent 作为首个参数传入 `startSas(targetUserId?, targetDeviceId?)`，用户 ID 变成事件对象，无法进入 SAS 通道；另 `MatrixVerificationService.initialize()` 在 `src/` 中无调用点；桌面侧运行时设备查询返回 0 设备 / `Not a known device` / pending `/keys/query` | `src/mobile/components/encryption/MobileDeviceVerifyDialog.vue:12`、`src/composables/encryption/useDeviceVerifyFlow.ts`；问题 K-35 |
| K1b SAS 验证方式（emoji / 数字） | blocked | 依赖 K1a 进入 SAS；静态可见弹窗仅渲染 emoji 网格，未见 decimal 模式入口或切换控件 | `src/mobile/components/encryption/MobileDeviceVerifyDialog.vue`；问题 K-35 |
| K2 未验证设备提示 | observed | 移动端 C1 加密房间顶部显示“本房间有 89/92 台未验证设备”与“仅向已验证设备发送”，未阻断发送（UI 发送成功，服务端事件为 `m.room.encrypted`）；`crossSigningReady=false`、`keyBackupEnabled=true` | `r3-K2-K3.json` |
| K3 信任标识 UI | observed（部分） | 未验证设备提示与发送提示可见；因 SAS 链路阻塞无法到达验证完成态，无法核对已验证绿锁状态；u2 3 台设备均 `verified=false / crossSigningVerified=false / tofu=false`，u1 多台设备未验证 | `r3-K2-K3.json`；问题 K-35 |
| K4 SAS 断网 / 超时失败 | blocked | 依赖 SAS 流程建立（K1a 阻塞），本轮未能发起 SAS | 同 K1a；问题 K-35 |
| K5 跨账号信任缓存隔离 | blocked | 依赖完成一次设备验证后的信任状态，SAS 流程阻塞 | 同 K1a；问题 K-35 |
| K6 设备删除 / 撤销验证 | blocked | 依赖已完成设备验证的前置状态，SAS 流程阻塞 | 同 K1a；问题 K-35 |
| K7 密钥备份恢复 | observed（入口存在，恢复验证 not-run） | 移动端加密设置页可见“密钥备份状态 已备份”“验证您的设备”等入口，安全密钥页提供“开始设置”向导；`cryptoStatus.keyBackupEnabled=true`；本轮未执行“新建备份 → 换设备恢复 → 验证历史消息可解”的完整链路，不记为通过 | `r3-K7-entry.json`、`shots/r3-K7-encryption.png`、`shots/r3-K7-securityKey.png`、`r3-K2-K3.json` |
| K8 不可解密消息提示 | observed | e2e 房解锁后 UI 出现 15 个 UTD 卡片：文案“无法解密这条消息 / 设备上缺少解密所需的密钥，重试可能从备份恢复密钥后成功。”并带“重试”“查看原始事件”入口，不静默空白；历史事件批量解密统计：25 条中 20 条消息，17 条旧历史 UTD、3 条今日 G5 消息解出明文 | `r3-K8.json`、`r3-F5-final.json`、`r3-e2e-timeline-all.json`、`shots/r3-F5-e2e-unlocked-utd.png` |
| E4 私密房间隐私状态 / 通知不泄露 | observed（聚合，未单独走完 UI 流程） | 服务端 `m.room.com.hula.privacy` 为 `is_private:true` + `m.room.encryption` `m.megolm.v1.aes-sha2`；通知正文隐藏为“内容已隐藏”；e2e 房间开启房间级焚毁返回 403 `burn_after_read_requires_direct_room`（缺 `m.direct` / `is_direct` 映射） | `r3-E4.json`、`r3-F6-search.json`、`r3-F1-desktop-enable.mjs` 报错；问题 K-38 |

### 9.3 P1 阅后即焚与私密聊天组

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| F1 房间级焚毁开关与生效 | observed（部分未达标） | 1) 桌面端对好友 DM `!8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0` 调 `enableBurn(rid, 60000, true)` 成功：46ms，服务端 200，`enabled=true`；2) 移动端轮询 `getBurnSettings` 12 次均为 `enabled=true`（首次 51ms 即 true，未捕获切换瞬间，无法精确给出传播耗时）；3) e2e 私密房调用 `enableBurn` 返回 403 `burn_after_read_requires_direct_room`（无 `is_direct`/`m.direct`）；4) 移动端 e2e 房间内未找到焚毁开关 UI，尝试路由进 friendDm 被重定向 `/mobile/message` | `r3-F1-desktop-enable.json`、`r3-F1-mobile-obs.json`、`r3-F1-mobile.json`、`shots/r3-F1-mobile-friendDm.png`；问题 K-37 / K-38 |
| F3 到期遮罩与销毁 | blocked | 私密房无法开启房间级焚毁（403）；friendDm 虽已开启，但移动端无法进入该会话（两成员房被归 SINGLE 去重后直接路由重定向），无法完成两端到期遮罩观察 | 同 F1；问题 K-37 / K-38 |
| F5 私密聊天重锁 | observed | 重载 / 冷启动后仍要求输入私密聊天密码；错误密码不放行并保持弹窗；正确密码解锁后进入 e2e 房（`已加密`）；重载后先经本地解锁门禁，再进入仍需私密解锁 | `r3-F5-now.json`、`r3-F5-final.json`、`shots/r3-F5-wrong.png`、`shots/r3-F5-unlock.png`、`shots/r3-F5-after-reload-locked.png` |
| F6 搜索与列表隔离 | observed | 普通搜索 `e2e-live` 无命中（`rows=[]`），对照组 `health` 命中 `health-check-room`；普通消息列表 body 不含 `e2e-live-encrypted`；服务端 privacy + encryption 事件存在；执行中普通列表一度显示“暂无会话”（状态刷新中的界面表现） | `r3-F6-search.json`、`shots/r3-F6-search.png` |

### 9.4 P1 其他与弱网组

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| A4 登出后数据不串 | observed（复现隔离缺陷，未重走完整换号流程） | 冷启动复现 native active token 残留上一测试账号 `@s01cmxq0mg8w9nj:matrix.test`，与前端持久化 `@testuser1:matrix.test` 不一致导致恢复失败（uid=null，80s 未恢复）；说明账号切换后 native token 清理 / 隔离仍存在缺陷；本轮未重走“登出 → 登录 testuser2 → 回登 testuser1”全流程（上一轮 §8 通过），不标通过 | `r3-S01-coldstart-fail.json/.log`；问题 K-36 |
| B4 移动端建 DM | observed | 移动端创建 DM 耗时 3ms；服务端 `m.room.encryption` `m.megolm.v1.aes-sha2`、`m.room.com.hula.privacy`、`is_direct:true`（creator u1），成员 u1 join、`@p1probeuser` invite；房间 `!V3KOrX1KBv3tdUqJxW-SbRtPVwUBBFBg0vc4Gpezc5A` | `r3-B4.json` |
| C1 移动端建 2 人群 | observed（存在未达标现象） | 加密新群创建成功（encryption + name，u1 join / u2 invite，房间 `!l8h1Fx-BDvpHJEVwBP_mS21Z-t6mX0psTADCm8K1V3w`）；但 `getSessionList` 中缺失该会话，`sessionRoomMapper` 把 `joinedMemberCount===2` 归为 `SINGLE` 并按对端 `identityKey` 去重，直接路由被重定向 `/mobile/message`；房间内直接查 timeline 可解出今日加密消息 | `r3-C1.json`、`r3-c1-decrypt.json`、`r3-chat-debug*.json`；问题 K-37 |
| C4 群成员移除 | observed（安全缺陷） | 加密新群 `!JhIGpRUeIchKtAEGbyoKlv7i2_9uWDL8ylJIqu333zI` 创建成功、u2 join；踢出 u2 成功（afterKick、`u2JoinedRooms=false`）；踢人后发送 msg2（event `$9SsSG8ofAPWgETzSd5O36h2TCSN8wHOnqRPzzognENU`）与踢人前 msg1（`$Kfg762IJFx8MZyFbSNa05ftnogAju4vqHHizXIOeVgM`）使用同一 Megolm session `yijDcDgmbeziqAgvUpsI1+LHzfwWFgNPWIF20eILLvk`，`sessionRotated:false` | `r3-C4.json`；问题 K-39 |
| H6 创建空间与子房间 | observed（缺陷） | 移动端创建空间返回伪 id `!space_bfb8bb4b-...:matrix.test`（服务端 404），`memberCount=1 / childCount=0`；创建子房间 `!Liy9OAYC9FznU9cnj881tYBYNOZtgpjhajMUTSGeG2w` 并 attach 成功，但子房间服务端无 `m.room.encryption`，发送明文 `m.room.message`（`P1-H6 子房间消息 ...`） | `r3-H6.json`；问题 K-40 |
| K1n 断网发送恢复 | not-run | 本轮未重跑；移动端会话路由缺陷（K-37）与私密解锁门禁使跨端编排未完成；上一轮证据不作为本轮结论 | — |
| K2n 离线期间消息恢复后解密 | not-run | 本轮未重跑（同上，且桌面 profile 需重建 crypto 上下文后才能编排） | — |
| K3n 快速连发 5 条顺序与丢失 | not-run | 本轮未重跑（同上） | — |

**本轮结论**：P0 中 G5 的“通知 / 锁屏无明文 + 服务端密文”成立，但后台被系统冻结收不到通知、点击通知不跳来源房间；S-01 Android `android_keystore` 可用、屏幕解锁状态冷启动 2s 恢复且今日消息可解，但屏幕锁定冷启动复现 native token 旧账号残留导致 80s 无法恢复，且重建 APK 上运行中授予通知权限后页面仍未刷新（K-33 复测未通过）。P1 中 K2/K3（未验证提示）/K7（入口）/K8（UTD 卡片）/F5/F6/B4 等为 observed；K1a/K1b/K4/K5/K6、F3 为 blocked；K1n/K2n/K3n、K7 恢复链路、S-01 iOS 为 not-run。新发现问题登记 K-35 ~ K-42，详见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md`。

### 9.5 K-35 ~ K-42 代码修复回执（2026-12-17，工作区未提交）

> 本轮仅完成代码修复与单测，未重建 APK、未在 Android 模拟器 / 桌面运行时重新取证。下表只记录代码与单测结论；§9.1 ~ §9.4 的运行态结果保持原样，相关条目在模拟器回归前不得记为通过。

| 问题 | 修复内容（SDK 优先） | 单测与守门 | 模拟器 / 运行时复测 |
| :--- | :--- | :--- | :--- |
| K-35 移动端 SAS 链路 | `MobileDeviceVerifyDialog.vue` 改 `@click="() => startSas()"` 并展示 `sasDecimal`（新增 i18n 文案）；`MatrixE2EEBootstrapService.bootstrapE2EE()` 接入 `matrixVerificationService.initialize()`（`reset()` 对应 reset） | `MobileDeviceVerifyDialog.test.ts`、`MatrixE2EEBootstrapService.test.ts` 通过 | 未复测（K1a / K1b / K3 ~ K6 仍待回归） |
| K-36 冷启动旧账号 token 残留 | 前端 `SessionOrchestrator.user.getUserInfo` 回退 Pinia 持久化 `userStore().userInfo`；`SessionRestoreService.getStoredTokensForUser(uid?)` 在 uid 不匹配时 `switchUserDatabase(uid)` 重读并按 uid 校验；Rust 新增 `decrypt_secret_or_plain`（密文解密失败返回 None，不回退密文）并接入 `user_service` / `im_user_repository` token 读取 | `SessionRestoreService.test.ts` 5 项、`useLogin.test.ts`、Rust `test_decrypt_secret_or_plain_rejects_ciphertext_fallback` 通过 | 未复测（S-01 冷启动 / A4 换号待回归） |
| K-37 两成员房间误归 SINGLE | DM 判型统一为 `roomTypeUtils.isDirectMessageRoomFromRoom`（`m.direct` 兼容 string / `{room_id}`、`getDMInviter`、`m.room.create.is_direct`），`sessionRoomMapper`、`RealtimeService`、`MatrixSessionService.findLocalDirectRoom` 不再用 `joinedMemberCount === 2` 判 SINGLE | `RealtimeService.test.ts`、`MatrixSessionService.test.ts` 更新通过 | 未复测（C1 / e2e 可达性、通知跳转待回归） |
| K-38 私密房焚毁 403 / 缺开关 | `matrixErrorTranslator` 映射 403 `burn_after_read_requires_direct_room` → `error.matrix.burn_requires_direct_room`（中英文案 + 类型）；服务端 direct room 限制按 R1 不绕过，保留为服务端边界 | `matrixErrorTranslator.test.ts` 通过 | 未复测（F1 / F3 待回归；私密房策略需服务端确认）；2026-12-18 模拟器 UI 复测部分通过，见 §9.9；工作区修复后模拟器复测通过（receipts 归一化 + 30 秒口径），真机 not-run，见 §9.9 |
| K-39 踢人后 Megolm 未轮换 | `MatrixE2EEBootstrapService` 监听 `RoomMemberEvent.Membership`，非本人 leave/ban 调用 SDK `getCrypto().forceDiscardSession(roomId)`；防重复注册、`reset()` 解绑 | `MatrixE2EEBootstrapService.test.ts` K-39 用例组通过 | 未复测（C4 msg1 / msg2 session id 待回归） |
| K-40 空间伪 ID / 子房间明文 | `MatrixSpaceService.createSpace` 以真实 `room_id` 为 `spaceId`，仅在无 `existing.space_id` 时调用 SDK `lifecycle.createSpace` 注册；`useSpaceRooms.createRoomInSpace` 对私密子房注入 `m.room.encryption` | `MatrixSpaceService.test.ts`、`useSpaceRooms.test.ts` 通过 | 未复测（H6 待回归；后端伪 id 需服务端对齐） |
| K-41 通知点击不跳转 | 新增 `src/mobile/platform/notificationAction.ts`，用 `@tauri-apps/plugin-notification` `onAction` 解析 `extra.roomId` 并在 `router.isReady()` 后跳 `mobileChatMain`，`platformBoot.afterPlatformInitialize` 接入 | `notificationAction.test.ts`、`platformBoot.test.ts` 通过 | 未复测（G5 通知点击待回归；冷启动 action 丢失为已知边界） |
| K-42 本地解锁文案 / 设备重复 | `LocalUnlockDialog.vue` 按 `needsConfigure` / `backendUnavailable` 选 4 组 i18n（新增 keystore 可用文案）；`useDeviceSessions` 按 `deviceId` 去重并加 `loadSequence` 防并发旧结果覆盖 | `useDeviceSessions.test.ts` 新增 2 项通过 | 未复测（文案与列表待回归） |

**修复轮结论**：K-35 ~ K-42 代码与单测已落地并通过 `vue-tsc` 等守门命令（全量 `pnpm test:run` 1151 文件 / 12912 用例通过；`TAURI_ENV_PLATFORM=android pnpm build` 成功产出，`src/mobile/**` 与构建产物均无 admin / AI 入口）；K-38 服务端 403 限制、K-40 后端伪 space_id、K-41 冷启动 action 投递为明确边界（遵循 R1 未绕过 / 未造假）；所有条目均需在 Android 模拟器 / 桌面运行时复测后才能从 observed / blocked 改判通过。

---

## 9.6 P0 与 P1 优化后二次复测回执（2026-12-17，HEAD `9000810ed`）

> 环境：后端 `http://127.0.0.1:8008`；桌面 dev `http://127.0.0.1:6130`（持久化 profile `/tmp/t15-p1/desktop-profile-r2`，账号 `@testuser2:matrix.test` / `DEVICEXehXQOfmvd`）；Android 模拟器 `Medium_Phone`（`emulator-5554`，`com.tjg.app`，webview `http://tauri.localhost`，CDP 9222）；移动端账号 `@testuser1:matrix.test` / `DEVICEVsHHhyQxNX`。本轮证据归档 `/tmp/t15-evidence/r4/`（`r4-*` JSON、改名 `r4-T15-*` JSON、`shots/` 截图），取证脚本 `/tmp/t15-p1/r4_*.mjs`（临时产物不入库）。本轮未改仓库源码，仅做复测与文档登记。Android 侧结论均来自模拟器，非实体真机；iOS 无真机 / 模拟器现场，相关项记 not-run。

### 9.6.1 P0

| 条目 | 结果 | 事实 | 证据 |
| :--- | :--- | :--- | :--- |
| G5 后台加密通知 / 锁屏无明文 | observed（部分达标，存在未达标现象） | 1) 应用退 HOME 后由 `NexusLauncher` 前台，桌面端发送加密 marker（`R4G5-BG-1797507956753 后台明文标记`，服务端 event `$vqWvNzxr86LRcOK-thMISkVbIqM6sVq3ltWz8Lnz7CM`）：`dumpsys notification` 出现 `com.tjg.app` 通知，`android.title=testuser2`、`android.text=内容已隐藏`，marker 命中 0，回到前台路由 `/mobile/message` 且 chat store 命中该 event；2) 前台异房触发关键词通知（`R4G5-KEY-1797507782834 明文泄露标记`，桌面 event `$YZiAd4qrN2v5dU4UjBPoqAHKqXaHw73KRsrdGW0GDsA`）：prefs 关键词命中，`dumpsys notif` 无 marker，标题 testuser2 / 正文内容已隐藏；3) 移动端停留旧 C1 房 `!l8h1Fx...`，桌面向 `!LgzqyHum...` 发加密 marker（`R4G5-ENC-1797507505168`，event `$wFGtf7RMh1q_GzajPOXSxQQTl8mqfrw0IbXyo23hjrE`）：`notif-found null`、通知栏无 marker，点击后仍停留旧房（K-41 复测失败）；4) 加密房事件全为 `m.room.encrypted`，通知配置 `enableDesktop:true / showSender:true / showMessageContent:true`；5) 锁屏截图存在（`lockPng:1236249`） | `r4-G5-bg.json`、`r4-G5-fg2.json`、`r4-G5-fg.json`、`r4-G5-probe2.json`、`r4-G5-inspect.json`、`shots/r4-G5-lockscreen.png`、`shots/r4-G5-shade*.png`、`shots/r4-G5-after-*.png`；问题 K-41（复测失败）、K-46 |
| S-01 安全存储后端（Android） | observed | `secureStorage`：`backend=android_keystore`、`nativeAvailable=true`、`degraded=false`；解锁后 `uid=@testuser1:matrix.test`、`dev=DEVICEVsHHhyQxNX`、`sync=SYNCING`、`crypto=true`、`rooms=23` | `r4-S01-perm-2.json`、`r4-S01-perm-1.json` |
| S-01 通知权限申请 / 拒绝 | observed（存在未达标现象） | 1) 拒绝系统权限后 "denied-on-page"：`nativePerm=false / jsPerm=denied / warned=true`，页面文案“系统通知权限 未开启，所有通知都不会送达。点击前往开启”；2) `pm grant` 后 2s 与 HOME 回前台两次采样：`nativePerm=true` 但 `jsPerm=denied / warned=true`，页面仍显示“未开启”（K-33 复测未通过）；3) `Notification.requestPermission()` 5s 超时挂起，页面内无恢复；4) 门禁阶段 native `get_user_tokens` 仍返回旧账号 `@s01cmxq0mg8w9nj:matrix.test`（`hasToken:true`），解锁后切回 testuser1（K-36 部分残留） | `r4-S01-perm-2.json`、`r4-perm-probe.json`；问题 K-47 / K-48（K-33、K-36 复测未通过） |
| S-01 冷启动 / 掉电后密钥可用（Android） | observed（解锁屏复测通过，锁定屏存在残留现象） | 1) 屏幕解锁状态 `am force-stop` 冷启动：CDP 2s `splashscreen`，4.1s 出现门禁（新文案：“输入本地解锁密码 | 消息密钥由本地解锁密码保护...”，非 K-42 旧文案），解锁后 1.1s `unlocked=true / crypto=false / rooms=0`，2.2s 到 `/mobile/message`（`uid=@testuser1:matrix.test / dev=DEVICEVsHHhyQxNX`，native uid 切回 testuser1），3.5s ready（`crypto=true / rooms=23`）；2) 屏幕锁定状态冷启动：`keyguard showing=true`，1.9s CDP `splashscreen`，3.1s 门禁时 native uid 仍 `@s01cmxq0mg8w9nj:matrix.test`，localStorage 为 testuser1/device，1s 轮询 url `/mobile/message` 但 `needUnlock=true / unlocked=true / crypto=false / rooms=0`，native uid 始终未切换，锁屏下门禁点击 30s 不生效（keyguard 暂停属系统行为）；3) K-42 解锁文案观察：门禁仅见新文案，无“无法访问系统密钥库”旧文案 | `r4-S01-cold-unlocked-newapk.json`、`r4-S01-cold-locked-newapk.json`、`r4-S01-cold-unlocked.json`、`r4-S01-cold-locked-after-wake.json`；问题 K-48 |
| S-01 iOS Keychain | not-run | 本机无可用 iOS 真机 / 模拟器运行现场，未执行；不得记为通过 | — |

### 9.6.2 P1 E2EE 组

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| K1a 移动端发起 SAS 验证 | observed（重连绕过条件下正向通过，存在未达标现象） | 1) 桌面端锁定状态冷启动后 `startClient` 时 crypto 未就绪，解锁后 `armStorageKeyRetry` 仅补调 `doEnsureCrypto`，桌面收不到任何入站 to-device（无 `Received a to-device event` / `[Verification] 登记验证请求`）；执行 `stopClient(); loginWithToken(token, uid); startClient()` 重连后恢复；2) 重连后移动发起 SAS，双端同时出现验证框，7 个 emoji 与名称一致，取消入口可点；3) round1 桌面取消 → 双端 `isVerified:false`，但移动端 showKey 弹窗未自动关闭，再点取消日志报 `取消验证失败: verification request not found`；4) round2 修正 checkbox 时序后双端确认成功，最终双端 `isVerified:true`（`localVerified:true`），但 `crossSigningVerified:false`、`signedByOwner:false`；5) console 残留旧请求日志 `Ignoring just-received verification request <id> which did not start a rust-side verification` 与移动端 `The received verification request was too old or too far into the future from_device="DEVICExyjdDwDqyq"` | `r4-k1ab2.json`、`r4-k1ab3.json`、`r4-k1-reconnect.json`、`r4-k1-diag.json`；问题 K-45、K-51 |
| K1b SAS 验证方式（decimal） | observed | decimal 模式可用，双端 3 组数字完全一致（`6147 5791 6844`）；取消后双端 `isVerified:false`（同 K1a round1，存在移动弹窗不关闭 / 二次取消失败现象）；重试验证可重新建立并最终确认 | `r4-k1ab2.json`、`r4-k1ab3.json`；问题 K-51 |
| K2 未验证设备提示 | observed | 加密房顶部显示“本房间有 92 台未验证设备 | 仅向已验证设备发送”；不阻断发送；服务端事件仍为密文；`u2` 桌面设备 `verified:true / crossSigningVerified:false`；`crossSigningReady:false`、`keyBackupEnabled:true` | `r4-T15-K2-K3.json` |
| K3 信任标识 UI | observed（部分达标） | 验证前设备 `verified:false`；验证后设备级 `isVerified:true`（`localVerified:true`），但 `crossSigningVerified:false / signedByOwner:false`，banner 仍显示大量未验证设备；加密设置页显示“设备验证 已验证 / 密钥备份状态 您的加密密钥已安全备份 已备份”，与 `crossSigningReady:false` 的运行时状态不一致（需核对文案口径） | `r4-k1ab2.json`、`r4-k1ab3.json`、`r4-T15-K2-K3.json`、`r4-Extra.json`；问题 K-51、K-52 |
| K4 SAS 断网 / 超时失败 | not-run | 本轮未造断网 / 超时现场（已在模拟器完成正向 SAS，但未编排断网中断与超时重试），不得记为通过 | — |
| K5 跨账号信任缓存隔离 | not-run | 本轮未做换号前的信任状态缓存隔离专项（A4 换号流程本轮亦未重走全流程） | 2026-12-18 模拟器回归 PASS（见 §9.9） |
| K6 设备删除 / 撤销验证 | not-run | 本轮未做删除 / 撤销已验证设备后的信任降级现场 | — |
| K7 密钥备份恢复 | observed（入口存在，恢复链路 not-run） | 移动端 `/mobile/mobileMy/encryption`：“端到端加密 已启用 / 设备验证 已验证 / 密钥备份状态 您的加密密钥已安全备份 已备份”，设备管理列表可见同 `deviceId` 重复成对条目（如 `DEVICE2nPeVQSmb7`、`DEVICE4P_b_njjkq` 各两次）；`/mobile/mobileMy/securityKey` 显示“安全密钥用于加密你的密钥备份…”与“开始设置”向导；本轮未执行“新建备份 → 换设备恢复 → 验证历史消息可解”，不记为通过 | `r4-Extra.json`、`shots/r4-K7-encryption.png`、`shots/r4-K7-securityKey.png`、`r4-T15-K2-K3.json`；问题 K-52 |
| K8 不可解密消息提示 | not-run | 本轮未重新进入加密房渲染 UTD 卡片（取证脚本停在安全密钥页，`utdCount:0`）；仅观察到会话列表预览文案 `** Unable to decrypt: DecryptionError: This message was sent before this device logged in, and key backup is not working. **`（`P1-C4-加密群`、`UI验收房间-1125`） | `r4-Extra.json`；问题 K-52 |
| E4 私密房间隐私状态 / 通知不泄露 | not-run | 本轮未单独走完私密房 E4 UI 流程（未新建私密房并核对接管加密 / 焚毁文案）；上一轮服务端 privacy + encryption 事实保留在 §9.2，不作为本轮结论 | — |

### 9.6.3 P1 阅后即焚与私密聊天组

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| F1 房间级焚毁开关与生效 | not-run | 本轮未重走桌面 / 移动焚毁开关与传播耗时测量；受私密房 `burn_after_read_requires_direct_room` 403 与两成员房路由限制（上轮 §9.3 记录）影响，本轮未单独取证 | — |
| F3 到期遮罩与销毁 | not-run | 本轮未重新编排到期遮罩观察（同上，未完成两端可达性前置） | — |
| F5 私密聊天重锁 | not-run | 本轮未重设私密聊天密码 / 上锁 / 解锁 / 错密流程；仅在会话列表与搜索时观察到未弹出私密解锁门禁且私密房 `e2e-live-encrypted` 直接出现在普通列表（与 F6 失败相关） | `r4-Extra.json`；问题 K-49 |
| F6 搜索与列表隔离 | observed（未通过） | 1) 普通会话列表（`/mobile/message`）包含私密房 `e2e-live-encrypted` 及全部普通房，`hasPrivateEntry:false`，未出现私密聊天解锁弹窗；2) 搜索 `e2e-live` 命中 `e2e-live-encrypted`、`e2e-live-group`、`e2e-live-room` 三行；3) 对照组搜索 `P1-C1` 命中 3 个 `P1-C1-群聊-*` 房间（含本轮新建 `!cMmSI7vHBIJcjsO75DdR4_nQybWFxUD7LqAPWcJpu2U`）；本轮复测未通过，与上轮 §9.3 `r3-F6-search.json` 无命中结论不一致，需排查回归 / 现场差异 | `r4-Extra.json`、`shots/r4-F6-list-before.png`、`shots/r4-F6-search-private.png`；问题 K-49 |

### 9.6.4 P1 其他与弱网组

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| A4 登出后数据不串 | observed（存在残留现象，未重走完整换号流程） | 屏幕锁定状态冷启动门禁阶段 native `get_user_tokens` 仍返回旧账号 `@s01cmxq0mg8w9nj:matrix.test`，前端 localStorage 为 `@testuser1:matrix.test`，解锁后 2.2s native uid 切回 testuser1 并恢复 `rooms=23 / crypto=true`；本轮未重走“登出 → 登录 testuser2 → 回登 testuser1”全流程 | `r4-S01-cold-locked-newapk.json`、`r4-S01-cold-unlocked-newapk.json`；问题 K-48 |
| B4 移动端建 DM | observed | 新建 DM `!V3KOrX1KBv3tdUqJxW-SbRtPVwUBBFBg0vc4Gpezc5A`：服务端 `m.room.encryption` `m.megolm.v1.aes-sha2`、`is_direct:true`（creator u1） | `r4-T15-B4.json` |
| C1 移动端建 2 人群 | observed（列表修复生效，直接路由未通过） | 1) 新建两人房 `!cMmSI7vHBIJcjsO75DdR4_nQybWFxUD7LqAPWcJpu2U`（`P1-C1-群聊-1797508944717`）已出现在会话列表（`roomInClient:true / membership:"join" / hasC1Name:true`，K-37 列表修复生效）；2) 直接 `goto /mobile/chatRoom/chatMain/{roomId}` 7s 后仍被重定向 `/mobile/message`（`hasRoomIdInUrl:false`）；3) 另建加密群 `R4-C4-加密群-1797509039343` 已正常入列表 | `r4-C1-route.json`、`r4-T15-C1.json`、`r4-T15-C4.json`、`shots/r4-C1-route.png`；问题 K-50 |
| C4 群成员移除 | observed（安全缺陷仍在，K-39 复测失败） | 移动建加密群 `!YZhb9bKgZJvM1wwapzW143ahT_s-9Z7cdBz0Z2LdBmk` 邀 u2 join → msg1（session `svHeL86Zppl4JasIRszE/R7KE67gHYlnHgk9DOkw7ow`）→ kick u2 → 5s → msg2，`diagEvents {"ev":[],"fc":[]}`，`session1===session2`，`sessionRotated:false`；SDK 本地房间状态 u2 `currentStateMem:"leave"`、timeline 含 leave 事件 `$m4-Vn7D6thb_l9wIsN1MLBsGWlzrW3paXuWKzL3UjEA`，但 client 级 `RoomMember.membership` 未触发（join 时曾触发 invite→join；旧房间 leave 仅 `RoomState.members`）；手动 `crypto.forceDiscardSession(roomId)` 有效：msg3 `ImEmvfl2IfDLQpklmQp9...` → msg4 `mYUd06Z46zrFSamTNFim0vfwHMm5HbzHrbJxmXVJpBs`，`rotated:true`。根因（观察 + 推断）：`attachSessionRotationListener` 监听 `RoomMemberEvent.Membership`，SlidingSync 仅在成员对象注册时 reEmit，无法收到 leave 变更；SDK `forceDiscardSession` 能力本身有效 | `r4-C4-kickprobe.json`、`r4-C4-roomprobe.json`、`r4-C4-joinprobe.json`、`r4-C4-diag.json`；问题 K-43 |
| H6 创建空间与子房间 | observed（前半修复生效，attach 未落库） | 1) `createSpace` 返回真实 `spaceId=!C13xLVo_CpdmIhUBwgK21rP4j5VaVxA1VtjN6p0YUTE`；2) 子房 `!cQw-CkgNPYG0eJSfJ_5wrW6u89fwJ_Szng8OJtZ3JUo`；3) `addChildToSpace` 返回成功（`attach:true`）但服务端 `m.space.child` 为空、`childCount:0`；4) 本轮脚本直接 `client.createRoom` 创建子房（未走 `useSpaceRooms.createRoomInSpace`），无 encryption / 明文消息，不能据此判定 K-40 子房加密修复失败，需按实际入口复测 | `r4-T15-H6.json`；问题 K-44 |
| K1n 断网发送恢复 | not-run | 本轮未造断网 / 弱网发送恢复现场 | — |
| K2n 离线期间消息恢复后解密 | not-run | 本轮未造离线 / 重连后解密现场 | — |
| K3n 快速连发 5 条顺序与丢失 | not-run | 本轮未造快速连发顺序与丢失现场 | — |

**本轮结论**：本轮在 HEAD `9000810ed` 上复测 P0 与 P1（Android 模拟器，非实体真机；iOS 全组 not-run）。修复验证生效项：K-35 正向 SAS 链路在重连绕过条件下可用（7 emoji 与 decimal `6147 5791 6844` 一致，确认后设备级 `isVerified:true`）；K-37 会话列表已包含新建两人房与加密群；K-40 `createSpace` 返回真实 spaceId；K-42 解锁门禁新文案生效。复测失败 / 部分失败项：K-33（运行中授权仍不刷新且 `requestPermission()` 挂起）、K-36（门禁阶段 native 仍回旧账号 token）、K-37 直接路由仍重定向 `/mobile/message`、K-39（`RoomMemberEvent.Membership` 未触发，消息沿用同一 session）、K-40 `addChildToSpace` 返回成功但服务端无 `m.space.child`、K-41（通知点击载荷 `notification: null`，仍不跳来源房间）、F6（私密房 `e2e-live-encrypted` 出现在普通列表与搜索）。仍存在项登记为 K-43 ~ K-52，详见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §2.20 ~ §2.24。

---

## 9.7 修复后回归回执（2026-12-18，新 APK 模拟器）

> 环境：Android 模拟器 `emulator-5554`（非实体真机），APK `lastUpdateTime=2026-12-18 15:07`（含修复提交 `54740b2aa`，SDK pin `d8b1cd617`）；桌面端为 `http://127.0.0.1:6130` fresh profile 与旧 profile-r2 对照；iOS not-run。证据目录 `/tmp/t15-p1/out/`、`/tmp/t15-p1/shots/`、`/tmp/t15-evidence/r5-k45-k51.json`；取证脚本 `/tmp/t15-p1/*.mjs`（临时产物不入库）。本轮仅复测与回写文档，未改源码。

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| K1a / K1b / K2 / K3 / K4 / K5 / K6（K-30 / K-45 / K-51 / K-46 / K-53 相关） | 部分通过 | K-45 PASS：fresh 桌面 profile 锁定冷启动解锁后 crypto 就绪，入站 SAS 请求可收；K-51 PASS：取消自动关闭弹窗、二次取消幂等、确认后双端设备级 `isVerified:true`（交叉签名未开启，`crossSigningVerified:false` / `signedByOwner:false` 边界保留）；K-46 PASS：后台收到桌面加密消息 0s 内出现通知，点击跳转来源房间 `!I9Uf9en-KdNSK-fUHYlCpk4ZtG2eqN0WdC1WnU2iBCA` 且消息可见；K-53（Task15 K6）：删除桌面已验证设备 `DEVICEeoUHOL9F8X` 后 `deleteSucceeded:true`、`desktopTrustPost:{raw:null,stillInCryptoStore:false}`、删除后继续发送成功（event `$pD7OqmPJBUarC7a3NcZ81eLfj0CK0VJPXKfznygB6c4`），房间 UI 不再显示未验证提示，但加密设置页未见删除设备后的降级提示文案（仍“已验证设备 0 个 / 未验证设备 20 个”）；K-30 的 K5 跨账号信任隔离仅旧证据部分 FAIL（切 U1 后 `trustU2DESK=false` 未保留），本轮未重跑 | `/tmp/t15-evidence/r5-k45-k51.json`、`/tmp/t15-p1/r5-k45-k51-run3.log`、`shots/r5-k45-*.png`、`r6-bg.json`、`r6-click.json`、`shots/r6-bg-after.png`、`reg-k6.json`；问题 K-30 / K-45 / K-46 / K-51 / K-53；2026-12-18 K5 模拟器回归见 §9.9 |
| K-33 / K-47 运行中授权刷新 | 通过（2026-12-18 补跑） | `pm revoke` + 冷启后通知页显示“系统通知权限 未开启…点击前往开启”（`nativePerm=false`、`jsPerm=default`、`serviceStatus=denied`、`warned=true`）；denied 态调用 `requestSystemNotificationPermission()` 5011ms 返回 `false`（5s 超时降级回查原生，系统权限弹窗返回取消后仍 denied）；HOME 后 `pm grant` → `am start` 回前台 3.5s 采样：`nativePerm=true`、`serviceGranted=true`、`serviceStatus=granted`、页面自动隐藏未开启入口（`warned=false`）、pid `15272` 不变、probe `marker-1797580371255` 保留，logcat 出现 `[LIFECYCLE] System resumed from background, notifying frontend` 与 `[MatrixClient] [LIFECYCLE] System resumed, reconnecting Matrix sync`；已授权但 WebView `jsPerm=denied` 时调用 `requestSystemNotificationPermission()` 2ms 短路返回 `true`（不再挂起）。边界：WebView `Notification.permission` 授权后仍为 `denied`，页面直调 `Notification.requestPermission()` 3s 未返回（平台行为，应用已改以原生查询为准） | `/tmp/t15-p1/out/r7-k33-k47.json`（含 `logcatLifecycle`）、`/tmp/t15-p1/r7-k33-k47-run.log`、`shots/r7-k33-P1-denied.png`、`shots/r7-k33-P3-resumed.png`；问题 K-33 / K-47（§2.10、§2.12、§2.23） |
| S-01 / K-36 / K-48 冷启动门禁与恢复 | 部分通过 | 屏幕锁定状态冷启动：门禁阶段 native `get_user_tokens` 仍返回旧账号 `@s01cmxq0mg8w9nj:matrix.test`（localStorage 为 `@testuser1:matrix.test`）；解锁后恢复 PASS：`uid=@testuser1:matrix.test`、`dev=DEVICEVsHHhyQxNX`、`sync:SYNCING`、`crypto:true`、`rooms:30` | `r4-S01-cold-locked-newapk.json`、`r4-S01-cold-locked-after-wake.json`；问题 K-48 / K-36 |
| K-37 / K-50 两成员房直达路由 | 通过 | 直达 `/mobile/chatRoom/chatMain/{roomId}` 后保留 roomId 并进入房间（`hasRoomIdInUrl:true`、`roomInClient:true`、`bodyHasName:true`），会话列表含新建群名；页面另有“加密模块初始化失败”文案但不影响路由与会话展示 | `r4-C1-route.json`；问题 K-50 |
| F6 / K-49 私密房列表与搜索隔离 | 通过 | 普通会话列表 `hasPrivateEntry:false` 无 `e2e-live-encrypted`；搜索 `e2e-live` 仅命中 `e2e-live-group` / `e2e-live-room`；对照组搜索 `P1-C1` 命中 3 个 `P1-C1-群聊-*` 行；安全密钥页 `utdCount:0`（K8） | `r4-Extra.json`；问题 K-49 |
| C4 / K-39 / K-43 踢人后会话轮换 | 通过 | 创建加密群 `!JnowLLh5YFgkbq1tP55Thm7IXjWWXLZGEob94UKL9RI`，msg1 session `Td6U87EMKKCwaqYue8Yq44xETj5o6pzKucr/u/LgaJs`，kick `@testuser2`（服务端 member `leave`）后 msg2 session `6xV43qe32dVOJBgLgbcSG4dUmvLyRWU++hcCAuScAHY`，`sessionRotated:true` | `r5-C4-kick-retry.json`；问题 K-43 / K-39 |
| H6 / K-40 / K-44 空间与子房加密 | 核心通过 | `createSpace` 服务端 `type:m.space`；`addChildToSpace` 后 `child.attached:true`、`spaceAfter.spaceChild` 含子房 `!z1yILBa5RvUYckBYSTBvF7gmm-sbBpNgzVDBLpdif5c`、`childServer.encryption` 含 `m.megolm.v1.aes-sha2` | `r5-space.json`；问题 K-44 / K-40 |
| K-41 / K-52 加密设置与 UTD 展示 | 部分通过 | 设备列表去重 PASS（`.van-cell` 127 个，唯一 deviceId 113 个，重复 0；`DEVICEVsHHhyQxNX` 仅“当前设备”汇总与设备列表各 1 次）；房间顶部未验证设备 banner PASS；K8 房间内 UTD 卡片 PASS（标题 / 描述 / 重试 / 查看原始事件）；设备验证文案 PASS（“当前设备已完成本机验证；跨设备信任需额外配置交叉签名 / 已验证”）。FAIL：会话列表 5 个加密房预览仍为英文 UTD（`Unable to decrypt: ... key backup is not working`），`54740b2aa` 的 `roomPreviewText` 仅覆盖 room store / `MatrixRoomStoreAdapter` 路径；密钥备份状态在 `keyBackupInfo.count:0`、`activeBackupVersion:null`、`isKeyBackupTrusted.trusted:false`、`crossSigningSetup:false`、`privateKeysInSecretStorage:false` 下仍显示“已备份”，与房间内“安全密钥只存在本机，清除缓存或换设备将丢失解密能力”文案矛盾 | `r5-k52-dom.json`、`r5-k52-room.json`、`shots/r5-k52-*.png`；问题 K-52 |
| K-29 / K-54 旧设备密钥不一致与新设备解密 | 部分通过 | 移动端 `@testuser1` own device `DEVICEVsHHhyQxNX` 密钥与服务端 `/keys/query` 一致（curve25519 `xSitb+IQz2UHaSq544JmLq6l7Y/FiAPIJGnr45L3pgI` / ed25519 `2fVnQduaQTNI1PJmchP9x32olov2WgZ+D8mJGYi0dH8`）；旧桌面 profile-r2 设备 `DEVICEXehXQOfmvd` 本地 `mobile.keys` 缓存旧密钥（curve25519 `ZaQsiXeL0EgCgTNyQ33P17LLe6C3fPyEHOlPpyrja2A` / ed25519 `QxQjCRB37r1tp5grQ7FRMjxseRH7v3+N2i6JExlWUdw`），其发出的加密消息在移动端全量 UTD（日志 `Failed to decrypt a room event: Can't find the room key`），旧 deviceId 不会自愈；fresh 桌面 profile 登录新 U2 设备 `DEVICElw18percI2`（读到服务端正确移动端密钥）后加密消息、后台通知与跳转解密均恢复。`DeviceKeyMismatchError` / `isDeviceKeyMismatchError` own-device mismatch fail-fast 未在强制构造不一致现场单独取证 | `r5-keys-now.json`、`r5-own-keys-probe2.json`、`r6-keys-cmp.json`、`r6-desk-diag3.json`、`r6-send3.json`、`r6-sender-login.json`、`r6-bg.json`、`r6-click.json`；问题 K-29 / K-54 |

**本轮结论**：在含 `54740b2aa` 的新 APK 上（Android 模拟器，非实体真机；iOS not-run），修复验证通过：K-43 / K-44 / K-45 / K-46 / K-49 / K-50 / K-51；2026-12-18 补跑通过：K-33 / K-47（运行中授权回前台自动刷新且未 reload、`requestSystemNotificationPermission` denied 态 5s 超时降级返回 false、已授权态 2ms 短路返回 true；证据 `r7-k33-k47.json`）；部分通过：K-48（解锁后恢复 PASS、门禁阶段 native 旧账号 token 残留）、K-52（去重 / banner / K8 卡片 / 设备验证文案 PASS，会话列表 UTD 预览仍英文、密钥备份文案不一致）、K-53（SDK 删除设备清理生效，UI 缺少降级提示）、K-29 / K-54（旧不一致 profile 不自愈仍全量 UTD，fresh 新 U2 设备恢复；fail-fast 强制不一致现场未单独取证）。剩余缺陷登记已回写 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §1、§2.10、§2.12、§2.23、§2.24、§2.25 与 §4；K-52 / K-53 未闭合项待后续处理。后续 2026-12-18 模拟器回归与复测见 §9.8 / §9.9。

### 9.8 K-48 / K-34 / K-52 / K-53 补测回执（2026-12-18，模拟器）

环境：Android 模拟器 `emulator-5554`（AVD `Medium_Phone`，非实体真机；iOS not-run），APK 重建自 HEAD `a3765447a` + `9452ba2cb` Rust 改动 + 工作区 K-34 / K-52 修复；证据 `/tmp/t15-p1/out/r9-*.json`、截图 `/tmp/t15-p1/shots/r9-*`，取证脚本 `/tmp/t15-p1/r9_*.mjs`（临时产物不入库）。账号设备：U1 `@testuser1:matrix.test`（`DEVICELQgJGyNodh`）、U2 `@testuser2:matrix.test`（`DEVICEsXSoA99CoI`）。

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| K-48 / S-01 冷启动门禁 token 隔离 | 通过（门禁隔离），crypto 冷启动观察项 | baseline：门禁可见 4.7s 时 native `get_user_tokens` 返回 `{uid:@s01cmxq0mg8w9nj:matrix.test,hasToken:true}`（旧账号），持久化 `storedUid` 为 `@testuser1:matrix.test=DEVICEVsHHhyQxNX`。after-marker：门禁可见 5.2s 时 native `{uid:@testuser1:matrix.test,hasToken:true}` 与持久化一致；解锁轮询 1.3s `needUnlock:false / unlocked:true`；7.5s 起 url `/mobile/message`、`sync:SYNCING`、`rooms:30`；首次 uid 采样 4.5s `crypto:false`，43.7s 采样内持续 `crypto:false`（无 `readySec` 字段，前轮 r4 为 `crypto:true`），记为观察项；`.active_user=@testuser1:matrix.test`；随后 K-34 重登 U1 时 `crypto:true` 恢复 | `r9-k48-baseline.json`、`r9-k48-after-marker.json`；问题 K-48 / K-36（§2.23） |
| K-34 换号未读残留 | 通过 | U2 登录 `@testuser2:matrix.test / DEVICEsXSoA99CoI / sync:SYNCING / crypto:true / sessionListLen:2 / rooms:16`；登出后 `logoutCleared:true / logoutWaitCleared:true`、`userInfo` uid `null`、`userInfoPersistedHasOld:false`、`sessionUnread` 内存空且 localStorage `ls:null`；重登 U1 `@testuser1:matrix.test / DEVICELQgJGyNodh / sync:SYNCING / crypto:true / sessionListLen:28 / rooms:30`，`sessionUnread` 内存键仅 `[\"@testuser1:matrix.test\"]`，`noU2Revived:true`、`noLegacyRevived:true` | `r9-k34.json`；问题 K-34（§2.11） |
| K-52 UTD 预览 / 备份文案 / K8 卡片 | 通过 | 会话列表预览本地化 `utdPreviewLocalized:true`、`utdEnglishCount:0`、`utdLocalizedCount:10`（样本 `R5-NOTIF-1797577933320 \| @testuser2:matrix.test:[无法解密的消息] \| 15:29`）；`runtimeUtdHasFlag:true`；备份状态 cell 为「密钥备份状态 \| 加密密钥尚未备份，建议开启备份以防丢失 \| 未备份」，运行态 `storeBackupEnabled:false / storeBackupVersion:"" / storeBackupKeyCount:0 / sdkActiveBackupVersion:null / sdkKeyBackupStatus:null`，`backupStatusConsistent:true`；设备去重 `dupCells:[[\"DEVICELQgJGyNodh\",2]] / unique:133`；房间 UTD 卡片 `hasCardTitle:true / hasCardDesc:true / enUtdCount:0`，正文「无法解密这条消息 / 设备上缺少解密所需的密钥，重试可能从备份恢复密钥后成功。/ 重试 / 查看原始事件」。说明：`r9-k52.json` 中 `k53` 字段为旧失败现场已作废；房间跳转脚本注入未生效，改用 `router.push`（脚本方式非产品缺陷） | `r9-k52.json`、`r9-k52-room.json`；问题 K-52（§2.24） |
| K-53 设备信任降级提示 | 通过 | `bootstrapSecretStorage({createSecretStorageKey, setupNewSecretStorage:true, setupNewKeyBackup:false})` + `createRecoveryKeyFromPassphrase` 构造现场；`/mobile/mobileMy/encryption` 的 `[data-test=\"trust-degraded-banner\"]` 存在可见，文案「设备信任已降级 \| 当前没有已验证设备，其余设备均未通过验证。删除或撤销可信设备后不会自动恢复信任，请重新完成设备验证。」；store `crossSigningSetup:true / backupEnabled:false / cryptoInitFailed:false`，DOM `verifiedDevicesCountFromDom:0 / unverifiedDevicesFromDom:133 / deviceListCells:133`，`bannerMatchesCondition:true`。说明：`page.reload()` 后 store 曾停在 `cryptoInitFailed:true`，脚本显式 `await enc.loadEncryptionStatus()` 后刷新（刷新时序观察项，未改应用代码） | `r9-k53.json`；问题 K-53（§2.25） |

**本节结论**：补测均通过（Android 模拟器，非实体真机；iOS not-run）：K-34 PASS；K-52 PASS（会话列表 UTD 本地化、备份状态「未备份」、设备去重、K8 卡片）；K-53 PASS（降级横幅条件与文案命中）；K-48 门禁隔离 PASS（门禁阶段 native 与持久化一致，解锁后恢复 `SYNCING / rooms:30`），该次冷启动 43.7s 采样内 `crypto:false` 记为观察项，重登 U1 后恢复 `crypto:true`。文档回写见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §1、§2.11、§2.23、§2.24、§2.25、§4、§6。

### 9.9 K-38 模拟器 UI 复测 / K-5 跨账号信任隔离回归（2026-12-18，模拟器）

环境：Android 模拟器 `emulator-5554`（AVD `Medium_Phone`，非实体真机；iOS not-run），APK dev 壳加载 `http://127.0.0.1:5210`；证据 `/tmp/t15-p1/out/r10-k5.json`、`r10-k38-final.json`、`r10-k38-diag.json`，截图 `/tmp/t15-p1/shots/r10-k5-*.png`、`r10-k38-*.png`，脚本 `/tmp/t15-p1/r10_k5.mjs`、`r10_k38_final.mjs`、`r10_k38_diag.mjs`（临时产物不入库）。账号设备：U1 `@testuser1:matrix.test` / `DEVICELQgJGyNodh`，U2 `@testuser2:matrix.test` / `DEVICEsXSoA99CoI`。

| 条目 | 结果 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| K-38 私密房阅后即焚模拟器 UI 复测（修复前基线） | 部分通过（历史记录；工作区修复后复测通过见下行） | 前置修复：`src/mobile/components/chat-room/AutoFixHeightPage.vue` 补默认 `<slot></slot>` 后私密模式焚毁开关 / 时长弹窗（`PrivateModeConfirmDialog` 等默认插槽弹窗）可挂载。事实：房间 `!8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0` `/burn` PUT/GET 30000ms（`enabled:true, scope:room`）；U1 发送 `K38-final-1797598320881`，eventId `$XT1CuCBuuIZlC7mveZXaRdknk7cDhFLCO4iblXoVqCU`，content `{"msgtype":"m.text","body":"...","m.burn_after_read":{"expires_in":60000}}`（观察项：UI / 服务端 30000ms 与消息 60000ms 口径不一致，仅记录未改代码）；账本新增 `ttlMs:60000,state:"pending",trackState:"tracked"`，发送方显示 `.burn-indicator--waiting`「等待阅读」；`/burn/pending` 发送后与到期后均 `{events:[],items:[],total:0}`；U2 REST `POST /burn/{eventId}` 200 `{delete_ts:1797598389994,success:true,will_delete_at:...}` + `m.read` 200；U1 110s 采样始终 waiting（`sawBurning=false,sawExpired=false`）；diag：`roomReadUpto:"$XT1CuCBuuIZlC7mveZXaRdknk7cDhFLCO4iblXoVqCU"`、`receiptsForEvent` 仅 `@testuser1` 无 `@testuser2`、`chatMsg.isBurning` undefined、`burnAfterRead:true`、`burnRemainingSeconds:60`；REST GET 采样时仍密文（`contentKeys:["algorithm","ciphertext","device_id","sender_key","session_id"]`、`unsigned.redacted_because:null`），随后 diag timeline 出现两条 `m.room.redaction`（`$QyOTh...`、`$Fe-13y7...`）且 `isRedacted:true`、`contentKeys:[]`、`unsignedKeys:['redacted_because']`（采样时点差）。缺口与根因：U1 端 UI 不进入 burning / burned；synapse-rust `get_receipts_for_rooms`（`/Users/ljf/Desktop/hu_ts/synapse-rust/synapse-storage/src/sliding_sync/repository/account_data.rs` L66-121）返回 `{roomId:{receipt_type:{event_id:{user_id:{ts,data}}}}}`，matrix-js-sdk `ExtensionReceiptsResponse`（`node_modules/matrix-js-sdk/src/sliding-sync-sdk.ts` L284-312）期望 `{roomId:{type:'m.receipt', content:{...}}}`，`onResponse` 调 `processEphemeralEvents(client, roomId, [data.rooms[roomId]])`，形状不匹配 → SDK 不触发 `Room.receipt` → `BURN_MESSAGE_READ` 不发 → `chatStore` 消息无 `isBurning`。边界：未改服务端代码；REST 模拟未触发 `com.tjg.burn_read` toDevice 兜底，真实双端补位待真机 / 双客户端复测；服务端默认关闭焚毁（`burn_redaction_enabled` 默认关闭 / dry-run 默认 true） | `r10-k38-final.json`、`r10-k38-diag.json`；截图 `r10-k38-before-send.png`、`r10-k38-after-send.png`、`r10-k38-burning.png`、`r10-k38-countdown.png`、`r10-k38-after-expiry.png`；问题 K-38（§2.16） |
| K-38 工作区修复后模拟器复测（receipts 归一化 + 30 秒口径） | 通过（模拟器 dev 壳；非实体真机、iOS not-run） | 环境：Android 模拟器 `emulator-5554` dev 壳加载 Vite `http://127.0.0.1:5210`（未重打 APK；页面动态 import `/src/services/matrix/MatrixSyncManager.ts` 确认 `normalizeSlidingSyncReceiptsExtension` 为 function），U1 `@testuser1:matrix.test`、U2 `@testuser2:matrix.test`，房间 `!8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0`（互为好友、`com.hula.privacy.is_private=true`、Megolm）。事实：私密模式（`.private-toggle-btn-mobile` → 确认弹窗）后 `[data-test="burn-toggle"]` 出现；开启后 `GET /_matrix/vendor/v1/rooms/{q}/burn` 返回 `{burn_after_ms:30000,enabled:true,scope:"room"}`；点击 `[data-test="burn-duration-30"]` 后服务端仍 30000ms、按钮含 `-selected` 类（UI 选中 30 秒）。U1 发送 `K38-r11-1797605192106`，eventId `$Gg-APtcoxyC5zYGZOVutS3eZqycHmi_YssEGg0CWgzw`，解密事件 content `{"msgtype":"m.text","body":"K38-r11-1797605192106","m.burn_after_read":{"expires_in":30000}}`（wire 为 `m.room.encrypted` 密文），UI `.burn-indicator--waiting` 文案「等待阅读」。U2 独立 REST 设备登录（`DEVICEBKpfL-xYTS`）→ `POST /burn/{eventId}` 200 `{delete_ts:1797605275586,success:true,will_delete_at:1797605275586}` + `POST /receipt/m.read/{eventId}` 200（ts 1797605245639）。U1 SDK 在 ≤2s 采样：`room.getEventReadUpTo("@testuser2:matrix.test") === "$Gg-..."`、`room.getReceiptsForEvent(ev)` 含 `{userId:"@testuser2:matrix.test",type:"m.read"}` → receipts 归一化生效。UI：`.burn-message--burning` + `.burn-indicator--burning`，`.burn-indicator__countdown` `27s → 18s → 8s → 6s → 3s`，t+20.9s（相对观察起点，距 receipt ts 约 30s）节点消失、`uiAfterExpiry=[]`；`GET /burn` 保持 `{burn_after_ms:30000,enabled:true,scope:"room"}`；`/burn/pending` 发送前 / 已读后 / 到期后均 `{events:[],items:[],total:0}`。服务端：`delete_ts - receipt.ts = 29947ms`；timeline 出现 `m.room.redaction` `$9Yqs5dme-gxGw9tR2-MwvcvoHFxFSjhg0DkoiC5Ke0M`（redacts `$Gg-...`，ts 1797605277227，距 receipt 31588ms，晚于 `delete_ts` 1641ms）；U1 SDK `room.findEventById(eventId)`：`isRedacted:true`、`unsigned.redacted_because` 存在（redactionEventId 同上、sender `@testuser1:matrix.test`、reason `burn_after_read`、`contentBody:null`）。边界 / 观察项：synapse-rust `GET /_matrix/client/v3/rooms/{q}/event/{eventId}` 与 `/messages` 仍返回原始密文事件且无 `unsigned.redacted_because`（`serverEvent.redacted=false`，以 timeline 红action事件与 SDK unsigned 为准，属服务端接口口径边界）；U2 为 REST 模拟非第二客户端，未触发 `com.tjg.burn_read` toDevice 兜底，真实双端兜底待真机 / 双客户端复测；dev 壳 reload / 路由重挂载后曾短暂出现 z-997「你们当前已经不是好友关系」浮层与「加载设备列表失败」toast（好友 REST 与 SDK `isMutualFriend` 均为 true，等待异步刷新后消失），非本轮回归；截图 `r11-fin-burning.png` / `r11-fin-after-expiry.png` 存在滚动拼接伪影，事实以 JSON 为准 | `/tmp/t15-p1/out/r11-k38-run.json`（开关 / 选中 30s / 发送事件）、`r11-k38-finish.json`（回执 / burning / redaction）、`r11-redact-check.json`（服务端 redaction 事件）；截图 `shots/r11-run-burn-config.png`、`r11-run-send-failed.png`、`r11-fin-before-read.png`、`r11-fin-after-read.png`、`r11-fin-burning.png`、`r11-fin-after-expiry.png`；脚本 `r11_k38_run.mjs` / `r11_k38_finish.mjs` / `r11_check_redact.mjs`（临时产物不入库）；问题 K-38（§2.16） |
| K-30 / K-5 跨账号信任隔离 | 通过（模拟器；非真机） | U1-BEFORE `uid @testuser1:matrix.test / dev DEVICELQgJGyNodh`，own/u1Mobile `{isVerified:true,crossSigningVerified:false,signedByOwner:false,localVerified:true}`、u2Mobile:null、u2Desk `{isVerified:false,localVerified:false}`；`cs={onDevice:true,inSs:true,cachedCount:3}`；uiStore `encryptionEnabled:true,crossSigningSetup:true,crossSigningKeysInSecretStorage:true,crossSigningKeysLocalOnly:false,deviceVerified:true,loaded:true`；banner 存在可见文案「设备信任已降级 \| 当前没有已验证设备，其余设备均未通过验证。删除或撤销可信设备后不会自动恢复信任，请重新完成设备验证。」；`verifiedTagCount:1`、`deviceListCellCount:138`。统一登出（设置页「退出登录」→「确定」）→ `url http://tauri.localhost/mobile/login`，`logoutClearedUserStorage:true`。U2 登录 `uid @testuser2:matrix.test / dev DEVICEsXSoA99CoI`，own/u2Mobile `{localVerified:true,...}`、u1Mobile:null、u1Desk:null；`cs={onDevice:true,inSs:false,cachedCount:0}`；uiStore `crossSigningSetup:false`；banner `{exists:false,visible:false,text:null}`；`verifiedTagCount:1`、`deviceListCellCount:39`；设备列表为 U2 设备；`u1Leak:false`、`storageKeysWithU1=["loginHistory","tjg:burn-ledger:@testuser1:matrix.test"]`、`storageU1UserValuePresent:false`、`storageU1MatrixPresent:false`、`storageLastCryptoUserId:@testuser2:matrix.test:DEVICEsXSoA99CoI`。登出 U2 重登 U1：`uid/dev` 恢复、own/u1Mobile `{localVerified:true}`、u2Mobile:null、u2Desk false；`cs={onDevice:false,inSs:true,cachedCount:0}`（观察项）、uiStore `crossSigningSetup:true`；banner 恢复；`verifiedTagCount:1`、`deviceListCellCount:138`；`storageKeysWithU2=["loginHistory"]`、`storageU2UserValuePresent:false`、`storageU2MatrixPresent:false`、`storageLastCryptoUserId:@testuser1:matrix.test:DEVICELQgJGyNodh`；`pageErrors:[]`。结论：模拟器 PASS，非实体真机；SDK issue #8 仍待真机回归后关闭 | `r10-k5.json`；截图 `r10-k5-before-u1-encryption.png`、`r10-k5-before-u1-devices.png`、`r10-k5-logged-u2-encryption.png`、`r10-k5-logged-u2-devices.png`、`r10-k5-back-u1-encryption.png`、`r10-k5-back-u1-devices.png`、`r10-k5-state.png`；问题 K-30（§2.7） |
| `AutoFixHeightPage.vue` 默认插槽修复 | 已修复（使 `MobileChatMain` 默认插槽弹窗挂载） | 模板原仅 `#header` / `#container` / `#footer` 三个具名插槽，无默认 `<slot>`，导致 `MobileChatMain` 默认插槽中的 `PrivateModeConfirmDialog` / `MobileReactionPicker` / `LocationShare` / `MobileForwardDialog` 不挂载；补 `<slot></slot>` 后私密模式弹窗可挂载；门禁结果见 §9.9 结论 | `src/mobile/components/chat-room/AutoFixHeightPage.vue`；§9.9 本节结论 |

**本节结论**：K-38 模拟器 UI 复测部分通过（私密模式焚毁开关 / 时长弹窗可挂载、`/burn` 30000ms、发送 `m.burn_after_read:{expires_in:60000}`、账本 tracked、发送方「等待阅读」、U2 mark-read 后服务端真实 `m.room.redaction` 且 `isRedacted:true` 成立；缺口为 U1 端 UI 不进入 burning / burned，根因 sliding sync receipts extension 响应形状与服务端返回不匹配，未改服务端代码，REST 模拟未触发 `com.tjg.burn_read` toDevice 兜底，服务端默认关闭焚毁，不得宣称已修复）；K-5 跨账号信任隔离模拟器回归 PASS（模拟器非实体真机，SDK issue #8 仍待真机回归后关闭，本轮不关闭）；`AutoFixHeightPage.vue` 默认插槽修复生效；证据路径见上表；门禁结果（2026-12-18）：`pnpm vue-tsc --noEmit` 0 错误、`pnpm test:run` 1159 文件 / 13013 用例全通过（288.59s）、`pnpm check:ratchet` / `check:doc-coverage` / `check:doc-paths` / `check:sdk-boundary` / `quality:no-raw-fetch` / `check` / `check:sdk-types` / `audit-mobile-bundle --source-only` 通过、`check-platform-builds --platforms android,ios` 2/2 通过（未做原生 APK 打包）；R3：① 复用现有 SDK / 服务层，仅模板默认插槽改动，无平行实现、未改服务端；② 未引入移动端 admin / AI 入口或代码；③ 移动端前端构建与产物审计通过；文档回写见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §0、§1、§2.7、§2.16、§4、§6。

**2026-12-18 工作区修复补充（未复测，不得宣称已修复）**：K-38 客户端三处根因已在工作区修复（未改服务端 / 未改 vendored SDK tarball）：① `src/services/matrix/MatrixSyncManager.ts` 新增 `normalizeSlidingSyncReceiptsExtension`，在 SlidingSync Lifecycle Complete 回调中同步把 receipts extension 的 `{<receiptType>:{<eventId>:{<userId>:{ts,data}}}}` 转置成 SDK 消费的 `{type:'m.receipt',content:{...}}`（`ts` 顶层优先、保留 `data` 附加字段，幂等，早于 SDK `onPostExtensionsResponse`）；② `src/composables/useBurnAfterRead.ts` `enableBurn` 时长缓存以服务端 `burnAfterMs` 为准（30000ms 不再被压成 60s 导致消息携带 `expires_in:60000`）；③ `src/components/room/RoomBurnSettings.vue` `loadState()` 直接读取秒值并校验合法档位（旧值回落 60s）；④ `markMessageRead` 焚毁分支 `sendBurnReadReceipt` 失败时补 `notifyBurnReadToSender` to-device 兜底（成功时不发）。单测：`MatrixSyncManager.test.ts`（47）、`useBurnAfterRead.test.ts`（57）、`RoomBurnSettings.test.ts`（12）、`SingleDetails.test.ts`（9）全部通过。后续需在新 APK 模拟器 / 真机复测确认：U1 端 `receiptsForEvent` 含 `@testuser2`、`chatMsg.isBurning` 成立并进入 burning / burned、消息 `m.burn_after_read.expires_in=30000`、UI 时长弹窗选中 30 秒，全部成立后方可关闭 K-38。本轮门禁（2026-12-18）：`pnpm typecheck` 0 错误、`pnpm test:run` 1159 文件 / 13025 用例全通过（263.57s）、`pnpm check` / `check:ratchet` / `check:doc-coverage`（332 ≤ 基线 333）/ `check:doc-paths` / `check:sdk-boundary`（64 ≤ 基线 68）/ `quality:no-raw-fetch` / `check:sdk-types` 通过；`audit:mobile-bundle --source-only` 0 违规、`metrics:bundle` 首屏初始 85 chunk / gzip 1236.09KB ≤ 1536KB 且不含 matrix-sdk；`verify:macos-signing` 报告 adhoc（本地自用，未公证，Gatekeeper 未通过，属预期）；`check:platform-builds --platforms android,ios` 2/2 通过（仅前端构建与 R2 产物审计，未做原生 APK / IPA 打包）；R3：① 复用 SDK `SlidingSync` 生命周期与服务层 `MatrixReceiptService` / `MatrixBurnAfterReadService`，未新增平行 Matrix 实现、未改服务端与 SDK tarball；② 未引入移动端 admin / AI 入口或代码；③ Android / iOS 前端构建与产物审计通过。

**2026-12-18 工作区修复后模拟器复测结论（K-38 复测项全部成立；真机 not-run）**：在 Android 模拟器 `emulator-5554` dev 壳（加载 Vite 5210 最新源码，非重打 APK）复测通过：① 服务端 `/burn` `burn_after_ms=30000,enabled=true,scope=room`，点击时长 30 秒档后保持 30000ms 且 UI 选中；② 发送事件解密内容 `m.burn_after_read.expires_in=30000`（修复前为 60000）；③ U2 REST mark-read + `m.read` 后 ≤2s，U1 SDK `getEventReadUpTo("@testuser2:matrix.test")===eventId`、`getReceiptsForEvent` 含 `@testuser2`（receipts 归一化生效，修复前无 U2）；④ UI 由 `.burn-indicator--waiting` 进入 `.burn-message--burning` / `.burn-indicator--burning` 并倒计时（27s→18s→8s→6s→3s），约 30s 到期后节点移除（修复前始终等待）；⑤ 服务端 `delete_ts - receipt.ts = 29947ms`，timeline 生成 `m.room.redaction`（`reason=burn_after_read`），U1 SDK `isRedacted:true` 且 `unsigned.redacted_because` 存在。保留边界：模拟器 dev 壳非实体真机、iOS not-run；U2 为 REST 模拟未触发 `com.tjg.burn_read` toDevice 兜底，真实双端兜底待真机 / 双客户端复测；synapse-rust `/event` 与 `/messages` 仍返回原始密文事件（redaction 事实以 timeline 红action事件与 SDK unsigned 取证）；服务端 `burn_redaction_enabled` 默认关闭 / dry-run 默认 true 的部署边界不变。证据路径见 §9.9 表；本轮仅文档回写（未改源码 / 服务端 / SDK tarball），门禁 `pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check` 通过；R3：① 未新增平行 Matrix 实现，复用既有 `MatrixSyncManager` 归一化与 `useBurnAfterRead` / `RoomBurnSettings` 修复；② 未引入移动端 admin / AI 入口或代码；③ 本轮无源码变更，沿用上一轮 android / ios 前端构建与 R2 产物审计通过结论。

### 9.10 清缓存重打包后模拟器复测回执（2026-12-18）

环境：Android 模拟器 `emulator-5554`（AVD `Medium_Phone`，非实体真机；iOS not-run）。按「先清除缓存、重新打包再测试」清除应用数据（`pm clear com.tjg.app`）、重装 dev 壳 APK（加载最新源码）、重启移动端 Vite dev server（`http://127.0.0.1:5210`，`TAURI_ENV_PLATFORM=android`、`VITE_HOMESERVER_URL=http://127.0.0.1:8008`）后重新登录 U1；后端 `http://127.0.0.1:8008`（`server_name=matrix.test`）未改未停。账号与设备：U1 `@testuser1:matrix.test` / `DEVICEl8epuM1W1_`，U2 `@testuser2:matrix.test`（REST 辅助）；加密 DM 房间 `!8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0`（Megolm、`com.hula.privacy={is_private:true,action:'block_screenshot'}`、房间级焚毁 30000ms）。证据：`/tmp/t15-p1/out/r12-*.json`、截图 `/tmp/t15-p1/shots/r12-*.png`、脚本 `/tmp/t15-p1/r12_*.mjs`（临时产物不入库）。

| 条目 | 回执 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| K4 SAS 设备验证超时路径 | observed | 目标 `@testuser1:matrix.test` / `DEVICE2x5RaDCMgB`（有 device_keys、非当前设备）；intro → 点首个按钮发起 SAS → pending → 约 120s 后弹窗「设备验证 / 获取验证码失败，请重试 / 取消 / 重试」，无「指纹」字样（`hasFingerprint:false`）、无静默成功；日志 120s 处 `[Verification] ... Cannot read SAS: verification ... has not started a SAS method yet` | `r12-k4b.json`、`shots/r12-k4b-01-sheet.png`、`r12-k4b-02-intro.png`、`r12-k4b-03-pending.png`、`r12-k4b-05-failed.png` |
| K2 未验证设备提示（房间 banner） | observed | 房间顶部 banner「本房间有 96 台设备未通过交叉签名验证 / 仅向已验证设备发送 / 关闭」，不阻断收发 | `shots/r12-e4-room.png` |
| K7 安全密钥 / 密钥备份创建 | blocked | `/mobile/mobileMy/securityKey` 点「开始设置」留空口令生成，约 31s 失败「生成安全密钥失败，请重试。」；日志 `密钥备份版本创建失败：User-Interactive Authentication required（当前备份版本=1795624403）`，随后 `deleteKeyBackupVersion v:1795624403`；服务端仍保留旧备份版本 `1795624403`（count 0、未启用）；`CryptoKeyBackupAdapter` 调 `resetKeyBackup()` 未带 authData | `r12-k7-create.json`；K-55 |
| K8 新设备 UTD 卡片 | observed（沿用上一轮） | UTD 卡片完整、无明文、无备份提示，明细见 §9.8 K-52 | §9.8 K-52 |
| E4 私密房加密 + 私密标记 | observed | `m.room.encryption`（Megolm）与 `com.hula.privacy.is_private:true` 同时生效；私密模式确认弹窗文案「可为消息设置倒计时，到期仅在本机移除显示」 | `r12-e4-probe.json`、`shots/r12-e4-room.png`、`r12-e4-private-dialog.png` |
| F3 阅后即焚服务端形态 | observed | 服务端消息事件 `m.room.encrypted` 且 ciphertext 存在；原事件 REST `/event/$id` 仍返回完整密文 content（未因 redaction 清空）；timeline 存在 `m.room.redaction`（reason `burn_after_read`）；阅后即焚设置页开启后文案「阅后即焚消息到期后将永久删除，无法恢复。请谨慎使用此功能。」且 i18n `setting.burn_after_read.warning` 为「服务器会在消息到期后删除」，与实际不符 | `r12-burn-probe.json`、`r12-e4c.json`、`shots/r12-burn-settings.png`、`r12-burn-enabled.png`；K-59 |
| F4 立即焚毁入口 | not-run | 全仓仅 `src/services/matrix/messaging/MatrixBurnAfterReadService.ts:362` 服务方法，无「立即焚毁 / burnNow」UI 入口，未实现 | 源码核对 |
| F6 普通会话列表与搜索不出现 testuser2 DM | observed | `/mobile/message` 列表无独立 testuser2 DM 行；搜索框填 `testuser2` 显示「暂无会话」 | `r12-f6.json`、`r12-f6-search.json`、`shots/r12-f6-list.png`、`r12-f6-search.png`、`r12-f6-search-results.png` |
| 清缓存重登后首帧连接横幅 | observed（新问题 K-56） | 重登后首帧显示「网络已断开，请检查网络连接 / 网络已断开 / 重试」，运行态 `connectionState='DISCONNECTED'`、`syncState='SYNCING'`、`getSyncState()=null`、`rooms=30`；页面 reload 后 `CONNECTED / SYNCING` 且横幅消失 | K-56（台账 §2.26） |
| 加密设置页冷启动 / 深链加载设备列表 | observed（新问题 K-57） | 冷启动或深链直接进 `/mobile/mobileMy/encryption` 时 mount 早于 DeviceManager 就绪，`loadDevices` 抛「DeviceManager 不可用」→ toast「加载设备列表失败」、`devices=[]`、`finished=true` 无重试；先进入 `/mobile/message` 等 6s 再进该页正常加载 139 行；页面内手动 `useDeviceSessions().loadDevices()` 371ms 返回 141 条 | `shots/r12-encryption-loaded.png`；K-57 |
| 设备列表旧设备 / 验证失败提示 / 交叉签名状态 | observed（新问题 K-58） | 列表混入无 device_keys 旧设备（如 `DEVICEskLYrTjKho`），选中验证仅弹通用「发起验证失败 / 取消 / 重试」，日志 `Error: Not a known device`；页面「设备信任已降级」横幅与本机已验证文案并存，且「交叉签名状态：未设置交叉签名」（`getCrossSigningStatus()` 返回 `{}`）；服务端 `/devices` 141 台历史设备基线污染（90 台含 device_keys），批量验证状态查询存在规模风险 | K-58（台账 §2.26） |
| 未覆盖项 | not-run | K1a / K1b / K3 / K6、F1 / F2 / F5、D 组（D3 / D4 UI / D5 UI / D6-D8 / D11 / D12 / D15 / D17 / D18）、A 组（A2 / A5-A10）、B 组、C 组、G 组、H / I / J、K1n-K3n、P4 / P5、V1-V4、真机与 iOS；A13 计划明确不做 | 验收计划 §6 / §12 |

**本节结论**：按「先清除缓存、重新打包再测试」完成 Android 模拟器（非实体真机；iOS not-run）可自动化边界复测。K4 observed（120s 超时明确失败「获取验证码失败，请重试」+ 取消 / 重试，无指纹降级、无静默成功）；K2 observed（房间未验证设备 banner，不阻断收发）；K8 沿用上一轮 observed；K7 blocked（服务端 UIA 失败，登记 K-55）；E4 / F3 observed（私密房加密与私密标记同时生效、服务端仍保留 `m.room.encrypted` 密文事件与 `m.room.redaction`，删除语义文案口径不一致登记 K-59）；F4 not-run（无 UI 入口）；F6 observed（列表与搜索均不出现 testuser2 DM）。新登记 K-55 ~ K-59：K-55（P1 密钥备份 / 安全密钥创建 UIA 失败）、K-56（P1 清缓存重登后首帧假断网横幅）、K-57（P2 加密设置页冷启动 / 深链设备列表加载失败且无重试）、K-58（P2 设备列表旧设备 / 验证报错 / 交叉签名状态展示与 141 台历史设备基线污染）、K-59（P2 阅后即焚删除语义文案口径不一致）。证据路径见上表；本轮仅文档回写（未改源码 / 服务端 / SDK tarball），门禁结果（2026-12-18）：`pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check` 通过；R3：① 未新增平行 Matrix 实现，均为既有链路复测；② 未引入移动端 admin / AI 入口或代码；③ 本轮无源码变更，沿用上一轮 android / ios 前端构建与 R2 产物审计通过结论。文档回写见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §1、§2.26、§4、§6，`Task15-双账号E2EE验收-测试计划.md` 末尾补记，`Task15-移动端问题记录.md` §3.3。

---

### 9.11 剩余人工边界模拟器复测回执（2026-12-19）

环境：Android 模拟器 `emulator-5554`（AVD `Medium_Phone`，非实体真机；iOS not-run）；移动端 Vite dev server `http://127.0.0.1:5210`（`TAURI_ENV_PLATFORM=android`）与后端 `http://127.0.0.1:8008`（`server_name=matrix.test`）沿用，未改未停；`adb reverse tcp:5210` / `tcp:8008`，CDP `adb forward tcp:9222 localabstract:webview_devtools_remote_2147`。账号：U1 `@testuser1:matrix.test`（移动端 UI，设备 `DEVICEl8epuM1W1_`）、U2 `@testuser2:matrix.test`（REST 辅助，token 动态获取并经 `whoami` 校验）。测试房：G 组使用共享非加密群 `e2e-live-group` = `!ZSuwzWp0_tTAQmvQ6HKm1I0fEKIH0vDUNBIJjETdYtA`（U1/U2 均已加入，非加密，U2 侧仅 REST 观测）；G8 目标非顶部房 `R4-JoinProbe-1797509083601` = `!40IKowAWFUHFjYRuLLHiCGSzEdBllgH2Tu8Lt2z7Lso`（非加密探针房）；F1 使用加密 DM `!8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0`（显示 testuser2，Megolm，房间级焚毁初始 30000ms）。证据：`/tmp/t15-p1/out/r14-batch2.json`、`/tmp/t15-p1/out/r15-diag-g1-g8.json`、`/tmp/t15-p1/out/r15-diag-typing.json`、`/tmp/t15-p1/out/diag-g2-receipt.json`、截图 `/tmp/t15-p1/shots/r14-*`、`/tmp/t15-p1/shots/r15-g8-after.png`、脚本 `/tmp/t15-p1/r14_batch2.mjs`、`diag_g1_g8.mjs`、`diag_g1_typing.mjs`、`diag_g2_receipt.mjs`（临时产物不入库）。

| 条目 | 回执 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| G1 typing 指示 | observed（未达标） | U2 REST `PUT /rooms/{q}/typing/{U2}` 返回 200；U1 移动端房间页 7.7s 后 `members=null`、`svcUsers=[]`、`rawTyping=null`、`hasTypingText=false`、`typingNodes=[]`，页面消息正常可见但无「正在输入」文本；停止 typing 返回 200。REST 诊断：initial sync（`timeline/state limit:0`）返回 `m.typing` 与 `m.receipt`（U1 `ephemeralTypes=["m.receipt","m.typing"]`、`typingEvents` 含 U2），但 `since` 增量 sync（`timeout=5000`，6 轮共 30278ms）不返回 `m.typing` / `m.receipt` 且 next_batch 立即推进；同时 `src/mobile` 内无 typing 指示实现（仅桌面 / 通用 `TjgMessageMeta.vue`） | `r14-batch2.json`、`r15-diag-typing.json`；K-62、K-63 |
| G2 已读回执 | observed（未达标） | U2 REST 发送 `R15-G2-1797639517474`（`$isaewk9gwu3HV8e2HSDfruGupklDSDiO6IXGYC385_4`，ts 1797639517488），U1 1072ms 后消息可见；U1 SDK `found=true`、`readUpTo` 指向该事件、`receipts` 含 `[u2 m.read, u1 m.read]`；但 U2 侧 40s 轮询及手动 `markSessionRead` / 直调 `matrixReceiptService.sendReadReceiptByEventId` 后均无增量 `m.receipt`。REST 诊断：U1/U2 `POST /rooms/{q}/receipt/m.read/{eid}` 均返回 200（`{event_id,receipt_type:"m.read",room_id,ts}`），initial sync 可见 receipt，但 U1/U2 增量 poll 均 `seen:[]`。U2 为 REST 观测，未做第二客户端 UI 核对 | `r14-batch2.json`、`diag-g2-receipt.json`；K-62（归属服务端同步行为或 SDK sync 链路，未改服务端 / SDK，按 R1 不在前端绕过） |
| G3 未读计数 | observed（未达标） | 进房前 `e2e-live-group` 列表 `badge=0`、SDK `unreadNotification=0`、store `unreadCount=0`；U2 REST 连发 2 条（`$oYjAoV...`、`$BEzW27...`，tHost 1797639659576）后 2007ms 列表更新：该行 `badge="3"`、`badgeVisible=true`、`badgeColor=rgb(255, 77, 79)`、index 0；实测 SDK `unreadNotification=2`、store `unreadCount=3`。打开会话后 SDK / store 清零，但列表 `badge="0"` 仍显示红色徽标，基线 `zeroBadgeCount=21` | `r14-batch2.json`、`shots/r14-p5-secret.png`；K-60、K-61 |
| G8 非顶部会话上浮 | observed（排序达标，未读偏差） | 发前 `R4-JoinProbe-1797509083601` 在列表 index 2；U2 REST 发送 `R15-G8-1797639869783`（`$QUGA_fLnopEfvDQud1ngZXXIgQkQrX4OJ45PSdgXmMw`，tHost 1797639869928，返回 200）；505ms 后该房上浮 index 0、预览更新为 `testuser2:R15-G8-...`；badge 由 `0` 变 `2`，同期实测 SDK unread=1、store unread=2 | `r15-diag-g1-g8.json`、`shots/r15-g8-after.png`；K-61 |
| K3n 快速连续发送 5 条 | observed（通过） | U1 移动端在 `e2e-live-group` 快速发送 `R15K3-1797639677531-1..5`，5 次均 clicked+cleared，总耗时 6828ms；U1 SDK `hitCount=5` 且时间戳单调；服务端 `/messages` 顺序为 [1,2,3,4,5]、`uniqueBodies=5`、`uniqueIds=5`、`ok=true`；host 发送开始到 `origin_server_ts` 差值 409 / 1221 / 1334 / 1564 / 1335ms | `r14-batch2.json` |
| P4 双端校时 | observed | `adb` 设备时间 1797639690096ms、宿主 1797639695249ms、HTTP `Date` `Sat, 19 Dec 2026 00:21:35 GMT`（serverDateMs=1797639695500）；`deviceMinusServerMs=-5404`、`hostMinusServerMs=-251`、`deviceMinusHostMs=-5153`；模拟器系统时钟比宿主 / 服务端慢约 5.2-5.4s（模拟器环境漂移，非应用缺陷） | `r14-batch2.json` |
| P5 私密聊天隔离与密码门禁 | observed（隔离成立，门禁未观察到） | 普通会话列表 23 项不含加密 DM（RID），搜索 / 列表无 `testuser2` 名称行；`secretChat` 状态 `{unlocked:true, configured:false, secretChat:{enabled:false, hasHash:false}}`；直接 `push('/mobile/secretChat')` 后路由仍停在 `/mobile/message`，`hasPasswordInput=false`、`dialogTexts=[]`，`src/router/index.ts` 未配置 `isSecretChatConfigured()` 时 toast `home.secret_chat.no_password` 并 fallback `/mobile/message`；未观察到密码输入门禁 UI（脚本直调 `unlockSecretChatSession()` 不校验密码属内部 API，不作为产品结论） | `r14-batch2.json`、`shots/r14-p5-secret.png`；K-65 |
| F1 房间级焚毁时长同步 | observed（部分达标，U2 为 REST 观测） | 加密 DM 初始 U1/U2 vendor `GET /_matrix/vendor/v1/rooms/{qRid}/burn` 均 `burn_after_ms=30000`；U1 点击 `burn-duration-60` 后 175ms U1/U2 vendor 均变为 60000，UI 高亮 1m 观测 266ms（截图 `r14-f1-burn-60.png`）；点击 `burn-duration-30` 后 219ms U1/U2 均回到 30000、UI 高亮 30s（截图 `r14-f1-burn-30-restored.png`）；标准状态事件 `GET /rooms/{q}/state/m.room.burn_after_read` U1/U2 均 404 `M_NOT_FOUND`。U2 仅 REST 观测，未做第二客户端 UI 验证 | `r14-batch2.json`、`shots/r14-f1-burn-60.png`、`r14-f1-burn-30-restored.png`；K-64 |
| 未覆盖项 | not-run | iOS 真机 / 实体真机全部条目；K1a / K1b / K3 / K6、F2 / F3 / F4 / F5 / F6、D 组、A 组、B 组、C 组、H / I / J、K1n / K2n、V1-V4、G4-G7（真机通知 / 免打扰 / 在线状态）；A13 计划明确不做 | 验收计划 §6 / §12 |

**本节结论**：在 Android 模拟器（`emulator-5554`，非实体真机；iOS not-run）完成剩余可自动化边界复测。K3n observed 通过（5 条快速发送无丢失、顺序一致、timestamps 单调）；P4 observed（模拟器时钟慢约 5.2-5.4s，属环境漂移）；G8 observed（非顶部房 505ms 上浮 index 0、预览更新，但未读数偏差）；G1 observed 未达标（U1 无「正在输入」：移动端无 typing UI 且增量 sync 不下发 `m.typing`，登记 K-62 / K-63）；G2 observed 未达标（U1 本地 `readUpTo` / receipts 正确，但双向增量 sync 均无 `m.receipt`，登记 K-62）；G3 observed 未达标（2 条新消息列表显示 3，SDK=2 / store=3；清零后红色 `0` 徽标仍显示，登记 K-60 / K-61）；P5 observed（普通列表无加密 DM 隔离成立，但未配置密码时 `/mobile/secretChat` 被守卫静默挡回且无配置引导，登记 K-65）；F1 observed 部分达标（vendor `/burn` 时长 U1 点击后 175ms / 219ms 双端一致、UI 高亮 266ms 同步；标准 `m.room.burn_after_read` 状态事件 404，登记 K-64）。新登记 K-60 ~ K-65：K-60（P2 移动端会话列表未读 0 仍显示红色 `0` 徽标）、K-61（P1 会话列表未读数与 SDK 不一致且偏大）、K-62（P1 增量 sync 不下发 `m.typing` / `m.receipt` ephemeral）、K-63（P2 移动端聊天页无「正在输入」UI）、K-64（P2 房间级焚毁标准状态事件 `m.room.burn_after_read` 404）、K-65（P2 `/mobile/secretChat` 未配置密码时静默挡回无引导）。本轮仅文档回写（未改源码 / 服务端 / SDK tarball），门禁结果（2026-12-19）：`pnpm check:doc-coverage`、`pnpm check:doc-paths`、`pnpm check` 通过；R3：① 未新增平行 Matrix 实现，均为既有链路复测；② 未引入移动端 admin / AI 入口或代码；③ 本轮无源码变更，沿用上一轮 android / ios 前端构建与 R2 产物审计通过结论。文档回写见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §1、§2.27、§6，`Task15-双账号E2EE验收-测试计划.md` §13，`Task15-移动端问题记录.md` §3.3。

---

### 9.12 焚毁与私密聊天（F2 / F3 / F4 / E4 / F5 / F6）模拟器复测回执（2026-12-19）

环境：Android 模拟器 `emulator-5554`（AVD `Medium_Phone`，非实体真机；iOS not-run）；移动端 Vite dev server `http://127.0.0.1:5210`（`TAURI_ENV_PLATFORM=android`）与后端 `http://127.0.0.1:8008`（`server_name=matrix.test`）沿用。U1 `@testuser1:matrix.test`（移动端 UI）：旧设备 `DEVICEl8epuM1W1_` 设备密钥与服务端不一致导致 crypto fail-closed（既有 K-54 类；发送消息本地显示「重试」且无 `/send` 请求，UI 退出重登仍复用旧 deviceId），经 `adb shell pm clear com.tjg.app` 清应用数据、重启 Activity 并重新 UI 登录获得全新设备 `DEVICEYCn-VJA9Nj`，logcat 出现 `[MatrixCrypto] Crypto initialized successfully` 后恢复加密收发；该恢复过程属既有 K-54 类环境问题，不计为本轮新缺陷。U2 `@testuser2:matrix.test` 仅 REST 辅助（token 取自 `/tmp/t15-p1/out/r14-env.json`，`whoami` 200），未作为第二可加密 UI 客户端。测试房：`RID = !8fPJGlrb5khDITnOq7wNaEDugYGXujN6U1mX1ElzwO0`（显示 testuser2，Megolm 加密，房间级焚毁 `burn_after_ms=30000`、`enabled=true`、`scope=room`，已开启私密模式）。证据：`/tmp/t15-p1/out/r16-burn.json`、`/tmp/t15-p1/out/r16-logcat-worker.txt`、`/tmp/t15-p1/out/r17-f5-final.json`，截图 `/tmp/t15-p1/shots/r16-f2-waiting.png`、`r16-f2-burning.png`、`r16-f3-after-expiry.png`、`r17f-lock.png.png`、`r17f-wrong.png.png`、`r17f-wrong3.png.png`、`r17f-unlocked.png.png`、`r17f-ordinary.png.png`，脚本 `/tmp/t15-p1/r12_login.mjs`、`r16_logout.mjs`、`r16_crypto_state.mjs`、`r17_f5_final.mjs`（临时产物不入库）。

| 条目 | 回执 | 事实 | 证据 / 关联 |
| :--- | :--- | :--- | :--- |
| F2 已开启房间级焚毁倒计时 | observed（部分达标，仅 U1 端观察 + U2 REST 触发） | 发送前 U1 vendor `GET /_matrix/vendor/v1/rooms/{q}/burn` 返回 200 `{burn_after_ms:30000, enabled:true, scope:"room"}`；U1 发送 `R16-F2-焚毁验证-1797645367857`（`$xyG8uRacrUWrg0EnJQdFTtx9j5wNAPKWXNcv-MFSwt4`）后 DOM 出现 `.burn-message` 包裹与 `.burn-indicator--waiting` 文案「等待阅读」（`r16-f2-waiting.png`）；U2 REST `POST .../markBurnRead` 返回 200 `{delete_ts:1797645403702, will_delete_at:1797645403702, success:true}`、receipt 返回 200；U1 采样 09:56:14 ~ 09:56:17 保持「等待阅读」，09:56:18 转为 `.burn-message--burning` / `.burn-indicator--burning` 文案 `30s`（`burningSeen=true`，`r16-f2-burning.png`）。U2 无加密 UI 客户端（桌面端 fail-closed 属 K-54 类），「双端倒计时数值一致」未实测，仅记录 U1 端倒计时显示与 U2 REST 触发 | `r16-burn.json`、`shots/r16-f2-waiting.png`、`r16-f2-burning.png` |
| F3 房间级焚毁到期 | observed（部分达标，登记 K-66 / K-67） | 发送后约 36.5s（`elapsedMs=36548`）采样：`wrappers=[]`、`indicators=[]`、`overlays=[]`、`hasText=false`，消息整体从界面消失（`r16-f3-after-expiry.png`），未出现「已焚毁 / 此消息已在本机移除」类提示；服务端 `GET /event/$id` 12 次轮询均 `found=true`、`type=m.room.encrypted`、`algorithm=m.megolm.v1.aes-sha2`、keys `[algorithm,ciphertext,device_id,sender_key,session_id]`、`redacted=false`、`hasPlaintextInJson=false`；vendor 待处理 `events=[] / items=[] / total=0`；本地 `tjg:burn-pending-reads` 记录该 eventId / readAt，`tjg:burn-ledger:@testuser1:matrix.test` 条目 `state="pending"`、`purgeAttempts=4`、`updatedAt=1797645416649`（到期约 1 分钟后仍 pending），本地事件 `eventRawBody=""`；`r16-logcat-worker.txt` 显示 `[MatrixEventRouter] worker 在 30000ms 内仍未启动，丢弃 28 条搜索索引事件`（09:56:25）及 09:59:47 / 10:01:29 / 10:02:43 / 10:08:41 多次「丢弃 21 条」。注：`r16-burn.json` 中 `sent.hit.clearBody` / `rawKeys` 属本地事件对象字段，不作为服务端明文证据，服务端形态以 `serverBefore` / `serverAfter` 为准 | `r16-burn.json`、`r16-logcat-worker.txt`、`shots/r16-f3-after-expiry.png`；K-66、K-67、K-59 |
| F4 手动「立即焚毁」 | blocked（无 UI 入口，未实现） | 源码只读核对：`src/services/matrix/messaging/MatrixBurnAfterReadService.ts:365` 定义 `burnMessage(eventId)`，全仓未检索到「立即焚毁 / burnNow」i18n 文案或 UI 触发入口（`src/components/burn/BurnMessage.vue:172` 仅为注释提及），与 §9 F4 行一致；未观察到可触发入口，未执行触发动作与服务端事件取证 | 源码核对；§9 F4 行 |
| E4 私密聊天与加密叠加 | observed（通过，与 F2 / F3 同源取证） | 测试房 `RID` 同时具备私密模式与 Megolm 加密（服务端事件 `m.room.encrypted`、`algorithm=m.megolm.v1.aes-sha2`、无明文）；U1 页内焚毁文案观察到「等待阅读」与倒计时 `30s`，未见「服务端已删」类表述；到期轮询服务端事件仍保留密文且 `redacted=false`（删除语义文案口径问题仍见 K-59，本轮未改文案） | `r16-burn.json`、`shots/r16-f2-waiting.png`、`r16-f2-burning.png`；K-59 |
| F5 私密聊天密码门禁 | observed（通过） | 于 `/mobile/mobileMy/security-privacy` 设置密码后 `setting.secretChat = {enabled:true, passwordHash:"pbkdf2-sha256$600000$...", autoLock:false, lockTimeout:5}`；整页 reload 模拟重启后进入私密路由触发守卫弹窗「解锁私密聊天 / 密码 / 取消 / 输入密码继续」并停留 `/mobile/message`；错误密码 1 ~ 3 次均 toast「密码不正确」、输入清空、dialog 保留，第 3 次出现 `data-testid="mobile-secret-chat-failure-hint"` 提示「密码错误（已连续多次失败）。密码无法找回，请确认后重试。」+「去设置密码」（`failureHint=true`）；输入正确密码并真实点击「输入密码继续」后跳转 `/mobile/secretChat`，dialog 关闭，页面列出 `testuser2` 与 `R5-H6-子房-1797577204296`（均显示「已加密 / 暂无消息」） | `r17-f5-final.json`、`shots/r17f-lock.png.png`、`r17f-wrong.png.png`、`r17f-wrong3.png.png`、`r17f-unlocked.png.png` |
| F6 私密房不在普通列表与搜索出现 | observed（通过；K-68 经复核为误报并撤销） | 解锁后 `/mobile/secretChat` 可见私密会话 `testuser2` 与 `R5-H6-子房-1797577204296`；返回 `/mobile/message` 后 Pinia 原始 `session.sessionList` 共 28 条按设计仍含 `RID`（`rawHasRid=true`、`rawRidName="testuser2"`、`isPrivateRoom(RID)=true`），但视图派生层已过滤：实际渲染 `.mobile-session-list .session-row` 23 条名称中无 `testuser2`（`visibleHasRid=false`，首条为 `R4-JoinProbe-1797509083601`），截图 `r18b-ordinary.png.png` 印证；搜索关键词 `testuser2` 结果 0 条（`searchPrivate.count=0`），对照关键词 `e2e-live-group` 命中 1 条（`searchControl.count=1`），证明搜索可用且私密房被排除；`src/mobile/composables/useMobileSessionList.ts:117` `filteredSessionList` 已按 `!isPrivateRoom(item.roomId)` 过滤。初测 `hasTestuser2=true` 系 `document.body.innerText` 子串误命中普通群 `R4-JoinProbe-1797509083601` 的预览 `testuser2:R15-G8-1797639869783`，且 `sess.hasRid` 读取的是按设计保留私密房的原始 store；K-68 撤销，无源码改动 | 复核：`r18-verify-k68b.json`、`shots/r18b-ordinary.png.png`、`r18b-search-private.png.png`、`r18b-search-control.png.png`、`r18b-secret.png.png`；初测 `r17-f5-final.json`、`shots/r17f-ordinary.png.png` |
| 未覆盖项 | not-run | iOS / 实体真机全部条目；F2 双端倒计时一致性（无第二可加密 UI 客户端）；D 组、A 组、B 组、C 组、H / I / J、K1a / K1b / K3 / K6、K1n / K2n、V1-V4、G4-G7；A13 计划明确不做 | 验收计划 §6 / §12 |

**本节结论**：在 Android 模拟器（`emulator-5554`，非实体真机；iOS not-run）完成焚毁与私密聊天组复测。F2 observed 部分达标（U1 端「等待阅读」→ U2 REST `markBurnRead` 200 后转 burning 倒计时 `30s`；U2 非加密 UI 客户端，双端倒计时一致性未实测）；F3 observed 部分达标（到期后消息整体消失无「已焚毁 / 本机已移除」提示，登记 K-67；服务端事件仍为 `m.room.encrypted` 无明文且 `redacted=false`；本地账本 `pending` / `purgeAttempts=4`，搜索 worker 30s 握手超时丢弃索引事件，登记 K-66）；F4 blocked（仅服务方法 `burnMessage`，无 UI 入口）；E4 observed 通过（私密模式与 Megolm 叠加生效，服务端事件 `m.room.encrypted`，文案无「服务端已删」，与 K-59 口径问题并存）；F5 observed 通过（密码设置 → reload 后仍锁 → 错密码 3 次拒绝并出现失败提示 → 正确密码进入 `/mobile/secretChat`）；F6 observed 通过（复核：普通列表实际渲染 23 条名称不含 `RID`，搜索 `testuser2` 0 条而对照 `e2e-live-group` 1 条，私密房仅在解锁后的 `/mobile/secretChat` 展示；K-68 撤销，初测系原始 store 与正文子串误命中，证据 `/tmp/t15-p1/out/r18-verify-k68b.json`）。新登记 K-66 ~ K-67：K-66（P1 移动端搜索 worker 握手超时致搜索索引事件丢弃与焚毁 purge `redactSearch` 长期 pending）、K-67（P2 焚毁到期消息直接消失未展示「已焚毁 / 本机已移除」提示，burned overlay 不可达）；K-68（开启私密聊天并解锁后私密房仍出现在普通会话列表）经 2026-12-19 复核为测试误报，已撤销，无源码改动。本轮仅文档回写（未改源码 / 服务端 / SDK tarball），门禁结果见下；R3：① 未新增平行 Matrix 实现，均为既有链路复测与源码只读核对；② 未引入移动端 admin / AI 入口或代码；③ 本轮无源码变更，沿用上一轮 android / ios 前端构建与 R2 产物审计通过结论。文档回写见 `docs/testing/项目已知问题与SDK能力集成缺口清单-2026-12-16.md` §1、§2.28、§6，`Task15-双账号E2EE验收-测试计划.md` §15，`Task15-移动端问题记录.md` §3.3。
