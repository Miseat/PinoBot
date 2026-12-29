# PinoBot

> 一个拟人聊天与智能群管 Agent。

让机器人像真人一样融进群聊：懂多句攒批节奏、会看上下文接话、也能在 `@` 后智能判断是否继续追问；同时内置三层权限红线、文件沙箱、群管理适配与可隔离的插件宿主。

- **当前版本**：`v0.1.0`（首个可用测试版 / Pre-release）
- **运行环境**：Node.js `>= 22.5.0`（零第三方运行时依赖，内置 `node:sqlite`）
- **接入通道**：QQ（OneBot v11 / NapCat）、钉钉（Stream 免公网）、飞书（WebSocket 免公网）
- **开源协议**：MIT

---

## 一键安装（推荐）

### Windows（PowerShell）

```powershell
irm https://raw.githubusercontent.com/Miseat/PinoBot/main/install.ps1 | iex
```

### Linux / macOS

```bash
curl -fsSL https://raw.githubusercontent.com/Miseat/PinoBot/main/install.sh | bash
```

安装脚本会自动检测 Node.js 版本、从 GitHub Release 拉取预编译运行时并校验 SHA-256，不会覆盖 `~/.pinobot/` 下已有的 `data/`、`secrets/`、`user-plugins/` 数据。

---

## 快速开始

安装完成后，直接运行：

```bash
pinobot
```

打开控制台 `http://127.0.0.1:3210`（默认内置离线演练模式），按向导填入模型 API Key 与通道配置即可启用。

### 常用命令

```bash
pinobot                        # 启动服务（默认 127.0.0.1:3210）
pinobot --port 5140            # 指定端口启动
pinobot --host 0.0.0.0         # 允许局域网/反代访问（公网前请先开启访问鉴权）
pinobot --home /path/to/data   # 指定数据根目录
pinobot doctor                 # 检查 Node.js 与 SQLite 运行环境
pinobot update                 # 查看当前平台的一键更新命令
pinobot --version              # 查看当前版本
```

---

## 核心特性

1. **拟人社交外核**
   - 多句攒批等待与平滑衰减冷却、连续活跃段目标锁定、相关性智能引用（过滤纯表情包误引）。
   - 终结型 `send_message` 拆句发言，支持 OneBot `echo` 回执串行确认与发送间隔防乱序。
   - **`@` 后 LLM 智能追问跟随**：本地 0 Token 硬剪枝（`@他人`、引用他人、插话上限、纯水句）+ `2s` 短攒批 + `<pass/>` 自退订，不死跟随；群聊主动旁听同样支持 `<pass/>` 与冷却。
   - 私聊场景独立标识，避免将私聊/群临时私聊误识别为群聊；默认时区 `Asia/Shanghai`（可通过 `PINOBOT_TZ` 覆盖）。
2. **三层正交权限红线与群管适配**
   - 严格区分主人（`owner`）、管理员/群主（`admin`）、普通成员（`member`）与会话来源（`local-webui` / `direct` / `member-direct` / `group`）。
   - 服务器本地文件写删、回收站、快照回滚**严格仅限主人在 `local-webui` 或私聊执行**；群聊与非主人私聊对授权目录仅只读。
   - 群管工具（撤回、禁言、踢人、新增规则/黑名单）仅在外部群聊对 `owner` / `admin` 挂载。
   - 工具注册严格按权限过滤后再暴露给模型，避免被剥离工具的 Schema 泄漏。
3. **有界多步 Agent 内核与文件沙箱**
   - 纯 TypeScript 实现有界 ReAct / Tool-Use 循环（步数上限、超时、死循环熔断、Token 预算降级与防幻觉护栏）。
   - 授权目录白名单、路径穿越与软链接逃逸拦截、`sha256` 乐观锁、写前快照与同分区回收站回滚。
4. **隔离插件宿主与静态市场**
   - 插件运行在独立 `worker_threads`，由主进程 RPC 网关逐次校验权限，支持看门狗超时强杀与热重载。
   - 内置管理台 WebUI（配置向导、频道管理、记忆库、Trace 回放、实时日志、回收站与插件工坊）。

---

## Docker 部署

```bash
git clone https://github.com/Miseat/PinoBot.git
cd PinoBot
docker compose up -d --build
```

默认仅绑定 `127.0.0.1:3210`，挂公网反代前请在控制台开启访问鉴权（`adminToken`）。

---

## 从源码构建与测试

```bash
git clone https://github.com/Miseat/PinoBot.git
cd PinoBot
pnpm install
pnpm build        # 编译全部 7 个 workspace 包
pnpm test         # 运行全量单元测试（38/38）
pnpm eval         # 运行离线行为与红队安全评测（64 例）
pnpm pack:runtime # 生成纯 Node 自包含运行时包与 SHA256SUMS.txt
```

## 常用环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PINOBOT_HOME` | `~/.pinobot`（一键安装） | 数据根目录（存放 `data/`、`secrets/`、`user-plugins/`） |
| `PINOBOT_HOST` | `127.0.0.1` | 监听地址 |
| `PINOBOT_PORT` | `3210` | 监听端口 |
| `PINOBOT_TZ` | `Asia/Shanghai` | 对话与提示词时钟时区 |
| `PINOBOT_DATA_DIR` | `<HOME>/data` | 自定义数据库目录 |
| `PINOBOT_SECRETS_DIR` | `<HOME>/secrets` | 自定义配置与密钥目录 |
| `PINOBOT_PLUGINS_DIR` | `<HOME>/user-plugins` | 自定义插件目录 |

## 许可证

[MIT](LICENSE)
