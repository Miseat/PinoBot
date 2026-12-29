/**
 * PinoBot WebUI 前端交互脚本（纯原生 ES，零构建/零 CDN 依赖）。
 */

export function buildClientScript(version: string): string {
  return `
const TOKEN_KEY = 'pinobot_admin_token';
let logTimer = null;
let logPaused = false;
let currentOverrides = [];
let groupCatalogList = [];
let availableStyleNames = [];
let currentSessionId = '';
let chatSessions = [];
let editingGroupIdx = -1;
let lastMonitorSummary = null;

function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
function setToken(v) { localStorage.setItem(TOKEN_KEY, v || ''); }
function showAuthBanner(msg) {
  const b = document.getElementById('authBanner');
  if (b) b.style.display = 'flex';
  const t = document.getElementById('authBannerText');
  if (t && msg) t.textContent = msg;
  const inp = document.getElementById('adminTokenInput');
  if (inp) inp.classList.add('needs-auth');
}
function hideAuthBanner() {
  const b = document.getElementById('authBanner');
  if (b) b.style.display = 'none';
  const inp = document.getElementById('adminTokenInput');
  if (inp) inp.classList.remove('needs-auth');
}
function focusTokenInput() {
  const inp = document.getElementById('adminTokenInput');
  if (inp) { inp.focus(); inp.select(); }
}
async function api(path, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  const t = getToken();
  if (t) headers['Authorization'] = 'Bearer ' + t;
  const res = await fetch(path, Object.assign({}, opts, { headers }));
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showAuthBanner('当前控制台已启用管理密令（adminToken），未验证前无法读取配置。请在右上角输入密令并点击「验证连接」。');
    throw new Error(data.error || '未授权：请先输入管理密令');
  }
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}
function fmtTime(ms) { return ms ? new Date(ms).toLocaleString('zh-CN') : '-'; }
function fmtShortTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function fmtPct(v) { return ((Number(v) || 0) * 100).toFixed(1) + '%'; }
function fmtCny(v) { return '¥' + (Number(v) || 0).toFixed(4); }
function fmtTokensShort(n) {
  const v = Number(n) || 0;
  if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(v);
}
function openWizard() { document.getElementById('wizardModal').classList.add('open'); }
function closeWizard() { document.getElementById('wizardModal').classList.remove('open'); }

function triVal(v) { return v === true ? 'true' : (v === false ? 'false' : 'inherit'); }
function parseTri(id) {
  const v = document.getElementById(id).value;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return undefined;
}
function parseOptInt(id) {
  const s = document.getElementById(id).value.trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}
function parseOptNum(id) {
  const s = document.getElementById(id).value.trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}
function normalizePureGroupId(raw) { return String(raw || '').replace(/^(?:group|private):/, '').trim(); }

function findGroupMeta(channel, convOrGroupId) {
  const pure = normalizePureGroupId(convOrGroupId);
  if (!pure) return null;
  let meta = groupCatalogList.find((g) => g.channel === channel && g.groupId === pure);
  if (!meta) meta = groupCatalogList.find((g) => g.groupId === pure);
  if (!meta) {
    const ov = currentOverrides.find((o) => (!channel || o.channel === channel) && normalizePureGroupId(o.conversationId) === pure);
    if (ov) meta = { channel: ov.channel, groupId: pure, groupName: ov.groupName || '', label: ov.label || '' };
  }
  return meta || null;
}
function getGroupRemark(channel, convOrGroupId) {
  const m = findGroupMeta(channel, convOrGroupId);
  if (!m) return '';
  return String(m.label || m.groupName || '').trim();
}
function formatGroupHtml(channel, convOrGroupId) {
  const raw = String(convOrGroupId || '');
  const isGroupLike = raw.startsWith('group:') || /^\\d{5,}$/.test(raw);
  const remark = isGroupLike ? getGroupRemark(channel, raw) : '';
  return '<span class="mono">' + escapeHtml(raw) + '</span>'
    + (remark ? '<span class="grp-remark-tag">' + escapeHtml(remark) + '</span>' : '');
}
function updatePluginCountBadges(n) {
  const count = Math.max(0, Number(n) || 0);
  const b = document.getElementById('builderPluginCount');
  if (b) b.textContent = count + ' 个插件';
}
async function refreshGroupCatalog(forceAlert) {
  try {
    const res = await api('/api/groups/catalog');
    groupCatalogList = Array.isArray(res.groups) ? res.groups : [];
    syncMemGroupFilterOptions();
    syncMemGroupDatalist();
    if (document.getElementById('tab-persona')?.classList.contains('active')) {
      renderGroupOverrides();
    }
    if (forceAlert) alert('已同步群目录，共发现 ' + groupCatalogList.length + ' 个群');
  } catch (e) {
    if (forceAlert) alert('同步群名失败：' + e.message);
  }
}

function switchTabById(id) {
  const btn = document.querySelector('nav button[data-tab="' + id + '"]');
  switchTab(id, btn);
}
function switchTab(id, btn) {
  document.querySelectorAll('.tab').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('nav button').forEach((el) => el.classList.remove('active'));
  const target = document.getElementById('tab-' + id);
  if (target) target.classList.add('active');
  if (btn) {
    btn.classList.add('active');
    const crumb = document.getElementById('crumbTitle');
    if (crumb && btn.dataset && btn.dataset.title) crumb.textContent = btn.dataset.title;
  }

  if (logTimer && id !== 'logs') { clearInterval(logTimer); logTimer = null; }
  if (id === 'overview') loadOverview();
  if (id === 'chat') { loadChatSessions(); refreshPendingTickets(); }
  if (id === 'channels') loadChannels();
  if (id === 'persona') loadPersonaAndGroups();
  if (id === 'memory') { refreshGroupCatalog(false).then(() => loadMemories()); }
  if (id === 'sandbox') { loadGrants(); loadSnapshots(); loadTrash(); }
  if (id === 'builder') loadPlugins();
  if (id === 'market') loadMarketplace();
  if (id === 'monitor') { refreshGroupCatalog(false); loadMonitor(); }
  if (id === 'trace') loadRuns();
  if (id === 'logs') { loadLogs(); startLogPolling(); }
  if (id === 'settings') loadSettings();
}
function switchSubTab(id, btn) {
  const sec = btn.closest('section');
  sec.querySelectorAll('.subtab').forEach((el) => el.classList.remove('active'));
  sec.querySelectorAll('.subtabs button').forEach((el) => el.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  btn.classList.add('active');
  if (id === 'sb-grants') loadGrants();
  if (id === 'sb-snapshots') loadSnapshots();
  if (id === 'sb-trash') loadTrash();
}

function renderChannelPills(channels) {
  return (channels || []).map((c) => {
    const dotCls = c.status === 'connected' ? 'on' : (c.status === 'error' ? 'err' : '');
    const label = c.channel === 'qq-onebot' ? 'QQ OneBot' : (c.channel === 'dingtalk' ? '钉钉 Stream' : '飞书 WS');
    return '<span class="ch-pill"><span class="dot ' + dotCls + '"></span><strong>' + escapeHtml(label) + '</strong><span class="muted">' + escapeHtml(c.status) + '</span>' + (c.lastError ? '<span class="badge pending">' + escapeHtml(c.lastError.slice(0, 36)) + '</span>' : '') + '</span>';
  }).join('');
}

function renderDualTrendSvg(svgId, points, labelKey, secMetric, secLabelElId) {
  const svg = document.getElementById(svgId);
  if (!svg) return;
  const rows = Array.isArray(points) ? points : [];
  const secLbl = document.getElementById(secLabelElId);
  if (secLbl) secLbl.textContent = secMetric === 'cost' ? '预估金额 (CNY)' : 'Token 消耗';
  if (rows.length === 0) {
    svg.innerHTML = '<text x="380" y="110" text-anchor="middle" fill="#9a8b7a" font-size="13">暂无调用记录</text>';
    return;
  }
  const w = 760, h = 220, padL = 44, padR = 54, padT = 18, padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxRuns = Math.max(1, ...rows.map((r) => Number(r.totalRuns) || 0));
  const secVals = rows.map((r) => secMetric === 'cost'
    ? (Number(r.estimatedCostCny) || 0)
    : ((Number(r.tokensIn) || 0) + (Number(r.tokensOut) || 0)));
  const maxSec = Math.max(secMetric === 'cost' ? 0.0001 : 1, ...secVals);
  const stepX = rows.length > 1 ? plotW / (rows.length - 1) : 0;

  const pts = rows.map((r, i) => {
    const x = rows.length > 1 ? padL + i * stepX : padL + plotW / 2;
    const yRun = h - padB - ((Number(r.totalRuns) || 0) / maxRuns) * plotH;
    const ySec = h - padB - (secVals[i] / maxSec) * plotH;
    const rawLabel = String(r[labelKey] || '');
    const shortLabel = labelKey === 'date' ? rawLabel.slice(5) : rawLabel.slice(0, 2);
    return { x, yRun, ySec, rawLabel, shortLabel, runs: Number(r.totalRuns) || 0, sec: secVals[i] };
  });

  const lineRun = pts.map((p) => p.x.toFixed(1) + ',' + p.yRun.toFixed(1)).join(' ');
  const lineSec = pts.map((p) => p.x.toFixed(1) + ',' + p.ySec.toFixed(1)).join(' ');
  const baseY = (h - padB).toFixed(1);
  const area = 'M' + pts[0].x.toFixed(1) + ',' + pts[0].yRun.toFixed(1) + ' '
    + pts.slice(1).map((p) => 'L' + p.x.toFixed(1) + ',' + p.yRun.toFixed(1)).join(' ')
    + ' L' + pts[pts.length - 1].x.toFixed(1) + ',' + baseY + ' L' + pts[0].x.toFixed(1) + ',' + baseY + ' Z';
  const defs = '<defs><linearGradient id="area_' + svgId + '" x1="0" y1="0" x2="0" y2="1">'
    + '<stop offset="0%" stop-color="#d98236" stop-opacity="0.22"/><stop offset="100%" stop-color="#d98236" stop-opacity="0.01"/>'
    + '</linearGradient></defs>';
  const grid = [0, 0.5, 1].map((t) => {
    const y = h - padB - t * plotH;
    const lv = Math.round(maxRuns * t);
    const rv = secMetric === 'cost' ? ('¥' + (maxSec * t).toFixed(3)) : fmtTokensShort(Math.round(maxSec * t));
    return '<line x1="' + padL + '" y1="' + y + '" x2="' + (w - padR) + '" y2="' + y + '" stroke="#e8e0d5" stroke-dasharray="4 4"/>'
      + '<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#827262" font-size="10.5">' + lv + '</text>'
      + '<text x="' + (w - padR + 8) + '" y="' + (y + 4) + '" text-anchor="start" fill="#1e876d" font-size="10">' + escapeHtml(rv) + '</text>';
  }).join('');

  const labelStep = Math.max(1, Math.ceil(pts.length / 12));
  const dots = pts.map((p, i) => {
    const secText = secMetric === 'cost' ? fmtCny(p.sec) : (fmtTokensShort(p.sec) + ' tok');
    const tip = p.rawLabel + ' · 调用 ' + p.runs + ' 次 · ' + secText;
    const showLbl = i === 0 || i === pts.length - 1 || i % labelStep === 0;
    return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.yRun.toFixed(1) + '" r="3.4" fill="#c26a27" stroke="#fffdf9" stroke-width="1.5"><title>' + escapeHtml(tip) + '</title></circle>'
      + '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.ySec.toFixed(1) + '" r="2.6" fill="#1e876d"><title>' + escapeHtml(tip) + '</title></circle>'
      + (showLbl ? '<text x="' + p.x.toFixed(1) + '" y="' + (h - 10) + '" text-anchor="middle" fill="#827262" font-size="10">' + escapeHtml(p.shortLabel) + '</text>' : '');
  }).join('');

  svg.innerHTML = defs + grid
    + '<path d="' + area + '" fill="url(#area_' + svgId + ')"/>'
    + '<polyline fill="none" stroke="#c26a27" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round" points="' + lineRun + '"/>'
    + '<polyline fill="none" stroke="#1e876d" stroke-width="1.9" stroke-dasharray="5 3" stroke-linejoin="round" stroke-linecap="round" points="' + lineSec + '"/>'
    + dots;
}

async function loadOverviewTrend() {
  try {
    const rangeVal = document.getElementById('ovTrendRange')?.value || '7';
    const secMetric = document.getElementById('ovTrendMetric')?.value || 'tokens';
    const days = rangeVal === 'today' ? 1 : Number(rangeVal || 7);
    const res = await api('/api/monitor/summary?days=' + days);
    const s = res.summary || {};
    if (rangeVal === 'today') {
      renderDualTrendSvg('ovTrendSvg', s.hourly || [], 'hour', secMetric, 'ovTrendSecLabel');
    } else {
      renderDualTrendSvg('ovTrendSvg', s.daily || [], 'date', secMetric, 'ovTrendSecLabel');
    }
  } catch {}
}

async function loadOverview() {
  try {
    const [todayRes, balRes] = await Promise.all([
      api('/api/monitor/summary?days=1'),
      api('/api/monitor/balance').catch(() => null),
      refreshGroupCatalog(false),
    ]);
    const s = todayRes.summary || {};
    document.getElementById('ovTodayCalls').textContent = String(s.totalRuns || 0);
    document.getElementById('ovTodaySub').textContent = '成功 ' + (s.completedRuns || 0) + ' · 失败 ' + (s.failedRuns || 0) + ' · 待审批 ' + (todayRes.pendingTicketCount || 0);
    document.getElementById('ovSuccessRate').textContent = fmtPct(s.successRate ?? 1);
    document.getElementById('ovFailSub').textContent = '失败率 ' + fmtPct(s.failRate || 0);
    document.getElementById('ovCacheRate').textContent = fmtPct(s.cacheHitRate || 0);
    document.getElementById('ovCacheSub').textContent = '命中 ' + (s.cacheTokens || 0) + ' / 输入 ' + (s.tokensIn || 0);
    updatePluginCountBadges(todayRes.pluginCount || 0);

    const bal = balRes && balRes.balance ? balRes.balance : null;
    const balLbl = document.getElementById('ovBalanceLabel');
    const balTag = document.getElementById('ovBalanceTag');
    const balVal = document.getElementById('ovBalanceValue');
    const balSub = document.getElementById('ovBalanceSub');
    const baseSub = '今日消耗 ' + fmtCny(s.estimatedCostCny || 0) + ' · 平均耗时 ' + (s.avgLatencyMs || 0) + 'ms';
    if (bal && bal.supported && bal.kind === 'balance') {
      if (balTag) balTag.textContent = 'BALANCE';
      balLbl.textContent = (bal.providerLabel || bal.provider || 'API') + ' 余额';
      if (bal.ok && Array.isArray(bal.balances) && bal.balances.length > 0) {
        const b0 = bal.balances.find((x) => x.currency === 'CNY') || bal.balances[0];
        const sym = b0.currency === 'USD' ? '$' : '¥';
        balVal.textContent = sym + Number(b0.total || 0).toFixed(2);
        balSub.textContent = baseSub;
      } else {
        balVal.textContent = '查询失败';
        balSub.textContent = (bal.error || '查询异常') + ' · ' + baseSub;
      }
    } else if (bal && bal.supported && bal.kind === 'quota') {
      if (balTag) balTag.textContent = 'QUOTA';
      balLbl.textContent = (bal.providerLabel || bal.provider || 'API') + ' 额度';
      if (bal.ok && bal.quota) {
        const q = bal.quota;
        const sym = q.currency === 'CNY' ? '¥' : '$';
        if (q.unlimited) {
          balVal.textContent = '无限额度';
          balSub.textContent = (q.used ? ('已用 ' + sym + Number(q.used).toFixed(2) + ' · ') : '') + baseSub;
        } else {
          balVal.textContent = sym + Number(q.remaining ?? 0).toFixed(2);
          balSub.textContent = '总额 ' + sym + Number(q.total ?? 0).toFixed(2) + ' · ' + baseSub;
        }
      } else {
        balVal.textContent = '查询失败';
        balSub.textContent = (bal.error || '查询异常') + ' · ' + baseSub;
      }
    } else {
      if (balTag) balTag.textContent = 'N/A';
      balLbl.textContent = (bal && bal.providerLabel ? (bal.providerLabel + ' 余额/额度') : '余额 / 额度');
      balVal.textContent = 'API 不支持';
      balSub.textContent = baseSub;
    }

    document.getElementById('ovChannelsRow').innerHTML = renderChannelPills(todayRes.channels);
    await loadOverviewTrend();

    const recent = s.recentRuns || [];
    document.getElementById('ovRecentBody').innerHTML = recent.slice(0, 12).map((r) =>
      '<tr><td>' + fmtTime(r.startedAt) + '</td><td><span class="badge">' + escapeHtml(r.channel) + '</span></td>'
      + '<td>' + formatGroupHtml(r.channel, r.conversationId) + '</td>'
      + '<td class="mono">' + r.tokensIn + '/' + r.tokensOut + '/' + r.cacheTokens + '</td>'
      + '<td>' + r.durationMs + 'ms</td>'
      + '<td><span class="badge ' + (r.status === 'completed' ? 'live' : (r.status === 'awaiting_approval' ? 'pending' : '')) + '">' + escapeHtml(r.status) + '</span></td></tr>'
    ).join('') || '<tr><td colspan="6" class="muted">暂无调用记录</td></tr>';
  } catch (e) {
    document.getElementById('ovRecentBody').innerHTML = '<tr><td colspan="6" class="muted">加载失败：' + escapeHtml(e.message) + '</td></tr>';
  }
}

// ==================== 对话与审批（多会话分栏） ====================
function renderChatSessions() {
  const box = document.getElementById('chatSessionList');
  if (!box) return;
  box.innerHTML = (chatSessions || []).map((s) =>
    '<div class="chat-sess-item ' + (s.sessionId === currentSessionId ? 'active' : '') + '" onclick="selectChatSession(\\'' + escapeHtml(s.sessionId) + '\\')">'
    + '<div class="chat-sess-top">'
    + '<span class="chat-sess-title" title="' + escapeHtml(s.title) + '">' + escapeHtml(s.title) + '</span>'
    + '<span class="chat-sess-ops">'
    + '<button title="重命名" onclick="event.stopPropagation();renameChatSession(\\'' + escapeHtml(s.sessionId) + '\\')">改名</button>'
    + '<button title="删除" onclick="event.stopPropagation();deleteChatSession(\\'' + escapeHtml(s.sessionId) + '\\')">删</button>'
    + '</span></div>'
    + '<div class="chat-sess-meta">' + escapeHtml(fmtShortTime(s.updatedAt)) + '</div>'
    + '</div>'
  ).join('') || '<div class="muted" style="padding:8px;font-size:12px;">暂无会话，点击上方新建</div>';
}
async function loadChatSessions() {
  try {
    const res = await api('/api/chat/sessions');
    chatSessions = Array.isArray(res.sessions) ? res.sessions : [];
    if (chatSessions.length === 0) {
      await createNewChatSession();
      return;
    }
    if (!currentSessionId || !chatSessions.some((s) => s.sessionId === currentSessionId)) {
      await selectChatSession(chatSessions[0].sessionId);
    } else {
      renderChatSessions();
    }
  } catch {}
}
async function createNewChatSession() {
  try {
    const parts = (document.getElementById('originSelect')?.value || 'local-webui|local-webui').split('|');
    const res = await api('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ title: '新对话', origin: parts[0], channel: parts[1] || 'local-webui' }),
    });
    if (res.session) {
      chatSessions.unshift(res.session);
      currentSessionId = res.session.sessionId;
      renderChatSessions();
      const box = document.getElementById('chatMessages');
      if (box) box.innerHTML = '';
      appendMsg('bot', '你好，我是 PinoBot v${version}。这是一个新对话，首轮发送后我会自动为本会话提取简短标题。');
    }
  } catch (e) { appendMsg('sys', '新建对话失败：' + e.message); }
}
async function selectChatSession(sessionId) {
  currentSessionId = sessionId;
  renderChatSessions();
  try {
    const res = await api('/api/chat/sessions/' + encodeURIComponent(sessionId) + '/messages');
    const box = document.getElementById('chatMessages');
    if (box) box.innerHTML = '';
    const msgs = Array.isArray(res.messages) ? res.messages : [];
    if (msgs.length === 0) {
      appendMsg('bot', '你好，我是 PinoBot v${version}。请输入内容开始对话。');
    } else {
      msgs.forEach((m) => appendMsg(m.role === 'user' ? 'user' : (m.role === 'system' ? 'sys' : 'bot'), m.text));
    }
  } catch (e) { appendMsg('sys', '加载会话失败：' + e.message); }
}
async function renameChatSession(sessionId) {
  const cur = chatSessions.find((s) => s.sessionId === sessionId);
  const next = prompt('请输入新的对话标题：', cur ? cur.title : '');
  if (!next || !next.trim()) return;
  try {
    const res = await api('/api/chat/sessions/' + encodeURIComponent(sessionId), {
      method: 'PATCH',
      body: JSON.stringify({ title: next.trim() }),
    });
    if (res.session) {
      const idx = chatSessions.findIndex((s) => s.sessionId === sessionId);
      if (idx >= 0) chatSessions[idx] = res.session;
      renderChatSessions();
    }
  } catch (e) { alert('重命名失败：' + e.message); }
}
async function deleteChatSession(sessionId) {
  if (!confirm('确认删除该历史对话？')) return;
  try {
    await api('/api/chat/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
    chatSessions = chatSessions.filter((s) => s.sessionId !== sessionId);
    if (currentSessionId === sessionId) {
      currentSessionId = '';
      await loadChatSessions();
    } else {
      renderChatSessions();
    }
  } catch (e) { alert('删除失败：' + e.message); }
}

function appendMsg(kind, text) {
  const box = document.getElementById('chatMessages');
  if (!box) return;
  const div = document.createElement('div');
  div.className = 'msg ' + kind;
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function appendTicketCard(ticket) {
  const box = document.getElementById('chatMessages');
  if (!box || document.getElementById('tkt-' + ticket.ticketId)) return;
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
  if (!currentSessionId) await createNewChatSession();
  input.value = '';
  const parts = document.getElementById('originSelect').value.split('|');
  const origin = parts[0];
  const channel = parts[1] || 'local-webui';
  appendMsg('user', text);
  try {
    const res = await api('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ text, origin, channel, sessionId: currentSessionId }),
    });
    if (res.tainted) appendMsg('sys', '本轮已读取外部不可信内容，后续写入自动提级审批。');
    if (res.status === 'awaiting_approval' && Array.isArray(res.tickets)) {
      res.tickets.forEach(appendTicketCard);
      refreshPendingTickets();
    } else {
      appendMsg('bot', res.replyText || ('状态：' + res.status + (res.error ? ' · ' + res.error : '')));
    }
    if (res.sessionTitle) {
      const idx = chatSessions.findIndex((s) => s.sessionId === currentSessionId);
      if (idx >= 0) {
        chatSessions[idx].title = res.sessionTitle;
        chatSessions[idx].updatedAt = Date.now();
        const item = chatSessions.splice(idx, 1)[0];
        chatSessions.unshift(item);
        renderChatSessions();
      }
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

// ==================== 通道接入 ====================
async function loadChannels() {
  try {
    const [stRes, cfgRes] = await Promise.all([api('/api/channels/status'), api('/api/config')]);
    document.getElementById('channelStatusRow').innerHTML = renderChannelPills(stRes.channels);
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

    const qq = cfgRes.config.channels.qqOneBot;
    document.getElementById('qqEnabled').checked = qq.enabled;
    document.getElementById('qqWsUrl').value = qq.wsUrl || 'ws://127.0.0.1:3001';
    document.getElementById('qqAccessToken').placeholder = qq.hasAccessToken ? '已保存：' + qq.accessTokenMasked : '未配置';
    document.getElementById('qqSelfId').value = qq.selfId || '';
    document.getElementById('qqOwners').value = (qq.ownerUserIds || []).join(', ');
    document.getElementById('qqGroupWhitelist').value = (qq.groupWhitelist || []).join(', ');
    document.getElementById('qqProactive').checked = qq.proactiveInGroup;
  } catch (e) {
    document.getElementById('channelStatusRow').innerHTML = '<span class="badge pending">加载失败：' + escapeHtml(e.message) + '</span>';
  }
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
      qqOneBot: {
        enabled: document.getElementById('qqEnabled').checked,
        wsUrl: document.getElementById('qqWsUrl').value.trim(),
        accessToken: document.getElementById('qqAccessToken').value.trim(),
        selfId: document.getElementById('qqSelfId').value.trim(),
        ownerUserIds: document.getElementById('qqOwners').value.trim(),
        groupWhitelist: document.getElementById('qqGroupWhitelist').value.trim(),
        proactiveInGroup: document.getElementById('qqProactive').checked,
      },
    } }) });
    document.getElementById('dtClientSecret').value = '';
    document.getElementById('fsAppSecret').value = '';
    document.getElementById('qqAccessToken').value = '';
    alert('通道配置已保存（密钥已脱敏落盘）');
    loadChannels();
  } catch (e) { alert(e.message); }
}
async function reconnectChannels() {
  await saveChannelSettings();
  await api('/api/channels/reconnect', { method: 'POST' });
  loadChannels();
}

// ==================== 人设、风格与分群配置弹窗 ====================
async function loadPersonaAndGroups() {
  try {
    const [cfgRes, rulesRes, blRes, stylesRes] = await Promise.all([
      api('/api/config'),
      api('/api/moderation/rules'),
      api('/api/moderation/blacklist'),
      api('/api/styles').catch(() => ({ styles: [] })),
      refreshGroupCatalog(false),
    ]);
    const s = cfgRes.config.social || {};
    document.getElementById('spSystemPrompt').value = cfgRes.config.llm.systemPrompt || '';
    document.getElementById('spQuoteMode').value = s.quoteMode || 'smart';
    document.getElementById('spBurstInit').value = s.burstInitialMs ?? 5000;
    document.getElementById('spBurstMaxWait').value = s.burstMaxWaitMs ?? 12000;
    document.getElementById('spBurstMaxMsgs').value = s.burstMaxMessages ?? 5;
    document.getElementById('spLockTtl').value = s.lockMaxDurationMs ?? 10000;
    document.getElementById('spAckHint').value = s.ackHintText || '';
    document.getElementById('spProactiveThreshold').value = s.proactiveMessageThreshold ?? '';
    document.getElementById('spProactiveProb').value = s.proactiveReplyProbability ?? '';
    document.getElementById('spProactiveStep').value = s.proactivePseudoRandomStep ?? '';
    document.getElementById('spProactiveMinInterval').value = s.proactiveMinIntervalSeconds ?? '';
    document.getElementById('spProactive').checked = Boolean(s.proactiveInGroup);

    const cs = cfgRes.config.chatStyle || {};
    document.getElementById('csEnabled').checked = Boolean(cs.enabled);
    document.getElementById('csSkillDir').value = cs.skillDir || '';
    document.getElementById('csPrimaryStyle').value = cs.primaryStyle || '';
    document.getElementById('csMaxChars').value = cs.maxChars ?? 120;
    document.getElementById('csMaxLines').value = cs.maxLines ?? 4;
    document.getElementById('csStripMd').checked = cs.stripMarkdown !== false;
    document.getElementById('csStripPeriod').checked = cs.stripTrailingPeriod !== false;
    document.getElementById('csExtraStyles').value = (cs.extraStyles || []).map((e) => [e.style, e.probability ?? 0.3, e.maxChars ?? '', e.maxLines ?? ''].join(':')).join('\\n');
    document.getElementById('csGlossary').value = (cs.glossary || []).map((g) => g.term + '=' + (g.meaning || '')).join('\\n');
    document.getElementById('csBannedPatterns').value = (cs.bannedPatterns || []).join('\\n');
    document.getElementById('csReplacements').value = (cs.replacements || []).map((r) => r.from + '=>' + (r.to || '')).join('\\n');
    availableStyleNames = (stylesRes && Array.isArray(stylesRes.styles)) ? stylesRes.styles : [];
    document.getElementById('styleAvailableLabel').textContent = '已发现风格：' + (availableStyleNames.length ? availableStyleNames.join(', ') : '无');

    currentOverrides = Array.isArray(cfgRes.config.groupOverrides) ? cfgRes.config.groupOverrides : [];
    renderGroupOverrides();

    const mod = cfgRes.config.moderation || {};
    document.getElementById('modEnabled').checked = Boolean(mod.enabled);
    document.getElementById('modScoreThreshold').value = mod.scoreThreshold ?? 70;
    document.getElementById('modWindowMinutes').value = mod.windowMinutes ?? 1440;
    document.getElementById('modMuteThreshold').value = mod.muteThreshold ?? 3;
    document.getElementById('modMuteMinutes').value = mod.muteMinutes ?? 60;
    document.getElementById('modKickThreshold').value = mod.kickThreshold ?? 6;
    document.getElementById('modAutoDelete').checked = mod.autoDelete !== false;
    document.getElementById('modSendNotice').checked = mod.sendNotice !== false;
    document.getElementById('modAutoMute').checked = mod.autoMute !== false;
    document.getElementById('modAutoKick').checked = Boolean(mod.autoKick);
    document.getElementById('modDryRun').checked = Boolean(mod.dryRun);
    document.getElementById('modBlockCard').checked = Boolean(mod.blockCardMessage);
    document.getElementById('modBlockForward').checked = Boolean(mod.blockForwardMessage);
    document.getElementById('modStrongKeywords').value = (mod.strongKeywords || []).join('\\n');
    document.getElementById('modWhitelistKeywords').value = (mod.whitelistKeywords || []).join('\\n');
    document.getElementById('modWhitelistUsers').value = (mod.whitelistUserIds || []).join(', ');
    document.getElementById('modSummaryLabel').textContent = '已配置违禁词 ' + (rulesRes.rules || []).length + ' 条 · 黑名单 ' + (blRes.blacklist || []).length + ' 条';

    const meme = cfgRes.config.meme || {};
    document.getElementById('memeEnabled').checked = Boolean(meme.enabled);
    document.getElementById('memeProb').value = meme.probability ?? 0.35;
    document.getElementById('memeCooldown').value = meme.minIntervalSeconds ?? 15;
    document.getElementById('memeMaxHour').value = meme.maxPerHour ?? 8;
    document.getElementById('memeRoot').value = meme.memeRoot || '';

    const pd = cfgRes.config.proactiveDirect || {};
    document.getElementById('pdEnabled').checked = Boolean(pd.enabled);
    document.getElementById('pdQuietStart').value = pd.quietStartHour ?? 0;
    document.getElementById('pdQuietEnd').value = pd.quietEndHour ?? 8;
    document.getElementById('pdMaxDay').value = pd.maxPerDay ?? 1;
    document.getElementById('pdMaxChars').value = pd.maxChars ?? 60;
    document.getElementById('pdTargets').value = (pd.targets || []).map((t) => t.channel + ':' + t.userId).join('\\n');
  } catch (e) {
    document.getElementById('groupOverridesBody').innerHTML = '<tr><td colspan="6" class="muted">加载失败：' + escapeHtml(e.message) + '</td></tr>';
  }
}

function renderGroupOverrides() {
  const tbody = document.getElementById('groupOverridesBody');
  if (!tbody) return;
  tbody.innerHTML = currentOverrides.map((o, idx) => {
    const pureId = normalizePureGroupId(o.conversationId);
    const meta = findGroupMeta(o.channel, pureId);
    const groupName = (meta && meta.groupName) || o.groupName || '-';
    const remark = o.label || '-';
    const statusHtml = o.enabled === false
      ? '<span class="badge pending">已停用</span>'
      : '<span class="badge live">启用</span>';
    return '<tr>'
      + '<td><span class="badge">' + escapeHtml(o.channel) + '</span></td>'
      + '<td class="mono">' + escapeHtml(pureId) + '</td>'
      + '<td>' + escapeHtml(groupName) + '</td>'
      + '<td>' + escapeHtml(remark) + '</td>'
      + '<td>' + statusHtml + '</td>'
      + '<td class="row" style="gap:6px;">'
      + '<button class="btn primary sm" onclick="openGroupConfigModal(' + idx + ')">配置</button>'
      + '<button class="btn danger sm" onclick="removeGroupOverride(' + idx + ')">删除</button>'
      + '</td></tr>';
  }).join('') || '<tr><td colspan="6" class="muted">暂无分群覆盖规则，点击右上角「+ 新增群配置」。</td></tr>';
}

function switchGmTab(paneId, btn) {
  document.querySelectorAll('#groupConfigModal .modal-pane').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('#groupConfigModal .modal-tabs button').forEach((el) => el.classList.remove('active'));
  const p = document.getElementById(paneId);
  if (p) p.classList.add('active');
  if (btn) btn.classList.add('active');
  if (paneId === 'gm-words') loadGroupModLists();
}
function onGmChannelChange() {
  const ch = document.getElementById('gmChannel').value;
  const dl = document.getElementById('gmGroupDatalist');
  if (!dl) return;
  const items = groupCatalogList.filter((g) => g.channel === ch);
  dl.innerHTML = items.map((g) => '<option value="' + escapeHtml(g.groupId) + '">' + escapeHtml((g.label || g.groupName || g.groupId)) + '</option>').join('');
}
function fillGmStyleSelect(selected) {
  const sel = document.getElementById('gmPrimaryStyleOverride');
  if (!sel) return;
  sel.innerHTML = '<option value="">继承全局主风格</option>'
    + availableStyleNames.map((n) => '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>').join('');
  sel.value = selected || '';
}
function openGroupConfigModal(idx) {
  editingGroupIdx = (idx === null || idx === undefined) ? -1 : idx;
  const o = editingGroupIdx >= 0 ? currentOverrides[editingGroupIdx] : null;
  const pureId = o ? normalizePureGroupId(o.conversationId) : '';
  const meta = o ? findGroupMeta(o.channel, pureId) : null;
  document.getElementById('gmTitle').textContent = o ? ('配置群：' + ((o.label || (meta && meta.groupName) || pureId))) : '新增分群独立配置';
  document.getElementById('gmSubtitle').textContent = o ? (o.channel + ' · group:' + pureId + (meta && meta.groupName ? ' · ' + meta.groupName : '')) : '从下拉选择或手动填写群号，所有留空/继承项自动遵循全局设置';
  document.getElementById('gmEnabled').checked = o ? (o.enabled !== false) : true;
  document.getElementById('gmChannel').value = o ? o.channel : 'qq-onebot';
  document.getElementById('gmGroupId').value = pureId;
  document.getElementById('gmGroupId').disabled = Boolean(o);
  document.getElementById('gmChannel').disabled = Boolean(o);
  document.getElementById('gmLabel').value = o ? (o.label || '') : '';
  onGmChannelChange();

  const m = (o && o.moderation) || {};
  document.getElementById('gmStrongKeywords').value = (m.strongKeywords || []).join('\\n');
  document.getElementById('gmWhitelistKeywords').value = (m.whitelistKeywords || []).join('\\n');
  document.getElementById('gmWhitelistUsers').value = (m.whitelistUserIds || []).join(', ');
  document.getElementById('gmModEnabled').value = triVal(m.enabled);
  document.getElementById('gmModDryRun').value = triVal(m.dryRun);
  document.getElementById('gmModBlockCard').value = triVal(m.blockCardMessage);
  document.getElementById('gmModBlockForward').value = triVal(m.blockForwardMessage);
  document.getElementById('gmModAutoDelete').value = triVal(m.autoDelete);
  document.getElementById('gmModSendNotice').value = triVal(m.sendNotice);
  document.getElementById('gmModAutoMute').value = triVal(m.autoMute);
  document.getElementById('gmModAutoKick').value = triVal(m.autoKick);
  document.getElementById('gmModJoinReview').value = triVal(m.enableJoinRequestReview);
  document.getElementById('gmModAiEnabled').value = triVal(m.aiModerationEnabled);
  document.getElementById('gmModAiKick').value = triVal(m.aiModerationAllowKickPropose);
  document.getElementById('gmModScoreThreshold').value = m.scoreThreshold ?? '';
  document.getElementById('gmModWindowMinutes').value = m.windowMinutes ?? '';
  document.getElementById('gmModMuteThreshold').value = m.muteThreshold ?? '';
  document.getElementById('gmModMuteMinutes').value = m.muteMinutes ?? '';
  document.getElementById('gmModKickThreshold').value = m.kickThreshold ?? '';

  document.getElementById('gmProactive').value = triVal(o ? o.proactiveInGroup : undefined);
  document.getElementById('gmPseudoRandom').value = triVal(o ? o.proactivePseudoRandom : undefined);
  document.getElementById('gmCooldownNotice').value = triVal(o ? o.cooldownNotice : undefined);
  document.getElementById('gmRepeater').value = triVal(o ? o.enableRepeater : undefined);
  document.getElementById('gmMemAutoLearn').value = triVal(o ? o.memoryAutoLearn : undefined);
  document.getElementById('gmMsgThreshold').value = (o && o.proactiveMessageThreshold != null) ? o.proactiveMessageThreshold : '';
  document.getElementById('gmReplyProb').value = (o && o.proactiveReplyProbability != null) ? o.proactiveReplyProbability : '';
  document.getElementById('gmPseudoStep').value = (o && o.proactivePseudoRandomStep != null) ? o.proactivePseudoRandomStep : '';
  document.getElementById('gmMinInterval').value = (o && o.proactiveMinIntervalSeconds != null) ? o.proactiveMinIntervalSeconds : '';
  document.getElementById('gmPersona').value = o ? (o.personaOverride || '') : '';

  document.getElementById('gmMemeEnabled').value = triVal(o ? o.memeEnabled : undefined);
  document.getElementById('gmDisableStyleAll').value = triVal(o ? o.disableStyleAll : undefined);
  document.getElementById('gmEnablePrimaryStyle').value = triVal(o ? o.enablePrimaryStyle : undefined);
  fillGmStyleSelect(o ? o.primaryStyleOverride : '');
  document.getElementById('gmExtraStylesOverride').value = (o && Array.isArray(o.extraStylesOverride))
    ? o.extraStylesOverride.map((e) => [e.style, e.probability ?? 0.3, e.maxChars ?? '', e.maxLines ?? ''].join(':')).join('\\n')
    : '';

  const firstTabBtn = document.querySelector('#groupConfigModal .modal-tabs button');
  switchGmTab('gm-words', firstTabBtn);
  document.getElementById('groupConfigModal').classList.add('open');
}
function closeGroupConfigModal() { document.getElementById('groupConfigModal').classList.remove('open'); }

async function loadGroupModLists() {
  const ch = document.getElementById('gmChannel').value;
  const gid = normalizePureGroupId(document.getElementById('gmGroupId').value);
  const wBody = document.getElementById('gmWordsBody');
  const bBody = document.getElementById('gmBlacklistBody');
  if (!gid) {
    wBody.innerHTML = '<tr><td colspan="3" class="muted">先填写群号后再管理本群词表</td></tr>';
    bBody.innerHTML = '<tr><td colspan="3" class="muted">先填写群号后再管理本群黑名单</td></tr>';
    return;
  }
  try {
    const [rw, rb] = await Promise.all([
      api('/api/moderation/rules?channel=' + encodeURIComponent(ch) + '&scopeId=' + encodeURIComponent(gid)),
      api('/api/moderation/blacklist'),
    ]);
    const gWords = (rw.rules || []).filter((r) => r.scopeId === gid && r.channel === ch);
    const gBls = (rb.blacklist || []).filter((b) => b.scopeId === gid && b.channel === ch);
    wBody.innerHTML = gWords.map((r) => '<tr><td>' + escapeHtml(r.keyword) + '</td><td>' + r.score + '</td><td><button class="btn danger sm" onclick="delModWord(' + r.id + ',false)">删</button></td></tr>').join('')
      || '<tr><td colspan="3" class="muted">暂无本群专属违禁词</td></tr>';
    bBody.innerHTML = gBls.map((b) => '<tr><td class="mono">' + escapeHtml(b.userId) + '</td><td>' + escapeHtml(b.reason || '-') + '</td><td><button class="btn danger sm" onclick="delBlacklist(' + b.id + ',false)">移</button></td></tr>').join('')
      || '<tr><td colspan="3" class="muted">暂无本群专属黑名单</td></tr>';
  } catch {}
}
async function addGroupModWord() {
  const ch = document.getElementById('gmChannel').value;
  const gid = normalizePureGroupId(document.getElementById('gmGroupId').value);
  const kw = document.getElementById('gmNewWord').value.trim();
  const score = Number(document.getElementById('gmNewWordScore').value || 100);
  if (!gid || !kw) { alert('请先填写群号和违禁词'); return; }
  await api('/api/moderation/rules', { method: 'POST', body: JSON.stringify({ channel: ch, scopeId: gid, keyword: kw, score }) });
  document.getElementById('gmNewWord').value = '';
  loadGroupModLists();
}
async function addGroupBlacklist() {
  const ch = document.getElementById('gmChannel').value;
  const gid = normalizePureGroupId(document.getElementById('gmGroupId').value);
  const uid = document.getElementById('gmNewBlUser').value.trim();
  const reason = document.getElementById('gmNewBlReason').value.trim();
  if (!gid || !uid) { alert('请先填写群号和用户 ID'); return; }
  await api('/api/moderation/blacklist', { method: 'POST', body: JSON.stringify({ channel: ch, scopeId: gid, userId: uid, reason }) });
  document.getElementById('gmNewBlUser').value = '';
  document.getElementById('gmNewBlReason').value = '';
  loadGroupModLists();
}
async function delModWord(id, isGlobal) {
  await api('/api/moderation/rules/' + id, { method: 'DELETE' });
  if (isGlobal) loadGlobalModLists(); else loadGroupModLists();
}
async function delBlacklist(id, isGlobal) {
  await api('/api/moderation/blacklist/' + id, { method: 'DELETE' });
  if (isGlobal) loadGlobalModLists(); else loadGroupModLists();
}

function parseExtraStyleLines(raw) {
  return String(raw || '').split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const p = l.split(':');
    const entry = { style: (p[0] || '').trim(), probability: Number(p[1] || 0.3) };
    if (p[2] !== undefined && p[2].trim() !== '') entry.maxChars = Number(p[2]);
    if (p[3] !== undefined && p[3].trim() !== '') entry.maxLines = Number(p[3]);
    return entry;
  }).filter((e) => e.style);
}
async function saveGroupConfigModal() {
  const ch = document.getElementById('gmChannel').value;
  const gid = normalizePureGroupId(document.getElementById('gmGroupId').value);
  if (!gid) { alert('请填写群号'); return; }
  const convId = 'group:' + gid;
  const meta = findGroupMeta(ch, gid);
  const moderation = {};
  const setIf = (obj, k, v) => { if (v !== undefined) obj[k] = v; };
  setIf(moderation, 'enabled', parseTri('gmModEnabled'));
  setIf(moderation, 'dryRun', parseTri('gmModDryRun'));
  setIf(moderation, 'blockCardMessage', parseTri('gmModBlockCard'));
  setIf(moderation, 'blockForwardMessage', parseTri('gmModBlockForward'));
  setIf(moderation, 'autoDelete', parseTri('gmModAutoDelete'));
  setIf(moderation, 'sendNotice', parseTri('gmModSendNotice'));
  setIf(moderation, 'autoMute', parseTri('gmModAutoMute'));
  setIf(moderation, 'autoKick', parseTri('gmModAutoKick'));
  setIf(moderation, 'enableJoinRequestReview', parseTri('gmModJoinReview'));
  setIf(moderation, 'aiModerationEnabled', parseTri('gmModAiEnabled'));
  setIf(moderation, 'aiModerationAllowKickPropose', parseTri('gmModAiKick'));
  setIf(moderation, 'scoreThreshold', parseOptInt('gmModScoreThreshold'));
  setIf(moderation, 'windowMinutes', parseOptInt('gmModWindowMinutes'));
  setIf(moderation, 'muteThreshold', parseOptInt('gmModMuteThreshold'));
  setIf(moderation, 'muteMinutes', parseOptInt('gmModMuteMinutes'));
  setIf(moderation, 'kickThreshold', parseOptInt('gmModKickThreshold'));
  const skRaw = document.getElementById('gmStrongKeywords').value.trim();
  const wkRaw = document.getElementById('gmWhitelistKeywords').value.trim();
  const wuRaw = document.getElementById('gmWhitelistUsers').value.trim();
  if (skRaw) moderation.strongKeywords = skRaw.split(/\\r?\\n/).map((x) => x.trim()).filter(Boolean);
  if (wkRaw) moderation.whitelistKeywords = wkRaw.split(/\\r?\\n/).map((x) => x.trim()).filter(Boolean);
  if (wuRaw) moderation.whitelistUserIds = wuRaw.split(/[,，\\r\\n]+/).map((x) => x.trim()).filter(Boolean);

  const entry = {
    channel: ch,
    conversationId: convId,
    label: document.getElementById('gmLabel').value.trim() || undefined,
    groupName: (meta && meta.groupName) || undefined,
    enabled: document.getElementById('gmEnabled').checked,
    personaOverride: document.getElementById('gmPersona').value.trim() || undefined,
  };
  setIf(entry, 'proactiveInGroup', parseTri('gmProactive'));
  setIf(entry, 'proactivePseudoRandom', parseTri('gmPseudoRandom'));
  setIf(entry, 'cooldownNotice', parseTri('gmCooldownNotice'));
  setIf(entry, 'enableRepeater', parseTri('gmRepeater'));
  setIf(entry, 'memoryAutoLearn', parseTri('gmMemAutoLearn'));
  setIf(entry, 'proactiveMessageThreshold', parseOptInt('gmMsgThreshold'));
  setIf(entry, 'proactiveReplyProbability', parseOptNum('gmReplyProb'));
  setIf(entry, 'proactivePseudoRandomStep', parseOptNum('gmPseudoStep'));
  setIf(entry, 'proactiveMinIntervalSeconds', parseOptInt('gmMinInterval'));
  setIf(entry, 'memeEnabled', parseTri('gmMemeEnabled'));
  setIf(entry, 'disableStyleAll', parseTri('gmDisableStyleAll'));
  setIf(entry, 'enablePrimaryStyle', parseTri('gmEnablePrimaryStyle'));
  const pStyle = document.getElementById('gmPrimaryStyleOverride').value;
  if (pStyle) entry.primaryStyleOverride = pStyle;
  const exRaw = document.getElementById('gmExtraStylesOverride').value.trim();
  if (exRaw) entry.extraStylesOverride = parseExtraStyleLines(exRaw);
  if (Object.keys(moderation).length > 0) entry.moderation = moderation;

  try {
    if (editingGroupIdx >= 0) currentOverrides[editingGroupIdx] = entry;
    else {
      const existIdx = currentOverrides.findIndex((x) => x.channel === ch && normalizePureGroupId(x.conversationId) === gid);
      if (existIdx >= 0) currentOverrides[existIdx] = entry;
      else currentOverrides.push(entry);
    }
    const res = await api('/api/groups/overrides', { method: 'POST', body: JSON.stringify({ overrides: currentOverrides }) });
    currentOverrides = res.overrides || [];
    closeGroupConfigModal();
    await refreshGroupCatalog(false);
    renderGroupOverrides();
    alert('分群配置已保存并热同步');
  } catch (e) { alert('保存失败：' + e.message); }
}
async function removeGroupOverride(idx) {
  if (!confirm('确认删除该分群配置？（删除后将恢复使用全局默认配置）')) return;
  currentOverrides.splice(idx, 1);
  const res = await api('/api/groups/overrides', { method: 'POST', body: JSON.stringify({ overrides: currentOverrides }) });
  currentOverrides = res.overrides || [];
  renderGroupOverrides();
}

function openGlobalModModal() {
  document.getElementById('globalModModal').classList.add('open');
  loadGlobalModLists();
}
function closeGlobalModModal() { document.getElementById('globalModModal').classList.remove('open'); }
async function loadGlobalModLists() {
  const [rw, rb] = await Promise.all([api('/api/moderation/rules'), api('/api/moderation/blacklist')]);
  const gWords = (rw.rules || []).filter((r) => r.channel === 'global' || r.scopeId === 'global');
  const gBls = (rb.blacklist || []).filter((b) => b.channel === 'global' || b.scopeId === 'global');
  document.getElementById('glbWordsBody').innerHTML = gWords.map((r) => '<tr><td>' + escapeHtml(r.keyword) + '</td><td>' + r.score + '</td><td><button class="btn danger sm" onclick="delModWord(' + r.id + ',true)">删</button></td></tr>').join('')
    || '<tr><td colspan="3" class="muted">暂无全局违禁词</td></tr>';
  document.getElementById('glbBlacklistBody').innerHTML = gBls.map((b) => '<tr><td class="mono">' + escapeHtml(b.userId) + '</td><td>' + escapeHtml(b.reason || '-') + '</td><td><button class="btn danger sm" onclick="delBlacklist(' + b.id + ',true)">移</button></td></tr>').join('')
    || '<tr><td colspan="3" class="muted">暂无全局黑名单</td></tr>';
}
async function addGlobalModWord() {
  const kw = document.getElementById('glbNewWord').value.trim();
  const score = Number(document.getElementById('glbNewWordScore').value || 100);
  if (!kw) return;
  await api('/api/moderation/rules', { method: 'POST', body: JSON.stringify({ channel: 'global', scopeId: 'global', keyword: kw, score }) });
  document.getElementById('glbNewWord').value = '';
  loadGlobalModLists();
}
async function addGlobalBlacklist() {
  const uid = document.getElementById('glbNewBlUser').value.trim();
  const reason = document.getElementById('glbNewBlReason').value.trim();
  if (!uid) return;
  await api('/api/moderation/blacklist', { method: 'POST', body: JSON.stringify({ channel: 'global', scopeId: 'global', userId: uid, reason }) });
  document.getElementById('glbNewBlUser').value = '';
  document.getElementById('glbNewBlReason').value = '';
  loadGlobalModLists();
}

async function saveChatStyle() {
  const extraStyles = parseExtraStyleLines(document.getElementById('csExtraStyles').value);
  const glossary = document.getElementById('csGlossary').value
    .split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => {
      const i = l.indexOf('=');
      return i > 0 ? { term: l.slice(0, i).trim(), meaning: l.slice(i + 1).trim() } : null;
    }).filter(Boolean);
  const bannedPatterns = document.getElementById('csBannedPatterns').value
    .split(/[,，\\r\\n]+/).map((s) => s.trim()).filter(Boolean);
  const replacements = document.getElementById('csReplacements').value
    .split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => {
      const i = l.indexOf('=>');
      return i > 0 ? { from: l.slice(0, i), to: l.slice(i + 2) } : null;
    }).filter(Boolean);
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      chatStyle: {
        enabled: document.getElementById('csEnabled').checked,
        skillDir: document.getElementById('csSkillDir').value.trim(),
        primaryStyle: document.getElementById('csPrimaryStyle').value.trim(),
        maxChars: Number(document.getElementById('csMaxChars').value || 120),
        maxLines: Number(document.getElementById('csMaxLines').value || 4),
        stripMarkdown: document.getElementById('csStripMd').checked,
        stripTrailingPeriod: document.getElementById('csStripPeriod').checked,
        extraStyles,
        glossary,
        bannedPatterns,
        replacements,
      },
    }) });
    alert('聊天风格配置已保存并热同步');
    loadPersonaAndGroups();
  } catch (e) { alert(e.message); }
}
async function saveScenePolicies() {
  const targets = document.getElementById('pdTargets').value
    .split(/\\r?\\n/).map((line) => line.trim()).filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(':');
      if (idx <= 0) return null;
      return { channel: line.slice(0, idx).trim(), userId: line.slice(idx + 1).trim() };
    }).filter((t) => t && t.channel !== 'local-webui' && t.userId);
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      moderation: {
        enabled: document.getElementById('modEnabled').checked,
        scoreThreshold: Number(document.getElementById('modScoreThreshold').value || 70),
        windowMinutes: Number(document.getElementById('modWindowMinutes').value || 1440),
        muteThreshold: Number(document.getElementById('modMuteThreshold').value || 3),
        muteMinutes: Number(document.getElementById('modMuteMinutes').value || 60),
        kickThreshold: Number(document.getElementById('modKickThreshold').value || 6),
        autoDelete: document.getElementById('modAutoDelete').checked,
        sendNotice: document.getElementById('modSendNotice').checked,
        autoMute: document.getElementById('modAutoMute').checked,
        autoKick: document.getElementById('modAutoKick').checked,
        dryRun: document.getElementById('modDryRun').checked,
        blockCardMessage: document.getElementById('modBlockCard').checked,
        blockForwardMessage: document.getElementById('modBlockForward').checked,
        strongKeywords: document.getElementById('modStrongKeywords').value.split(/\\r?\\n/).map((x) => x.trim()).filter(Boolean),
        whitelistKeywords: document.getElementById('modWhitelistKeywords').value.split(/\\r?\\n/).map((x) => x.trim()).filter(Boolean),
        whitelistUserIds: document.getElementById('modWhitelistUsers').value.split(/[,，\\r\\n]+/).map((x) => x.trim()).filter(Boolean),
      },
      meme: {
        enabled: document.getElementById('memeEnabled').checked,
        probability: Number(document.getElementById('memeProb').value || 0.35),
        minIntervalSeconds: Number(document.getElementById('memeCooldown').value || 15),
        maxPerHour: Number(document.getElementById('memeMaxHour').value || 8),
        memeRoot: document.getElementById('memeRoot').value.trim(),
      },
      proactiveDirect: {
        enabled: document.getElementById('pdEnabled').checked,
        quietStartHour: Number(document.getElementById('pdQuietStart').value || 0),
        quietEndHour: Number(document.getElementById('pdQuietEnd').value || 8),
        maxPerDay: Number(document.getElementById('pdMaxDay').value || 1),
        maxChars: Number(document.getElementById('pdMaxChars').value || 60),
        targets,
      },
    }) });
    alert('外部 IM 场景策略已保存并热同步（本机控制台已自动隔离）');
    loadPersonaAndGroups();
  } catch (e) { alert(e.message); }
}
async function saveSocialPolicy() {
  const socialPayload = {
    quoteMode: document.getElementById('spQuoteMode').value,
    proactiveInGroup: document.getElementById('spProactive').checked,
    burstInitialMs: Number(document.getElementById('spBurstInit').value || 5000),
    burstMaxWaitMs: Number(document.getElementById('spBurstMaxWait').value || 12000),
    burstMaxMessages: Number(document.getElementById('spBurstMaxMsgs').value || 5),
    lockMaxDurationMs: Number(document.getElementById('spLockTtl').value || 10000),
    ackHintText: document.getElementById('spAckHint').value.trim(),
  };
  const thRaw = document.getElementById('spProactiveThreshold').value.trim();
  const prRaw = document.getElementById('spProactiveProb').value.trim();
  const stRaw = document.getElementById('spProactiveStep').value.trim();
  const miRaw = document.getElementById('spProactiveMinInterval').value.trim();
  if (thRaw !== '') socialPayload.proactiveMessageThreshold = Number(thRaw);
  if (prRaw !== '') socialPayload.proactiveReplyProbability = Number(prRaw);
  if (stRaw !== '') socialPayload.proactivePseudoRandomStep = Number(stRaw);
  if (miRaw !== '') socialPayload.proactiveMinIntervalSeconds = Number(miRaw);
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      llm: { systemPrompt: document.getElementById('spSystemPrompt').value.trim() },
      social: socialPayload,
    }) });
    alert('人设与拟人参数已保存并热同步');
  } catch (e) { alert(e.message); }
}

// ==================== 长期记忆库（按平台联动群号筛选 + 备注显示） ====================
function fmtChannelLabel(ch) {
  if (ch === 'qq-onebot') return 'QQ';
  if (ch === 'dingtalk') return '钉钉';
  if (ch === 'feishu') return '飞书';
  if (ch === 'local-webui') return '本机';
  return '全局';
}
function syncMemGroupFilterOptions() {
  const sel = document.getElementById('memFilterGroup');
  if (!sel) return;
  const ch = document.getElementById('memFilterChannel')?.value || '';
  const prev = sel.value;
  const list = groupCatalogList.filter((g) => !ch || ch === 'global' ? true : g.channel === ch);
  sel.innerHTML = '<option value="">全部群号</option>'
    + list.map((g) => {
      const remark = g.label || g.groupName || '';
      return '<option value="' + escapeHtml(g.groupId) + '">' + escapeHtml(g.groupId + (remark ? '（' + remark + '）' : '')) + '</option>';
    }).join('');
  if (prev && list.some((g) => g.groupId === prev)) sel.value = prev;
  else sel.value = '';
}
function syncMemGroupDatalist() {
  const dl = document.getElementById('memGroupDatalist');
  if (!dl) return;
  const ch = document.getElementById('memChannel')?.value || '';
  const list = groupCatalogList.filter((g) => !ch || ch === 'global' ? true : g.channel === ch);
  dl.innerHTML = list.map((g) => '<option value="' + escapeHtml(g.groupId) + '">' + escapeHtml(g.label || g.groupName || g.groupId) + '</option>').join('');
}
function onMemoryChannelChange() {
  syncMemGroupFilterOptions();
  loadMemories();
}
function syncMemScopeDefaults() {
  const kind = document.getElementById('memScopeKind').value;
  if (kind === 'global') {
    document.getElementById('memChannel').value = 'global';
    document.getElementById('memScopeId').value = 'global';
  } else if (document.getElementById('memChannel').value === 'global') {
    document.getElementById('memChannel').value = 'qq-onebot';
    if (document.getElementById('memScopeId').value === 'global') document.getElementById('memScopeId').value = '';
  }
  syncMemGroupDatalist();
}
async function loadMemories() {
  try {
    const channel = document.getElementById('memFilterChannel').value;
    const scope = document.getElementById('memFilterScope').value;
    const groupId = document.getElementById('memFilterGroup')?.value || '';
    const q = document.getElementById('memSearch').value.trim();
    const params = new URLSearchParams();
    if (channel) params.set('channel', channel);
    if (scope) params.set('scopeKind', scope);
    if (groupId) params.set('scopeId', groupId);
    if (q) params.set('q', q);
    const res = await api('/api/memories?' + params.toString());
    document.getElementById('memTotalLabel').textContent = '共 ' + (res.total ?? (res.memories || []).length) + ' 条';
    document.getElementById('memoriesBody').innerHTML = (res.memories || []).map((m) => {
      const remark = m.scopeKind === 'group' ? getGroupRemark(m.channel, m.scopeId) : '';
      const scopeHtml = '<span class="mono">' + escapeHtml(m.scopeKind + ':' + m.scopeId) + '</span>'
        + (remark ? '<span class="grp-remark-tag">' + escapeHtml(remark) + '</span>' : '');
      return '<tr><td><span class="badge ' + (m.channel === 'global' ? 'info' : '') + '">' + escapeHtml(fmtChannelLabel(m.channel)) + '</span></td>'
        + '<td>' + scopeHtml + '</td>'
        + '<td>' + escapeHtml(m.category) + '</td>'
        + '<td>' + escapeHtml(m.content) + '</td>'
        + '<td>' + fmtTime(m.updatedAt) + '</td>'
        + '<td><button class="btn danger sm" onclick="delMemory(' + m.id + ')">删除</button></td></tr>';
    }).join('') || '<tr><td colspan="6" class="muted">暂无匹配记忆</td></tr>';
  } catch (e) {
    document.getElementById('memoriesBody').innerHTML = '<tr><td colspan="6" class="muted">加载失败：' + escapeHtml(e.message) + '</td></tr>';
  }
}
async function addMemory() {
  const content = document.getElementById('memContent').value.trim();
  if (!content) return;
  const scopeKind = document.getElementById('memScopeKind').value;
  const channel = scopeKind === 'global' ? 'global' : document.getElementById('memChannel').value;
  await api('/api/memories', { method: 'POST', body: JSON.stringify({
    channel,
    scopeKind,
    scopeId: scopeKind === 'global' ? 'global' : (document.getElementById('memScopeId').value.trim() || 'default'),
    category: document.getElementById('memCategory').value.trim() || 'preference',
    content,
  }) });
  document.getElementById('memContent').value = '';
  loadMemories();
}
async function delMemory(id) { await api('/api/memories/' + id, { method: 'DELETE' }); loadMemories(); }

// ==================== 文件沙箱 / 插件 / 市场 ====================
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
  const list = res.plugins || [];
  updatePluginCountBadges(list.length);
  const tbody = document.getElementById('pluginsBody');
  tbody.innerHTML = list.map((p) => '<tr><td><strong>' + escapeHtml(p.manifest.name) + '</strong><div class="mono muted">' + escapeHtml(p.pluginId) + ' v' + escapeHtml(p.manifest.version) + '</div></td>'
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

// ==================== 监控统计 / Trace / 日志 / 设置 ====================
function buildMonitorParams(useCustomDates) {
  const params = new URLSearchParams();
  const ch = document.getElementById('monChannel').value;
  const conv = document.getElementById('monConvId').value.trim();
  const sd = document.getElementById('monStartDate').value;
  const ed = document.getElementById('monEndDate').value;
  if (ch) params.set('channel', ch);
  if (conv) params.set('conversationId', conv);
  if (useCustomDates && (sd || ed)) {
    if (sd) params.set('startDate', sd);
    if (ed) params.set('endDate', ed);
  } else {
    params.set('days', document.getElementById('monRange').value || '7');
  }
  return params;
}
function rerenderMonitorTrend() {
  if (!lastMonitorSummary) return;
  const secMetric = document.getElementById('monTrendMetric')?.value || 'tokens';
  const days = document.getElementById('monRange')?.value || '7';
  const useHourly = days === '1' && !(document.getElementById('monStartDate')?.value || document.getElementById('monEndDate')?.value);
  if (useHourly) renderDualTrendSvg('monTrendSvg', lastMonitorSummary.hourly || [], 'hour', secMetric, 'monTrendSecLabel');
  else renderDualTrendSvg('monTrendSvg', lastMonitorSummary.daily || [], 'date', secMetric, 'monTrendSecLabel');
}
async function loadMonitor(useCustomDates) {
  try {
    const params = buildMonitorParams(useCustomDates === true);
    const res = await api('/api/monitor/summary?' + params.toString());
    const s = res.summary || {};
    lastMonitorSummary = s;
    document.getElementById('monCalls').textContent = String(s.totalRuns || 0);
    document.getElementById('monCallsSub').textContent = '成功 ' + (s.completedRuns || 0) + ' · 失败 ' + (s.failedRuns || 0);
    document.getElementById('monFailRate').textContent = fmtPct(s.failRate || 0);
    document.getElementById('monTokensSub').textContent = 'Token 入 ' + (s.tokensIn || 0) + ' / 出 ' + (s.tokensOut || 0);
    document.getElementById('monCacheRate').textContent = fmtPct(s.cacheHitRate || 0);
    document.getElementById('monCacheSub').textContent = '命中 ' + (s.cacheTokens || 0);
    document.getElementById('monCost').textContent = fmtCny(s.estimatedCostCny || 0);
    document.getElementById('monLatencySub').textContent = 'P50 ' + (s.latencyP50Ms || 0) + ' · P95 ' + (s.latencyP95Ms || 0) + ' · P99 ' + (s.latencyP99Ms || 0);
    rerenderMonitorTrend();

    document.getElementById('monChannelBody').innerHTML = (s.byChannel || []).map((c) =>
      '<tr><td><span class="badge">' + escapeHtml(c.channel) + '</span></td><td>' + c.totalRuns + '</td><td>' + c.completedRuns + ' / ' + c.failedRuns + '</td><td>' + fmtPct(c.cacheHitRate) + '</td></tr>'
    ).join('') || '<tr><td colspan="4" class="muted">暂无数据</td></tr>';
    document.getElementById('monConvBody').innerHTML = (s.byConversation || []).slice(0, 20).map((c) =>
      '<tr><td><span class="badge">' + escapeHtml(c.channel) + '</span></td><td>' + formatGroupHtml(c.channel, c.conversationId) + '</td><td>' + c.totalRuns + '</td><td>' + c.avgLatencyMs + 'ms</td></tr>'
    ).join('') || '<tr><td colspan="4" class="muted">暂无数据</td></tr>';
  } catch {}
}
function exportMonitor(format) {
  const params = buildMonitorParams(Boolean(document.getElementById('monStartDate').value || document.getElementById('monEndDate').value));
  params.set('format', format);
  window.open('/api/monitor/export?' + params.toString(), '_blank');
}

async function loadRuns() {
  const ch = document.getElementById('traceChannel')?.value || '';
  const url = ch ? '/api/runs?channel=' + encodeURIComponent(ch) : '/api/runs';
  const res = await api(url);
  document.getElementById('runsList').innerHTML = (res.runs || []).map((r) => '<div class="run-item" onclick="loadRunDetail(\\'' + r.runId + '\\')"><div class="row" style="justify-content:space-between;"><strong class="mono">' + escapeHtml(r.runId) + '</strong><span class="badge">' + escapeHtml(r.status) + '</span></div><div class="muted">' + escapeHtml(r.channel + ' / ' + r.origin) + ' · ' + r.round + ' 轮 · ' + fmtTime(r.startedAt) + '</div></div>').join('') || '<div class="muted">暂无运行记录</div>';
}
async function loadRunDetail(runId) {
  const res = await api('/api/runs/' + encodeURIComponent(runId));
  document.getElementById('runDetail').innerHTML = (res.steps || []).map((s) => '<div class="step-item"><div><strong>[' + escapeHtml(s.stepType) + '] R' + s.round + (s.toolName ? ' · ' + escapeHtml(s.toolName) : '') + '</strong> <span class="muted">' + s.durationMs + 'ms</span></div><div class="mono" style="margin-top:4px;white-space:pre-wrap;">' + escapeHtml(s.resultSnippet || s.error || '') + '</div></div>').join('') || '<div class="muted">无步骤</div>';
}

function startLogPolling() {
  if (logTimer) clearInterval(logTimer);
  logTimer = setInterval(() => { if (!logPaused) loadLogs(); }, 3000);
}
function toggleLogPause() {
  logPaused = !logPaused;
  document.getElementById('logPauseBtn').textContent = logPaused ? '恢复刷新' : '暂停刷新';
}
async function loadLogs() {
  const level = document.getElementById('logLevel').value;
  const q = document.getElementById('logKeyword').value.trim();
  const params = new URLSearchParams({ level, limit: '200' });
  if (q) params.set('q', q);
  const res = await api('/api/logs?' + params.toString());
  document.getElementById('logCountLabel').textContent = '共 ' + (res.total || 0) + ' 条（显示 ' + (res.logs || []).length + ' 条）';
  document.getElementById('logBox').innerHTML = (res.logs || []).map((l) =>
    '<div class="log-line"><span class="log-ts">' + new Date(l.ts).toLocaleTimeString('zh-CN') + '</span>'
    + '<span class="log-lvl ' + escapeHtml(l.level) + '">' + escapeHtml(l.level.toUpperCase()) + '</span>'
    + '<span class="log-scope">[' + escapeHtml(l.scope) + ']</span>'
    + '<span>' + escapeHtml(l.message) + '</span></div>'
  ).join('') || '<div class="muted">暂无匹配日志</div>';
}
async function clearLogs() { await api('/api/logs', { method: 'DELETE' }); loadLogs(); }

async function loadSettings() {
  try {
    const res = await api('/api/config');
    const llm = res.config.llm;
    document.getElementById('cfgMode').value = llm.mode;
    document.getElementById('cfgProvider').value = llm.provider;
    document.getElementById('cfgBaseUrl').value = llm.baseUrl;
    document.getElementById('cfgModel').value = llm.model;
    document.getElementById('cfgTemperature').value = llm.temperature ?? 0.7;
    document.getElementById('cfgMaxOutputTokens').value = llm.maxOutputTokens ?? 800;
    document.getElementById('cfgApiKey').placeholder = llm.hasApiKey ? '已保存：' + llm.apiKeyMasked : '未配置';
    document.getElementById('cfgDailyLimit').value = llm.dailyTokenLimit;
    document.getElementById('cfgPriceIn').value = llm.priceInputPerM ?? 2;
    document.getElementById('cfgPriceOut').value = llm.priceOutputPerM ?? 3;
    document.getElementById('cfgPriceCache').value = llm.priceCachePerM ?? 0.2;
    document.getElementById('cfgAdminToken').placeholder = res.config.security.hasAdminToken ? '已设置密令（留空不改）' : '未设置';
  } catch (e) {
    showAuthBanner('无法加载设置：' + e.message);
  }
}
async function saveSettings() {
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      llm: {
        mode: document.getElementById('cfgMode').value,
        provider: document.getElementById('cfgProvider').value,
        baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
        model: document.getElementById('cfgModel').value.trim(),
        temperature: Number(document.getElementById('cfgTemperature').value || 0.7),
        maxOutputTokens: Number(document.getElementById('cfgMaxOutputTokens').value || 800),
        apiKey: document.getElementById('cfgApiKey').value.trim(),
        dailyTokenLimit: Number(document.getElementById('cfgDailyLimit').value || 0),
        priceInputPerM: Number(document.getElementById('cfgPriceIn').value || 0),
        priceOutputPerM: Number(document.getElementById('cfgPriceOut').value || 0),
        priceCachePerM: Number(document.getElementById('cfgPriceCache').value || 0),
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
  const ok = await refreshHealth();
  if (!ok) return;
  hideAuthBanner();
  const activeBtn = document.querySelector('nav button.active');
  const activeTab = activeBtn && activeBtn.dataset ? activeBtn.dataset.tab : 'overview';
  switchTab(activeTab, activeBtn);
}
async function refreshHealth() {
  try {
    const h = await api('/api/health');
    hideAuthBanner();
    const b = document.getElementById('modeBadge');
    b.className = 'badge ' + (h.mode === 'live' ? 'live' : 'demo');
    b.innerHTML = '<span class="mode-dot"></span>' + (h.mode === 'live' ? '真实模型' : '离线演练');
    updatePluginCountBadges(h.pluginCount || 0);
    refreshPendingTickets();
    return true;
  } catch (e) {
    appendMsg('sys', '连接失败：' + e.message);
    return false;
  }
}

document.getElementById('adminTokenInput').value = getToken();
(async () => {
  try {
    const headers = {};
    const t = getToken();
    if (t) headers['Authorization'] = 'Bearer ' + t;
    const r = await fetch('/api/auth/check', { headers });
    const chk = await r.json().catch(() => ({}));
    if (chk.authRequired && !chk.authenticated) {
      showAuthBanner('当前控制台已启用管理密令（adminToken），未验证前配置无法读取。请在右上角输入管理密令并点击「验证连接」。');
      return;
    }
  } catch {}
  await refreshHealth();
  loadOverview();
})();
`;
}
