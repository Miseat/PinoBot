/**
 * PinoBot 零外部依赖单页 WebUI 管理台（断网 / 内网均可 100% 正常渲染）。
 * 八大模块 + 3 分钟新手配置向导：
 * 1. 对话与审批  2. 授权目录与快照  3. 回收站还原  4. 插件工坊 (Builder Chat)
 * 5. 插件市场 (SHA-256)  6. 通道与记忆 (钉钉 Stream / 飞书 WS)  7. Trace 回放  8. 模型与安全设置
 */

export function renderWebUiHtml(version: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>PinoBot 管理控制台</title>
<style>
  :root {
    --bg: #f4f6fb;
    --panel: #ffffff;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --primary: #2563eb;
    --primary-hover: #1d4ed8;
    --danger: #dc2626;
    --warn: #d97706;
    --ok: #059669;
    --code-bg: #f1f5f9;
    --radius: 10px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--text); height: 100vh; display: flex; flex-direction: column;
  }
  header {
    height: 54px; background: var(--panel); border-bottom: 1px solid var(--border);
    padding: 0 20px; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
    font-size: 12px; font-weight: 600; background: #e2e8f0; color: #334155;
  }
  .badge.demo { background: #fef3c7; color: #92400e; }
  .badge.live { background: #d1fae5; color: #065f46; }
  .badge.pending { background: #fee2e2; color: #991b1b; }
  .badge.tainted { background: #ffedd5; color: #9a3412; }
  .header-right { display: flex; align-items: center; gap: 10px; }
  .token-input {
    border: 1px solid var(--border); border-radius: 6px; padding: 5px 10px; font-size: 12px; width: 170px;
  }
  .layout { display: flex; flex: 1; min-height: 0; }
  nav {
    width: 220px; background: var(--panel); border-right: 1px solid var(--border);
    padding: 14px 10px; display: flex; flex-direction: column; gap: 5px; flex-shrink: 0; overflow-y: auto;
  }
  nav button {
    border: 0; background: transparent; text-align: left; padding: 10px 12px; border-radius: 8px;
    font-size: 14px; color: #334155; cursor: pointer; display: flex; align-items: center; justify-content: space-between;
  }
  nav button:hover { background: #f1f5f9; }
  nav button.active { background: #eff6ff; color: var(--primary); font-weight: 600; }
  main { flex: 1; overflow-y: auto; padding: 20px; min-width: 0; }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 16px; margin-bottom: 16px;
  }
  .card h2 { margin: 0 0 12px 0; font-size: 16px; }
  .card h3 { margin: 14px 0 8px 0; font-size: 14px; color: #334155; }
  .muted { color: var(--muted); font-size: 13px; }
  .btn {
    border: 1px solid var(--border); background: #fff; color: var(--text); padding: 7px 14px;
    border-radius: 7px; font-size: 13px; cursor: pointer; font-weight: 500;
  }
  .btn:hover { background: #f8fafc; }
  .btn.primary { background: var(--primary); border-color: var(--primary); color: #fff; }
  .btn.primary:hover { background: var(--primary-hover); }
  .btn.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
  .btn.ok { background: var(--ok); border-color: var(--ok); color: #fff; }
  .btn.sm { padding: 4px 10px; font-size: 12px; }
  input, select, textarea {
    border: 1px solid var(--border); border-radius: 7px; padding: 8px 10px; font-size: 13px;
    font-family: inherit; color: var(--text); background: #fff;
  }
  textarea { resize: vertical; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
  .field label { font-size: 12px; font-weight: 600; color: #475569; }
  .tab { display: none; }
  .tab.active { display: block; }
  .chat-box { display: flex; flex-direction: column; height: calc(100vh - 110px); }
  .chat-messages {
    flex: 1; overflow-y: auto; padding: 14px; background: var(--panel);
    border: 1px solid var(--border); border-radius: var(--radius); margin-bottom: 12px;
    display: flex; flex-direction: column; gap: 12px;
  }
  .msg { max-width: 82%; padding: 10px 14px; border-radius: 10px; white-space: pre-wrap; word-break: break-word; line-height: 1.5; font-size: 14px; }
  .msg.user { align-self: flex-end; background: var(--primary); color: #fff; }
  .msg.bot { align-self: flex-start; background: #f1f5f9; color: var(--text); }
  .msg.sys { align-self: center; background: #fff7ed; color: #9a3412; border: 1px solid #fed7aa; font-size: 12px; }
  .ticket-card {
    align-self: flex-start; width: min(560px, 95%); border: 1px solid #fbbf24; background: #fffbeb;
    border-radius: 10px; padding: 12px 14px;
  }
  .ticket-card pre { background: #fef3c7; border-radius: 6px; padding: 8px; font-size: 12px; overflow-x: auto; margin: 8px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { font-size: 12px; color: var(--muted); font-weight: 600; background: #f8fafc; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
  .trace-split { display: grid; grid-template-columns: 320px 1fr; gap: 16px; }
  .run-item { border: 1px solid var(--border); border-radius: 8px; padding: 10px; margin-bottom: 8px; cursor: pointer; background: #fff; }
  .run-item:hover, .run-item.selected { border-color: var(--primary); background: #eff6ff; }
  .step-item { border-left: 3px solid var(--primary); padding: 8px 12px; margin-bottom: 10px; background: #f8fafc; border-radius: 0 8px 8px 0; }
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: none;
    align-items: center; justify-content: center; z-index: 999; padding: 20px;
  }
  .modal-backdrop.open { display: flex; }
  .modal { background: #fff; border-radius: 12px; max-width: 680px; width: 100%; padding: 22px; max-height: 88vh; overflow-y: auto; }
  .wizard-step { border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; background: #f8fafc; }
  .market-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }
  .market-item { border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: #fff; }
  .perm-tag { display: inline-block; padding: 2px 6px; margin: 2px 4px 2px 0; border-radius: 5px; background: #eff6ff; color: #1d4ed8; font-size: 11px; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span>PinoBot</span>
    <span class="badge">v${version}</span>
    <span id="modeBadge" class="badge demo">离线演练</span>
  </div>
  <div class="header-right">
    <button class="btn sm" onclick="openWizard()">新手 3 分钟向导</button>
    <input id="adminTokenInput" class="token-input" type="password" placeholder="管理密令（可选）" />
    <button class="btn sm" onclick="saveTokenAndRefresh()">验证连接</button>
  </div>
</header>

<div class="layout">
  <nav>
    <button class="active" data-tab="chat" onclick="switchTab('chat', this)">
      <span>对话与审批</span><span id="pendingCountBadge" class="badge pending" style="display:none">0</span>
    </button>
    <button data-tab="grants" onclick="switchTab('grants', this)">授权目录与快照</button>
    <button data-tab="trash" onclick="switchTab('trash', this)">回收站</button>
    <button data-tab="builder" onclick="switchTab('builder', this)">插件工坊</button>
    <button data-tab="market" onclick="switchTab('market', this)">插件市场</button>
    <button data-tab="channels" onclick="switchTab('channels', this)">通道与记忆</button>
    <button data-tab="trace" onclick="switchTab('trace', this)">Trace 回放</button>
    <button data-tab="settings" onclick="switchTab('settings', this)">模型与安全设置</button>
  </nav>

  <main>
    <!-- Tab 1: 对话与审批 -->
    <section id="tab-chat" class="tab active">
      <div class="chat-box">
        <div id="chatMessages" class="chat-messages"></div>
        <div class="card" style="margin:0;padding:10px 12px;">
          <div class="row" style="margin-bottom:8px;">
            <label class="muted">模拟身份：</label>
            <select id="originSelect">
              <option value="local-webui">本机控制台（local-webui）</option>
              <option value="owner-direct">钉钉主人私聊（owner-direct）</option>
              <option value="group">群聊（group · 硬禁写删）</option>
            </select>
            <button class="btn sm" onclick="quickFill('列目录')">试试列目录</button>
            <button class="btn sm" onclick="quickFill('查看回收站')">查回收站</button>
            <button class="btn sm" onclick="quickFill('掷骰子 d20')">掷骰子(需插件)</button>
            <button class="btn sm" onclick="refreshPendingTickets()">刷新审批单</button>
          </div>
          <div class="row" style="flex-wrap:nowrap;">
            <input id="chatInput" style="flex:1;" placeholder="输入消息或命令，回车发送..." onkeydown="if(event.key==='Enter')sendChat()" />
            <button class="btn primary" onclick="sendChat()">发送</button>
          </div>
        </div>
      </div>
    </section>

    <!-- Tab 2: 授权目录与快照 -->
    <section id="tab-grants" class="tab">
      <div class="card">
        <h2>添加授权工作目录</h2>
        <div class="grid-2">
          <div class="field"><label>目录别名</label><input id="grantLabel" placeholder="例如：项目工作区" /></div>
          <div class="field"><label>目录绝对路径</label><input id="grantPath" placeholder="例如：D:\\work\\demo" /></div>
        </div>
        <div class="row">
          <select id="grantAccess"><option value="read-write">读写（read-write）</option><option value="read-only">只读（read-only）</option></select>
          <label><input type="checkbox" id="grantOwnerDirect" checked /> 允许主人私聊访问</label>
          <label><input type="checkbox" id="grantGroupRead" /> 允许群聊只读</label>
          <button class="btn primary" onclick="addGrant()">添加授权</button>
        </div>
      </div>
      <div class="card">
        <h2>已授权目录</h2>
        <table><thead><tr><th>别名</th><th>真实路径</th><th>权限</th><th>操作</th></tr></thead><tbody id="grantsBody"></tbody></table>
      </div>
      <div class="card">
        <h2>写前自动快照（Undo Stack）</h2>
        <table><thead><tr><th>时间</th><th>操作</th><th>目标路径</th><th>操作</th></tr></thead><tbody id="snapshotsBody"></tbody></table>
      </div>
    </section>

    <!-- Tab 3: 回收站 -->
    <section id="tab-trash" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <h2 style="margin:0;">回收站（同分区软删 · 三策略冲突安全回滚）</h2>
          <div class="row">
            <select id="trashConflictMode">
              <option value="backup_existing">遇到同名冲突：备份新文件后还原（推荐）</option>
              <option value="rename">遇到同名冲突：重命名还原</option>
              <option value="abort">遇到同名冲突：中止还原</option>
            </select>
            <label><input type="checkbox" id="trashShowAll" onchange="loadTrash()" /> 显示已还原/清理</label>
          </div>
        </div>
        <table><thead><tr><th>状态</th><th>原路径</th><th>大小</th><th>删除时间</th><th>操作</th></tr></thead><tbody id="trashBody"></tbody></table>
      </div>
    </section>

    <!-- Tab 4: 插件工坊 -->
    <section id="tab-builder" class="tab">
      <div class="card">
        <h2>插件工坊对话窗（Builder Chat · worker_threads 隔离）</h2>
        <p class="muted" style="margin-top:0;">核心源码已锁死不可修改；工坊生成的扩展全部落在 <span class="mono">user-plugins/</span> 并自动执行静态校验 + 隔离 Worker 干跑 + 热重载。离线演练模式可直接输入“帮我写一个倒计时插件”或“帮我写一个问候插件”。</p>
        <div id="builderMessages" style="max-height:240px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:10px;background:#f8fafc;margin-bottom:10px;display:flex;flex-direction:column;gap:8px;"></div>
        <div class="row" style="flex-wrap:nowrap;">
          <input id="builderInput" style="flex:1;" placeholder="用大白话描述你想添加的 bot 插件功能..." onkeydown="if(event.key==='Enter')sendBuilderChat()" />
          <button class="btn primary" onclick="sendBuilderChat()">生成并干跑上线</button>
        </div>
      </div>
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <h2 style="margin:0;">已安装插件（隔离 Worker 管理）</h2>
          <button class="btn sm" onclick="loadPlugins()">刷新列表</button>
        </div>
        <table><thead><tr><th>插件</th><th>状态</th><th>权限</th><th>注册工具/命令</th><th>操作</th></tr></thead><tbody id="pluginsBody"></tbody></table>
      </div>
    </section>

    <!-- Tab 5: 插件市场 -->
    <section id="tab-market" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <div>
            <h2 style="margin:0;">静态索引插件市场（registry.json + SHA-256 校验）</h2>
            <p class="muted" style="margin:4px 0 0 0;">安装前强制核验权限确认与 SHA-256 摘要，并经过 Zip-Slip 拦截与 Worker 干跑验证。</p>
          </div>
          <div class="row">
            <label class="btn sm" style="cursor:pointer;">导入本地 .zip<input id="importZipFile" type="file" accept=".zip" style="display:none;" onchange="importLocalZip(this)" /></label>
            <button class="btn sm" onclick="loadMarketplace()">刷新市场</button>
          </div>
        </div>
      </div>
      <div id="marketGrid" class="market-grid"></div>
    </section>

    <!-- Tab 6: 通道与记忆 -->
    <section id="tab-channels" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <h2 style="margin:0;">免公网通道状态（钉钉 Stream / 飞书 WS）</h2>
          <button class="btn sm primary" onclick="reconnectChannels()">应用配置并重连</button>
        </div>
        <div id="channelStatusRow" class="row" style="margin-top:10px;"></div>
      </div>
      <div class="grid-2">
        <div class="card">
          <h3>钉钉 Stream 配置（首发）</h3>
          <div class="field"><label><input type="checkbox" id="dtEnabled" /> 启用钉钉长连接</label></div>
          <div class="field"><label>Client ID (AppKey)</label><input id="dtClientId" /></div>
          <div class="field"><label>Client Secret（留空保留原值）</label><input id="dtClientSecret" type="password" /></div>
          <div class="field"><label>主人 UserId / StaffId（逗号分隔）</label><input id="dtOwners" /></div>
          <div class="field"><label>互动卡片模板 ID（可选，不填走免模板卡片）</label><input id="dtCardTpl" /></div>
          <div class="field"><label><input type="checkbox" id="dtProactive" /> 开启群聊主动攒批接话</label></div>
        </div>
        <div class="card">
          <h3>飞书 WebSocket 配置（次发）</h3>
          <div class="field"><label><input type="checkbox" id="fsEnabled" /> 启用飞书长连接</label></div>
          <div class="field"><label>App ID</label><input id="fsAppId" /></div>
          <div class="field"><label>App Secret（留空保留原值）</label><input id="fsAppSecret" type="password" /></div>
          <div class="field"><label>主人 open_id（逗号分隔）</label><input id="fsOwners" /></div>
          <div class="field"><label><input type="checkbox" id="fsProactive" /> 开启群聊主动攒批接话</label></div>
        </div>
      </div>
      <div class="card">
        <button class="btn primary" onclick="saveChannelSettings()">保存通道配置（密钥自动脱敏）</button>
      </div>
      <div class="card">
        <h2>长期记忆库（SQLite 去重持久化）</h2>
        <div class="row" style="margin-bottom:10px;">
          <input id="memContent" style="flex:1;" placeholder="新增一条长期记忆，例如：主人偏好简洁中文总结" />
          <input id="memCategory" style="width:140px;" value="preference" placeholder="分类" />
          <button class="btn primary sm" onclick="addMemory()">添加记忆</button>
        </div>
        <table><thead><tr><th>作用域</th><th>分类</th><th>内容</th><th>操作</th></tr></thead><tbody id="memoriesBody"></tbody></table>
      </div>
    </section>

    <!-- Tab 7: Trace 回放 -->
    <section id="tab-trace" class="tab">
      <div class="trace-split">
        <div class="card" style="margin:0;">
          <div class="row" style="justify-content:space-between;margin-bottom:10px;">
            <h2 style="margin:0;">运行记录</h2>
            <button class="btn sm" onclick="loadRuns()">刷新</button>
          </div>
          <div id="runsList"></div>
        </div>
        <div class="card" style="margin:0;">
          <h2>步骤回放明细</h2>
          <div id="runDetail" class="muted">点击左侧任意运行记录查看完整 LLM / 工具 / 护栏 / 审批链路。</div>
        </div>
      </div>
    </section>

    <!-- Tab 8: 模型与安全设置 -->
    <section id="tab-settings" class="tab">
      <div class="card">
        <h2>大模型与安全设置</h2>
        <div class="grid-2">
          <div class="field"><label>运行模式</label><select id="cfgMode"><option value="demo">离线演练模式（demo · 零 Key）</option><option value="live">真实大模型模式（live）</option></select></div>
          <div class="field"><label>服务商</label><select id="cfgProvider"><option value="deepseek">DeepSeek</option><option value="openai">OpenAI 兼容</option><option value="gemini">Google Gemini</option></select></div>
          <div class="field"><label>API Base URL</label><input id="cfgBaseUrl" placeholder="https://api.deepseek.com/v1" /></div>
          <div class="field"><label>模型名</label><input id="cfgModel" placeholder="deepseek-chat" /></div>
          <div class="field"><label>API Key（留空保留原明文，绝不回传前端）</label><input id="cfgApiKey" type="password" /></div>
          <div class="field"><label>单会话日 Token 硬上限（0 表示不限）</label><input id="cfgDailyLimit" type="number" min="0" /></div>
        </div>
        <div class="field"><label>系统人设提示词（静态前缀固定以优化 KV Cache）</label><textarea id="cfgSystemPrompt" rows="3"></textarea></div>
        <div class="field"><label>管理控制台密令 adminToken（服务器部署必设）</label><input id="cfgAdminToken" type="password" placeholder="留空不修改" /></div>
        <button class="btn primary" onclick="saveSettings()">保存设置</button>
      </div>
    </section>
  </main>
</div>

<!-- 3 分钟新手配置向导弹窗 -->
<div id="wizardModal" class="modal-backdrop">
  <div class="modal">
    <div class="row" style="justify-content:space-between;margin-bottom:10px;">
      <h2 style="margin:0;">PinoBot 3 分钟新手配置向导</h2>
      <button class="btn sm" onclick="closeWizard()">关闭</button>
    </div>
    <div class="wizard-step">
      <strong>第 1 步：选模式 & 试跑沙箱</strong>
      <p class="muted" style="margin:6px 0 0 0;">无需 API Key，默认已在「离线演练模式」就绪。若想接入真实大模型，前往「模型与安全设置」填入 DeepSeek / OpenAI / Gemini Key 并切到 live 模式。</p>
    </div>
    <div class="wizard-step">
      <strong>第 2 步：授权一个测试文件夹</strong>
      <p class="muted" style="margin:6px 0 0 0;">前往「授权目录与快照」添加一个空测试目录。PinoBot 默认只允许读写白名单目录，并自动启用写前快照与同分区回收站回滚，绝不会误碰系统与 secrets 目录。</p>
    </div>
    <div class="wizard-step">
      <strong>第 3 步：1 分钟免费开通钉钉 Stream 机器人（免公网 / 免域名 / 免企业认证）</strong>
      <ol class="muted" style="margin:6px 0 0 0;padding-left:20px;line-height:1.7;">
        <li>使用个人手机号登录钉钉开放平台，创建一个<strong>免费个人测试团队</strong>；</li>
        <li>新建「企业内部应用」→ 添加「机器人」能力 → 消息接收模式选择 <strong>Stream 模式</strong>；</li>
        <li>将凭证页的 <strong>Client ID / Client Secret</strong> 填入本台「通道与记忆」，填上自己的 StaffId 并点「应用配置并重连」；</li>
        <li>手机钉钉给机器人发“帮我删除 demo.txt”，即可体验<strong>远程高危审批卡片与断点恢复</strong>！</li>
      </ol>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:12px;">
      <button class="btn primary" onclick="closeWizard()">我知道了，开始使用</button>
    </div>
  </div>
</div>

<script>
const TOKEN_KEY = 'pinobot_admin_token';
function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
function setToken(v) { localStorage.setItem(TOKEN_KEY, v || ''); }
async function api(path, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  const t = getToken();
  if (t) headers['Authorization'] = 'Bearer ' + t;
  const res = await fetch(path, Object.assign({}, opts, { headers }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}
function fmtTime(ms) { return ms ? new Date(ms).toLocaleString('zh-CN') : '-'; }
function openWizard() { document.getElementById('wizardModal').classList.add('open'); }
function closeWizard() { document.getElementById('wizardModal').classList.remove('open'); }

function switchTab(id, btn) {
  document.querySelectorAll('.tab').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('nav button').forEach((el) => el.classList.remove('active'));
  document.getElementById('tab-' + id).classList.add('active');
  if (btn) btn.classList.add('active');
  if (id === 'grants') { loadGrants(); loadSnapshots(); }
  if (id === 'trash') loadTrash();
  if (id === 'builder') loadPlugins();
  if (id === 'market') loadMarketplace();
  if (id === 'channels') { loadChannels(); loadMemories(); }
  if (id === 'trace') loadRuns();
  if (id === 'settings') loadSettings();
}

function appendMsg(kind, text) {
  const box = document.getElementById('chatMessages');
  const div = document.createElement('div');
  div.className = 'msg ' + kind;
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function appendTicketCard(ticket) {
  const box = document.getElementById('chatMessages');
  if (document.getElementById('tkt-' + ticket.ticketId)) return;
  const div = document.createElement('div');
  div.className = 'ticket-card';
  div.id = 'tkt-' + ticket.ticketId;
  div.innerHTML = '<div><strong>高危审批请求：' + escapeHtml(ticket.title) + '</strong> <span class="badge pending">' + escapeHtml(ticket.riskLevel) + '</span></div>'
    + '<div class="muted" style="margin-top:4px;">' + escapeHtml(ticket.summary) + '</div>'
    + (ticket.diffPreview ? '<pre>' + escapeHtml(ticket.diffPreview) + '</pre>' : '')
    + '<div class="row" style="margin-top:8px;">'
    + '<button class="btn ok sm" onclick="decideTicket(\\'' + ticket.ticketId + '\\', \\'approved\\')">批准执行</button>'
    + '<button class="btn danger sm" onclick="decideTicket(\\'' + ticket.ticketId + '\\', \\'rejected\\')">拒绝</button>'
    + '</div>';
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function quickFill(txt) {
  document.getElementById('chatInput').value = txt;
  document.getElementById('chatInput').focus();
}
async function sendChat() {
  const input = document.getElementById('chatInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  const origin = document.getElementById('originSelect').value;
  appendMsg('user', text);
  try {
    const res = await api('/api/chat', { method: 'POST', body: JSON.stringify({ text, origin }) });
    if (res.tainted) appendMsg('sys', '本轮已读取外部不可信内容，后续写入自动提级审批。');
    if (res.status === 'awaiting_approval' && Array.isArray(res.tickets)) {
      res.tickets.forEach(appendTicketCard);
      refreshPendingTickets();
    } else {
      appendMsg('bot', res.replyText || ('状态：' + res.status + (res.error ? ' · ' + res.error : '')));
    }
  } catch (e) { appendMsg('sys', '请求失败：' + e.message); }
}
async function decideTicket(ticketId, decision) {
  try {
    const res = await api('/api/tickets/' + encodeURIComponent(ticketId) + '/decide', {
      method: 'POST', body: JSON.stringify({ decision, actorId: 'owner_local' }),
    });
    const el = document.getElementById('tkt-' + ticketId);
    if (el) el.innerHTML = '<div><strong>审批已处理：' + escapeHtml(res.ticket?.status || res.status) + '</strong></div>';
    appendMsg('bot', res.replyText || ('断点恢复状态：' + res.status));
    refreshPendingTickets();
  } catch (e) { appendMsg('sys', '审批处理失败：' + e.message); }
}
async function refreshPendingTickets() {
  try {
    const res = await api('/api/tickets?status=pending');
    const b = document.getElementById('pendingCountBadge');
    const n = (res.tickets || []).length;
    b.textContent = String(n);
    b.style.display = n > 0 ? 'inline-flex' : 'none';
    (res.tickets || []).forEach(appendTicketCard);
  } catch {}
}

async function loadGrants() {
  const res = await api('/api/grants');
  const tbody = document.getElementById('grantsBody');
  tbody.innerHTML = (res.grants || []).map((g) => '<tr><td>' + escapeHtml(g.label) + '</td><td class="mono">' + escapeHtml(g.realPath) + '</td><td>' + escapeHtml(g.access) + '</td><td><button class="btn danger sm" onclick="removeGrant(\\'' + g.id + '\\')">移除</button></td></tr>').join('') || '<tr><td colspan="4" class="muted">暂无授权目录</td></tr>';
}
async function addGrant() {
  try {
    await api('/api/grants', { method: 'POST', body: JSON.stringify({ label: document.getElementById('grantLabel').value.trim(), dirPath: document.getElementById('grantPath').value.trim(), access: document.getElementById('grantAccess').value, allowInOwnerDirect: document.getElementById('grantOwnerDirect').checked, allowReadInGroup: document.getElementById('grantGroupRead').checked }) });
    document.getElementById('grantLabel').value = '';
    document.getElementById('grantPath').value = '';
    loadGrants();
  } catch (e) { alert(e.message); }
}
async function removeGrant(id) { await api('/api/grants/' + encodeURIComponent(id), { method: 'DELETE' }); loadGrants(); }
async function loadSnapshots() {
  const res = await api('/api/snapshots');
  const tbody = document.getElementById('snapshotsBody');
  tbody.innerHTML = (res.snapshots || []).map((s) => '<tr><td>' + fmtTime(s.createdAt) + '</td><td>' + escapeHtml(s.operation) + '</td><td class="mono">' + escapeHtml(s.targetPath) + '</td><td><button class="btn sm" onclick="rollbackSnap(\\'' + s.snapshotId + '\\')">撤销回滚</button></td></tr>').join('') || '<tr><td colspan="4" class="muted">暂无快照</td></tr>';
}
async function rollbackSnap(id) {
  try { const r = await api('/api/snapshots/' + encodeURIComponent(id) + '/rollback', { method: 'POST' }); alert('已还原：' + r.restoredPath); loadSnapshots(); } catch (e) { alert(e.message); }
}

async function loadTrash() {
  const showAll = document.getElementById('trashShowAll').checked;
  const res = await api('/api/trash' + (showAll ? '?includeResolved=true' : ''));
  const tbody = document.getElementById('trashBody');
  tbody.innerHTML = (res.items || []).map((t) => '<tr><td>' + escapeHtml(t.status) + '</td><td class="mono">' + escapeHtml(t.originalPath) + '</td><td>' + t.sizeBytes + 'B</td><td>' + fmtTime(t.deletedAt) + '</td><td>'
    + (t.status === 'active' ? '<button class="btn ok sm" onclick="restoreTrash(\\'' + t.trashId + '\\')">还原</button> <button class="btn danger sm" onclick="purgeTrash(\\'' + t.trashId + '\\')">彻底清理</button>' : '-') + '</td></tr>').join('') || '<tr><td colspan="5" class="muted">回收站为空</td></tr>';
}
async function restoreTrash(id) {
  try {
    const conflict = document.getElementById('trashConflictMode').value;
    const r = await api('/api/trash/' + encodeURIComponent(id) + '/restore', { method: 'POST', body: JSON.stringify({ conflict }) });
    alert('已还原至：' + r.restoredPath + (r.conflictHandled ? '\\n处理策略：' + r.conflictHandled : ''));
    loadTrash();
  } catch (e) { alert(e.message); }
}
async function purgeTrash(id) {
  if (!confirm('确认彻底清理该回收站文件（不可恢复）？')) return;
  await api('/api/trash/' + encodeURIComponent(id), { method: 'DELETE' }); loadTrash();
}

function appendBuilderMsg(kind, text) {
  const box = document.getElementById('builderMessages');
  const div = document.createElement('div');
  div.className = 'msg ' + kind;
  div.style.maxWidth = '95%';
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
async function sendBuilderChat() {
  const input = document.getElementById('builderInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  appendBuilderMsg('user', text);
  try {
    const res = await api('/api/builder/chat', { method: 'POST', body: JSON.stringify({ text }) });
    appendBuilderMsg('bot', res.replyText || ('状态：' + res.status));
    loadPlugins();
  } catch (e) { appendBuilderMsg('sys', '工坊执行失败：' + e.message); }
}
async function loadPlugins() {
  const res = await api('/api/plugins');
  const tbody = document.getElementById('pluginsBody');
  tbody.innerHTML = (res.plugins || []).map((p) => '<tr><td><strong>' + escapeHtml(p.manifest.name) + '</strong><div class="mono muted">' + escapeHtml(p.pluginId) + ' v' + escapeHtml(p.manifest.version) + '</div></td>'
    + '<td>' + (p.running ? '<span class="badge live">运行中</span>' : '<span class="badge">已停用</span>') + (p.faultCount ? ' <span class="badge pending">故障 ' + p.faultCount + '</span>' : '') + '</td>'
    + '<td>' + (p.manifest.permissions || []).map((x) => '<span class="perm-tag">' + escapeHtml(x) + '</span>').join('') + '</td>'
    + '<td class="mono">' + escapeHtml((p.tools || []).map((t) => t.name).concat((p.commands || []).map((c) => '/' + c.name)).join(', ') || '-') + '</td>'
    + '<td class="row"><button class="btn sm" onclick="togglePlugin(\\'' + p.pluginId + '\\',' + (!p.enabled) + ')">' + (p.enabled ? '停用' : '启用') + '</button>'
    + '<button class="btn sm" onclick="reloadPlugin(\\'' + p.pluginId + '\\')">热重载</button>'
    + '<button class="btn sm" onclick="exportPlugin(\\'' + p.pluginId + '\\')">导出ZIP</button></td></tr>').join('') || '<tr><td colspan="5" class="muted">暂无用户插件，可在上方工坊生成或到「插件市场」安装。</td></tr>';
}
async function togglePlugin(id, enabled) { await api('/api/plugins/' + encodeURIComponent(id) + '/toggle', { method: 'POST', body: JSON.stringify({ enabled }) }); loadPlugins(); }
async function reloadPlugin(id) { await api('/api/plugins/' + encodeURIComponent(id) + '/reload', { method: 'POST' }); loadPlugins(); }
function exportPlugin(id) { window.open('/api/plugins/' + encodeURIComponent(id) + '/export', '_blank'); }

async function loadMarketplace() {
  const res = await api('/api/marketplace/catalog');
  const grid = document.getElementById('marketGrid');
  const list = res.catalog?.plugins || [];
  grid.innerHTML = list.map((p) => '<div class="market-item">'
    + '<div class="row" style="justify-content:space-between;"><strong>' + escapeHtml(p.name) + '</strong><span class="badge">v' + escapeHtml(p.version) + '</span></div>'
    + '<p class="muted" style="margin:6px 0;">' + escapeHtml(p.description) + '</p>'
    + '<div style="margin-bottom:8px;">' + (p.permissions || []).map((x) => '<span class="perm-tag">' + escapeHtml(x) + '</span>').join('') + '</div>'
    + '<div class="mono muted" style="font-size:11px;word-break:break-all;margin-bottom:10px;">SHA-256: ' + escapeHtml(p.sha256.slice(0, 20)) + '...</div>'
    + '<button class="btn primary sm" onclick="installMarketPlugin(\\'' + p.id + '\\',' + escapeHtml(JSON.stringify(p.permissions || [])) + ')">确认权限并安装</button>'
    + '</div>').join('') || '<div class="card muted">市场索引为空</div>';
}
async function installMarketPlugin(id, perms) {
  if (!confirm('即将安装插件 ' + id + '，所需权限：\\n' + perms.join(', ') + '\\n\\n是否确认授权并校验 SHA-256 安装？')) return;
  try {
    await api('/api/marketplace/install', { method: 'POST', body: JSON.stringify({ pluginId: id, confirmedPermissions: perms }) });
    alert('安装并启用成功：' + id);
    loadPlugins();
  } catch (e) { alert('安装失败：' + e.message); }
}
async function importLocalZip(input) {
  const file = input.files?.[0];
  if (!file) return;
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 1) bin += String.fromCharCode(buf[i]);
  try {
    await api('/api/plugins/import-zip', { method: 'POST', body: JSON.stringify({ base64: btoa(bin) }) });
    alert('本地插件导入并挂载成功！');
    loadPlugins();
  } catch (e) { alert('导入失败：' + e.message); }
  input.value = '';
}

async function loadChannels() {
  const [stRes, cfgRes] = await Promise.all([api('/api/channels/status'), api('/api/config')]);
  document.getElementById('channelStatusRow').innerHTML = (stRes.channels || []).map((c) => '<span class="badge ' + (c.status === 'connected' ? 'live' : '') + '">' + escapeHtml(c.channel) + ': ' + escapeHtml(c.status) + (c.lastError ? ' (' + escapeHtml(c.lastError) + ')' : '') + '</span>').join('');
  const dt = cfgRes.config.channels.dingtalk;
  document.getElementById('dtEnabled').checked = dt.enabled;
  document.getElementById('dtClientId').value = dt.clientId;
  document.getElementById('dtClientSecret').placeholder = dt.hasClientSecret ? '已保存：' + dt.clientSecretMasked : '未配置';
  document.getElementById('dtOwners').value = (dt.ownerUserIds || []).join(', ');
  document.getElementById('dtCardTpl').value = dt.cardTemplateId;
  document.getElementById('dtProactive').checked = dt.proactiveInGroup;
  const fs = cfgRes.config.channels.feishu;
  document.getElementById('fsEnabled').checked = fs.enabled;
  document.getElementById('fsAppId').value = fs.appId;
  document.getElementById('fsAppSecret').placeholder = fs.hasAppSecret ? '已保存：' + fs.appSecretMasked : '未配置';
  document.getElementById('fsOwners').value = (fs.ownerOpenIds || []).join(', ');
  document.getElementById('fsProactive').checked = fs.proactiveInGroup;
}
async function saveChannelSettings() {
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({ channels: {
      dingtalk: {
        enabled: document.getElementById('dtEnabled').checked,
        clientId: document.getElementById('dtClientId').value.trim(),
        clientSecret: document.getElementById('dtClientSecret').value.trim(),
        ownerUserIds: document.getElementById('dtOwners').value.trim(),
        cardTemplateId: document.getElementById('dtCardTpl').value.trim(),
        proactiveInGroup: document.getElementById('dtProactive').checked,
      },
      feishu: {
        enabled: document.getElementById('fsEnabled').checked,
        appId: document.getElementById('fsAppId').value.trim(),
        appSecret: document.getElementById('fsAppSecret').value.trim(),
        ownerOpenIds: document.getElementById('fsOwners').value.trim(),
        proactiveInGroup: document.getElementById('fsProactive').checked,
      },
    } }) });
    document.getElementById('dtClientSecret').value = '';
    document.getElementById('fsAppSecret').value = '';
    alert('通道配置已保存（密钥已脱敏落盘）');
    loadChannels();
  } catch (e) { alert(e.message); }
}
async function reconnectChannels() { await api('/api/channels/reconnect', { method: 'POST' }); loadChannels(); }

async function loadMemories() {
  const res = await api('/api/memories');
  document.getElementById('memoriesBody').innerHTML = (res.memories || []).map((m) => '<tr><td class="mono">' + escapeHtml(m.scopeKind + ':' + m.scopeId) + '</td><td>' + escapeHtml(m.category) + '</td><td>' + escapeHtml(m.content) + '</td><td><button class="btn danger sm" onclick="delMemory(' + m.id + ')">删除</button></td></tr>').join('') || '<tr><td colspan="4" class="muted">暂无长期记忆</td></tr>';
}
async function addMemory() {
  const content = document.getElementById('memContent').value.trim();
  if (!content) return;
  await api('/api/memories', { method: 'POST', body: JSON.stringify({ content, category: document.getElementById('memCategory').value.trim() || 'preference' }) });
  document.getElementById('memContent').value = '';
  loadMemories();
}
async function delMemory(id) { await api('/api/memories/' + id, { method: 'DELETE' }); loadMemories(); }

async function loadRuns() {
  const res = await api('/api/runs');
  document.getElementById('runsList').innerHTML = (res.runs || []).map((r) => '<div class="run-item" onclick="loadRunDetail(\\'' + r.runId + '\\')"><div class="row" style="justify-content:space-between;"><strong class="mono">' + escapeHtml(r.runId) + '</strong><span class="badge">' + escapeHtml(r.status) + '</span></div><div class="muted">' + escapeHtml(r.origin) + ' · ' + r.round + ' 轮 · ' + fmtTime(r.startedAt) + '</div></div>').join('') || '<div class="muted">暂无运行记录</div>';
}
async function loadRunDetail(runId) {
  const res = await api('/api/runs/' + encodeURIComponent(runId));
  document.getElementById('runDetail').innerHTML = (res.steps || []).map((s) => '<div class="step-item"><div><strong>[' + escapeHtml(s.stepType) + '] R' + s.round + (s.toolName ? ' · ' + escapeHtml(s.toolName) : '') + '</strong> <span class="muted">' + s.durationMs + 'ms</span></div><div class="mono" style="margin-top:4px;white-space:pre-wrap;">' + escapeHtml(s.resultSnippet || s.error || '') + '</div></div>').join('') || '<div class="muted">无步骤</div>';
}

async function loadSettings() {
  const res = await api('/api/config');
  const llm = res.config.llm;
  document.getElementById('cfgMode').value = llm.mode;
  document.getElementById('cfgProvider').value = llm.provider;
  document.getElementById('cfgBaseUrl').value = llm.baseUrl;
  document.getElementById('cfgModel').value = llm.model;
  document.getElementById('cfgApiKey').placeholder = llm.hasApiKey ? '已保存：' + llm.apiKeyMasked : '未配置';
  document.getElementById('cfgDailyLimit').value = llm.dailyTokenLimit;
  document.getElementById('cfgSystemPrompt').value = llm.systemPrompt;
  document.getElementById('cfgAdminToken').placeholder = res.config.security.hasAdminToken ? '已设置密令（留空不改）' : '未设置';
}
async function saveSettings() {
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      llm: {
        mode: document.getElementById('cfgMode').value,
        provider: document.getElementById('cfgProvider').value,
        baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
        model: document.getElementById('cfgModel').value.trim(),
        apiKey: document.getElementById('cfgApiKey').value.trim(),
        dailyTokenLimit: Number(document.getElementById('cfgDailyLimit').value || 0),
        systemPrompt: document.getElementById('cfgSystemPrompt').value.trim(),
      },
      security: { adminToken: document.getElementById('cfgAdminToken').value.trim() },
    }) });
    document.getElementById('cfgApiKey').value = '';
    document.getElementById('cfgAdminToken').value = '';
    alert('设置已保存');
    refreshHealth();
    loadSettings();
  } catch (e) { alert(e.message); }
}
async function saveTokenAndRefresh() {
  setToken(document.getElementById('adminTokenInput').value.trim());
  await refreshHealth();
}
async function refreshHealth() {
  try {
    const h = await api('/api/health');
    const b = document.getElementById('modeBadge');
    b.className = 'badge ' + (h.mode === 'live' ? 'live' : 'demo');
    b.textContent = h.mode === 'live' ? '真实模型' : '离线演练';
    refreshPendingTickets();
  } catch (e) { appendMsg('sys', '连接失败：' + e.message); }
}

document.getElementById('adminTokenInput').value = getToken();
appendMsg('bot', '你好，我是 PinoBot v${version}。当前支持拟人社交外核、钉钉/飞书免公网长连接、安全文件沙箱与回收站冲突回滚、worker_threads 隔离插件工坊与静态市场。点击右上角「新手 3 分钟向导」快速上手！');
refreshHealth();
</script>
</body>
</html>`;
}
