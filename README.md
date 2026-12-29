# PinoBot

> 取自 Pinocchio（木偶成真）意象：**让原本静止的程序像真人在使用聊天软件一样“活过来”**——懂群聊节奏、会看懂上下文与表情、又能受控调用多步工具帮你查改本地/服务器文件、联网搜索和定制插件的跨平台拟人化 AI Agent。

- **当前状态**：`v0.5.0` 已实现完成（tag `v0.1.0` → `v0.2.0` → `v0.3.0` → `v0.4.0` → `v0.5.0`），等待统一验收；34/34 测试通过，64/64 离线评测通过（详见 [离线评测报告](docs/离线评测报告.md)）
- **立项日期**：2026-12-29
- **接入通道**：钉钉（Stream 免公网）、飞书（WebSocket 免公网）、**QQ（OneBot v11 / NapCat 协议桥接）**
- **产品形态**：同核双形态（Win / macOS / Linux 轮椅桌面端 + Linux 无头服务端 / Docker）

---

## 五大核心亮点

1. **拟人社交外核（Humanized Social Runtime）**
   - 沉淀自 `01-qq-bot` 真实线上群聊验证的纯 TypeScript 算法：前置多句攒批与平滑衰减内置 CD、连续活跃段目标锁定（含硬 TTL 与静默失锁平滑改锁）、两层话题池、0 额外 Token 本地相关性智能引用（拦截纯表情包误引）、终结型 `send_message` 拆句发言、KV Cache 静态前缀缓存。
2. **自研有界多步行动内核与「挂起 / 恢复」状态机（Bounded Agent Runtime）**
   - 不依赖 LangChain / LangGraph 黑盒，纯 TypeScript 手写 ReAct / Tool-Use 有界循环：最大步数、总超时、重复参数死循环熔断、单日 Token 预算降级与防工具调用幻觉护栏。
   - **Interrupt & Resume 断点恢复**：遇到高危工具操作（如删/覆写服务器文件）时，完整运行现场序列化落盘进 SQLite 并释放内存，经钉钉/飞书发互动审批卡片；即使进程重启后用户点击「批准」，仍可原位唤醒继续执行。
3. **纵深防御文件沙箱与事务级快照 / 回收站回滚（FileSandbox）**
   - 授权目录白名单（`read-only` / `read-write`）+ `fs.realpath` 与分隔符边界校验（防穿越、软链接逃逸与前缀欺骗）+ 系统/密钥目录硬黑名单 + `sha256` 乐观锁。
   - 写前自动快照（Undo Stack）+ 授权根内同分区软删除回收站（`.pinobot-trash/`），支持 WebUI 与对话双入口及同名冲突安全回滚；读取外部不可信内容后自动污点提级审批。
4. **核心锁死的 `worker_threads` 插件宿主 + 对话式插件工坊 + 静态索引市场**
   - 核心只读锁死，自定义插件置于 `user-plugins/` 并跑在独立 `worker_threads`（RPC 权限网关 + 看门狗 `terminate` 强杀死循环 + 零内存泄漏热重载），绝不拖垮主程序与工坊对话窗。
   - 插件工坊对话窗支持“大白话编写/修改 → 静态校验 → 沙箱干跑 → 报错自修 → 自动快照热重载 → 一键回滚 / 导出 `.zip`”。
   - 插件市场采用 GitHub 静态 `registry.json` 索引 + SHA-256 校验，零后端运维成本。
5. **同核双形态 Monorepo 与全链路 Trace**
   - 同一套 `pnpm` Monorepo 核心运行时同时支撑 Electron 桌面安装包（面向非技术用户的图文配置向导）与 Linux Docker 无头服务端（鉴权 WebUI + 手机钉钉远程运维）。
   - 全链路 Trace 落盘并在 WebUI 可视化回放，配合离线行为评测集（Eval）量化质量。

---

## 目录规划

```text
projects/02-pinobot/
  README.md                 ← 项目总览（本文件）
  docs/
    架构设计与接口契约.md    ← 工程级架构设计与 TS 接口契约
  packages/                 ←（M1 起创建）core / tools / adapters / plugin-host / webui
  apps/                     ←（M1~M4 起创建）server / desktop
  ops/                      ←（M4 起创建）部署与运维脚本
  secrets/                  ← 本地明文密钥（禁止提交 Git）
  _tmp/                     ← 临时文件，任务结束清空
```

## 本地一键启动与验证（M1~M4）

```sh
cd projects/02-pinobot
pnpm install
pnpm build   # 编译全部 7 个 workspace 包（core/tools/adapters/plugin-host/webui/server/desktop）
pnpm test    # 运行全量单元与端到端集成测试（34/34，零 Token）
pnpm eval    # 运行 64 用例离线行为与红队安全评测并生成 docs/离线评测报告.md
pnpm backup  # SQLite 在线热备份（VACUUM INTO）与 user-plugins ZIP 归档
pnpm start   # 默认监听 http://127.0.0.1:3210（内置离线演练模式，支持 3 分钟新手向导）
```

### 双形态部署

- **Linux 无头服务端（Docker）**：`docker compose up -d --build`（默认绑定 `127.0.0.1:3210`，挂公网反代前请务必配置 `adminToken`）
- **Electron 桌面端（Win/macOS/Linux）**：在 `apps/desktop` 安装 `electron` 后可执行 `npx electron dist/main.js` 或使用 `electron-builder` 打包 `.exe` / `.dmg` / `.AppImage`

## 文档入口

- [架构设计与接口契约（v0.5.0）](docs/架构设计与接口契约.md)
- [离线评测报告（64/64 通过）](docs/离线评测报告.md)
- [技术栈与选型说明](docs/技术栈与选型说明.md)（全栈技术清单与选型 Trade-off）
- [工程难点与面试复盘指南](docs/工程难点与面试复盘指南.md)（竞品对比、8 大隐藏工程问题与解法、已回填实测数据的简历 STAR 模板）
