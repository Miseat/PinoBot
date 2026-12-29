# 更新日志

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
