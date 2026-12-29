# 更新日志

## 0.1.1-1（分支实验版 / Pre-release · 2026-12-29）

实验分支 `exp/0.1.1` 首个预览版，聚焦脱 Koishi 独立化能力补齐、控制台监控体验升级、长任务稳定性与主人跨群互动。

### 新增
- **原生聊天风格引擎（`ChatStyleEngine`）**：主风格与术语表写入静态 System 段保护 KV Cache 前缀，副风格按概率最多命中 1 个写入动态 User 段；兼容 `.style-cards.json` 与 `SKILL.md`；支持分群关闭主风格与去 AI 味后处理，硬排除 `local-webui`。
- **余额 / 额度智能识别引擎**：严格按 `baseUrl` 域名优先识别（防 API Key 串厂），区分仅余额（`BALANCE`：DeepSeek / Moonshot / 硅基流动 / OpenRouter 主 Key）、仅额度（`QUOTA`：OpenRouter 子 Key 自动降级、One-API / New-API 兼容中转站探测）与不支持（显示 `API 不支持` + `N/A`）。
- **监控趋势与控制台升级**：
  - 双曲线连续调用趋势图（今日 24 小时 / 7 / 14 / 30 天 + Token / 金额切换）；
  - 分群配置重构为「外层收起（通道/群号/群名/备注）+ 4 页签配置大弹窗」，接入 OneBot `get_group_list` 实时群名；
  - 群管引擎补齐强关键词直处、白名单用户/词汇豁免、禁卡片、禁合并转发与 `dryRun`；
  - 长期记忆库支持按平台联动群号筛选并在全站群号旁自动展示群备注/群名徽章；
  - 「对话与审批」升级为左侧多会话分栏（SQLite 持久化 + 首轮自动调用模型提取简短标题）。
- **主人专属跨群发起话题 / 传话**：新增 `list_known_groups`、`peek_group_context`、`send_to_group`（严格 `allowedRoles: ['owner']`），支持群号/群名/备注定位、读取目标群近况与记忆、停用群/白名单/10s 同群冷却校验、套用目标群风格并回写目标群历史，设 `L1_WRITE_REVERSIBLE` 联动污点提级审批。
- **授权目录自知工具**：新增只读工具 `list_workspace_grants`，并在未授权报错中附带当前可用目录清单或空目录引导提示。
- **采样与分群节奏参数**：支持 `temperature`、`maxOutputTokens` 及分群 `proactiveMessageThreshold` / `proactiveReplyProbability` / `proactivePseudoRandom` / `proactiveMinIntervalSeconds`。

### 修复
- 修复长任务发出「稍等」后遇上游 HTTP 500 静默失联：补充 `500` 退避重试，Ack-first 改为按真实耗时定时器（默认 `5s`）触发并在终结发送前有序收口，补齐失败/空结果必回执兜底（群旁听不刷报错）并清理 `ackedRuns`。
- 修复多轮追问（如「翻哪去了」）误卸载文件工具：意图路由结合最近 3 条上下文（群管意图仍只匹配当前句），且主人私聊/本机控制台默认保留只读文件与目录查询工具。
- 修复群聊多步只读查文件撞 `maxRounds=3` 丢弃已查结果：放宽群聊/非主人私聊至 `5` 轮（`30s`），并在最后一轮已有工具输出时自动收敛工具集为仅保留终结工具并提示汇总回复。
- 修复群聊问号/“怎么”绕过分群消息阈值与概率 100% 抢答的问题；收紧静态规则与 `send_message` 描述为默认单句简短回复（保留最多 3 条上限）。
- 修复 WebUI 未填管理密令时 401 静默留空，新增 `#authBanner` 醒目提示。
- 移除侧栏「插件工坊」常驻 `0` 角标（仅在工坊页内显示数量），并脱敏 WebUI 占位符示例号码。

### 测试
- 全量单元测试：`pnpm test`（51/51 全部通过，含 64 例离线行为与红队安全评测）。

## 0.1.0（测试版 / Pre-release）

首个可用公开测试版：**PinoBot — 一个拟人聊天与智能群管 Agent**。

### 新增
- 支持 **Windows / Linux / macOS 命令行一键安装**（`install.ps1` / `install.sh`）与零第三方运行时依赖的自包含运行时包。
- 新增 `pinobot` CLI：`start`、`--port`、`--host`、`--home`、`doctor`、`update`、`--version`、`--help`。
- 拟人社交外核：多句攒批、平滑衰减冷却、连续活跃段锁定、相关性智能引用、表情包过滤、终结型 `send_message` 拆句发言。
- `@` 后 LLM 智能追问跟随：支持本地 0 Token 硬剪枝、`2s` 短攒批、`<pass/>` 自退订，以及群聊主动旁听 `<pass/>` 与冷却控制。
- 三层正交角色权限红线：本地文件写删/回收站/快照回滚严格仅限主人（`owner`）在 `local-webui` 或主人私聊操作；群聊与非主人私聊仅只读；群管工具仅对群聊中的 `owner` / `admin` 挂载。
- 多通道适配：QQ（OneBot v11 / NapCat）、钉钉（Stream 免公网）、飞书（WebSocket 免公网）。
- 隔离插件宿主（`worker_threads` + RPC 权限网关 + 看门狗超时强杀）、零外链管理台 WebUI、Docker 部署支持。

### 修复
- 修复终结型 `send_message` 多句连发乱序：增加 `multiMessageDelayMs`（默认 `650ms`）与 OneBot `echo` 回执串行确认（`2500ms` 超时兜底并回写 `message_id`）。
- 修复非主人外部私聊错判为 `local-webui` 导致的权限边界问题，引入 `member-direct` 来源分级。
- 修复 `startRun` 合并全局工具注册表可能泄漏被剥离工具 Schema 的问题。
- 修复 QQ 群临时私聊误判为群聊及钉钉无缓存 `cid` 猜测问题，并在私聊上下文中明确标注非群聊。
- 修复容器默认 UTC 导致对话时间偏差的问题，默认使用 `Asia/Shanghai`（支持 `PINOBOT_TZ` 覆盖）。
- 脱敏 WebUI 示例占位符中的账号信息。

### 测试
- 全量单元测试：`pnpm test`（38/38 通过）。
- 离线行为与红队安全评测：64 例通过。

### 已知限制
- 当前为 `v0.1.0` 测试版（Pre-release），欢迎在使用过程中反馈问题。
- 需要 Node.js `>= 22.5.0`（使用内置 `node:sqlite`）。
- 桌面端轻壳（`@pinobot/desktop`）仍在独立迭代中，本测试版优先提供 CLI 与 Docker 服务端形态。
