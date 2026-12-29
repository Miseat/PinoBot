/**
 * PinoBot WebUI 前端交互脚本（纯原生 ES，零构建/零 CDN 依赖）。
 */

export function buildClientScript(version: string): string {
  return `
const TOKEN_KEY = 'pinobot_admin_token';
let logTimer = null;
let logPaused = false;
let currentOverrides = [];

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
function fmtPct(v) { return ((Number(v) || 0) * 100).toFixed(1) + '%'; }
function fmtCny(v) { return '¥' + (Number(v) || 0).toFixed(4); }
function openWizard() { document.getElementById('wizardModal').classList.add('open'); }
function closeWizard() { document.getElementById('wizardModal').classList.remove('open'); }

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
  if (id === 'channels') loadChannels();
  if (id === 'persona') loadPersonaAndGroups();
  if (id === 'memory') loadMemories();
  if (id === 'sandbox') { loadGrants(); loadSnapshots(); loadTrash(); }
  if (id === 'builder') loadPlugins();
  if (id === 'market') loadMarketplace();
  if (id === 'monitor') loadMonitor();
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
function renderTrendSvg(daily) {
  const svg = document.getElementById('ovTrendSvg');
  if (!svg) return;
  const rows = Array.isArray(daily) ? daily : [];
  if (rows.length === 0) {
    svg.innerHTML = '<text x="360" y="105" text-anchor="middle" fill="#9a8b7a" font-size="13">暂无调用记录，去「对话与审批」发一条消息试试吧</text>';
    return;
  }
  const w = 720, h = 210, padL = 44, padR = 20, padT = 20, padB = 34;
  const maxY = Math.max(1, ...rows.map((r) => r.totalRuns));
  const stepX = rows.length > 1 ? (w - padL - padR) / (rows.length - 1) : 0;
  const pts = rows.map((r, i) => {
    const x = rows.length > 1 ? padL + i * stepX : w / 2;
    const y = h - padB - (r.totalRuns / maxY) * (h - padT - padB);
    return { x, y, r };
  });
  const line = pts.map((p) => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ');
  const firstX = pts[0].x.toFixed(1);
  const lastX = pts[pts.length - 1].x.toFixed(1);
  const baseY = (h - padB).toFixed(1);
  const area = 'M' + firstX + ',' + pts[0].y.toFixed(1) + ' ' + pts.slice(1).map((p) => 'L' + p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ') + ' L' + lastX + ',' + baseY + ' L' + firstX + ',' + baseY + ' Z';
  const defs = '<defs><linearGradient id="pinoAreaGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#d98236" stop-opacity="0.26"/><stop offset="100%" stop-color="#d98236" stop-opacity="0.01"/></linearGradient></defs>';
  const grid = [0, 0.5, 1].map((t) => {
    const y = h - padB - t * (h - padT - padB);
    const val = Math.round(maxY * t);
    return '<line x1="' + padL + '" y1="' + y + '" x2="' + (w - padR) + '" y2="' + y + '" stroke="#e8e0d5" stroke-dasharray="4 4"/>'
      + '<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#827262" font-size="11">' + val + '</text>';
  }).join('');
  const dots = pts.map((p) =>
    '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="4.5" fill="#c26a27" stroke="#fffdf9" stroke-width="2"><title>' + escapeHtml(p.r.date) + ': ' + p.r.totalRuns + ' 次</title></circle>'
    + '<text x="' + p.x.toFixed(1) + '" y="' + (h - 10) + '" text-anchor="middle" fill="#827262" font-size="10.5">' + escapeHtml(p.r.date.slice(5)) + '</text>'
  ).join('');
  svg.innerHTML = defs + grid + '<path d="' + area + '" fill="url(#pinoAreaGrad)"/>' + '<polyline fill="none" stroke="#c26a27" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="' + line + '"/>' + dots;
}

async function loadOverview() {
  try {
    const [todayRes, weekRes] = await Promise.all([
      api('/api/monitor/summary?days=1'),
      api('/api/monitor/summary?days=7'),
    ]);
    const s = todayRes.summary || {};
    document.getElementById('ovTodayCalls').textContent = String(s.totalRuns || 0);
    document.getElementById('ovTodaySub').textContent = '成功 ' + (s.completedRuns || 0) + ' · 失败 ' + (s.failedRuns || 0) + ' · 待审批 ' + (todayRes.pendingTicketCount || 0);
    document.getElementById('ovSuccessRate').textContent = fmtPct(s.successRate ?? 1);
    document.getElementById('ovFailSub').textContent = '失败率 ' + fmtPct(s.failRate || 0);
    document.getElementById('ovCacheRate').textContent = fmtPct(s.cacheHitRate || 0);
    document.getElementById('ovCacheSub').textContent = '命中 ' + (s.cacheTokens || 0) + ' / 输入 ' + (s.tokensIn || 0);
    document.getElementById('ovCost').textContent = fmtCny(s.estimatedCostCny || 0);
    document.getElementById('ovLatencySub').textContent = '平均耗时 ' + (s.avgLatencyMs || 0) + 'ms · 插件 ' + (todayRes.pluginCount || 0);
    document.getElementById('ovChannelsRow').innerHTML = renderChannelPills(todayRes.channels);
    renderTrendSvg(weekRes.summary?.daily || []);
    const recent = weekRes.summary?.recentRuns || [];
    document.getElementById('ovRecentBody').innerHTML = recent.slice(0, 12).map((r) =>
      '<tr><td>' + fmtTime(r.startedAt) + '</td><td><span class="badge">' + escapeHtml(r.channel) + '</span></td>'
      + '<td class="mono">' + escapeHtml(r.conversationId) + '</td>'
      + '<td class="mono">' + r.tokensIn + '/' + r.tokensOut + '/' + r.cacheTokens + '</td>'
      + '<td>' + r.durationMs + 'ms</td>'
      + '<td><span class="badge ' + (r.status === 'completed' ? 'live' : (r.status === 'awaiting_approval' ? 'pending' : '')) + '">' + escapeHtml(r.status) + '</span></td></tr>'
    ).join('') || '<tr><td colspan="6" class="muted">暂无调用记录</td></tr>';
  } catch (e) {
    document.getElementById('ovRecentBody').innerHTML = '<tr><td colspan="6" class="muted">加载失败：' + escapeHtml(e.message) + '</td></tr>';
  }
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
  const parts = document.getElementById('originSelect').value.split('|');
  const origin = parts[0];
  const channel = parts[1] || 'local-webui';
  appendMsg('user', text);
  try {
    const res = await api('/api/chat', { method: 'POST', body: JSON.stringify({ text, origin, channel }) });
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

async function loadChannels() {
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

async function loadPersonaAndGroups() {
  const [cfgRes, rulesRes, blRes] = await Promise.all([
    api('/api/config'),
    api('/api/moderation/rules'),
    api('/api/moderation/blacklist'),
  ]);
  const s = cfgRes.config.social || {};
  document.getElementById('spSystemPrompt').value = cfgRes.config.llm.systemPrompt || '';
  document.getElementById('spQuoteMode').value = s.quoteMode || 'smart';
  document.getElementById('spBurstInit').value = s.burstInitialMs ?? 5000;
  document.getElementById('spBurstMaxWait').value = s.burstMaxWaitMs ?? 12000;
  document.getElementById('spBurstMaxMsgs').value = s.burstMaxMessages ?? 5;
  document.getElementById('spLockTtl').value = s.lockMaxDurationMs ?? 10000;
  document.getElementById('spAckHint').value = s.ackHintText || '';
  document.getElementById('spProactive').checked = Boolean(s.proactiveInGroup);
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
}
async function saveScenePolicies() {
  const targets = document.getElementById('pdTargets').value
    .split(/\\r?\\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(':');
      if (idx <= 0) return null;
      return { channel: line.slice(0, idx).trim(), userId: line.slice(idx + 1).trim() };
    })
    .filter((t) => t && t.channel !== 'local-webui' && t.userId);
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
function renderGroupOverrides() {
  const tbody = document.getElementById('groupOverridesBody');
  tbody.innerHTML = currentOverrides.map((o, idx) =>
    '<tr><td><span class="badge">' + escapeHtml(o.channel) + '</span></td>'
    + '<td class="mono">' + escapeHtml(o.conversationId) + '</td>'
    + '<td>' + escapeHtml(o.label || '-') + '</td>'
    + '<td>' + (o.enabled === false ? '<span class="badge pending">静音停用</span>' : '<span class="badge live">启用</span>') + '</td>'
    + '<td>' + (o.proactiveInGroup === undefined ? '继承全局' : (o.proactiveInGroup ? '强制开启' : '强制关闭')) + '</td>'
    + '<td class="muted">' + escapeHtml((o.personaOverride || '').slice(0, 40) || '-') + '</td>'
    + '<td><button class="btn danger sm" onclick="removeGroupOverride(' + idx + ')">删除</button></td></tr>'
  ).join('') || '<tr><td colspan="7" class="muted">暂无分群覆盖规则，所有群聊遵循全局设置。</td></tr>';
}
async function saveSocialPolicy() {
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      llm: { systemPrompt: document.getElementById('spSystemPrompt').value.trim() },
      social: {
        quoteMode: document.getElementById('spQuoteMode').value,
        proactiveInGroup: document.getElementById('spProactive').checked,
        burstInitialMs: Number(document.getElementById('spBurstInit').value || 5000),
        burstMaxWaitMs: Number(document.getElementById('spBurstMaxWait').value || 12000),
        burstMaxMessages: Number(document.getElementById('spBurstMaxMsgs').value || 5),
        lockMaxDurationMs: Number(document.getElementById('spLockTtl').value || 10000),
        ackHintText: document.getElementById('spAckHint').value.trim(),
      },
    }) });
    alert('人设与拟人参数已保存并热同步');
  } catch (e) { alert(e.message); }
}
async function addGroupOverride() {
  const channel = document.getElementById('goChannel').value;
  const convId = document.getElementById('goConvId').value.trim();
  if (!convId) { alert('请填写群/会话 ID'); return; }
  const proactiveRaw = document.getElementById('goProactive').value;
  const entry = {
    channel,
    conversationId: convId,
    label: document.getElementById('goLabel').value.trim() || undefined,
    enabled: document.getElementById('goEnabled').checked,
    personaOverride: document.getElementById('goPersona').value.trim() || undefined,
  };
  if (proactiveRaw === 'true') entry.proactiveInGroup = true;
  if (proactiveRaw === 'false') entry.proactiveInGroup = false;
  const idx = currentOverrides.findIndex((o) => o.channel === channel && o.conversationId === convId);
  if (idx >= 0) currentOverrides[idx] = entry; else currentOverrides.push(entry);
  const res = await api('/api/groups/overrides', { method: 'POST', body: JSON.stringify({ overrides: currentOverrides }) });
  currentOverrides = res.overrides || [];
  document.getElementById('goConvId').value = '';
  document.getElementById('goLabel').value = '';
  document.getElementById('goPersona').value = '';
  renderGroupOverrides();
}
async function removeGroupOverride(idx) {
  currentOverrides.splice(idx, 1);
  const res = await api('/api/groups/overrides', { method: 'POST', body: JSON.stringify({ overrides: currentOverrides }) });
  currentOverrides = res.overrides || [];
  renderGroupOverrides();
}

function fmtChannelLabel(ch) {
  if (ch === 'qq-onebot') return 'QQ';
  if (ch === 'dingtalk') return '钉钉';
  if (ch === 'feishu') return '飞书';
  if (ch === 'local-webui') return '本机';
  return '全局';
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
}
async function loadMemories() {
  const channel = document.getElementById('memFilterChannel').value;
  const scope = document.getElementById('memFilterScope').value;
  const q = document.getElementById('memSearch').value.trim();
  const params = new URLSearchParams();
  if (channel) params.set('channel', channel);
  if (scope) params.set('scopeKind', scope);
  if (q) params.set('q', q);
  const res = await api('/api/memories?' + params.toString());
  document.getElementById('memTotalLabel').textContent = '共 ' + (res.total ?? (res.memories || []).length) + ' 条';
  document.getElementById('memoriesBody').innerHTML = (res.memories || []).map((m) =>
    '<tr><td><span class="badge ' + (m.channel === 'global' ? 'info' : '') + '">' + escapeHtml(fmtChannelLabel(m.channel)) + '</span></td>'
    + '<td class="mono">' + escapeHtml(m.scopeKind + ':' + m.scopeId) + '</td>'
    + '<td>' + escapeHtml(m.category) + '</td>'
    + '<td>' + escapeHtml(m.content) + '</td>'
    + '<td>' + fmtTime(m.updatedAt) + '</td>'
    + '<td><button class="btn danger sm" onclick="delMemory(' + m.id + ')">删除</button></td></tr>'
  ).join('') || '<tr><td colspan="6" class="muted">暂无匹配记忆</td></tr>';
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
async function loadMonitor(useCustomDates) {
  const params = buildMonitorParams(useCustomDates === true);
  const res = await api('/api/monitor/summary?' + params.toString());
  const s = res.summary || {};
  document.getElementById('monCalls').textContent = String(s.totalRuns || 0);
  document.getElementById('monCallsSub').textContent = '成功 ' + (s.completedRuns || 0) + ' · 失败 ' + (s.failedRuns || 0);
  document.getElementById('monFailRate').textContent = fmtPct(s.failRate || 0);
  document.getElementById('monTokensSub').textContent = 'Token 入 ' + (s.tokensIn || 0) + ' / 出 ' + (s.tokensOut || 0);
  document.getElementById('monCacheRate').textContent = fmtPct(s.cacheHitRate || 0);
  document.getElementById('monCacheSub').textContent = '命中 ' + (s.cacheTokens || 0);
  document.getElementById('monCost').textContent = fmtCny(s.estimatedCostCny || 0);
  document.getElementById('monLatencySub').textContent = 'P50 ' + (s.latencyP50Ms || 0) + ' · P95 ' + (s.latencyP95Ms || 0) + ' · P99 ' + (s.latencyP99Ms || 0);

  document.getElementById('monChannelBody').innerHTML = (s.byChannel || []).map((c) =>
    '<tr><td><span class="badge">' + escapeHtml(c.channel) + '</span></td><td>' + c.totalRuns + '</td><td>' + c.completedRuns + ' / ' + c.failedRuns + '</td><td>' + fmtPct(c.cacheHitRate) + '</td></tr>'
  ).join('') || '<tr><td colspan="4" class="muted">暂无数据</td></tr>';
  document.getElementById('monConvBody').innerHTML = (s.byConversation || []).slice(0, 20).map((c) =>
    '<tr><td><span class="badge">' + escapeHtml(c.channel) + '</span></td><td class="mono">' + escapeHtml(c.conversationId) + '</td><td>' + c.totalRuns + '</td><td>' + c.avgLatencyMs + 'ms</td></tr>'
  ).join('') || '<tr><td colspan="4" class="muted">暂无数据</td></tr>';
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
  const res = await api('/api/config');
  const llm = res.config.llm;
  document.getElementById('cfgMode').value = llm.mode;
  document.getElementById('cfgProvider').value = llm.provider;
  document.getElementById('cfgBaseUrl').value = llm.baseUrl;
  document.getElementById('cfgModel').value = llm.model;
  document.getElementById('cfgApiKey').placeholder = llm.hasApiKey ? '已保存：' + llm.apiKeyMasked : '未配置';
  document.getElementById('cfgDailyLimit').value = llm.dailyTokenLimit;
  document.getElementById('cfgPriceIn').value = llm.priceInputPerM ?? 2;
  document.getElementById('cfgPriceOut').value = llm.priceOutputPerM ?? 3;
  document.getElementById('cfgPriceCache').value = llm.priceCachePerM ?? 0.2;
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
  await refreshHealth();
  loadOverview();
}
async function refreshHealth() {
  try {
    const h = await api('/api/health');
    const b = document.getElementById('modeBadge');
    b.className = 'badge ' + (h.mode === 'live' ? 'live' : 'demo');
    b.innerHTML = '<span class="mode-dot"></span>' + (h.mode === 'live' ? '真实模型' : '离线演练');
    refreshPendingTickets();
  } catch (e) { appendMsg('sys', '连接失败：' + e.message); }
}

document.getElementById('adminTokenInput').value = getToken();
appendMsg('bot', '你好，我是 PinoBot v${version}。现已支持四区运维控制台、QQ OneBot v11 桥接、监控统计、人设与分群独立配置、实时日志及完整插件生态。点击右上角「新手 3 分钟向导」快速上手！');
refreshHealth();
loadOverview();
`;
}
