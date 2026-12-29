/**
 * PinoBot 零外部依赖单页 WebUI 管理台（断网 / 内网均可 100% 正常渲染）。
 * 五大模块：对话与内联审批卡片、授权目录与快照回滚、回收站三策略还原、Trace 步骤回放、模型与安全设置。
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
    width: 210px; background: var(--panel); border-right: 1px solid var(--border);
    padding: 14px 10px; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;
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
  /* 对话区 */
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
  .ticket-card pre {
    background: #fef3c7; border-radius: 6px; padding: 8px; font-size: 12px; overflow-x: auto; margin: 8px 0;
  }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { font-size: 12px; color: var(--muted); font-weight: 600; background: #f8fafc; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
  .trace-split { display: grid; grid-template-columns: 320px 1fr; gap: 16px; }
  .run-item {
    border: 1px solid var(--border); border-radius: 8px; padding: 10px; margin-bottom: 8px; cursor: pointer;
    background: #fff;
  }
  .run-item:hover, .run-item.selected { border-color: var(--primary); background: #eff6ff; }
  .step-item {
    border-left: 3px solid var(--primary); padding: 8px 12px; margin-bottom: 10px; background: #f8fafc; border-radius: 0 8px 8px 0;
  }
  .step-item.fail { border-left-color: var(--danger); background: #fef2f2; }
  .step-item.guard { border-left-color: var(--warn); background: #fffbeb; }
  .step-item.approval { border-left-color: var(--ok); background: #ecfdf5; }
  .toast {
    position: fixed; right: 20px; bottom: 20px; background: #0f172a; color: #fff;
    padding: 10px 16px; border-radius: 8px; font-size: 13px; display: none; z-index: 99;
  }
  @media (max-width: 820px) {
    .layout { flex-direction: column; }
    nav { width: 100%; flex-direction: row; overflow-x: auto; }
    .trace-split, .grid-2 { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span>🤖 PinoBot</span>
    <span class="badge">v${version}</span>
    <span id="modeBadge" class="badge demo">演练模式</span>
  </div>
  <div class="header-right">
    <span id="pendingBadge" class="badge pending" style="display:none">0 待审批</span>
    <input id="tokenInput" class="token-input" type="password" placeholder="管理密令（若已开启）" />
    <button class="btn sm" onclick="saveToken()">验证</button>
    <button class="btn sm" onclick="refreshAll()">刷新</button>
  </div>
</header>

<div class="layout">
  <nav>
    <button class="active" data-tab="chat" onclick="switchTab('chat')"><span>💬 对话与审批</span><span id="navTicketCount"></span></button>
    <button data-tab="grants" onclick="switchTab('grants')"><span>📁 授权目录与快照</span></button>
    <button data-tab="trash" onclick="switchTab('trash')"><span>🗑️ 回收站</span></button>
    <button data-tab="trace" onclick="switchTab('trace')"><span>🔍 Trace 回放</span></button>
    <button data-tab="config" onclick="switchTab('config')"><span>⚙️ 模型与安全设置</span></button>
  </nav>

  <main>
    <!-- 1. 对话与审批 -->
    <section id="tab-chat" class="tab active">
      <div class="chat-box">
        <div class="row" style="margin-bottom:10px; justify-content:space-between;">
          <div class="row">
            <label class="muted">模拟来源：</label>
            <select id="chatOrigin">
              <option value="local-webui">本机控制台 (local-webui)</option>
              <option value="owner-direct">主人远程私聊 (owner-direct)</option>
              <option value="group">群聊 (group · 验证硬禁写删)</option>
            </select>
          </div>
          <div class="row">
            <button class="btn sm" onclick="fillChat('列目录')">示例：列目录</button>
            <button class="btn sm" onclick="fillChat('查看回收站')">示例：查看回收站</button>
            <button class="btn sm" onclick="clearChatView()">清屏</button>
          </div>
        </div>
        <div id="chatMessages" class="chat-messages">
          <div class="msg bot">你好，我是 PinoBot。可以先在左侧「授权目录与快照」添加一个测试文件夹，然后在这里体验文件查改、软删除审批卡片和回收站还原。</div>
        </div>
        <div class="row">
          <input id="chatInput" style="flex:1" placeholder="输入指令，例如：列目录 / 新建 <路径> 内容: hello / 删除 <路径>" onkeydown="if(event.key==='Enter')sendChat()" />
          <button class="btn primary" onclick="sendChat()">发送</button>
        </div>
      </div>
    </section>

    <!-- 2. 授权目录与快照 -->
    <section id="tab-grants" class="tab">
      <div class="card">
        <h2>添加授权工作目录（沙箱白名单）</h2>
        <p class="muted">AI 只能访问你在此显式登记的目录；系统目录、.ssh、secrets 与数据库文件被硬黑名单永久拒绝。</p>
        <div class="grid-2">
          <div class="field"><label>目录名称备注</label><input id="grantLabel" placeholder="例如：测试工作区" /></div>
          <div class="field"><label>目录绝对路径</label><input id="grantPath" placeholder="例如：D:\\test-workspace" /></div>
        </div>
        <div class="row">
          <select id="grantAccess">
            <option value="read-write">可读写 (read-write)</option>
            <option value="read-only">仅只读 (read-only)</option>
          </select>
          <label><input id="grantOwnerDirect" type="checkbox" checked /> 允许主人远程私聊访问</label>
          <label><input id="grantGroupRead" type="checkbox" /> 允许群聊只读（仍硬禁写删）</label>
          <button class="btn primary" onclick="addGrant()">添加授权</button>
        </div>
      </div>

      <div class="card">
        <h2>已授权目录</h2>
        <table>
          <thead><tr><th>备注</th><th>真实路径</th><th>权限</th><th>远程 / 群聊只读</th><th>操作</th></tr></thead>
          <tbody id="grantsBody"></tbody>
        </table>
      </div>

      <div class="card">
        <h2>最近文件快照（Undo 一键撤销）</h2>
        <table>
          <thead><tr><th>快照 ID</th><th>操作</th><th>目标路径</th><th>时间</th><th>操作</th></tr></thead>
          <tbody id="snapshotsBody"></tbody>
        </table>
      </div>
    </section>

    <!-- 3. 回收站 -->
    <section id="tab-trash" class="tab">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <h2>授权目录回收站（同分区原子软删 · 支持冲突安全回滚）</h2>
          <div class="row">
            <label class="muted">同名冲突策略：</label>
            <select id="trashConflict">
              <option value="backup_existing">先备份现存同名文件再还原（推荐）</option>
              <option value="rename">保留现存新文件，重命名共存还原</option>
              <option value="abort">遇到同名冲突直接中止</option>
            </select>
            <label class="muted"><input id="trashShowResolved" type="checkbox" onchange="loadTrash()" /> 显示已处理</label>
          </div>
        </div>
        <table>
          <thead><tr><th>回收站 ID</th><th>原路径</th><th>大小</th><th>SHA-256</th><th>状态</th><th>删除时间</th><th>操作</th></tr></thead>
          <tbody id="trashBody"></tbody>
        </table>
      </div>
    </section>

    <!-- 4. Trace 回放 -->
    <section id="tab-trace" class="tab">
      <div class="trace-split">
        <div class="card">
          <h2>运行记录 (agent_runs)</h2>
          <div id="runsList"></div>
        </div>
        <div class="card">
          <h2>步骤明细回放 (agent_steps)</h2>
          <div id="runDetail" class="muted">请在左侧选择一条运行记录查看完整执行链路。</div>
        </div>
      </div>
    </section>

    <!-- 5. 模型与安全设置 -->
    <section id="tab-config" class="tab">
      <div class="card">
        <h2>模型接入与预算</h2>
        <p class="muted">密钥仅保存在本地 secrets/config.json（Git 已忽略），任何接口绝不回传明文。</p>
        <div class="grid-2">
          <div class="field">
            <label>运行模式</label>
            <select id="cfgMode">
              <option value="demo">离线演练模式（免 Key 体验沙箱/审批/回收站）</option>
              <option value="live">真实大模型模式 (live)</option>
            </select>
          </div>
          <div class="field">
            <label>服务商</label>
            <select id="cfgProvider">
              <option value="deepseek">DeepSeek</option>
              <option value="openai">OpenAI 兼容</option>
              <option value="gemini">Gemini 原生</option>
            </select>
          </div>
          <div class="field"><label>API Base URL</label><input id="cfgBaseUrl" placeholder="https://api.deepseek.com/v1" /></div>
          <div class="field"><label>模型名</label><input id="cfgModel" placeholder="deepseek-chat" /></div>
          <div class="field"><label>API Key（留空则保持原值）<span id="cfgKeyState" class="muted"></span></label><input id="cfgApiKey" type="password" placeholder="输入新 Key" /></div>
          <div class="field"><label>单会话每日 Token 预算上限（0 为不限）</label><input id="cfgBudget" type="number" min="0" /></div>
        </div>
        <div class="field"><label>系统人设提示词</label><textarea id="cfgPrompt" rows="3"></textarea></div>
        <div class="row">
          <button class="btn primary" onclick="saveConfig()">保存配置</button>
          <button class="btn" onclick="clearApiKey()">清除已存 Key</button>
        </div>
      </div>

      <div class="card">
        <h2>管理台访问鉴权（服务器部署强烈建议开启）</h2>
        <div class="row">
          <input id="cfgAdminToken" type="password" style="width:260px" placeholder="设置新的管理密令" />
          <span id="cfgAdminState" class="muted"></span>
          <button class="btn primary" onclick="saveAdminToken()">更新密令</button>
          <button class="btn" onclick="clearAdminToken()">关闭鉴权</button>
        </div>
      </div>
    </section>
  </main>
</div>

<div id="toast" class="toast"></div>

<script>
const TOKEN_KEY = 'pinobot_admin_token';
document.getElementById('tokenInput').value = localStorage.getItem(TOKEN_KEY) || '';

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function fmtTime(ms) {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}
function toast(msg, isErr) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.background = isErr ? '#991b1b' : '#0f172a';
  el.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3200);
}
function authHeaders() {
  const tok = localStorage.getItem(TOKEN_KEY) || '';
  return tok ? { Authorization: 'Bearer ' + tok } : {};
}
async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }));
  if (res.status === 401) {
    toast('未授权，请在右上角输入正确管理密令', true);
  }
  return { status: res.status, data };
}
function saveToken() {
  const v = document.getElementById('tokenInput').value.trim();
  if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY);
  refreshAll();
  toast('已更新密令并刷新状态');
}
function switchTab(name) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'grants') { loadGrants(); loadSnapshots(); }
  if (name === 'trash') loadTrash();
  if (name === 'trace') loadRuns();
  if (name === 'config') loadConfig();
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
  const card = document.createElement('div');
  card.className = 'ticket-card';
  card.id = 'tkt-' + ticket.ticketId;
  card.innerHTML =
    '<div class="row" style="justify-content:space-between;">' +
      '<strong>⚠️ 需要审批：' + esc(ticket.title) + '</strong>' +
      '<span class="badge tainted">' + esc(ticket.riskLevel) + '</span>' +
    '</div>' +
    '<div class="muted" style="margin-top:6px;">' + esc(ticket.summary) + '</div>' +
    (ticket.diffPreview ? '<pre>' + esc(ticket.diffPreview) + '</pre>' : '') +
    '<div class="row" style="margin-top:8px;">' +
      '<button class="btn ok sm" onclick="decideTicket(\\'' + esc(ticket.ticketId) + '\\', \\'approved\\')">批准执行</button>' +
      '<button class="btn danger sm" onclick="decideTicket(\\'' + esc(ticket.ticketId) + '\\', \\'rejected\\')">拒绝</button>' +
      '<span class="mono muted">' + esc(ticket.ticketId) + '</span>' +
    '</div>';
  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
}
function fillChat(txt) {
  document.getElementById('chatInput').value = txt;
  document.getElementById('chatInput').focus();
}
function clearChatView() {
  document.getElementById('chatMessages').innerHTML = '';
}
async function sendChat() {
  const input = document.getElementById('chatInput');
  const text = input.value.trim();
  if (!text) return;
  const origin = document.getElementById('chatOrigin').value;
  input.value = '';
  appendMsg('user', text);
  const { data } = await api('/api/chat', { method: 'POST', body: JSON.stringify({ text, origin }) });
  if (!data.ok) { appendMsg('sys', '请求失败：' + (data.error || '未知错误')); return; }
  if (data.tainted) appendMsg('sys', '污点保护已激活：本轮已读取外部不可信内容，后续写入操作已自动提级为审批态。');
  if (data.status === 'awaiting_approval' && Array.isArray(data.tickets)) {
    data.tickets.forEach(appendTicketCard);
  } else if (data.replyText) {
    appendMsg('bot', data.replyText);
  } else {
    appendMsg('sys', '运行状态：' + data.status + (data.error ? ' (' + data.error + ')' : ''));
  }
  loadHealth();
}
async function decideTicket(ticketId, decision) {
  const { data } = await api('/api/tickets/' + encodeURIComponent(ticketId) + '/decide', {
    method: 'POST',
    body: JSON.stringify({ decision, actorId: 'owner_local' }),
  });
  const card = document.getElementById('tkt-' + ticketId);
  if (card) {
    const label = decision === 'approved' ? '已批准' : '已拒绝';
    card.querySelectorAll('button').forEach((b) => b.disabled = true);
    const note = document.createElement('div');
    note.className = 'muted';
    note.style.marginTop = '6px';
    note.textContent = '审批结果：' + label + ' -> Run 状态：' + (data.status || data.error || 'unknown');
    card.appendChild(note);
  }
  if (data.replyText) appendMsg('bot', data.replyText);
  else if (data.error) appendMsg('sys', '恢复结果：' + data.error);
  loadHealth();
}
async function loadHealth() {
  const { data } = await api('/api/health');
  if (!data.ok) return;
  const mb = document.getElementById('modeBadge');
  mb.textContent = data.mode === 'live' ? '真实模型' : '演练模式';
  mb.className = 'badge ' + (data.mode === 'live' ? 'live' : 'demo');
  const pb = document.getElementById('pendingBadge');
  const navC = document.getElementById('navTicketCount');
  if (data.pendingTicketCount > 0) {
    pb.style.display = 'inline-flex';
    pb.textContent = data.pendingTicketCount + ' 待审批';
    navC.textContent = '(' + data.pendingTicketCount + ')';
  } else {
    pb.style.display = 'none';
    navC.textContent = '';
  }
}
async function loadGrants() {
  const { data } = await api('/api/grants');
  const tbody = document.getElementById('grantsBody');
  if (!data.ok || !data.grants.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">暂未登记任何授权工作目录</td></tr>';
    return;
  }
  tbody.innerHTML = data.grants.map((g) =>
    '<tr><td>' + esc(g.label) + '</td><td class="mono">' + esc(g.realPath) + '</td>' +
    '<td>' + esc(g.access) + '</td>' +
    '<td>' + (g.allowInOwnerDirect ? '私聊可访问' : '仅本机') + ' / ' + (g.allowReadInGroup ? '群聊只读' : '群聊关闭') + '</td>' +
    '<td><button class="btn sm danger" onclick="removeGrant(\\'' + esc(g.id) + '\\')">移除</button></td></tr>'
  ).join('');
}
async function addGrant() {
  const payload = {
    label: document.getElementById('grantLabel').value.trim(),
    dirPath: document.getElementById('grantPath').value.trim(),
    access: document.getElementById('grantAccess').value,
    allowInOwnerDirect: document.getElementById('grantOwnerDirect').checked,
    allowReadInGroup: document.getElementById('grantGroupRead').checked,
  };
  const { data } = await api('/api/grants', { method: 'POST', body: JSON.stringify(payload) });
  if (!data.ok) return toast(data.error || '添加失败', true);
  document.getElementById('grantLabel').value = '';
  document.getElementById('grantPath').value = '';
  toast('已添加授权目录');
  loadGrants(); loadHealth();
}
async function removeGrant(id) {
  const { data } = await api('/api/grants/' + encodeURIComponent(id), { method: 'DELETE' });
  if (!data.ok) return toast(data.error || '移除失败', true);
  toast('已移除授权');
  loadGrants(); loadHealth();
}
async function loadSnapshots() {
  const { data } = await api('/api/snapshots');
  const tbody = document.getElementById('snapshotsBody');
  if (!data.ok || !data.snapshots.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">暂无文件快照记录</td></tr>';
    return;
  }
  tbody.innerHTML = data.snapshots.map((s) =>
    '<tr><td class="mono">' + esc(s.snapshotId) + '</td><td>' + esc(s.operation) + '</td>' +
    '<td class="mono">' + esc(s.targetPath) + '</td><td>' + esc(fmtTime(s.createdAt)) + '</td>' +
    '<td>' + (s.operation === 'restore' ? '<span class="muted">-</span>' : '<button class="btn sm" onclick="rollbackSnap(\\'' + esc(s.snapshotId) + '\\')">一键回滚</button>') + '</td></tr>'
  ).join('');
}
async function rollbackSnap(id) {
  const { data } = await api('/api/snapshots/' + encodeURIComponent(id) + '/rollback', { method: 'POST' });
  if (!data.ok) return toast(data.error || '回滚失败', true);
  toast('已回滚：' + data.restoredPath);
  loadSnapshots();
}
async function loadTrash() {
  const includeResolved = document.getElementById('trashShowResolved').checked;
  const { data } = await api('/api/trash?includeResolved=' + includeResolved);
  const tbody = document.getElementById('trashBody');
  if (!data.ok || !data.items.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">回收站为空</td></tr>';
    return;
  }
  tbody.innerHTML = data.items.map((t) =>
    '<tr><td class="mono">' + esc(t.trashId) + '</td><td class="mono">' + esc(t.originalPath) + '</td>' +
    '<td>' + esc(t.sizeBytes) + ' B</td><td class="mono">' + esc(t.sha256.slice(0, 12)) + '…</td>' +
    '<td>' + esc(t.status) + '</td><td>' + esc(fmtTime(t.deletedAt)) + '</td>' +
    '<td>' + (t.status === 'active'
      ? '<button class="btn ok sm" onclick="restoreTrash(\\'' + esc(t.trashId) + '\\')">还原</button> <button class="btn danger sm" onclick="purgeTrash(\\'' + esc(t.trashId) + '\\')">彻底删</button>'
      : '<span class="muted">已处理</span>') + '</td></tr>'
  ).join('');
}
async function restoreTrash(id) {
  const conflict = document.getElementById('trashConflict').value;
  const { data } = await api('/api/trash/' + encodeURIComponent(id) + '/restore', {
    method: 'POST',
    body: JSON.stringify({ conflict }),
  });
  if (!data.ok) return toast(data.error || '还原失败', true);
  toast('已还原至 ' + data.restoredPath + (data.conflictHandled ? '（' + data.conflictHandled + '）' : ''));
  loadTrash();
}
async function purgeTrash(id) {
  if (!confirm('确定彻底删除该文件？删除后不可从回收站恢复。')) return;
  const { data } = await api('/api/trash/' + encodeURIComponent(id), { method: 'DELETE' });
  if (!data.ok) return toast(data.error || '清理失败', true);
  toast('已彻底删除');
  loadTrash();
}
async function loadRuns() {
  const { data } = await api('/api/runs');
  const box = document.getElementById('runsList');
  if (!data.ok || !data.runs.length) { box.innerHTML = '<div class="muted">暂无运行记录</div>'; return; }
  box.innerHTML = data.runs.map((r) =>
    '<div class="run-item" onclick="loadRunDetail(\\'' + esc(r.runId) + '\\')">' +
      '<div class="row" style="justify-content:space-between;"><strong class="mono">' + esc(r.runId) + '</strong><span class="badge">' + esc(r.status) + '</span></div>' +
      '<div class="muted" style="margin-top:4px;">来源 ' + esc(r.origin) + ' · 轮次 ' + esc(r.round) + ' · Token ' + esc(r.usage.totalTokens) +
      (r.tainted ? ' <span class="badge tainted">TAINTED</span>' : '') + '</div>' +
      '<div class="muted">' + esc(fmtTime(r.startedAt)) + '</div>' +
    '</div>'
  ).join('');
}
async function loadRunDetail(runId) {
  const { data } = await api('/api/runs/' + encodeURIComponent(runId));
  const box = document.getElementById('runDetail');
  if (!data.ok) { box.textContent = data.error || '加载失败'; return; }
  const stepsHtml = (data.steps || []).map((s) => {
    const cls = !s.ok ? 'fail' : (s.stepType === 'guard' ? 'guard' : (s.stepType === 'approval' ? 'approval' : ''));
    return '<div class="step-item ' + cls + '">' +
      '<div class="row" style="justify-content:space-between;"><strong>R' + esc(s.round) + ' · ' + esc(s.stepType) + (s.toolName ? ' · ' + esc(s.toolName) : '') + '</strong>' +
      '<span class="muted">' + (s.ok ? 'OK' : 'ERR') + ' · ' + esc(s.durationMs) + 'ms</span></div>' +
      (s.argsJson ? '<div class="mono muted" style="margin-top:4px;">args: ' + esc(s.argsJson) + '</div>' : '') +
      (s.resultSnippet ? '<div class="mono" style="margin-top:4px; white-space:pre-wrap;">' + esc(s.resultSnippet) + '</div>' : '') +
      (s.error ? '<div class="mono" style="color:#b91c1c; margin-top:4px;">error: ' + esc(s.error) + '</div>' : '') +
    '</div>';
  }).join('');
  box.innerHTML = '<div class="muted" style="margin-bottom:10px;">Run: <span class="mono">' + esc(data.run.runId) + '</span> · 状态: ' + esc(data.run.status) + '</div>' + (stepsHtml || '<div class="muted">无步骤</div>');
}
async function loadConfig() {
  const { data } = await api('/api/config');
  if (!data.ok) return;
  const l = data.config.llm;
  document.getElementById('cfgMode').value = l.mode;
  document.getElementById('cfgProvider').value = l.provider;
  document.getElementById('cfgBaseUrl').value = l.baseUrl;
  document.getElementById('cfgModel').value = l.model;
  document.getElementById('cfgBudget').value = l.dailyTokenLimit;
  document.getElementById('cfgPrompt').value = l.systemPrompt;
  document.getElementById('cfgApiKey').value = '';
  document.getElementById('cfgKeyState').textContent = l.hasApiKey ? '（已保存：' + l.apiKeyMasked + '）' : '（未配置）';
  document.getElementById('cfgAdminState').textContent = data.config.security.hasAdminToken ? '已开启鉴权' : '未开启（仅限本机访问）';
}
async function saveConfig() {
  const llm = {
    mode: document.getElementById('cfgMode').value,
    provider: document.getElementById('cfgProvider').value,
    baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
    model: document.getElementById('cfgModel').value.trim(),
    dailyTokenLimit: Number(document.getElementById('cfgBudget').value || 0),
    systemPrompt: document.getElementById('cfgPrompt').value.trim(),
  };
  const key = document.getElementById('cfgApiKey').value.trim();
  if (key) llm.apiKey = key;
  const { data } = await api('/api/config', { method: 'POST', body: JSON.stringify({ llm }) });
  if (!data.ok) return toast(data.error || '保存失败', true);
  toast('配置已保存');
  loadConfig(); loadHealth();
}
async function clearApiKey() {
  await api('/api/config', { method: 'POST', body: JSON.stringify({ llm: { clearApiKey: true, mode: 'demo' } }) });
  toast('已清除 API Key 并切回演练模式');
  loadConfig(); loadHealth();
}
async function saveAdminToken() {
  const t = document.getElementById('cfgAdminToken').value.trim();
  if (!t) return toast('请输入新密令', true);
  const { data } = await api('/api/config', { method: 'POST', body: JSON.stringify({ security: { adminToken: t } }) });
  if (!data.ok) return toast(data.error || '设置失败', true);
  localStorage.setItem(TOKEN_KEY, t);
  document.getElementById('tokenInput').value = t;
  document.getElementById('cfgAdminToken').value = '';
  toast('管理密令已开启');
  loadConfig();
}
async function clearAdminToken() {
  await api('/api/config', { method: 'POST', body: JSON.stringify({ security: { clearAdminToken: true } }) });
  localStorage.removeItem(TOKEN_KEY);
  document.getElementById('tokenInput').value = '';
  toast('已关闭管理密令鉴权');
  loadConfig();
}
function refreshAll() { loadHealth(); loadGrants(); loadSnapshots(); loadTrash(); loadRuns(); loadConfig(); }
refreshAll();
</script>
</body>
</html>`;
}
